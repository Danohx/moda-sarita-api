import "dotenv/config";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { motivoParaOmitir } from "../test-utils/entorno.js";

// Aquí las ventas se confirman de verdad (dos transacciones reales compitiendo),
// así que solo corre si la base es una copia desechable: BD_DESECHABLE=1.
const omitir =
  motivoParaOmitir() ||
  (process.env.BD_DESECHABLE === "1" ? false : "requiere BD_DESECHABLE=1");

const PORCENTAJE = "apartados.porcentaje_minimo_anticipo";

describe("última pieza en existencia", { skip: omitir }, () => {
  let poolInterno, poolPublico, crearVentaPOS, crearApartado, vendedorId, clienteId, porcentajeOriginal;

  before(async () => {
    ({ poolInterno, poolPublico } = await import("../src/config/db.js"));
    ({ crearVentaPOS } = await import("../src/models/ventas.model.js"));
    ({ crearApartado } = await import("../src/models/pedidos.model.js"));
    const uno = async (sql) => (await poolInterno.query(sql)).rows[0].id;
    vendedorId = await uno("SELECT id FROM seguridad.usuarios WHERE activo LIMIT 1");
    clienteId = await uno(
      `INSERT INTO clientes.clientes (nombres, apellido_paterno, puede_apartar)
       VALUES ('Clienta', 'Concurrente', true) RETURNING id`,
    );
    const { rows } = await poolInterno.query(
      `UPDATE configuracion.parametros_sistema n SET valor = '0'
       FROM configuracion.parametros_sistema a
       WHERE n.clave = $1 AND a.clave = n.clave RETURNING a.valor`,
      [PORCENTAJE],
    );
    porcentajeOriginal = JSON.stringify(rows[0].valor);
  });
  after(async () => {
    if (porcentajeOriginal)
      await poolInterno.query(
        "UPDATE configuracion.parametros_sistema SET valor = $2::jsonb WHERE clave = $1",
        [PORCENTAJE, porcentajeOriginal],
      );
    await poolInterno?.end();
    await poolPublico?.end();
  });

  const nuevaVariante = async (stock) => {
    const { rows } = await poolInterno.query(
      `WITH p AS (INSERT INTO inventario.productos (nombre) VALUES ('Última pieza') RETURNING id)
       INSERT INTO inventario.variantes_producto (producto_id, sku, precio_venta, stock_fisico)
       SELECT id, $1, 100, $2 FROM p RETURNING id`,
      [`ULT-${crypto.randomUUID().slice(0, 8)}`, stock],
    );
    return rows[0].id;
  };
  const vender = (...ids) =>
    crearVentaPOS(poolInterno, {
      vendedor_id: vendedorId,
      items: ids.map((variante_id) => ({ variante_id, cantidad: 1 })),
      metodo_pago: "EFECTIVO",
      idempotency_key: crypto.randomUUID(),
      posConfig: { requerirCorteAbierto: false },
    });

  test("solo una de varias operaciones simultáneas se la lleva", async () => {
    const id = await nuevaVariante(1);
    const resultados = await Promise.allSettled([
      vender(id), vender(id), vender(id),
      crearApartado(poolInterno, {
        cliente_id: clienteId, vendedor_id: vendedorId,
        items: [{ variante_id: id, cantidad: 1 }],
      }),
    ]);
    assert.equal(resultados.filter((r) => r.status === "fulfilled").length, 1);
    const { rows } = await poolInterno.query(
      "SELECT stock_fisico - stock_apartado AS disponible FROM inventario.variantes_producto WHERE id = $1",
      [id],
    );
    assert.equal(rows[0].disponible, 0);
  });

  test("ventas con las mismas prendas en distinto orden no se bloquean", async () => {
    const [a, b] = [await nuevaVariante(20), await nuevaVariante(20)];
    const resultados = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => (i % 2 ? vender(a, b) : vender(b, a))),
    );
    assert.deepEqual(resultados.filter((r) => r.status === "rejected").map((r) => r.reason.message), []);
  });
});
