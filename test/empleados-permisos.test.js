import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import speakeasy from "speakeasy";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";

const skip = motivoParaOmitir();
const GESTION = [
  "panel.admin.access",
  "seguridad.empleados.view",
  "seguridad.empleados.manage",
  "seguridad.roles.view",
  "seguridad.roles.manage",
  "seguridad.permisos.view",
  "seguridad.permisos.manage",
];
let e, admin, gestor, tAdmin, tGestor, rolGestor;

describe("empleados, roles y permisos", { skip }, () => {
  before(async () => {
    e = await crearEntorno();
    admin = await e.crearUsuario({ rol: "ADMIN" });
    rolGestor = await e.crearRol(GESTION);
    gestor = await e.crearUsuario({ rolId: rolGestor.id });
    tAdmin = (await e.entrar(admin.email)).accessToken;
    tGestor = (await e.entrar(gestor.email)).accessToken;
  });
  after(() => e?.cerrar());

  const empleado = (rol_id) => ({
    nombres: "Eva",
    apellido_paterno: "Ruiz",
    email: e.correoNuevo(),
    rol_id,
    password_temporal: "Temporal#2026",
  });

  test("sin permiso la API responde 403", async () => {
    const u = await e.crearUsuario({ rolId: (await e.crearRol()).id });
    const { accessToken } = await e.entrar(u.email);
    const r = await e.pedir("GET", "/security/empleados", { token: accessToken });
    assert.equal(r.status, 403);
  });

  test("la edición de un empleado registra quién la hizo", async () => {
    const u = await e.crearUsuario();
    const r = await e.pedir("PATCH", `/security/empleados/${u.id}`, {
      token: tAdmin, body: { nombres: "Editada" },
    });
    assert.equal(r.status, 200);
    const { rows } = await e.query(
      `SELECT usuario_id FROM monitoreo.audit_logs
       WHERE modulo='seguridad.empleados' AND accion='update' AND metadata->>'empleado_id'=$1`,
      [u.id],
    );
    assert.equal(rows[0].usuario_id, admin.id);
  });

  test("valida los datos al editar", async () => {
    const u = await e.crearUsuario();
    for (const body of [{ email: "no-es-correo" }, { nombres: "" }, { rol_id: "x" }]) {
      const r = await e.pedir("PATCH", `/security/empleados/${u.id}`, { token: tAdmin, body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    const r = await e.pedir("PATCH", "/security/empleados/no-uuid", {
      token: tAdmin, body: { nombres: "Eva" },
    });
    assert.equal(r.status, 400);
  });

  test("quien no es administrador no puede crear ni tocar administradores", async () => {
    const crear = await e.pedir("POST", "/security/empleados", {
      token: tGestor, body: empleado(await e.idRol("ADMIN")),
    });
    assert.equal(crear.status, 403);

    const correo = await e.pedir("PATCH", `/security/empleados/${admin.id}`, {
      token: tGestor, body: { email: e.correoNuevo() },
    });
    assert.equal(correo.status, 403);

    const bloquear = await e.pedir("PATCH", `/security/empleados/${admin.id}/status`, {
      token: tGestor, body: { activo: false },
    });
    assert.equal(bloquear.status, 403);
  });

  test("nadie sin ser administrador cambia su propio rol", async () => {
    const r = await e.pedir("PATCH", `/security/empleados/${gestor.id}`, {
      token: tGestor, body: { rol_id: await e.idRol("EMPLEADO") },
    });
    assert.equal(r.status, 403);
  });

  test("un gestor administra cuentas cuyos permisos también tiene", async () => {
    const rol = await e.crearRol(["panel.admin.access"]);
    const alta = await e.pedir("POST", "/security/empleados", {
      token: tGestor, body: empleado(rol.id),
    });
    assert.equal(alta.status, 201);

    const cuenta = await e.crearUsuario({ rolId: rol.id });
    const bloqueo = await e.pedir("PATCH", `/security/empleados/${cuenta.id}/status`, {
      token: tGestor, body: { activo: false },
    });
    assert.equal(bloqueo.status, 200);
  });

  test("un gestor no crea, asigna ni toca cuentas con más permisos que él", async () => {
    const superior = await e.crearRol(["panel.admin.access", "reportes.financiero.view"]);
    const comun = await e.crearRol(["panel.admin.access"]);
    const cuentaSuperior = await e.crearUsuario({ rolId: superior.id });
    const cuentaComun = await e.crearUsuario({ rolId: comun.id });

    const alta = await e.pedir("POST", "/security/empleados", {
      token: tGestor, body: empleado(superior.id),
    });
    const ascenso = await e.pedir("PATCH", `/security/empleados/${cuentaComun.id}`, {
      token: tGestor, body: { rol_id: superior.id },
    });
    const correo = await e.pedir("PATCH", `/security/empleados/${cuentaSuperior.id}`, {
      token: tGestor, body: { email: e.correoNuevo() },
    });
    const bloqueo = await e.pedir("PATCH", `/security/empleados/${cuentaSuperior.id}/status`, {
      token: tGestor, body: { activo: false },
    });
    assert.deepEqual(
      [alta, ascenso, correo, bloqueo].map((r) => r.status),
      [403, 403, 403, 403],
    );
  });

  test("no se conceden permisos que no se tienen", async () => {
    const crear = await e.pedir("POST", "/security/roles", {
      token: tGestor, body: { nombre: "ROL_ESCALADO", permisos: ["reportes.financiero.view"] },
    });
    assert.equal(crear.status, 403);

    const propio = await e.pedir("POST", `/security/roles/${rolGestor.id}/permisos`, {
      token: tGestor, body: { permisos: [...GESTION, "reportes.financiero.view"] },
    });
    assert.equal(propio.status, 403);

    const admin = await e.pedir("POST", "/security/roles", {
      token: tAdmin, body: { nombre: "ROL_VALIDO", permisos: ["reportes.financiero.view"] },
    });
    assert.equal(admin.status, 201);
  });

  test("el rol administrador conserva sus permisos esenciales", async () => {
    const id = await e.idRol("ADMIN");
    const r = await e.pedir("POST", `/security/roles/${id}/permisos`, {
      token: tAdmin, body: { permisos: ["dashboard.view"] },
    });
    assert.equal(r.status, 409);
    const { rows } = await e.query(
      "SELECT count(*)::int n FROM seguridad.permisos_por_rol WHERE rol_id=$1", [id]);
    assert.ok(rows[0].n > 1);
  });

  test("los roles del sistema no se renombran ni se desactivan", async () => {
    const id = await e.idRol("CLIENTE_WEB");
    const nombre = await e.pedir("PATCH", `/security/roles/${id}`, {
      token: tAdmin, body: { nombre: "OTRO" },
    });
    assert.equal(nombre.status, 409);
    const estado = await e.pedir("PATCH", `/security/roles/${id}/status`, {
      token: tAdmin, body: { activo: false },
    });
    assert.equal(estado.status, 409);
  });

  test("un id de sesión inválido responde 400", async () => {
    const r = await e.pedir("PATCH", "/security/sessions/no-uuid/revoke", { token: tAdmin });
    assert.equal(r.status, 400);
  });

  test("con 2FA activo no se puede reconfigurar sin desactivarlo", async () => {
    const secreto = speakeasy.generateSecret().base32;
    const u = await e.crearUsuario();
    const { accessToken } = await e.entrar(u.email);
    await e.query(
      "UPDATE seguridad.usuarios SET tfa_secret=$1, tfa_enabled=true WHERE id=$2",
      [secreto, u.id],
    );
    const setup = await e.pedir("POST", "/security/2fa/setup", { token: accessToken });
    assert.equal(setup.status, 409);

    const token = speakeasy.totp({ secret: secreto, encoding: "base32" });
    const mal = await e.pedir("POST", "/security/2fa/disable", {
      token: accessToken, body: { contrasena: "Mala#20261", token },
    });
    assert.equal(mal.status, 400);
    const ok = await e.pedir("POST", "/security/2fa/disable", {
      token: accessToken, body: { contrasena: e.PASSWORD, token },
    });
    assert.equal(ok.status, 200);
    const { rows } = await e.query(
      "SELECT tfa_enabled, tfa_secret FROM seguridad.usuarios WHERE id=$1", [u.id]);
    assert.deepEqual(rows[0], { tfa_enabled: false, tfa_secret: null });
  });
});
