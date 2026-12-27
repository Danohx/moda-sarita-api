import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import speakeasy from "speakeasy";
import { crearEntorno, enlaceDe, motivoParaOmitir } from "../test-utils/entorno.js";

const TIENDA = "https://www.moda-sarita.com";
const PANEL = "https://admin.moda-sarita.com";

const crudas = (r) => r.headers.getSetCookie();
// Lo que el navegador reenviaría: nombre=valor de las cookies que no se borran.
const reenviar = (r) =>
  crudas(r)
    .map((c) => c.split(";")[0])
    .filter((c) => !c.endsWith("="))
    .join("; ");

function sinTokens(body) {
  assert.equal(body.accessToken, undefined);
  assert.equal(body.refreshToken, undefined);
}

describe("sesión en cookies", { skip: motivoParaOmitir() }, () => {
  let e;
  before(async () => {
    e = await crearEntorno();
  });
  after(() => e?.cerrar());

  const entrar = async (origen, opciones) => {
    const u = await e.crearUsuario(opciones);
    const r = await e.pedir("POST", "/auth/login", {
      origen,
      body: { correo: u.email, contrasena: e.PASSWORD },
    });
    assert.equal(r.status, 200);
    return { u, r, cookies: reenviar(r) };
  };
  const yo = (origen, cookies) =>
    e.pedir("GET", "/auth/me", { origen, cookies });

  test("desde el navegador los tokens van en cookies y no en la respuesta", async () => {
    const { u, r, cookies } = await entrar(TIENDA);

    sinTokens(r.body);
    assert.equal(crudas(r).length, 2);
    for (const c of crudas(r)) {
      assert.match(c, /HttpOnly/i);
      assert.match(c, /SameSite=Strict/i);
      assert.doesNotMatch(c, /Domain=/i);
    }

    const me = await yo(TIENDA, cookies);
    assert.equal(me.status, 200);
    assert.equal(me.body.email, u.email);
  });

  test("la sesión de la tienda y la del panel no se mezclan", async () => {
    const panel = await entrar(PANEL);
    const tienda = await entrar(TIENDA);
    const juntas = `${panel.cookies}; ${tienda.cookies}`;

    assert.equal((await yo(PANEL, juntas)).body.email, panel.u.email);
    assert.equal((await yo(TIENDA, juntas)).body.email, tienda.u.email);
    assert.equal((await yo(TIENDA, panel.cookies)).status, 401);
  });

  test("sin un origen conocido la cookie no autentica", async () => {
    const { cookies } = await entrar(PANEL);
    assert.equal((await yo(undefined, cookies)).status, 401);
    assert.notEqual((await yo("https://malo.example", cookies)).status, 200);
  });

  test("renueva con la cookie sin entregar el token", async () => {
    const { cookies } = await entrar(TIENDA);
    const refresh = cookies.split("; ").find((c) => c.includes("refresh"));

    const r = await e.pedir("POST", "/auth/refresh-token", {
      origen: TIENDA,
      cookies: refresh,
      body: {},
    });

    assert.equal(r.status, 200);
    sinTokens(r.body);
    assert.equal((await yo(TIENDA, reenviar(r))).status, 200);
  });

  test("si no se puede renovar, borra las cookies", async () => {
    const { u, cookies } = await entrar(TIENDA);
    await e.query("UPDATE seguridad.usuarios SET activo = false WHERE id = $1", [
      u.id,
    ]);

    const r = await e.pedir("POST", "/auth/refresh-token", {
      origen: TIENDA,
      cookies,
      body: {},
    });

    assert.equal(r.status, 403);
    assert.equal(crudas(r).length, 2);
    assert.equal(reenviar(r), "");
  });

  test("cerrar sesión revoca la sesión y borra las cookies", async () => {
    const { cookies } = await entrar(TIENDA);
    const r = await e.pedir("POST", "/auth/logout", {
      origen: TIENDA,
      cookies,
      body: {},
    });

    assert.equal(r.status, 204);
    assert.equal(crudas(r).length, 2);
    assert.equal(reenviar(r), "");
    assert.equal((await yo(TIENDA, cookies)).status, 401);
  });

  test("el código 2FA y el enlace mágico también abren la sesión en cookies", async () => {
    const secret = speakeasy.generateSecret().base32;
    const con2fa = await entrar(PANEL, { tfaSecret: secret });
    assert.equal(con2fa.r.body.requires2FA, true);
    assert.equal(con2fa.cookies, "");

    const r2 = await e.pedir("POST", "/auth/2fa-verify", {
      origen: PANEL,
      body: {
        tempToken: con2fa.r.body.tempToken,
        otpCode: speakeasy.totp({ secret, encoding: "base32" }),
      },
    });
    sinTokens(r2.body);
    assert.equal((await yo(PANEL, reenviar(r2))).status, 200);

    const u = await e.crearUsuario();
    await e.pedir("POST", "/auth/magic-link", { body: { correo: u.email } });
    const token = enlaceDe(e.correos.at(-1)).split("/").at(-1);
    const r3 = await e.pedir("POST", "/auth/magic-verify", {
      origen: TIENDA,
      body: { token },
    });
    sinTokens(r3.body);
    assert.equal((await yo(TIENDA, reenviar(r3))).status, 200);
  });

  test("en producción las cookies solo viajan por HTTPS", async () => {
    const antes = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const { r } = await entrar(TIENDA);
      assert.equal(crudas(r).length, 2);
      for (const c of crudas(r)) assert.match(c, /; Secure/i);
    } finally {
      if (antes === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = antes;
    }
  });

  test("acepta el panel en su subdominio", async () => {
    const r = await e.pedir("GET", "/auth/me", { origen: PANEL });
    assert.equal(r.headers.get("access-control-allow-origin"), PANEL);
    assert.equal(r.headers.get("access-control-allow-credentials"), "true");
  });
});
