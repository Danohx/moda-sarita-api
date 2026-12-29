// Entorno de pruebas de integración: usa la base LOCAL dentro de una sola
// transacción que siempre se revierte, y un correo simulado. No deja datos.
import "dotenv/config";
import { mock } from "node:test";
import nodemailer from "nodemailer";
import { Resend } from "resend";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";

const HOSTS_LOCALES = ["localhost", "127.0.0.1", "[::1]"];

export function motivoParaOmitir() {
  try {
    const { hostname } = new URL(process.env.DATABASE_URL_INTERNA);
    if (HOSTS_LOCALES.includes(hostname)) return false;
    return "DATABASE_URL_INTERNA no apunta a una base local";
  } catch {
    return "DATABASE_URL_INTERNA no está configurada";
  }
}

export async function crearEntorno() {
  const { poolInterno, poolPublico } = await import("../src/config/db.js");
  const { default: app } = await import("../src/app.js");

  const real = await poolInterno.connect();
  await real.query("BEGIN");

  let n = 0;
  // Todo comparte una conexión: los savepoints no pueden entrelazarse, así que
  // cada consulta suelta o transacción espera su turno.
  let cola = Promise.resolve();
  const turno = async () => {
    const anterior = cola;
    let liberar;
    cola = new Promise((ok) => (liberar = ok));
    await anterior;
    return liberar;
  };

  // Cada consulta suelta va en un savepoint: un error no aborta la transacción.
  const query = async (texto, valores) => {
    const liberar = await turno();
    const sp = `q${++n}`;
    try {
      await real.query(`SAVEPOINT ${sp}`);
      const r = await real.query(texto, valores);
      await real.query(`RELEASE SAVEPOINT ${sp}`);
      return r;
    } catch (error) {
      await real.query(`ROLLBACK TO SAVEPOINT ${sp}`);
      throw error;
    } finally {
      liberar();
    }
  };

  const connect = async () => {
    const liberar = await turno();
    const sp = `t${++n}`;
    return {
      query: async (texto, valores) => {
        const orden = String(texto).trim().toUpperCase();
        if (orden === "BEGIN") return real.query(`SAVEPOINT ${sp}`);
        if (orden === "COMMIT") return real.query(`RELEASE SAVEPOINT ${sp}`);
        if (orden === "ROLLBACK")
          return real.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        return real.query(texto, valores);
      },
      release: liberar,
    };
  };

  mock.method(poolInterno, "query", query);
  mock.method(poolInterno, "connect", connect);

  const correos = [];
  const correo = { falla: false };
  mock.method(nodemailer, "createTransport", () => ({
    sendMail: async (mensaje) => {
      if (correo.falla) throw new Error("SMTP caído");
      correos.push(mensaje);
      return { messageId: "prueba" };
    },
  }));

  // Resend usa la red directamente: sin esto, las pruebas mandarían correos reales.
  const avisos = [];
  mock.method(Resend.prototype, "post", async (ruta, mensaje) => {
    avisos.push(mensaje);
    return { data: { id: "prueba" }, error: null };
  });

  const servidor = app.listen(0);
  await new Promise((ok) => servidor.once("listening", ok));
  const base = `http://127.0.0.1:${servidor.address().port}/api`;

  let ultimaIp = 0;
  const ipNueva = () => `10.9.${Math.floor(++ultimaIp / 250)}.${(ultimaIp % 250) + 1}`;

  async function pedir(metodo, ruta, { body, token, origen, cookies, idempotencia, ip = ipNueva() } = {}) {
    const res = await fetch(base + ruta, {
      method: metodo,
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": ip,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(origen ? { Origin: origen } : {}),
        ...(cookies ? { Cookie: cookies } : {}),
        ...(idempotencia ? { "Idempotency-Key": idempotencia } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const texto = await res.text();
    let json = null;
    try {
      json = JSON.parse(texto);
    } catch {
      /* respuesta sin JSON */
    }
    return { status: res.status, body: json, headers: res.headers };
  }

  const PASSWORD = "Prueba#2026";
  const hash = await bcrypt.hash(PASSWORD, 4);
  const correoNuevo = () => `prueba.${crypto.randomUUID()}@ejemplo.test`;

  async function crearRol(permisos = []) {
    const nombre = `ROL_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const { rows } = await query(
      "INSERT INTO seguridad.roles_sistema (nombre) VALUES ($1) RETURNING id, nombre",
      [nombre],
    );
    for (const p of permisos) {
      await query(
        "INSERT INTO seguridad.permisos_por_rol (rol_id, permiso_slug) VALUES ($1,$2)",
        [rows[0].id, p],
      );
    }
    return rows[0];
  }

  async function idRol(nombre) {
    const { rows } = await query(
      "SELECT id FROM seguridad.roles_sistema WHERE nombre = $1",
      [nombre],
    );
    return rows[0].id;
  }

  async function crearUsuario({
    email = correoNuevo(),
    rol = "EMPLEADO",
    rolId,
    activo = true,
    tfaSecret = null,
  } = {}) {
    const { rows } = await query(
      `INSERT INTO seguridad.usuarios
        (email, password_hash, nombres, apellido_paterno, rol_id, activo, tfa_secret, tfa_enabled)
       VALUES ($1,$2,'Prueba','Automática',$3,$4,$5,$6) RETURNING id, email`,
      [email, hash, rolId ?? (await idRol(rol)), activo, tfaSecret, !!tfaSecret],
    );
    return rows[0];
  }

  async function entrar(email) {
    const r = await pedir("POST", "/auth/login", {
      body: { correo: email, contrasena: PASSWORD },
    });
    if (!r.body?.accessToken)
      throw new Error(`Login falló: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  async function cerrar() {
    servidor.closeAllConnections?.();
    await new Promise((ok) => servidor.close(ok));
    await real.query("ROLLBACK");
    real.release();
    mock.restoreAll();
    await poolInterno.end();
    await poolPublico.end();
  }

  return {
    base, pedir, query, correos, avisos, correo, PASSWORD, correoNuevo, ipNueva,
    crearRol, idRol, crearUsuario, entrar, cerrar,
  };
}

export function enlaceDe(mensaje) {
  return mensaje.html.match(/href="([^"]+)"/)[1];
}
