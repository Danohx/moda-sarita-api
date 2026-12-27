import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";
import { reservarIntento } from "../src/models/acceso.model.js";
import { cambiarEstadoEmpleado } from "../src/models/security.model.js";

const BLOQUEO_AGOTADO = "55P03";

// El entorno mantiene abierta su transacción. Otra conexión real que intente la
// misma operación debe esperar su turno; aquí espera poco y siempre se revierte.
describe("operaciones simultáneas", { skip: motivoParaOmitir() }, () => {
  let e, otra;
  before(async () => {
    e = await crearEntorno();
    otra = new pg.Client({ connectionString: process.env.DATABASE_URL_INTERNA });
    await otra.connect();
  });
  after(async () => {
    await otra?.end();
    await e?.cerrar();
  });

  const otraConexion = {
    connect: async () => ({
      query: async (texto, valores) => {
        if (texto === "COMMIT") return otra.query("ROLLBACK");
        const r = await otra.query(texto, valores);
        if (texto === "BEGIN") await otra.query("SET LOCAL lock_timeout = '400ms'");
        return r;
      },
      release: () => {},
    }),
  };

  test("los intentos de una misma cuenta se cuentan por turnos", async () => {
    const correo = e.correoNuevo();
    await e.pedir("POST", "/auth/login", { body: { correo, contrasena: "x" } });

    const intento = (c) =>
      reservarIntento(otraConexion, "login_fallido", { correo: c, ip: "10.250.0.1" });
    await assert.rejects(intento(correo), { code: BLOQUEO_AGOTADO });
    assert.ok(await intento(e.correoNuevo()));
  });

  test("dos administradores no pueden desactivarse entre sí a la vez", async (t) => {
    const { rows } = await otra.query(
      `SELECT u.id FROM seguridad.usuarios u
       JOIN seguridad.roles_sistema r ON r.id = u.rol_id
       WHERE r.nombre = 'ADMIN' AND u.activo LIMIT 1`,
    );
    if (!rows[0]) return t.skip("la base local no tiene administradores");

    const [a, b] = [await e.crearUsuario({ rol: "ADMIN" }), await e.crearUsuario({ rol: "ADMIN" })];
    const { accessToken } = await e.entrar(a.email);
    const r = await e.pedir("PATCH", `/security/empleados/${b.id}/status`, {
      token: accessToken, body: { activo: false },
    });
    assert.equal(r.status, 200);

    await assert.rejects(
      cambiarEstadoEmpleado(otraConexion, rows[0].id, {
        activo: false, actor: { rol: "ADMIN" },
      }),
      { code: BLOQUEO_AGOTADO },
    );
  });
});
