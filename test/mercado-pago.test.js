import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";
import { clearConfiguracionCache } from "../src/services/configuracion.service.js";
import { firmaValida } from "../src/services/mercadoPago.service.js";

const SECRETO = "secreto-de-prueba";
process.env.MERCADO_PAGO_ACCESS_TOKEN = "token-de-prueba";
process.env.MERCADO_PAGO_WEBHOOK_SECRET = SECRETO;

function firmar(dataId, solicitud = "solicitud-1", ts = "1742505638683") {
  const v1 = crypto
    .createHmac("sha256", SECRETO)
    .update(`id:${dataId.toLowerCase()};request-id:${solicitud};ts:${ts};`)
    .digest("hex");
  return { firma: `ts=${ts},v1=${v1}`, solicitud };
}

test("la firma solo vale para su orden y con el secreto correcto", () => {
  const f = firmar("ORD01ABC");
  assert.equal(firmaValida({ ...f, dataId: "ORD01ABC" }), true);
  assert.equal(firmaValida({ ...f, dataId: "ORD01XYZ" }), false);
  assert.equal(firmaValida({ ...f, solicitud: "otra", dataId: "ORD01ABC" }), false);
  for (const firma of [undefined, "", "ts=1", "v1=abc", "ts=1,v1=ñ"])
    assert.equal(firmaValida({ firma, solicitud: "x", dataId: "ORD01ABC" }), false);
});

describe("cobro con Mercado Pago", { skip: motivoParaOmitir() }, () => {
  let e, admin, clienta, otra, variante, falso, base;
  const ordenes = new Map();
  let porLlave, caido;
  const uno = async (sql, v) => (await e.query(sql, v)).rows[0];

  const comprar = async () => {
    const r = await e.pedir("POST", "/checkout/pedidos", {
      token: clienta,
      idempotencia: crypto.randomUUID(),
      body: {
        items: [{ variante_id: variante, cantidad: 2 }],
        tipo_entrega: "RECOGER",
        metodo_pago: "MERCADO_PAGO",
      },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.data.pedido_id;
  };
  const pagar = (id, token = clienta) => e.pedir("POST", `/checkout/pedidos/${id}/mercado-pago`, { token });
  const verificar = (id) => e.pedir("POST", `/checkout/pedidos/${id}/mercado-pago/verificar`, { token: clienta });
  const ordenDe = (id) => [...ordenes.values()].filter((o) => o.external_reference === id).at(-1);
  const acreditar = (orden, cambios = {}) =>
    Object.assign(orden, { status: "processed", status_detail: "accredited", total_paid_amount: orden.total_amount, ...cambios });
  const notificar = async (ordenId, { firma, solicitud } = firmar(ordenId)) =>
    (
      await fetch(`${base}/mercado-pago/notificaciones?data.id=${ordenId}&type=order`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-signature": firma, "x-request-id": solicitud },
        body: JSON.stringify({ type: "order", data: { id: ordenId } }),
      })
    ).status;
  const estado = (id) =>
    uno(
      `SELECT p.estado::text AS pedido, pg.estado::text AS pago, pg.referencia_externa AS ref
       FROM ventas.pedidos p JOIN ventas.pagos pg ON pg.pedido_id = p.id WHERE p.id = $1`,
      [id],
    );
  const stock = () =>
    uno("SELECT stock_fisico AS f, stock_apartado AS a FROM inventario.variantes_producto WHERE id = $1", [variante]);

  before(async () => {
    falso = http.createServer(async (req, res) => {
      const responder = (status, datos) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(datos));
      };
      if (caido) return responder(500, { errors: [] });
      assert.equal(req.headers.authorization, "Bearer token-de-prueba");
      let texto = "";
      for await (const parte of req) texto += parte;
      const [, , , id, accion] = req.url.split("/");
      if (req.method === "GET") return ordenes.has(id) ? responder(200, ordenes.get(id)) : responder(404, {});
      if (accion === "cancel") {
        const orden = ordenes.get(id);
        if (!["created", "action_required"].includes(orden.status)) return responder(409, {});
        return responder(200, Object.assign(orden, { status: "canceled" }));
      }
      const llave = req.headers["x-idempotency-key"];
      if (!porLlave.has(llave)) {
        const nueva = {
          ...JSON.parse(texto),
          id: `ORDTST${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`,
          status: "created",
          currency: "MXN",
          total_paid_amount: "0.00",
        };
        nueva.checkout_url = `https://mp.test/pagar?order_id=${nueva.id}`;
        ordenes.set(nueva.id, nueva);
        porLlave.set(llave, nueva);
      }
      return responder(201, porLlave.get(llave));
    });
    await new Promise((ok) => falso.listen(0, "127.0.0.1", ok));
    process.env.MERCADO_PAGO_API_URL = `http://127.0.0.1:${falso.address().port}`;

    e = await crearEntorno();
    base = e.base;
    await e.query("UPDATE configuracion.parametros_sistema SET valor = 'true'::jsonb WHERE clave IN ('checkout.habilitado','checkout.permitir_recoleccion_tienda')");
    await e.query("UPDATE configuracion.metodos_pago SET activo_web = true WHERE codigo = 'MERCADO_PAGO'");
    clearConfiguracionCache();
    admin = (await e.entrar((await e.crearUsuario({ rol: "ADMIN" })).email)).accessToken;
    const nueva = async (telefono) => {
      const u = await e.crearUsuario({ rol: "CLIENTE_WEB" });
      await e.query(
        `INSERT INTO clientes.clientes (usuario_id, nombres, apellido_paterno, telefono, email)
         VALUES ($1, 'Clienta', 'Web', $2, $3)`,
        [u.id, telefono, u.email],
      );
      return (await e.entrar(u.email)).accessToken;
    };
    clienta = await nueva("7710000002");
    otra = await nueva("7710000003");
    const producto = await uno("INSERT INTO inventario.productos (nombre) VALUES ('Blusa') RETURNING id");
    variante = (
      await uno(
        `INSERT INTO inventario.variantes_producto (producto_id, sku, precio_venta, precio_costo, stock_fisico)
         VALUES ($1, $2, 149.50, 40, 200) RETURNING id`,
        [producto.id, `MP-${crypto.randomUUID().slice(0, 8)}`],
      )
    ).id;
  });
  beforeEach(() => {
    porLlave = new Map();
    caido = false;
    e.correos.length = 0;
  });
  after(async () => {
    await e?.cerrar();
    await new Promise((ok) => falso.close(ok));
  });

  test("la tienda lo ofrece sin pedir referencia, y solo con las claves puestas", async () => {
    const { listMetodosPagoWeb } = await import("../src/models/configuracion.model.js");
    const buscar = async () => (await listMetodosPagoWeb(e)).find((m) => m.codigo === "MERCADO_PAGO");
    assert.equal((await buscar()).requiere_referencia, false);
    const token = process.env.MERCADO_PAGO_ACCESS_TOKEN;
    delete process.env.MERCADO_PAGO_ACCESS_TOKEN;
    try {
      assert.equal(await buscar(), undefined);
    } finally {
      process.env.MERCADO_PAGO_ACCESS_TOKEN = token;
    }
  });

  test("abre el pago por el total exacto y no duplica la orden", async () => {
    const id = await comprar();
    const [a, b] = await Promise.all([pagar(id), pagar(id)]);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.data.checkout_url, b.body.data.checkout_url);
    assert.equal((await pagar(id)).body.data.checkout_url, a.body.data.checkout_url);
    const orden = ordenDe(id);
    assert.equal(orden.total_amount, "299.00");
    assert.equal(orden.items[0].unit_price, "299.00");
    assert.equal(orden.config.default_payment_due_date, "P2D");
    assert.equal([...ordenes.values()].filter((o) => o.external_reference === id).length, 1);
    assert.equal((await pagar(id, otra)).status, 404);
  });

  test("la notificación firmada confirma una sola vez y descuenta el stock", async () => {
    const antes = await stock();
    const id = await comprar();
    await pagar(id);
    const orden = ordenDe(id);

    assert.equal(await notificar(orden.id), 200);
    assert.equal((await estado(id)).pedido, "PENDIENTE", "sin pagar no se confirma");

    acreditar(orden);
    assert.equal(await notificar(orden.id, { firma: "ts=1,v1=falsa", solicitud: "x" }), 401);
    assert.equal((await estado(id)).pedido, "PENDIENTE");

    assert.equal(await notificar(orden.id), 200);
    assert.equal(await notificar(orden.id), 200);
    assert.deepEqual(await estado(id), { pedido: "PAGADO", pago: "CONFIRMADO", ref: orden.id });
    const despues = await stock();
    assert.equal(antes.f - despues.f, 2);
    assert.equal(despues.a, antes.a);
    assert.equal(e.correos.length, 0);
  });

  test("al volver se confirma aunque la notificación no haya llegado", async () => {
    const id = await comprar();
    await pagar(id);
    assert.equal((await verificar(id)).body.data.pagado, false);
    acreditar(ordenDe(id));
    assert.equal((await verificar(id)).body.data.pagado, true);
    assert.equal((await estado(id)).pedido, "PAGADO");
    assert.equal((await pagar(id)).body.data.pagado, true);
  });

  test("tras un rechazo se puede volver a pagar", async () => {
    const id = await comprar();
    await pagar(id);
    const primera = ordenDe(id);
    primera.status = "failed";
    assert.equal((await pagar(id)).status, 200);
    assert.notEqual(ordenDe(id).id, primera.id);
  });

  test("un pago menor al total no confirma y avisa por correo", async () => {
    const id = await comprar();
    await pagar(id);
    acreditar(ordenDe(id), { total_paid_amount: "10.00" });
    assert.equal(await notificar(ordenDe(id).id), 200);
    assert.equal((await estado(id)).pedido, "PENDIENTE");
    assert.equal(e.correos.length, 1);
  });

  test("cancelar cierra la orden; si ya se pagó, no se cancela", async () => {
    const cancelar = (id) => e.pedir("POST", `/tienda/pedidos/${id}/cancelar`, { token: clienta, body: { motivo: "Ya no" } });
    const libre = await comprar();
    await pagar(libre);
    assert.equal((await cancelar(libre)).status, 200);
    assert.equal(ordenDe(libre).status, "canceled");

    const pagado = await comprar();
    await pagar(pagado);
    acreditar(ordenDe(pagado));
    assert.equal((await cancelar(pagado)).status, 409);
    assert.equal((await estado(pagado)).pedido, "PAGADO");

    const revision = await comprar();
    await pagar(revision);
    ordenDe(revision).status = "processing";
    assert.equal((await e.pedir("POST", `/checkout/pedidos/${revision}/cancelar`, { token: admin })).status, 409);
    assert.equal((await estado(revision)).pedido, "PENDIENTE");
  });

  test("un pago sobre un pedido ya cancelado avisa y no lo revive", async () => {
    const id = await comprar();
    await pagar(id);
    const orden = ordenDe(id);
    assert.equal((await e.pedir("POST", `/checkout/pedidos/${id}/cancelar`, { token: admin })).status, 200);
    acreditar(orden);
    assert.equal(await notificar(orden.id), 200);
    assert.equal((await estado(id)).pedido, "CANCELADO");
    assert.equal(e.correos.length, 1);
  });

  test("el panel no confirma lo que Mercado Pago no ha cobrado", async () => {
    const confirmar = (id) => e.pedir("POST", `/checkout/pedidos/${id}/confirmar`, { token: admin, body: {} });
    const id = await comprar();
    assert.equal((await confirmar(id)).status, 409);
    await pagar(id);
    assert.equal((await confirmar(id)).status, 409);
    acreditar(ordenDe(id));
    assert.equal((await confirmar(id)).status, 200);
    assert.equal((await estado(id)).pedido, "PAGADO");
  });

  test("si Mercado Pago falla, no se pierde el pedido y la notificación se reintenta", async () => {
    const id = await comprar();
    await pagar(id);
    const { id: ordenId } = ordenDe(id);
    caido = true;
    assert.equal((await pagar(id)).status, 502);
    assert.equal(await notificar(ordenId), 500);
    assert.equal((await e.pedir("POST", `/checkout/pedidos/${id}/cancelar`, { token: admin })).status, 502);
    assert.equal((await estado(id)).pedido, "PENDIENTE");
    caido = false;
    assert.equal(await notificar("ORDAJENA"), 200);
  });

  test("el vencimiento cancela lo no pagado y confirma lo que sí se pagó", async () => {
    const { cancelarPedidosWebVencidos } = await import("../src/services/vencimientosPedidos.service.js");
    const { poolInterno } = await import("../src/config/db.js");
    const [sin, con] = [await comprar(), await comprar()];
    await pagar(sin);
    await pagar(con);
    acreditar(ordenDe(con));
    await e.query("UPDATE ventas.pedidos SET fecha_creacion = now() - interval '80 hours' WHERE id = ANY($1::uuid[])", [[sin, con]]);
    await cancelarPedidosWebVencidos(poolInterno);
    assert.equal((await estado(sin)).pedido, "CANCELADO");
    assert.equal(ordenDe(sin).status, "canceled");
    assert.equal((await estado(con)).pedido, "PAGADO");
  });
});
