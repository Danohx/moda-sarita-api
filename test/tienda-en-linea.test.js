import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";
import { clearConfiguracionCache } from "../src/services/configuracion.service.js";

const AJUSTES = {
  "checkout.habilitado": true,
  "checkout.permitir_recoleccion_tienda": true,
  "ventas.horas_reserva_pedido_web": 72,
};

describe("tienda en línea", { skip: motivoParaOmitir() }, () => {
  let e, admin, clienta, otra, producto, tallas, colores, variante;
  const uno = async (sql, v) => (await e.query(sql, v)).rows[0];

  const nuevaClienta = async (telefono) => {
    const usuario = await e.crearUsuario({ rol: "CLIENTE_WEB" });
    const { id } = await uno(
      `INSERT INTO clientes.clientes (usuario_id, nombres, apellido_paterno, telefono, email)
       VALUES ($1, 'Clienta <b>', 'Web', $2, $3) RETURNING id`,
      [usuario.id, telefono, usuario.email],
    );
    return { ...usuario, clienteId: id, token: (await e.entrar(usuario.email)).accessToken };
  };
  const comprar = (datos = {}, token = clienta.token, idempotencia = crypto.randomUUID()) =>
    e.pedir("POST", "/checkout/pedidos", {
      token,
      idempotencia,
      body: {
        items: [{ variante_id: variante, cantidad: 2 }],
        tipo_entrega: "RECOGER",
        metodo_pago: "TRANSFERENCIA",
        ...datos,
      },
    });
  const pedidoNuevo = async () => {
    const r = await comprar();
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.data;
  };
  const detalle = async (id, token = clienta.token) =>
    (await e.pedir("GET", `/cuenta/pedidos/${id}`, { token })).body.data;
  const stock = () =>
    uno("SELECT stock_fisico AS f, stock_apartado AS a FROM inventario.variantes_producto WHERE id = $1", [variante]);
  // El correo sale después de responder.
  const aviso = async (asunto) => {
    for (let i = 0; i < 40; i++) {
      const mensaje = e.avisos.find((m) => asunto.test(m.subject));
      if (mensaje) return mensaje;
      await new Promise((ok) => setTimeout(ok, 25));
    }
    return null;
  };

  before(async () => {
    e = await crearEntorno();
    for (const [clave, valor] of Object.entries(AJUSTES))
      await e.query("UPDATE configuracion.parametros_sistema SET valor = $2::jsonb WHERE clave = $1", [
        clave,
        JSON.stringify(valor),
      ]);
    await e.query(
      `UPDATE configuracion.metodos_pago
       SET activo_web = true, activo_admin = true, requiere_referencia = true
       WHERE codigo IN ('TRANSFERENCIA', 'TARJETA_CREDITO', 'TARJETA_DEBITO', 'PAYPAL')`,
    );
    await e.query(
      "UPDATE configuracion.metodos_pago SET instrucciones_web = 'CLABE 000 <prueba>' WHERE codigo = 'TRANSFERENCIA'",
    );
    clearConfiguracionCache();

    admin = (await e.entrar((await e.crearUsuario({ rol: "ADMIN" })).email)).accessToken;
    clienta = await nuevaClienta("7710000012");
    otra = await nuevaClienta("7710000013");

    tallas = (await e.query("SELECT id FROM inventario.tallas ORDER BY id LIMIT 2")).rows.map((r) => r.id);
    colores = (await e.query("SELECT id FROM inventario.colores ORDER BY id LIMIT 2")).rows.map((r) => r.id);
    producto = (await uno("INSERT INTO inventario.productos (nombre) VALUES ('Blusa zzprueba') RETURNING id")).id;
    const crearVariante = async (talla, color, existencias) =>
      (
        await uno(
          `INSERT INTO inventario.variantes_producto
             (producto_id, talla_id, color_id, sku, precio_venta, precio_costo, stock_fisico)
           VALUES ($1, $2, $3, $4, 100, 40, $5) RETURNING id`,
          [producto, talla, color, `TL-${crypto.randomUUID().slice(0, 8)}`, existencias],
        )
      ).id;
    variante = await crearVariante(tallas[0], colores[0], 200);
    await crearVariante(tallas[1], colores[1], 0);
  });
  beforeEach(() => {
    e.avisos.length = 0;
  });
  after(async () => e?.cerrar());

  test("el catálogo filtra por talla y color de una misma variante con existencias", async () => {
    // La ruta pública usa otra conexión y no ve esta transacción: se prueba el modelo.
    const { listProductosPublic } = await import("../src/models/productos.model.js");
    const aparece = async (filtros) =>
      (await listProductosPublic(e, { q: "zzprueba", ...filtros })).some((p) => p.id === producto);

    assert.equal(await aparece({}), true);
    assert.equal(await aparece({ tallaId: tallas[0] }), true);
    assert.equal(await aparece({ tallaId: tallas[0], colorId: colores[0] }), true);
    assert.equal(await aparece({ tallaId: tallas[0], colorId: colores[1] }), false);
    assert.equal(await aparece({ tallaId: tallas[1] }), false, "esa talla está agotada");
  });

  test("la ruta pública acepta los filtros con el usuario de solo lectura", async () => {
    const r = await e.pedir("GET", `/productos?tallaId=${tallas[0]}&colorId=${colores[0]}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Array.isArray(r.body.data));
  });

  test("no ofrece ni acepta métodos que la tienda no puede cobrar", async () => {
    const { listMetodosPagoWeb } = await import("../src/models/configuracion.model.js");
    const metodos = await listMetodosPagoWeb(e);
    for (const codigo of ["TARJETA_CREDITO", "TARJETA_DEBITO", "PAYPAL"]) {
      assert.equal(metodos.some((m) => m.codigo === codigo), false);
      const r = await comprar({ metodo_pago: codigo, referencia_externa: "x" });
      assert.equal(r.status, 400);
    }
    assert.equal(metodos.find((m) => m.codigo === "TRANSFERENCIA").requiere_referencia, false);
  });

  test("la transferencia recibe referencia, fecha límite y correo con los datos", async () => {
    const llave = crypto.randomUUID();
    const r = await comprar({}, clienta.token, llave);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const { pedido_id: id, folio } = r.body.data;

    const { pedido, pagos } = await detalle(id);
    assert.equal(pagos[0].referencia_externa, `PED-${folio}`);
    const horas = (new Date(pedido.fecha_limite_pago) - new Date(pedido.fecha_creacion)) / 3_600_000;
    assert.equal(horas, 72);

    const correo = await aviso(new RegExp(`#${folio}`));
    assert.ok(correo, "se envió el correo");
    assert.deepEqual([].concat(correo.to), [clienta.email]);
    assert.match(correo.html, new RegExp(`PED-${folio}`));
    assert.match(correo.html, /CLABE 000 &lt;prueba&gt;/);
    assert.doesNotMatch(correo.html, /Clienta <b>/);

    // Repetir la misma compra no repite el correo.
    e.avisos.length = 0;
    assert.equal((await comprar({}, clienta.token, llave)).status, 200);
    await new Promise((ok) => setTimeout(ok, 150));
    assert.equal(e.avisos.length, 0);
  });

  test("la clienta avisa de su transferencia y solo ella puede hacerlo", async () => {
    const { pedido_id: id, folio } = await pedidoNuevo();
    const avisar = (referencia, token = clienta.token) =>
      e.pedir("POST", `/cuenta/pedidos/${id}/transferencia`, { token, body: { referencia } });

    assert.equal((await avisar("ab")).status, 400);
    assert.equal((await avisar("RASTREO1", otra.token)).status, 404);
    assert.equal((await avisar("RASTREO1")).status, 200);
    assert.equal((await avisar("RASTREO2")).status, 200);
    assert.equal((await detalle(id)).pagos[0].referencia_externa, `PED-${folio} · Rastreo RASTREO2`);

    const confirmado = await e.pedir("POST", `/checkout/pedidos/${id}/confirmar`, { token: admin, body: {} });
    assert.equal(confirmado.status, 200, JSON.stringify(confirmado.body));
    assert.ok(await aviso(/pago/i), "avisa que se recibió el pago");
    assert.equal((await avisar("RASTREO3")).status, 409);
  });

  test("la lista de pedidos dice el estado real del pago", async () => {
    const { pedido_id: id } = await pedidoNuevo();
    const estado = async () =>
      (await e.pedir("GET", "/cuenta/pedidos", { token: clienta.token })).body.data.find((p) => p.id === id).pago_estado;
    assert.equal(await estado(), "PENDIENTE");
    await e.pedir("POST", `/checkout/pedidos/${id}/confirmar`, { token: admin, body: {} });
    assert.equal(await estado(), "CONFIRMADO");
    assert.equal((await detalle(id)).pedido.fecha_limite_pago, null);
  });

  test("cancela su pedido pendiente, libera las prendas y no toca uno ajeno o pagado", async () => {
    const antes = await stock();
    const { pedido_id: id } = await pedidoNuevo();
    const cancelar = (pedido, token = clienta.token) =>
      e.pedir("POST", `/tienda/pedidos/${pedido}/cancelar`, { token, body: { motivo: "Me equivoqué de talla" } });

    assert.equal((await cancelar(id, otra.token)).status, 404);
    assert.equal((await cancelar(id)).status, 200);
    assert.deepEqual(await stock(), antes);
    const { pedido, pagos } = await detalle(id);
    assert.equal(pedido.estado, "CANCELADO");
    assert.equal(pedido.motivo_cancelacion, "Me equivoqué de talla");
    assert.equal(pagos[0].estado, "CANCELADO");
    assert.ok(await aviso(/cancel/i));
    assert.equal((await cancelar(id)).status, 409);
    assert.deepEqual(await stock(), antes, "no libera dos veces");

    const { pedido_id: pagado } = await pedidoNuevo();
    await e.pedir("POST", `/checkout/pedidos/${pagado}/confirmar`, { token: admin, body: {} });
    assert.equal((await cancelar(pagado)).status, 409);
  });

  test("cancelar un pedido a crédito también cierra su enganche pendiente", async () => {
    const { pedido_id: id } = await pedidoNuevo();
    const pago = await uno("SELECT id FROM ventas.pagos WHERE pedido_id = $1", [id]);
    await e.query(
      `INSERT INTO ventas.credito_web_pendiente (pedido_id, cliente_id, pago_enganche_id, plan, estado)
       VALUES ($1, $2, $3, '{}'::jsonb, 'PENDIENTE')`,
      [id, clienta.clienteId, pago.id],
    );
    const r = await e.pedir("POST", `/tienda/pedidos/${id}/cancelar`, { token: clienta.token, body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { estado } = await uno("SELECT estado FROM ventas.credito_web_pendiente WHERE pedido_id = $1", [id]);
    assert.equal(estado, "CANCELADO");
  });

  test("edita su dirección con el punto del mapa, sin tocar la de otra clienta", async () => {
    const base = { calle: "Juárez", numero_exterior: "1", ciudad: "Huejutla", estado: "Hidalgo", codigo_postal: "43000" };
    assert.equal(
      (await e.pedir("POST", "/tienda/direcciones", { token: clienta.token, body: { ...base, codigo_postal: "43" } })).status,
      400,
    );
    const { id } = (
      await e.pedir("POST", "/tienda/direcciones", {
        token: clienta.token,
        body: { ...base, latitud: 21.14, longitud: -98.42 },
      })
    ).body.data;
    const editar = (body, token = clienta.token) =>
      e.pedir("PATCH", `/cuenta/direcciones/${id}`, { token, body });

    assert.equal((await editar({ calle: "Morelos" }, otra.token)).status, 404);
    assert.equal((await editar({ codigo_postal: "abc" })).status, 400);
    assert.equal((await editar({ latitud: 200, longitud: 0 })).status, 400);

    assert.equal((await editar({ calle: "Morelos" })).status, 200);
    const leer = () =>
      uno("SELECT calle, latitud::float8 AS lat, longitud::float8 AS lng FROM clientes.direcciones WHERE id = $1", [id]);
    assert.deepEqual(await leer(), { calle: "Morelos", lat: 21.14, lng: -98.42 });
    assert.equal((await editar({ latitud: 21.15, longitud: -98.43 })).status, 200);
    assert.deepEqual(await leer(), { calle: "Morelos", lat: 21.15, lng: -98.43 });
    assert.equal((await editar({ latitud: null, longitud: null })).status, 200);
    assert.deepEqual(await leer(), { calle: "Morelos", lat: null, lng: null });
  });

  test("cambia su contraseña con la actual y se cierran sus sesiones", async () => {
    const persona = await nuevaClienta("7710000014");
    const cambiar = (actual, nueva) =>
      e.pedir("POST", "/cuenta/contrasena", { token: persona.token, body: { actual, nueva } });

    assert.equal((await cambiar("Otra#2026x", "Nueva#2026")).status, 400);
    assert.equal((await cambiar(e.PASSWORD, "corta")).status, 400);
    assert.equal((await cambiar(e.PASSWORD, e.PASSWORD)).status, 400);
    assert.equal((await cambiar(e.PASSWORD, "Nueva#2026")).status, 200);
    assert.equal((await e.pedir("GET", "/cuenta", { token: persona.token })).status, 401);
    const entrar = (contrasena) =>
      e.pedir("POST", "/auth/login", { body: { correo: persona.email, contrasena } });
    assert.equal((await entrar(e.PASSWORD)).status, 401);
    assert.equal((await entrar("Nueva#2026")).status, 200);
  });

  test("adivinar la contraseña actual tiene límite de intentos", async () => {
    const persona = await nuevaClienta("7710000015");
    const ip = e.ipNueva();
    const estados = [];
    for (let i = 0; i < 6; i++)
      estados.push(
        (
          await e.pedir("POST", "/cuenta/contrasena", {
            token: persona.token,
            ip,
            body: { actual: `Mala#${i}aaaa`, nueva: "Nueva#2026" },
          })
        ).status,
      );
    assert.deepEqual(estados, [400, 400, 400, 400, 400, 429]);
  });
});
