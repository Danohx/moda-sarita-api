import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import speakeasy from "speakeasy";
import { crearEntorno, enlaceDe, motivoParaOmitir } from "../test-utils/entorno.js";

const skip = motivoParaOmitir();
let e;

const datosRegistro = (correo, extra = {}) => ({
  nombre: "Ana",
  apellidoPaterno: "López",
  correo,
  contrasena: "Prueba#2026",
  aceptaTerminos: true,
  ...extra,
});

async function tokenDelCorreo(n = -1) {
  return decodeURIComponent(enlaceDe(e.correos.at(n)).split("/").pop());
}

describe("acceso y sesiones", { skip }, () => {
  before(async () => {
    e = await crearEntorno();
  });
  after(() => e?.cerrar());
  beforeEach(() => {
    e.correos.length = 0;
    e.correo.falla = false;
  });

  describe("registro y verificación de correo", () => {
    test("exige aceptar términos", async () => {
      const r = await e.pedir("POST", "/auth/register", {
        body: datosRegistro(e.correoNuevo(), { aceptaTerminos: false }),
      });
      assert.equal(r.status, 400);
    });

    test("la cuenta queda pendiente y no puede entrar hasta confirmar", async () => {
      const correo = e.correoNuevo();
      const r = await e.pedir("POST", "/auth/register", { body: datosRegistro(correo) });
      assert.equal(r.status, 201);
      assert.equal(e.correos.length, 1);
      assert.equal(e.correos[0].to, correo);

      const login = await e.pedir("POST", "/auth/login", {
        body: { correo, contrasena: "Prueba#2026" },
      });
      assert.equal(login.status, 403);
      assert.equal(login.body.code, "CORREO_NO_VERIFICADO");
    });

    test("confirmar activa la cuenta, crea el perfil y abre sesión", async () => {
      const correo = e.correoNuevo();
      await e.pedir("POST", "/auth/register", { body: datosRegistro(correo) });
      const r = await e.pedir("POST", "/auth/verify-email", {
        body: { token: await tokenDelCorreo(), contrasena: "Prueba#2026" },
      });
      assert.equal(r.status, 200);
      const me = await e.pedir("GET", "/auth/me", { token: r.body.accessToken });
      assert.equal(me.body.email, correo);
      assert.ok(me.body.clienteId);
    });

    test("el enlace de confirmación se usa una sola vez", async () => {
      await e.pedir("POST", "/auth/register", { body: datosRegistro(e.correoNuevo()) });
      const body = { token: await tokenDelCorreo(), contrasena: "Prueba#2026" };
      assert.equal((await e.pedir("POST", "/auth/verify-email", { body })).status, 200);
      assert.equal((await e.pedir("POST", "/auth/verify-email", { body })).status, 400);
    });

    test("confirmar exige la contraseña elegida al registrarse", async () => {
      await e.pedir("POST", "/auth/register", { body: datosRegistro(e.correoNuevo()) });
      const r = await e.pedir("POST", "/auth/verify-email", {
        body: { token: await tokenDelCorreo(), contrasena: "Otra#20266" },
      });
      assert.equal(r.status, 401);
    });

    test("vincula el perfil que ya existía en la boutique", async () => {
      const correo = e.correoNuevo();
      const { rows } = await e.query(
        `INSERT INTO clientes.clientes (nombres, apellido_paterno, email, activo)
         VALUES ('Ana María','López',$1,true) RETURNING id`,
        [correo],
      );
      const reg = await e.pedir("POST", "/auth/register", { body: datosRegistro(correo) });
      assert.equal(reg.status, 201);

      const antes = await e.query(
        "SELECT usuario_id FROM clientes.clientes WHERE id=$1", [rows[0].id]);
      assert.equal(antes.rows[0].usuario_id, null);

      const r = await e.pedir("POST", "/auth/verify-email", {
        body: { token: await tokenDelCorreo(), contrasena: "Prueba#2026" },
      });
      const me = await e.pedir("GET", "/auth/me", { token: r.body.accessToken });
      assert.equal(me.body.clienteId, rows[0].id);
    });

    test("volver a registrarse sin confirmar reemplaza el enlace", async () => {
      const correo = e.correoNuevo();
      await e.pedir("POST", "/auth/register", { body: datosRegistro(correo) });
      const viejo = await tokenDelCorreo();
      const r = await e.pedir("POST", "/auth/register", {
        body: datosRegistro(correo, { contrasena: "Nueva#2026" }),
      });
      assert.equal(r.status, 201);
      const conViejo = await e.pedir("POST", "/auth/verify-email", {
        body: { token: viejo, contrasena: "Nueva#2026" },
      });
      assert.equal(conViejo.status, 400);
      const conNuevo = await e.pedir("POST", "/auth/verify-email", {
        body: { token: await tokenDelCorreo(), contrasena: "Nueva#2026" },
      });
      assert.equal(conNuevo.status, 200);
    });

    test("rechaza el correo de una cuenta activa o bloqueada", async () => {
      for (const activo of [true, false]) {
        const u = await e.crearUsuario({ activo });
        const r = await e.pedir("POST", "/auth/register", { body: datosRegistro(u.email) });
        assert.equal(r.status, 409);
      }
      assert.equal(e.correos.length, 0);
    });

    test("registra la aceptación de términos en la bitácora", async () => {
      const r = await e.pedir("POST", "/auth/register", { body: datosRegistro(e.correoNuevo()) });
      const { rows } = await e.query(
        "SELECT 1 FROM monitoreo.audit_logs WHERE usuario_id=$1 AND accion='aceptacion_terminos'",
        [r.body.userId],
      );
      assert.equal(rows.length, 1);
    });

    test("avisa si no se pudo enviar el correo", async () => {
      e.correo.falla = true;
      const r = await e.pedir("POST", "/auth/register", { body: datosRegistro(e.correoNuevo()) });
      assert.equal(r.status, 502);
    });
  });

  describe("inicio de sesión", () => {
    test("una cuenta bloqueada no obtiene sesión", async () => {
      const u = await e.crearUsuario({ activo: false });
      const r = await e.pedir("POST", "/auth/login", {
        body: { correo: u.email, contrasena: e.PASSWORD },
      });
      assert.equal(r.status, 403);
      const { rows } = await e.query(
        "SELECT 1 FROM seguridad.user_sessions WHERE user_id=$1", [u.id]);
      assert.equal(rows.length, 0);
    });

    test("encuentra correos de Gmail guardados con o sin puntos", async () => {
      const base = `prueba${Date.now()}`;
      await e.crearUsuario({ email: `${base}sin@gmail.com` });
      await e.crearUsuario({ email: `${base}.con@gmail.com` });
      for (const correo of [`${base}.sin@gmail.com`, `${base}.con@gmail.com`]) {
        const r = await e.pedir("POST", "/auth/login", {
          body: { correo, contrasena: e.PASSWORD },
        });
        assert.equal(r.status, 200, correo);
      }
    });

    test("los fallos se cuentan en la base y no por instancia", async () => {
      const u = await e.crearUsuario();
      const ip = e.ipNueva();
      const cuenta = (await import("../src/models/acceso.model.js")).huellaCuenta(u.email);
      for (let i = 0; i < 5; i++) {
        await e.query(
          `INSERT INTO monitoreo.audit_logs (modulo, accion, metadata)
           VALUES ('seguridad.acceso','login_fallido',$1::jsonb)`,
          [JSON.stringify({ cuenta, ip })],
        );
      }
      const body = { correo: u.email, contrasena: e.PASSWORD };
      assert.equal((await e.pedir("POST", "/auth/login", { body, ip })).status, 429);
      assert.equal((await e.pedir("POST", "/auth/login", { body })).status, 200);
    });

    test("un login fallido queda en la bitácora", async () => {
      const u = await e.crearUsuario();
      const r = await e.pedir("POST", "/auth/login", {
        body: { correo: u.email, contrasena: "Mala#20261" },
      });
      assert.equal(r.status, 401);
      const { rows } = await e.query(
        "SELECT 1 FROM monitoreo.audit_logs WHERE usuario_id=$1 AND accion='login_fallido'",
        [u.id],
      );
      assert.equal(rows.length, 1);
    });

    test("el código 2FA se bloquea tras cinco fallos", async () => {
      const secreto = speakeasy.generateSecret().base32;
      const u = await e.crearUsuario({ tfaSecret: secreto });
      const login = await e.pedir("POST", "/auth/login", {
        body: { correo: u.email, contrasena: e.PASSWORD },
      });
      const { tempToken } = login.body;
      for (let i = 0; i < 5; i++) {
        const r = await e.pedir("POST", "/auth/2fa-verify", {
          body: { tempToken, otpCode: "abcdef" },
        });
        assert.equal(r.status, 401);
      }
      const otpCode = speakeasy.totp({ secret: secreto, encoding: "base32" });
      const r = await e.pedir("POST", "/auth/2fa-verify", { body: { tempToken, otpCode } });
      assert.equal(r.status, 429);
    });

    test("los códigos 2FA enviados a la vez no superan el límite", async () => {
      const u = await e.crearUsuario({ tfaSecret: speakeasy.generateSecret().base32 });
      const { body } = await e.pedir("POST", "/auth/login", {
        body: { correo: u.email, contrasena: e.PASSWORD },
      });
      const respuestas = await Promise.all(
        Array.from({ length: 15 }, () =>
          e.pedir("POST", "/auth/2fa-verify", {
            body: { tempToken: body.tempToken, otpCode: "000000" },
          }),
        ),
      );
      assert.equal(respuestas.filter((r) => r.status === 401).length, 5);
      assert.equal(respuestas.filter((r) => r.status === 429).length, 10);
    });

    test("los accesos correctos no gastan intentos", async () => {
      const secret = speakeasy.generateSecret().base32;
      const u = await e.crearUsuario({ tfaSecret: secret });
      for (let i = 0; i < 7; i++) {
        const { body } = await e.pedir("POST", "/auth/login", {
          body: { correo: u.email, contrasena: e.PASSWORD },
        });
        const r = await e.pedir("POST", "/auth/2fa-verify", {
          body: {
            tempToken: body.tempToken,
            otpCode: speakeasy.totp({ secret, encoding: "base32" }),
          },
        });
        assert.equal(r.status, 200);
      }
      const { rows } = await e.query(
        "SELECT count(*)::int AS n FROM monitoreo.audit_logs WHERE modulo = 'seguridad.acceso' AND usuario_id = $1",
        [u.id],
      );
      assert.equal(rows[0].n, 0);
    });

    test("el token temporal de 2FA nunca sirve como token de acceso", async () => {
      const secret = speakeasy.generateSecret().base32;
      const u = await e.crearUsuario({ tfaSecret: secret });
      const { body } = await e.pedir("POST", "/auth/login", {
        body: { correo: u.email, contrasena: e.PASSWORD },
      });
      const otpCode = speakeasy.totp({ secret, encoding: "base32" });
      const verificado = await e.pedir("POST", "/auth/2fa-verify", {
        body: { tempToken: body.tempToken, otpCode },
      });
      assert.equal(verificado.status, 200);
      const r = await e.pedir("GET", "/auth/me", { token: body.tempToken });
      assert.equal(r.status, 401);
    });

    test("no renueva la sesión de una cuenta bloqueada", async () => {
      const u = await e.crearUsuario();
      const s = await e.entrar(u.email);
      // Se omite el trigger de revocación para probar la validación de la API.
      await e.query("UPDATE seguridad.usuarios SET activo=false WHERE id=$1", [u.id]);
      await e.query("UPDATE seguridad.user_sessions SET revoked_at=NULL WHERE user_id=$1", [u.id]);
      const r = await e.pedir("POST", "/auth/refresh-token", {
        body: { refreshToken: s.refreshToken },
      });
      assert.equal(r.status, 403);
    });
  });

  describe("enlace mágico", () => {
    test("solo funciona una vez", async () => {
      const u = await e.crearUsuario();
      await e.pedir("POST", "/auth/magic-link", { body: { correo: u.email } });
      const body = { token: await tokenDelCorreo() };
      assert.equal((await e.pedir("POST", "/auth/magic-verify", { body })).status, 200);
      assert.equal((await e.pedir("POST", "/auth/magic-verify", { body })).status, 401);
    });

    test("con 2FA también se usa una sola vez", async () => {
      const secreto = speakeasy.generateSecret().base32;
      const u = await e.crearUsuario({ tfaSecret: secreto });
      await e.pedir("POST", "/auth/magic-link", { body: { correo: u.email } });
      const body = { token: await tokenDelCorreo() };
      const v = await e.pedir("POST", "/auth/magic-verify", { body });
      assert.equal(v.body.requires2FA, true);
      const otpCode = speakeasy.totp({ secret: secreto, encoding: "base32" });
      const dos = { tempToken: v.body.tempToken, otpCode };
      assert.equal((await e.pedir("POST", "/auth/2fa-verify", { body: dos })).status, 200);
      assert.equal((await e.pedir("POST", "/auth/magic-verify", { body })).status, 401);
      assert.equal((await e.pedir("POST", "/auth/2fa-verify", { body: dos })).status, 401);
    });

    test("rechaza otros tokens firmados, como el de acceso", async () => {
      const u = await e.crearUsuario();
      const s = await e.entrar(u.email);
      const suelto = jwt.sign({ correo: u.email }, process.env.JWT_SECRET, { expiresIn: "5m" });
      for (const token of [s.accessToken, suelto]) {
        const r = await e.pedir("POST", "/auth/magic-verify", { body: { token } });
        assert.equal(r.status, 401);
      }
    });

    test("responde igual exista o no la cuenta", async () => {
      const u = await e.crearUsuario();
      const si = await e.pedir("POST", "/auth/magic-link", { body: { correo: u.email } });
      const no = await e.pedir("POST", "/auth/magic-link", { body: { correo: e.correoNuevo() } });
      assert.equal(no.status, si.status);
      assert.deepEqual(no.body, si.body);
      assert.equal(e.correos.length, 1);
    });
  });

  describe("recuperar contraseña", () => {
    test("guarda solo el hash del token y permite un único uso", async () => {
      const u = await e.crearUsuario();
      await e.pedir("POST", "/auth/forgot-password", { body: { correo: u.email } });
      const token = new URL(enlaceDe(e.correos.at(-1))).searchParams.get("token");
      const { rows } = await e.query(
        "SELECT reset_token FROM seguridad.usuarios WHERE id=$1", [u.id]);
      assert.ok(rows[0].reset_token);
      assert.notEqual(rows[0].reset_token, token);

      const body = { token, nuevaContrasena: "Cambio#2026" };
      assert.equal((await e.pedir("POST", "/auth/reset-password", { body })).status, 200);
      assert.equal((await e.pedir("POST", "/auth/reset-password", { body })).status, 400);
      const login = await e.pedir("POST", "/auth/login", {
        body: { correo: u.email, contrasena: "Cambio#2026" },
      });
      assert.equal(login.status, 200);
    });

    test("otra persona no bloquea los enlaces de una clienta con pocas peticiones", async () => {
      const u = await e.crearUsuario({ rol: "CLIENTE_WEB" });
      for (const ruta of ["/auth/forgot-password", "/auth/magic-link"]) {
        const ip = e.ipNueva();
        const ajenas = [];
        for (let i = 0; i < 4; i++)
          ajenas.push((await e.pedir("POST", ruta, { body: { correo: u.email }, ip })).status);
        assert.deepEqual(ajenas, [200, 200, 200, 429]);
        const propia = await e.pedir("POST", ruta, { body: { correo: u.email } });
        assert.equal(propia.status, 200);
      }
    });

    test("no envía enlaces a cuentas bloqueadas", async () => {
      const u = await e.crearUsuario({ activo: false });
      const r = await e.pedir("POST", "/auth/forgot-password", { body: { correo: u.email } });
      assert.equal(r.status, 200);
      assert.equal(e.correos.length, 0);
    });
  });

  test("la ruta de depuración ya no existe", async () => {
    const u = await e.crearUsuario({ rol: "ADMIN" });
    const { accessToken } = await e.entrar(u.email);
    const r = await e.pedir("GET", "/auth/rbac-test", { token: accessToken });
    assert.equal(r.status, 404);
  });

  test("un formulario servido por la API puede enviarse a la propia API", async () => {
    const r = await e.pedir("GET", "/auth/me", { origen: "https://api.moda-sarita.com" });
    // Con "no-referrer" el navegador manda "Origin: null" y CORS lo rechaza.
    assert.equal(r.headers.get("referrer-policy"), "same-origin");
    assert.equal(r.status, 401);
  });

  test("la API envía cabeceras de seguridad", async () => {
    const r = await e.pedir("GET", "/auth/me");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert.equal(r.headers.get("x-powered-by"), null);
  });
});
