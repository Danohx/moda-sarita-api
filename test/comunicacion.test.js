// Requiere docs/sql/2026-12-28-comunicacion.sql.
import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Resend } from "resend";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";
import { normalizarCriterios } from "../src/services/segmentos.service.js";

const PERMISOS = [
  "marketing.suscripciones.view", "marketing.suscripciones.manage",
  "marketing.cupones.view", "marketing.cupones.manage",
  "marketing.segmentos.view", "marketing.segmentos.manage",
  "marketing.plantillas.view", "marketing.plantillas.manage", "marketing.plantillas.test_send",
  "marketing.campanas.view", "marketing.campanas.manage", "marketing.campanas.send",
  "contenido.paginas.view", "contenido.paginas.manage", "contenido.paginas.publish",
  "contenido.contacto.view", "contenido.contacto.manage",
  "configuracion.bitacora.view",
];
const SECRETO = `whsec_${Buffer.from("secreto-de-prueba").toString("base64")}`;

describe("comunicación y sistema", { skip: motivoParaOmitir() }, () => {
  let e, token, plantilla, lotes, respuestaLote, correoCaido;
  const uno = async (sql, v) => (await e.query(sql, v)).rows[0];
  const pedir = (metodo, ruta, body) => e.pedir(metodo, ruta, { token, body });
  const ok = (r, status = 200) => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body.data;
  };
  const suscriptora = async (datos = {}) =>
    uno(
      `INSERT INTO marketing.suscripciones (email, estado, acepta_marketing, fecha_registro)
       VALUES ($1, $2, $3, now() - make_interval(days => $4)) RETURNING *`,
      [datos.email ?? e.correoNuevo(), datos.estado ?? "ACTIVO", datos.acepta ?? true, datos.dias ?? 0],
    );
  const compradora = async ({ dias = 0, total = 500, estado = "PAGADO" }) => {
    const s = await suscriptora();
    const c = await uno(
      `INSERT INTO clientes.clientes (nombres, apellido_paterno, telefono, email) VALUES ('Ana', 'Ruiz', $2, $1) RETURNING id`,
      [s.email.toUpperCase(), String(crypto.randomInt(1e9, 9e9))],
    );
    await e.query(
      `INSERT INTO ventas.pedidos (cliente_id, tipo, estado, subtotal, total, fecha_creacion)
       VALUES ($1, 'PUNTO_VENTA', $2, $3, $3, now() - make_interval(days => $4))`,
      [c.id, estado, total, dias],
    );
    return s;
  };
  const campana = async (segmento_id = null) =>
    ok(await pedir("POST", "/marketing/admin/campanas", { nombre: "Rebajas", plantilla_id: plantilla.id, segmento_id }), 201);
  const verCampana = async (id) =>
    ok(await pedir("GET", "/marketing/admin/campanas?limit=100")).find((c) => c.id === id);
  const esperar = async (id, condicion) => {
    for (let i = 0; i < 80; i++) {
      const c = await verCampana(id);
      if (condicion(c)) return c;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(`La campaña no llegó al estado esperado: ${JSON.stringify(await verCampana(id))}`);
  };
  const cron = () => fetch(`${e.base}/cron/marketing/campanas`, { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } });
  const evento = (tipo, email_id, extra = {}, { secreto = SECRETO, fecha = Math.floor(Date.now() / 1000) } = {}) => {
    const cuerpo = JSON.stringify({ type: tipo, data: { email_id, ...extra } });
    const firma = crypto
      .createHmac("sha256", Buffer.from(secreto.slice(6), "base64"))
      .update(`msg_1.${fecha}.${cuerpo}`)
      .digest("base64");
    return fetch(`${e.base}/marketing/eventos-correo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "svix-id": "msg_1", "svix-timestamp": String(fecha), "svix-signature": `v1,${firma}` },
      body: cuerpo,
    });
  };

  before(async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRETO;
    e = await crearEntorno();
    mock.method(Resend.prototype, "post", async (ruta, mensaje, opciones) => {
      if (ruta !== "/emails/batch") {
        if (correoCaido) return { data: null, error: { message: "caído", statusCode: 500 } };
        e.avisos.push(mensaje);
        return { data: { id: "prueba" }, error: null };
      }
      lotes.push({ mensajes: mensaje, clave: opciones.idempotencyKey });
      const especial = respuestaLote?.(mensaje);
      return especial ?? { data: { data: mensaje.map(() => ({ id: crypto.randomUUID() })) }, error: null };
    });
    const rol = await e.crearRol(PERMISOS);
    token = (await e.entrar((await e.crearUsuario({ rolId: rol.id })).email)).accessToken;
    plantilla = ok(
      await pedir("POST", "/marketing/admin/plantillas", {
        clave: "PRUEBA_AUTO", nombre: "Prueba", asunto: "Rebajas de enero", cuerpo_html: "<p>Hola</p>",
      }),
      201,
    );
  });
  beforeEach(async () => {
    lotes = [];
    respuestaLote = null;
    correoCaido = false;
    e.avisos.length = 0;
    await e.query("UPDATE marketing.campana_envios SET estado = 'ERROR' WHERE estado = 'ENVIANDO'");
    await e.query("UPDATE marketing.campanas SET estado = 'CANCELADA' WHERE estado IN ('ENVIANDO', 'PROGRAMADA')");
    await e.query("UPDATE marketing.suscripciones SET estado = 'BAJA', acepta_marketing = false");
  });
  after(async () => {
    delete process.env.RESEND_WEBHOOK_SECRET;
    await e?.cerrar();
  });

  describe("suscriptores", () => {
    test("se registra, edita y da de baja desde el panel", async () => {
      const email = e.correoNuevo();
      const s = ok(await pedir("POST", "/marketing/admin/suscripciones", { email }), 201);
      const editada = ok(await pedir("PATCH", `/marketing/admin/suscripciones/${s.id}`, { nombre: "Ana" }));
      assert.equal(editada.nombre, "Ana");
      const baja = ok(await pedir("PATCH", `/marketing/admin/suscripciones/${s.id}/status`, { estado: "BAJA" }));
      assert.equal(baja.acepta_marketing, false);
    });

    test("registrar de nuevo un correo no reactiva a quien se dio de baja", async () => {
      const s = await suscriptora({ estado: "BAJA", acepta: false });
      assert.equal((await pedir("POST", "/marketing/admin/suscripciones", { email: s.email })).status, 409);
      assert.equal((await uno("SELECT estado FROM marketing.suscripciones WHERE id = $1", [s.id])).estado, "BAJA");
    });
  });

  describe("boletín público", () => {
    const suscribirse = (email, acepta = true) => e.pedir("POST", "/suscripcion", { body: { email, acepta } });
    const tokenDe = () => e.avisos.at(-1).html.match(/confirmar-suscripcion\/([^"]+)"/)[1];

    test("solo queda suscrita al confirmar desde su correo", async () => {
      const email = e.correoNuevo();
      assert.equal((await suscribirse(email)).status, 202);
      assert.equal(await uno("SELECT 1 FROM marketing.suscripciones WHERE email = $1", [email]), undefined);
      ok(await e.pedir("POST", "/suscripcion/confirmar", { body: { token: tokenDe() } }));
      const s = await uno("SELECT * FROM marketing.suscripciones WHERE email = $1", [email]);
      assert.equal(s.estado, "ACTIVO");
      assert.ok(s.metadata.consentimiento);
    });

    test("una misma dirección recibe a lo más tres confirmaciones al día", async () => {
      const email = e.correoNuevo();
      for (let i = 0; i < 4; i++) assert.equal((await suscribirse(email)).status, 202);
      assert.equal(e.avisos.length, 3);
    });

    test("no se reactiva a quien se quejó o rebota", async () => {
      const s = await suscriptora({ estado: "BLOQUEADO", acepta: false });
      for (const estado of ["ACTIVO", "BAJA"])
        assert.equal((await pedir("PATCH", `/marketing/admin/suscripciones/${s.id}/status`, { estado })).status, 400);
    });

    test("exige aceptar y no revela si ya estaba suscrita", async () => {
      assert.equal((await suscribirse(e.correoNuevo(), false)).status, 400);
      const s = await suscriptora();
      const conocida = await suscribirse(s.email);
      assert.equal(e.avisos.length, 0);
      assert.deepEqual(conocida.body, (await suscribirse(e.correoNuevo())).body);
    });

    test("un enlace viejo no reactiva después de la baja, y uno de sesión no sirve", async () => {
      const email = e.correoNuevo();
      await suscribirse(email);
      const enlace = tokenDe();
      ok(await e.pedir("POST", "/suscripcion/confirmar", { body: { token: enlace } }));
      const { token_baja } = await uno("SELECT token_baja FROM marketing.suscripciones WHERE email = $1", [email]);
      ok(await e.pedir("POST", `/suscripcion/baja/${token_baja}`));
      assert.equal((await e.pedir("POST", "/suscripcion/confirmar", { body: { token: enlace } })).status, 400);
      assert.equal((await e.pedir("POST", "/suscripcion/confirmar", { body: { token } })).status, 400);
    });

    test("la baja se puede repetir y rechaza enlaces inventados", async () => {
      const s = await suscriptora();
      for (let i = 0; i < 2; i++) ok(await e.pedir("POST", `/suscripcion/baja/${s.token_baja}`));
      assert.equal((await e.pedir("POST", `/suscripcion/baja/${crypto.randomUUID()}`)).status, 404);
      assert.equal((await e.pedir("POST", "/suscripcion/baja/abc")).status, 400);
    });
  });

  describe("cupones", () => {
    const datos = { codigo: "AUTO10", tipo_descuento: "PORCENTAJE", valor: 10, fecha_inicio: "2020-01-01", fecha_fin: "2099-01-01", uso_maximo: 1 };

    test("cuenta los usos reales y marca el agotado", async () => {
      const c = ok(await pedir("POST", "/marketing/admin/cupones", datos), 201);
      assert.equal(c.fecha_inicio, "2020-01-01");
      for (const estado of ["CANCELADO", "PAGADO"])
        await e.query(
          "INSERT INTO ventas.pedidos (tipo, estado, subtotal, total, cupon_id) VALUES ('PUNTO_VENTA', $1, 10, 10, $2)",
          [estado, c.id],
        );
      const visto = ok(await pedir("GET", `/marketing/admin/cupones/${c.id}`));
      assert.equal(visto.usos_actuales, 1);
      assert.equal(visto.estado_calculado, "AGOTADO");
      assert.equal((await pedir("PATCH", `/marketing/admin/cupones/${c.id}`, { valor: 150 })).status, 400);
      assert.equal(ok(await pedir("PATCH", `/marketing/admin/cupones/${c.id}`, { valor: 20 })).valor, "20.00");
    });

    test("rechaza los que la tienda y la caja no saben aplicar", async () => {
      for (const malo of [{ aplica_a: "PRODUCTO" }, { valor: 101 }, { tipo_descuento: "REGALO" }, { fecha_fin: "2019-01-01" }])
        assert.equal((await pedir("POST", "/marketing/admin/cupones", { ...datos, codigo: "MALO", ...malo })).status, 400);
    });
  });

  describe("segmentos", () => {
    const contar = async (criterios) =>
      ok(await pedir("POST", "/marketing/admin/audiencia", { criterios: criterios && { tipo: "reglas", ...criterios } })).total;

    test("cada regla incluye solo a quien corresponde", async () => {
      await suscriptora({ dias: 90 });
      await suscriptora({ estado: "BLOQUEADO", acepta: false });
      await suscriptora({ acepta: false });
      await compradora({ dias: 5, total: 300 });
      await compradora({ dias: 100, total: 2000 });
      await compradora({ dias: 1, total: 9000, estado: "CANCELADO" });

      assert.equal(await contar(null), 4);
      assert.equal(await contar({ compras: "CON" }), 2);
      assert.equal(await contar({ compras: "SIN" }), 2);
      assert.equal(await contar({ compro_en_dias: 30 }), 1);
      assert.equal(await contar({ sin_comprar_dias: 60 }), 1);
      assert.equal(await contar({ gasto_minimo: 1000 }), 1);
      assert.equal(await contar({ alta_en_dias: 30 }), 3);
    });

    test("rechaza reglas inválidas y segmentos antiguos sin reglas", () => {
      for (const malo of [
        null, { tipo: "manual" }, { tipo: "reglas", compras: "OTRA" }, { tipo: "reglas", gasto_minimo: -1 },
        { tipo: "reglas", compro_en_dias: 1.5 }, { tipo: "reglas", compras: "SIN", gasto_minimo: 5 },
        { tipo: "reglas", compro_en_dias: 10, sin_comprar_dias: 20 },
      ])
        assert.throws(() => normalizarCriterios(malo), { code: "VALIDATION" });
    });
  });

  describe("campañas", () => {
    test("envía a la audiencia con enlace de baja propio", async () => {
      const [a, b] = [await suscriptora(), await suscriptora()];
      await suscriptora({ estado: "BAJA", acepta: false });
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      const fin = await esperar(c.id, (x) => x.estado === "ENVIADA");
      assert.deepEqual([fin.total, fin.enviados, fin.errores], [2, 2, 0]);
      const mensajes = lotes.flatMap((l) => l.mensajes);
      for (const s of [a, b]) {
        const m = mensajes.find((x) => x.to[0] === s.email);
        assert.ok(m.html.includes(`/baja-correos/${s.token_baja}`));
        assert.ok(m.headers["List-Unsubscribe"].includes(s.token_baja));
      }
      assert.equal((await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`)).status, 409);
    });

    test("reparte en lotes de 100 y cada persona recibe uno solo", async () => {
      await e.query(
        "INSERT INTO marketing.suscripciones (email) SELECT 'masivo' || g || '@ejemplo.test' FROM generate_series(1, 150) g",
      );
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      await esperar(c.id, (x) => x.estado === "ENVIADA");
      assert.deepEqual(lotes.map((l) => l.mensajes.length), [100, 50]);
      assert.equal(new Set(lotes.flatMap((l) => l.mensajes.map((m) => m.to[0]))).size, 150);
    });

    test("sin audiencia o con un segmento sin reglas no se envía", async () => {
      const vacia = await campana();
      assert.equal((await pedir("POST", `/marketing/admin/campanas/${vacia.id}/enviar`)).status, 400);
      await suscriptora();
      const viejo = await uno(
        `INSERT INTO marketing.segmentos (nombre, criterios) VALUES ('Viejo', '{"tipo":"manual"}') RETURNING id`,
      );
      const c = await campana(viejo.id);
      assert.equal((await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`)).status, 400);
      assert.equal(lotes.length, 0);
    });

    test("ante una falla dudosa repite el lote con la misma clave", async () => {
      await suscriptora();
      respuestaLote = () => ({ data: null, error: { message: "sin red", statusCode: null } });
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      await esperar(c.id, (x) => x.ultimo_error);
      respuestaLote = null;
      assert.equal((await cron()).status, 200);
      assert.equal((await verCampana(c.id)).estado, "ENVIADA");
      assert.equal(lotes.length, 2);
      assert.equal(lotes[0].clave, lotes[1].clave);
    });

    test("si se alcanza el límite del proveedor, espera y respeta las bajas", async () => {
      const [a, b] = [await suscriptora(), await suscriptora()];
      respuestaLote = () => ({ data: null, error: { message: "quota", statusCode: 429 } });
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      await esperar(c.id, (x) => x.ultimo_error);
      ok(await e.pedir("POST", `/suscripcion/baja/${a.token_baja}`));
      respuestaLote = null;
      lotes = [];
      await cron();
      const fin = await verCampana(c.id);
      assert.deepEqual([fin.estado, fin.enviados, fin.omitidos], ["ENVIADA", 1, 1]);
      assert.deepEqual(lotes[0].mensajes.map((m) => m.to[0]), [b.email]);
    });

    test("un rechazo al repetir no genera otra clave: el primer intento pudo salir", async () => {
      await suscriptora();
      const falla = (statusCode) => () => ({ data: null, error: { message: "falla", statusCode } });
      respuestaLote = falla(500);
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      await esperar(c.id, (x) => x.ultimo_error);
      respuestaLote = falla(429);
      await cron();
      respuestaLote = null;
      await cron();
      assert.equal((await verCampana(c.id)).enviados, 1);
      assert.equal(lotes.length, 3);
      assert.equal(new Set(lotes.map((l) => l.clave)).size, 1);
    });

    test("una baja antes de repetir un lote dudoso lo cierra sin escribir de nuevo", async () => {
      const a = await suscriptora();
      await suscriptora();
      respuestaLote = () => ({ data: null, error: { message: "sin red", statusCode: null } });
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      await esperar(c.id, (x) => x.ultimo_error);
      ok(await e.pedir("POST", `/suscripcion/baja/${a.token_baja}`));
      respuestaLote = null;
      await cron();
      const fin = await verCampana(c.id);
      assert.deepEqual([fin.estado, fin.errores, lotes.length], ["ENVIADA", 2, 1]);
    });

    test("un error de configuración detiene el envío sin perder a nadie", async () => {
      await suscriptora();
      respuestaLote = () => ({ data: null, error: { message: "remitente inválido", statusCode: 422 } });
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      const detenida = await esperar(c.id, (x) => x.ultimo_error);
      assert.deepEqual([detenida.estado, detenida.pendientes], ["ENVIANDO", 1]);
      assert.match(detenida.ultimo_error, /remitente inválido/);
      respuestaLote = null;
      await cron();
      assert.equal((await verCampana(c.id)).enviados, 1);
    });

    for (const [statusCode, campo] of [[429, "omitidos"], [500, "errores"]])
      test(`cancelar con un lote en curso no deja pendientes (${statusCode})`, async () => {
        await suscriptora();
        let responder;
        const enCurso = new Promise((r) => (responder = r));
        respuestaLote = () => enCurso;
        const c = await campana();
        ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
        while (!lotes.length) await new Promise((r) => setTimeout(r, 10));
        ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/cancelar`));
        responder({ data: null, error: { message: "falla", statusCode } });
        const fin = await esperar(c.id, (x) => !x.pendientes);
        assert.deepEqual([fin.estado, fin[campo], fin.ultimo_error], ["CANCELADA", 1, null]);
      });

    test("una dirección rechazada no afecta a las demás", async () => {
      await suscriptora({ email: "mala@ejemplo.test" });
      const buena = await suscriptora();
      respuestaLote = () => ({ data: { data: [{ id: "id-buena" }], errors: [{ index: 0, message: "inválida" }] }, error: null });
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      const fin = await esperar(c.id, (x) => x.estado === "ENVIADA");
      assert.deepEqual([fin.enviados, fin.errores], [1, 1]);
      const envio = await uno("SELECT email FROM marketing.campana_envios WHERE proveedor_message_id = 'id-buena'");
      assert.equal(envio.email, buena.email);
    });

    test("se programa, sale el día indicado y se puede cancelar", async () => {
      await suscriptora();
      const c = await campana();
      const programar = (fecha) => pedir("POST", `/marketing/admin/campanas/${c.id}/programar`, { fecha });
      assert.equal((await programar("2020-01-01")).status, 400);
      assert.equal(ok(await programar("2099-05-01")).programada_para, "2099-05-01");
      await cron();
      assert.equal(lotes.length, 0);
      assert.equal(ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/cancelar`)).estado, "BORRADOR");
      ok(await programar("2099-05-01"));
      await e.query("UPDATE marketing.campanas SET programada_para = current_date - 1 WHERE id = $1", [c.id]);
      await cron();
      assert.equal((await verCampana(c.id)).estado, "ENVIADA");
    });

    test("una programada que ya no puede salir vuelve a borrador con el motivo", async () => {
      const s = await suscriptora();
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/programar`, { fecha: "2099-05-01" }));
      await e.query("UPDATE marketing.campanas SET programada_para = current_date - 1 WHERE id = $1", [c.id]);
      ok(await e.pedir("POST", `/suscripcion/baja/${s.token_baja}`));
      await cron();
      const fin = await verCampana(c.id);
      assert.equal(fin.estado, "BORRADOR");
      assert.match(fin.ultimo_error, /Ninguna persona/);
    });

    test("mide entregas y aperturas, y bloquea quejas y rebotes", async () => {
      const [a, b] = [await suscriptora(), await suscriptora()];
      const c = await campana();
      ok(await pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`), 202);
      await esperar(c.id, (x) => x.estado === "ENVIADA");
      const id = async (s) =>
        (await uno("SELECT proveedor_message_id AS id FROM marketing.campana_envios WHERE campana_id = $1 AND suscripcion_id = $2", [c.id, s.id])).id;

      assert.equal((await evento("email.delivered", await id(a))).status, 200);
      for (let i = 0; i < 2; i++) assert.equal((await evento("email.opened", await id(a))).status, 200);
      assert.equal((await evento("email.complained", await id(a))).status, 200);
      assert.equal((await evento("email.bounced", await id(b), { bounce: { type: "Permanent" } })).status, 200);
      const fin = await verCampana(c.id);
      assert.deepEqual([fin.entregados, fin.abiertos, fin.quejas, fin.rebotados], [1, 1, 1, 1]);
      const { rows } = await e.query("SELECT estado FROM marketing.suscripciones WHERE id = ANY($1)", [[a.id, b.id]]);
      assert.deepEqual(rows.map((r) => r.estado), ["BLOQUEADO", "BLOQUEADO"]);
    });

    test("rechaza eventos con firma falsa o vencida", async () => {
      const falsa = `whsec_${Buffer.from("otro").toString("base64")}`;
      assert.equal((await evento("email.opened", "x", {}, { secreto: falsa })).status, 401);
      assert.equal((await evento("email.opened", "x", {}, { fecha: 1000 })).status, 401);
      assert.equal((await evento("email.opened", "desconocido")).status, 200);
    });

    test("ver campañas no permite enviarlas", async () => {
      const rol = await e.crearRol(["marketing.campanas.view", "marketing.campanas.manage"]);
      const otro = (await e.entrar((await e.crearUsuario({ rolId: rol.id })).email)).accessToken;
      const c = await campana();
      assert.equal((await e.pedir("GET", "/marketing/admin/campanas", { token: otro })).status, 200);
      assert.equal((await e.pedir("POST", `/marketing/admin/campanas/${c.id}/enviar`, { token: otro })).status, 403);
      assert.equal((await fetch(`${e.base}/cron/marketing/campanas`)).status, 401);
    });
  });

  test("la prueba de plantilla avisa si el correo no salió", async () => {
    const probar = () => pedir("POST", `/marketing/admin/plantillas/${plantilla.id}/test-send`, { email_destino: "a@ejemplo.test" });
    assert.equal(ok(await probar()).estado, "ENVIADO");
    correoCaido = true;
    const r = await probar();
    assert.equal(r.status, 502);
    assert.equal(r.body.data.estado, "ERROR");
  });

  describe("contacto", () => {
    const mensaje = { nombre: "Ana <b>", email: "ana@ejemplo.test", asunto: "Talla", mensaje: "¿Tienen <i>talla</i> mediana?" };
    const enviar = (extra = {}) => e.pedir("POST", "/contacto/public/mensajes", { body: { ...mensaje, ...extra } });

    test("recibe el mensaje sin CAPTCHA configurado y limpia el HTML del aviso", async () => {
      const { id } = ok(await enviar({ captchaToken: null }), 201);
      const guardado = ok(await pedir("GET", `/contacto/admin/mensajes/${id}`));
      assert.deepEqual([guardado.estado, guardado.captcha_ok, guardado.notificado_admin], ["NUEVO", false, true]);
      assert.ok(e.avisos[0].html.includes("Ana &lt;b&gt;"));
      assert.ok(!e.avisos[0].html.includes("<i>"));
    });

    test("con CAPTCHA configurado, sin comprobar no se guarda nada", async () => {
      process.env.CONTACTO_CAPTCHA_SECRET = "x";
      try {
        const antes = (await uno("SELECT count(*)::int AS n FROM contenido.mensajes_contacto")).n;
        assert.equal((await enviar()).status, 400);
        assert.equal((await uno("SELECT count(*)::int AS n FROM contenido.mensajes_contacto")).n, antes);
      } finally {
        delete process.env.CONTACTO_CAPTCHA_SECRET;
      }
    });

    test("el campo trampa archiva sin avisar", async () => {
      assert.equal((await enviar({ website: "spam" })).status, 201);
      assert.equal(e.avisos.length, 0);
    });

    test("no queda respondido si el correo falla", async () => {
      const { id } = ok(await enviar(), 201);
      const responder = () => pedir("POST", `/contacto/admin/mensajes/${id}/responder`, { respuesta_admin: "Sí tenemos" });
      correoCaido = true;
      assert.equal((await responder()).status, 502);
      assert.equal(ok(await pedir("GET", `/contacto/admin/mensajes/${id}`)).estado, "NUEVO");
      correoCaido = false;
      assert.equal(ok(await responder()).estado, "RESPONDIDO");
    });
  });

  test("editar una página publicada guarda la versión", async () => {
    const clave = `PRUEBA_${Date.now()}`;
    const p = ok(await pedir("POST", "/contenido/admin/paginas", { clave, titulo: "Prueba", contenido_html: "<p>Uno</p>" }), 201);
    ok(await pedir("PATCH", `/contenido/admin/paginas/${p.id}`, { contenido_html: "<p>Borrador</p>" }));
    ok(await pedir("PATCH", `/contenido/admin/paginas/${p.id}/publicacion`, { publicado: true }));
    const editada = ok(await pedir("PATCH", `/contenido/admin/paginas/${p.id}`, { contenido_html: "<p>Dos</p>" }));
    assert.equal(editada.version_actual, 2);
    const versiones = ok(await pedir("GET", `/contenido/admin/paginas/${p.id}/versiones`));
    assert.deepEqual(versiones.map((v) => v.contenido_html), ["<p>Dos</p>", "<p>Borrador</p>"]);
  });

  test("restaurar conserva el borrador, y lo publicado exige permiso de publicar", async () => {
    const p = ok(await pedir("POST", "/contenido/admin/paginas", { clave: `RESTAURA_${Date.now()}`, titulo: "Prueba", contenido_html: "<p>Uno</p>" }), 201);
    const ruta = `/contenido/admin/paginas/${p.id}`;
    ok(await pedir("PATCH", `${ruta}/publicacion`, { publicado: true }));
    ok(await pedir("PATCH", `${ruta}/publicacion`, { publicado: false }));
    ok(await pedir("PATCH", ruta, { contenido_html: "<p>Borrador nuevo</p>" }));
    const versiones = ok(await pedir("GET", `${ruta}/versiones`));
    const vieja = versiones.find((v) => v.contenido_html === "<p>Uno</p>");
    const restaurar = `${ruta}/versiones/${vieja.id}/restaurar`;
    assert.equal(ok(await pedir("POST", restaurar)).contenido_html, "<p>Uno</p>");
    assert.ok(ok(await pedir("GET", `${ruta}/versiones`)).some((v) => v.contenido_html === "<p>Borrador nuevo</p>"));

    ok(await pedir("PATCH", `${ruta}/publicacion`, { publicado: true }));
    assert.equal((await pedir("PATCH", ruta, { contenido_html: "<p> </p>" })).status, 400);
    const rol = await e.crearRol(["contenido.paginas.view", "contenido.paginas.manage"]);
    const editora = (await e.entrar((await e.crearUsuario({ rolId: rol.id })).email)).accessToken;
    const como = (metodo, r, body) => e.pedir(metodo, r, { token: editora, body });
    assert.equal((await como("PATCH", ruta, { contenido_html: "<p>X</p>" })).status, 403);
    assert.equal((await como("PATCH", `${ruta}/status`, { activo: false })).status, 403);
    assert.equal((await como("POST", restaurar)).status, 403);
  });

  describe("bitácora", () => {
    const ver = (filtros = "") => pedir("GET", `/audit-logs?${filtros}`);

    test("filtra, pagina y muestra los cambios de configuración", async () => {
      await e.query(
        `INSERT INTO monitoreo.audit_logs (modulo, accion, descripcion, created_at) VALUES
          ('prueba.a', 'x', 'Se hizo 100% algo', '2001-05-02T05:59:00Z'), ('prueba.a', 'x', 'Se hizo otra cosa', '2001-05-02T06:00:00Z'),
          ('prueba.a', 'x', 'Registro técnico', '2001-05-02T07:00:00Z'), ('configuracion.parametros', 'update', 'Registro actualizado', '2001-05-02T08:00:00Z')`,
      );
      const dia = "desde=2001-05-02&hasta=2001-05-02";
      assert.equal((await ver(dia)).body.pagination.total, 2, "día de México, sin técnicos");
      assert.equal((await ver(`${dia}&tecnicos=true`)).body.pagination.total, 3);
      assert.equal((await ver("modulo=prueba.a&limit=1")).body.pagination.hasMore, true);
      assert.equal((await ver("modulo=prueba.a&q=100%25")).body.data.length, 1);
      assert.equal((await ver("limit=5000")).status, 400);
      assert.ok(ok(await ver("limit=1")));
      assert.ok(ok(await pedir("GET", "/audit-logs/modulos")).includes("prueba.a"));
    });

    test("depende del permiso y no del rol", async () => {
      const rol = await e.crearRol(["configuracion.ajustes.view"]);
      const otro = (await e.entrar((await e.crearUsuario({ rolId: rol.id })).email)).accessToken;
      assert.equal((await e.pedir("GET", "/audit-logs", { token: otro })).status, 403);
    });

    test("las acciones del módulo quedan anotadas con su responsable", async () => {
      const c = await campana();
      const log = await uno("SELECT * FROM monitoreo.audit_logs WHERE modulo = 'marketing.campanas' AND metadata->>'id' = $1", [c.id]);
      assert.match(log.descripcion, /^Se creó la campaña/);
      assert.ok(log.usuario_id);
    });
  });
});
