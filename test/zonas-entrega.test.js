import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";
import { clearConfiguracionCache } from "../src/services/configuracion.service.js";
import {
  buscarZona,
  normalizarUbicacion,
  normalizarZona,
} from "../src/services/zonasEntrega.service.js";

const cuadro = (lat, lng, lado = 0.02) => [
  [lat, lng],
  [lat, lng + lado],
  [lat + lado, lng + lado],
  [lat + lado, lng],
];
const CENTRO = cuadro(21.13, -98.43);
const DENTRO = { latitud: 21.14, longitud: -98.42 };
const FUERA = { latitud: 21.3, longitud: -98.42 };

describe("cálculo de zonas", () => {
  test("distingue dentro y fuera, también en una zona con hueco lateral", () => {
    const zona = { costo_envio: 30, poligono: CENTRO };
    assert.equal(buscarZona([zona], DENTRO.latitud, DENTRO.longitud), zona);
    assert.equal(buscarZona([zona], FUERA.latitud, FUERA.longitud), null);

    const enL = { costo_envio: 1, poligono: [[0, 0], [0, 4], [2, 4], [2, 2], [4, 2], [4, 0]] };
    assert.equal(buscarZona([enL], 1, 3), enL);
    assert.equal(buscarZona([enL], 3, 1), enL);
    assert.equal(buscarZona([enL], 3, 3), null);
  });

  test("si dos zonas se enciman, gana la más barata", () => {
    const zonas = [{ costo_envio: 60, poligono: CENTRO }, { costo_envio: 25, poligono: CENTRO }];
    assert.equal(buscarZona(zonas, DENTRO.latitud, DENTRO.longitud).costo_envio, 25);
  });

  test("rechaza datos no válidos", () => {
    const valida = { nombre: "Centro", costo_envio: 30, poligono: CENTRO };
    assert.equal(normalizarZona(valida).costoEnvio, 30);
    for (const cambio of [
      { nombre: " " },
      { costo_envio: -1 },
      { costo_envio: "" },
      { costo_envio: null },
      { poligono: CENTRO.slice(0, 2) },
      { poligono: [[1, 1], [2, "x"], [3, 3]] },
      { poligono: [[1, 1], [95, 2], [3, 3]] },
    ])
      assert.throws(() => normalizarZona({ ...valida, ...cambio }), { code: "VALIDATION" });
    assert.equal(normalizarUbicacion(null, undefined), null);
    assert.throws(() => normalizarUbicacion(21, null), { code: "VALIDATION" });
  });
});

describe("zonas de entrega", { skip: motivoParaOmitir() }, () => {
  let e, admin, clienta, variante, direccion;
  const uno = async (sql, valores) => (await e.query(sql, valores)).rows[0];
  const ajustar = async (clave, valor) => {
    await e.query(
      "UPDATE configuracion.parametros_sistema SET valor = $2::jsonb WHERE clave = $1",
      [clave, JSON.stringify(valor)],
    );
    clearConfiguracionCache();
  };
  const crear = (datos = {}) =>
    e.pedir("POST", "/configuracion/admin/zonas-entrega", {
      token: admin,
      body: { nombre: "Centro", costo_envio: 35, poligono: CENTRO, ...datos },
    });
  const ubicar = (punto) =>
    e.pedir("PATCH", `/tienda/direcciones/${direccion}/ubicacion`, { token: clienta, body: punto });
  const comprar = (cantidad = 1) =>
    e.pedir("POST", "/checkout/pedidos", {
      token: clienta,
      idempotencia: crypto.randomUUID(),
      body: {
        items: [{ variante_id: variante, cantidad }],
        tipo_entrega: "DOMICILIO",
        direccion_id: direccion,
        metodo_pago: "EFECTIVO",
      },
    });

  before(async () => {
    e = await crearEntorno();
    for (const [clave, valor] of Object.entries({
      "checkout.habilitado": true,
      "checkout.permitir_envio_domicilio": true,
      "checkout.costo_envio_domicilio": 60,
      "checkout.envio_gratis_habilitado": true,
      "checkout.envio_gratis_desde": 1000,
    }))
      await ajustar(clave, valor);
    await e.query("UPDATE configuracion.metodos_pago SET activo_web = true WHERE codigo = 'EFECTIVO'");

    admin = (await e.entrar((await e.crearUsuario({ rol: "ADMIN" })).email)).accessToken;
    const usuaria = await e.crearUsuario({ rol: "CLIENTE_WEB" });
    await e.query(
      `INSERT INTO clientes.clientes (usuario_id, nombres, apellido_paterno, telefono, email)
       VALUES ($1, 'Clienta', 'Web', '7710000001', $2)`,
      [usuaria.id, usuaria.email],
    );
    clienta = (await e.entrar(usuaria.email)).accessToken;
    const producto = await uno("INSERT INTO inventario.productos (nombre) VALUES ('Falda') RETURNING id");
    variante = (
      await uno(
        `INSERT INTO inventario.variantes_producto (producto_id, sku, precio_venta, precio_costo, stock_fisico)
         VALUES ($1, $2, 100, 40, 90) RETURNING id`,
        [producto.id, `ZON-${crypto.randomUUID().slice(0, 8)}`],
      )
    ).id;
  });
  beforeEach(async () => {
    await e.query("DELETE FROM ventas.zonas_entrega");
    const r = await e.pedir("POST", "/tienda/direcciones", {
      token: clienta,
      body: { calle: "Juárez", ciudad: "Huejutla", estado: "Hidalgo", codigo_postal: "43000" },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    direccion = r.body.data.id;
  });
  after(async () => e?.cerrar());

  test("se crea, se edita, no repite nombre y se elimina", async () => {
    const creada = await crear();
    assert.equal(creada.status, 201, JSON.stringify(creada.body));
    const { id } = creada.body.data;
    assert.equal(creada.body.data.costo_envio, 35);
    assert.deepEqual(creada.body.data.poligono, CENTRO);
    assert.equal((await crear({ nombre: " centro " })).status, 400);

    const ruta = `/configuracion/admin/zonas-entrega/${id}`;
    const body = { nombre: "Centro histórico", costo_envio: 20, poligono: CENTRO, activo: false };
    const editada = await e.pedir("PUT", ruta, { token: admin, body });
    assert.equal(editada.body.data.activo, false);
    assert.equal((await e.pedir("DELETE", ruta, { token: admin })).status, 200);
    assert.equal((await e.pedir("PUT", ruta, { token: admin, body })).status, 404);
  });

  test("sin zonas activas se cobra el costo general y no pide ubicación", async () => {
    await crear({ activo: false });
    const r = await comprar();
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const p = await uno("SELECT costo_envio::float8 AS c FROM ventas.pedidos WHERE id = $1", [r.body.data.pedido_id]);
    assert.equal(p.c, 60);
  });

  test("con zonas: exige ubicación, rechaza fuera y cobra el costo de la zona", async () => {
    await crear();
    const sin = await comprar();
    assert.equal(sin.status, 409);
    assert.match(JSON.stringify(sin.body), /mapa/);

    assert.equal((await ubicar(FUERA)).status, 200);
    const fuera = await comprar();
    assert.equal(fuera.status, 409);
    assert.match(JSON.stringify(fuera.body), /recoger/);

    await ubicar(DENTRO);
    const r = await comprar();
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const p = await uno(
      `SELECT p.costo_envio::float8 AS costo, p.total::float8 AS total, d.zona_entrega, d.latitud::float8 AS lat
       FROM ventas.pedidos p JOIN ventas.direcciones_pedido d ON d.pedido_id = p.id WHERE p.id = $1`,
      [r.body.data.pedido_id],
    );
    assert.deepEqual(p, { costo: 35, total: 135, zona_entrega: "Centro", lat: DENTRO.latitud });

    const detalle = await e.pedir("GET", `/pedidos/${r.body.data.pedido_id}`, { token: admin });
    assert.equal(detalle.body.data.direccion.zona_entrega, "Centro");
    assert.equal(detalle.body.data.direccion.longitud, DENTRO.longitud);
  });

  test("el envío gratis solo aplica dentro de la zona", async () => {
    await crear();
    await ubicar(FUERA);
    assert.equal((await comprar(12)).status, 409);
    await ubicar(DENTRO);
    const r = await comprar(12);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const p = await uno("SELECT total::float8 AS t FROM ventas.pedidos WHERE id = $1", [r.body.data.pedido_id]);
    assert.equal(p.t, 1200);
  });

  test("nadie mueve la ubicación de otra clienta", async () => {
    const otra = await e.crearUsuario({ rol: "CLIENTE_WEB" });
    await e.query(
      "INSERT INTO clientes.clientes (usuario_id, nombres, apellido_paterno, telefono, email) VALUES ($1,'Otra','Clienta','7710000002',$2)",
      [otra.id, otra.email],
    );
    const token = (await e.entrar(otra.email)).accessToken;
    const r = await e.pedir("PATCH", `/tienda/direcciones/${direccion}/ubicacion`, { token, body: DENTRO });
    assert.equal(r.status, 404);
  });
});
