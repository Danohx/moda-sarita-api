// src/models/reportes.model.js
import { fechaValida, hoyMexico, sumarDias } from "../services/periodo.service.js";
import {
  dia,
  enPeriodo,
  ES_REEMBOLSO,
  ES_VENTA,
  FECHA_VENTA,
  HOY,
  MONTO_PAGO,
  nombreDe,
} from "./analisis.sql.js";

function toIntOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

function toUuidOrNull(value) {
  if (!value) return null;
  const s = String(value).trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    s,
  )
    ? s
    : null;
}

function toTextOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const s = String(value).trim();
  return s.length ? s : null;
}

export function normalizeReportFilters(query = {}) {
  const to = fechaValida(query.to) || hoyMexico();
  const from = fechaValida(query.from) || sumarDias(to, -29);

  const groupByRaw = String(query.groupBy || "day").toLowerCase();
  // Más de tres años por día serían miles de puntos: se agrupa por mes.
  const groupBy =
    sumarDias(from, 366 * 3) < to
      ? "month"
      : ["day", "week", "month"].includes(groupByRaw)
        ? groupByRaw
        : "day";

  const limit = Math.min(Math.max(toIntOrNull(query.limit) || 20, 1), 200);
  const offset = Math.max(toIntOrNull(query.offset) || 0, 0);

  return {
    from,
    to,
    groupBy,
    limit,
    offset,
    vendedorId: toUuidOrNull(query.vendedorId || query.vendedor_id),
    categoriaId: toIntOrNull(query.categoriaId || query.categoria_id),
    proveedorId: toIntOrNull(query.proveedorId || query.proveedor_id),
    tipo: toTextOrNull(query.tipo)?.toUpperCase() || null,
    estado: toTextOrNull(query.estado)?.toUpperCase() || null,
    metodo: toTextOrNull(query.metodo)?.toUpperCase() || null,
  };
}

async function one(db, sql, params = []) {
  const { rows } = await db.query(sql, params);
  return rows[0] || null;
}

async function many(db, sql, params = []) {
  const { rows } = await db.query(sql, params);
  return rows;
}

const paramsVentas = (f) => [f.from, f.to, f.vendedorId, f.tipo, f.metodo];

// Filtros de canal y vendedora ($3, $4) y de método de pago ($5).
const FILTRO_PEDIDO = `
  ($3::uuid IS NULL OR p.vendedor_id = $3::uuid)
  AND ($4::text IS NULL OR p.tipo::text = $4::text)
`;

const VENTAS_FILTRADAS = `
  ventas AS (
    SELECT p.*, ${dia(FECHA_VENTA)} AS dia_venta
    FROM ventas.pedidos p
    WHERE ${ES_VENTA}
      AND ${enPeriodo(FECHA_VENTA)}
      AND ${FILTRO_PEDIDO}
      AND (
        $5::text IS NULL
        OR EXISTS (
          SELECT 1
          FROM ventas.pagos pa
          WHERE pa.pedido_id = p.id
            AND pa.estado = 'CONFIRMADO'
            AND NOT ${ES_REEMBOLSO}
            AND pa.metodo::text = $5::text
        )
      )
  ),
  unidades AS (
    SELECT dp.pedido_id, SUM(dp.cantidad) AS cantidad
    FROM ventas.detalles_pedido dp
    JOIN ventas v ON v.id = dp.pedido_id
    GROUP BY dp.pedido_id
  )
`;

const INGRESOS_FILTRADOS = `
  ingresos AS (
    SELECT
      pa.id,
      pa.metodo::text AS metodo,
      p.vendedor_id,
      ${dia("pa.fecha_pago")} AS dia_pago,
      ${MONTO_PAGO} AS monto
    FROM ventas.pagos pa
    LEFT JOIN ventas.pedidos p ON p.id = pa.pedido_id
    WHERE pa.estado = 'CONFIRMADO'
      AND ${enPeriodo("pa.fecha_pago")}
      AND ${FILTRO_PEDIDO}
      AND ($5::text IS NULL OR pa.metodo::text = $5::text)
  )
`;

// Todos los periodos del rango, también los que no tuvieron movimiento.
const periodos = (n) => `
  periodos AS (
    SELECT generate_series(
      date_trunc($${n}::text, $1::date::timestamp),
      $2::date::timestamp,
      ('1 ' || $${n}::text)::interval
    )::date AS periodo
  )
`;

// Para el resumen general: cada bloque se consulta solo si se puede ver.
export async function getResumenGeneral(db, filters, puede = () => true) {
  const base = { ...filters, vendedorId: null, tipo: null, metodo: null };
  const verVentas = puede("reportes.ventas.view");
  const verIngresos = puede("reportes.financiero.view");
  const verProductos = puede("reportes.productos.view");

  const [ventas, clientes, credito, apartados, inventario, cortes] =
    await Promise.all([
      (verVentas || verIngresos || verProductos) && getResumenVentas(db, base),
      puede("reportes.clientes.view") && getResumenClientes(db, base),
      puede("reportes.credito.view") && getResumenCredito(db, base),
      puede("reportes.apartados.view") && getResumenApartados(db, base),
      puede("reportes.inventario.view") &&
        getResumenInventario(db, { categoriaId: null, proveedorId: null }),
      puede("reportes.cortes.view") && getResumenCortesCaja(db, base),
    ]);

  return {
    ...(verVentas && {
      ventas_totales: ventas.ventas_totales,
      transacciones: ventas.transacciones,
      ticket_promedio: ventas.ticket_promedio,
    }),
    ...(verIngresos && { ingresos_confirmados: ventas.ingresos_confirmados }),
    ...(verProductos && { productos_vendidos: ventas.productos_vendidos }),
    ...(clientes && { clientes_nuevos: clientes.clientes_nuevos }),
    ...(credito && { saldo_deudor_total: credito.saldo_pendiente_total }),
    ...(apartados && {
      apartados_activos: apartados.apartados_activos,
      apartados_vencidos: apartados.apartados_vencidos,
    }),
    ...(inventario && {
      productos_bajo_stock: inventario.productos_bajo_stock,
      productos_sin_stock: inventario.productos_sin_stock,
      valor_inventario: inventario.valor_inventario,
    }),
    ...(cortes && { diferencia_cortes_total: cortes.diferencia_total }),
  };
}

export async function getResumenVentas(db, filters) {
  return one(
    db,
    `
      WITH ${VENTAS_FILTRADAS}, ${INGRESOS_FILTRADOS},
      canceladas AS (
        SELECT COUNT(*) AS cantidad, COALESCE(SUM(p.total), 0) AS monto
        FROM ventas.pedidos p
        WHERE p.estado IN ('CANCELADO', 'DEVUELTO')
          AND ${enPeriodo("p.fecha_creacion")}
          AND ${FILTRO_PEDIDO}
      )
      SELECT
        COALESCE(SUM(v.total), 0)::numeric(14,2) AS ventas_totales,
        (SELECT COALESCE(SUM(monto), 0) FROM ingresos)::numeric(14,2) AS ingresos_confirmados,
        COUNT(*)::bigint AS transacciones,
        COALESCE(AVG(v.total), 0)::numeric(14,2) AS ticket_promedio,
        (SELECT COALESCE(SUM(cantidad), 0) FROM unidades)::bigint AS productos_vendidos,
        COALESCE(SUM(v.descuento), 0)::numeric(14,2) AS descuentos_totales,
        COALESCE(SUM(v.costo_envio), 0)::numeric(14,2) AS costo_envio_total,
        (SELECT cantidad FROM canceladas)::bigint AS ventas_canceladas,
        (SELECT monto FROM canceladas)::numeric(14,2) AS monto_cancelado
      FROM ventas v
    `,
    paramsVentas(filters),
  );
}

export async function getTendenciaVentas(db, filters) {
  return many(
    db,
    `
      WITH ${VENTAS_FILTRADAS}, ${INGRESOS_FILTRADOS}, ${periodos(6)},
      por_venta AS (
        SELECT
          date_trunc($6::text, v.dia_venta::timestamp)::date AS periodo,
          SUM(v.total) AS total,
          COUNT(*) AS transacciones,
          SUM(u.cantidad) AS productos
        FROM ventas v
        LEFT JOIN unidades u ON u.pedido_id = v.id
        GROUP BY 1
      ),
      por_ingreso AS (
        SELECT
          date_trunc($6::text, i.dia_pago::timestamp)::date AS periodo,
          SUM(i.monto) AS total
        FROM ingresos i
        GROUP BY 1
      )
      SELECT
        per.periodo::text AS periodo,
        COALESCE(pv.total, 0)::numeric(14,2) AS ventas_totales,
        COALESCE(pi.total, 0)::numeric(14,2) AS ingresos_confirmados,
        COALESCE(pv.transacciones, 0)::bigint AS transacciones,
        COALESCE(pv.productos, 0)::bigint AS productos_vendidos
      FROM periodos per
      LEFT JOIN por_venta pv ON pv.periodo = per.periodo
      LEFT JOIN por_ingreso pi ON pi.periodo = per.periodo
      ORDER BY per.periodo
    `,
    [...paramsVentas(filters), filters.groupBy],
  );
}

export async function getVentasPorMetodoPago(db, filters) {
  return many(
    db,
    `
      WITH ${INGRESOS_FILTRADOS}
      SELECT
        metodo,
        SUM(monto)::numeric(14,2) AS total,
        COUNT(*)::bigint AS transacciones
      FROM ingresos
      GROUP BY metodo
      ORDER BY total DESC
    `,
    paramsVentas(filters),
  );
}

export async function getVentasPorEmpleado(db, filters) {
  return many(
    db,
    `
      WITH ${VENTAS_FILTRADAS}, ${INGRESOS_FILTRADOS},
      por_ingreso AS (
        SELECT vendedor_id, SUM(monto) AS total
        FROM ingresos
        GROUP BY vendedor_id
      )
      SELECT
        v.vendedor_id,
        COALESCE(
          ${nombreDe("u")}, u.email, 'Tienda en línea / sin vendedor'
        ) AS vendedor,
        COUNT(*)::bigint AS ventas,
        COALESCE(SUM(un.cantidad), 0)::bigint AS productos_vendidos,
        SUM(v.total)::numeric(14,2) AS total_vendido,
        COALESCE(MAX(pi.total), 0)::numeric(14,2) AS ingresos_confirmados,
        AVG(v.total)::numeric(14,2) AS ticket_promedio
      FROM ventas v
      LEFT JOIN unidades un ON un.pedido_id = v.id
      LEFT JOIN seguridad.usuarios u ON u.id = v.vendedor_id
      LEFT JOIN por_ingreso pi ON pi.vendedor_id IS NOT DISTINCT FROM v.vendedor_id
      GROUP BY v.vendedor_id, u.nombres, u.apellido_paterno, u.apellido_materno, u.email
      ORDER BY total_vendido DESC
    `,
    paramsVentas(filters),
  );
}

// $1, $2 = periodo; $3 = categoría; $4 = proveedor.
const PRODUCTOS_VENDIDOS = `
  vendidos AS (
    SELECT
      var.producto_id,
      SUM(dp.cantidad) AS unidades,
      SUM(dp.cantidad * dp.precio_unitario) AS ingresos,
      SUM(dp.cantidad * COALESCE(dp.costo_unitario, var.precio_costo, 0)) AS costo
    FROM ventas.pedidos p
    JOIN ventas.detalles_pedido dp ON dp.pedido_id = p.id
    JOIN inventario.variantes_producto var ON var.id = dp.variante_id
    WHERE ${ES_VENTA}
      AND ${enPeriodo(FECHA_VENTA)}
    GROUP BY var.producto_id
  )
`;

const PRODUCTO_COLUMNAS = `
  prod.id AS producto_id,
  prod.nombre AS producto,
  cat.nombre AS categoria,
  prov.empresa AS proveedor,
  sku.sku,
  img.imagen_principal
`;

const PRODUCTO_JOINS = `
  LEFT JOIN inventario.categorias cat ON cat.id = prod.categoria_id
  LEFT JOIN inventario.proveedores prov ON prov.id = prod.proveedor_id
  LEFT JOIN inventario.v_producto_imagen_principal img ON img.producto_id = prod.id
  LEFT JOIN LATERAL (
    SELECT x.sku
    FROM inventario.variantes_producto x
    WHERE x.producto_id = prod.id AND x.sku IS NOT NULL
    ORDER BY x.activo DESC, x.created_at
    LIMIT 1
  ) sku ON true
`;

const FILTRO_PRODUCTO = `
  ($3::int IS NULL OR prod.categoria_id = $3::int)
  AND ($4::int IS NULL OR prod.proveedor_id = $4::int)
`;

const paramsProductos = (f) => [
  f.from,
  f.to,
  f.categoriaId,
  f.proveedorId,
  f.limit,
];

async function getProductosPorVenta(db, filters, orden) {
  return many(
    db,
    `
      WITH ${PRODUCTOS_VENDIDOS}
      SELECT
        ${PRODUCTO_COLUMNAS},
        v.unidades::bigint AS unidades_vendidas,
        v.ingresos::numeric(14,2) AS ingresos,
        COALESCE(ROUND(
          v.ingresos * 100 / NULLIF(SUM(v.ingresos) OVER (), 0), 2
        ), 0) AS participacion,
        v.costo::numeric(14,2) AS costo_total_estimado,
        (v.ingresos - v.costo)::numeric(14,2) AS utilidad_estimada,
        COALESCE(ROUND(
          (v.ingresos - v.costo) * 100 / NULLIF(v.ingresos, 0), 2
        ), 0) AS margen_estimado_porcentaje
      FROM vendidos v
      JOIN inventario.productos prod ON prod.id = v.producto_id
      ${PRODUCTO_JOINS}
      WHERE ${FILTRO_PRODUCTO}
      ORDER BY v.unidades ${orden}, v.ingresos ${orden}, prod.nombre
      LIMIT $5
    `,
    paramsProductos(filters),
  );
}

export const getProductosMasVendidos = (db, filters) =>
  getProductosPorVenta(db, filters, "DESC");

// Solo productos con al menos una venta; los demás están en "sin ventas".
export const getProductosMenosVendidos = (db, filters) =>
  getProductosPorVenta(db, filters, "ASC");

export async function getProductosSinVentas(db, filters) {
  return many(
    db,
    `
      WITH ${PRODUCTOS_VENDIDOS}
      SELECT
        ${PRODUCTO_COLUMNAS},
        COALESCE(ex.disponible, 0)::bigint AS stock_disponible,
        ex.precio::numeric(14,2) AS precio_venta
      FROM inventario.productos prod
      ${PRODUCTO_JOINS}
      LEFT JOIN LATERAL (
        SELECT SUM(e.stock_disponible) AS disponible, MIN(e.precio_venta) AS precio
        FROM inventario.v_existencias_detalle e
        WHERE e.producto_id = prod.id AND e.variante_activo
      ) ex ON true
      WHERE prod.activo
        AND ${FILTRO_PRODUCTO}
        AND NOT EXISTS (SELECT 1 FROM vendidos v WHERE v.producto_id = prod.id)
      ORDER BY stock_disponible DESC, prod.nombre
      LIMIT $5
    `,
    paramsProductos(filters),
  );
}

// $1 = categoría, $2 = proveedor. Solo lo que se puede vender.
const EXISTENCIAS = `
  FROM inventario.v_existencias_detalle e
  JOIN inventario.productos prod ON prod.id = e.producto_id
  LEFT JOIN inventario.proveedores prov ON prov.id = prod.proveedor_id
  WHERE e.producto_activo
    AND e.variante_activo
    AND ($1::int IS NULL OR e.categoria_id = $1::int)
    AND ($2::int IS NULL OR prod.proveedor_id = $2::int)
`;

export async function getResumenInventario(db, filters) {
  return one(
    db,
    `
      SELECT
        COUNT(DISTINCT e.producto_id)::bigint AS productos_activos,
        COUNT(*)::bigint AS variantes_activas,
        COALESCE(SUM(e.stock_fisico), 0)::bigint AS stock_fisico_total,
        COALESCE(SUM(e.stock_apartado), 0)::bigint AS stock_apartado_total,
        COALESCE(SUM(e.stock_disponible), 0)::bigint AS stock_disponible_total,
        COALESCE(SUM(e.stock_fisico * COALESCE(e.precio_costo, 0)), 0)::numeric(14,2) AS valor_inventario,
        COALESCE(SUM(e.stock_fisico * COALESCE(e.precio_venta, 0)), 0)::numeric(14,2) AS valor_venta,
        COALESCE(SUM(
          e.stock_fisico * (COALESCE(e.precio_venta, 0) - COALESCE(e.precio_costo, 0))
        ), 0)::numeric(14,2) AS margen_potencial,
        COUNT(*) FILTER (WHERE e.bajo_stock)::bigint AS productos_bajo_stock,
        COUNT(*) FILTER (WHERE e.stock_disponible <= 0)::bigint AS productos_sin_stock
      ${EXISTENCIAS}
    `,
    [filters.categoriaId, filters.proveedorId],
  );
}

export async function getInventarioCritico(db, filters) {
  return many(
    db,
    `
      SELECT
        e.producto_id,
        e.variante_id,
        e.producto_nombre AS producto,
        e.talla_nombre AS talla,
        e.color_nombre AS color,
        e.sku,
        e.categoria_nombre AS categoria,
        prov.empresa AS proveedor,
        e.stock_fisico,
        e.stock_apartado,
        e.stock_disponible,
        e.stock_minimo,
        e.bajo_stock,
        e.precio_costo,
        e.precio_venta,
        (e.stock_fisico * COALESCE(e.precio_costo, 0))::numeric(14,2) AS valor_costo,
        (
          SELECT img.imagen_principal
          FROM inventario.v_producto_imagen_principal img
          WHERE img.producto_id = e.producto_id
          LIMIT 1
        ) AS imagen_principal
      ${EXISTENCIAS}
        AND (e.bajo_stock OR e.stock_disponible <= 0)
      ORDER BY e.stock_disponible, e.producto_nombre, e.sku
      LIMIT $3
    `,
    [filters.categoriaId, filters.proveedorId, filters.limit],
  );
}

// APARTADO reserva unidades: no entran ni salen de la tienda.
export async function getMovimientosInventarioResumen(db, filters) {
  return one(
    db,
    `
      SELECT
        COUNT(*)::bigint AS movimientos,
        COALESCE(SUM(m.cantidad) FILTER (
          WHERE m.cantidad > 0 AND UPPER(m.tipo) <> 'APARTADO'
        ), 0)::bigint AS entradas_unidades,
        COALESCE(SUM(ABS(m.cantidad)) FILTER (
          WHERE m.cantidad < 0 AND UPPER(m.tipo) <> 'APARTADO'
        ), 0)::bigint AS salidas_unidades,
        COALESCE(SUM(ABS(m.cantidad)) FILTER (
          WHERE UPPER(m.tipo) = 'APARTADO'
        ), 0)::bigint AS reservas_unidades,
        COUNT(*) FILTER (WHERE UPPER(m.tipo) = 'AJUSTE')::bigint AS ajustes
      FROM inventario.movimientos m
      WHERE ${enPeriodo("m.fecha")}
    `,
    [filters.from, filters.to],
  );
}

const CREDITO_VIVO = "c.estado IN ('ACTIVO', 'EN_MORA', 'INCUMPLIDO')";

export async function getResumenClientes(db, filters) {
  return one(
    db,
    `
      SELECT
        COUNT(*)::bigint AS total_clientes,
        COUNT(*) FILTER (WHERE cl.activo)::bigint AS clientes_activos,
        COUNT(*) FILTER (WHERE ${enPeriodo("cl.fecha_registro")})::bigint AS clientes_nuevos,
        COUNT(*) FILTER (WHERE cl.tiene_credito)::bigint AS clientes_con_credito,
        COUNT(*) FILTER (WHERE deuda.saldo > 0)::bigint AS clientes_con_saldo_deudor,
        COALESCE(SUM(deuda.saldo), 0)::numeric(14,2) AS saldo_deudor_total,
        COALESCE(SUM(cl.limite_credito) FILTER (WHERE cl.tiene_credito), 0)::numeric(14,2) AS credito_total_autorizado,
        COUNT(*) FILTER (WHERE cl.puede_apartar)::bigint AS clientes_pueden_apartar,
        (
          SELECT COUNT(DISTINCT p.cliente_id)
          FROM ventas.pedidos p
          WHERE ${ES_VENTA} AND ${enPeriodo(FECHA_VENTA)}
        )::bigint AS clientes_con_compras_periodo,
        (
          SELECT COUNT(DISTINCT p.cliente_id)
          FROM ventas.pedidos p
          WHERE p.tipo = 'APARTADO' AND p.estado = 'ACTIVO'
        )::bigint AS clientes_con_apartados_activos
      FROM clientes.clientes cl
      LEFT JOIN (
        SELECT c.cliente_id, SUM(c.saldo_pendiente) AS saldo
        FROM clientes.creditos c
        WHERE ${CREDITO_VIVO}
        GROUP BY c.cliente_id
      ) deuda ON deuda.cliente_id = cl.id
    `,
    [filters.from, filters.to],
  );
}

export async function getClientesNuevosTendencia(db, filters) {
  return many(
    db,
    `
      WITH ${periodos(3)},
      altas AS (
        SELECT
          date_trunc($3::text, (${dia("cl.fecha_registro")})::timestamp)::date AS periodo,
          COUNT(*) AS cantidad
        FROM clientes.clientes cl
        WHERE ${enPeriodo("cl.fecha_registro")}
        GROUP BY 1
      )
      SELECT
        per.periodo::text AS periodo,
        COALESCE(a.cantidad, 0)::bigint AS clientes_nuevos
      FROM periodos per
      LEFT JOIN altas a ON a.periodo = per.periodo
      ORDER BY per.periodo
    `,
    [filters.from, filters.to, filters.groupBy],
  );
}

export async function getClientesFrecuentes(db, filters) {
  return many(
    db,
    `
      SELECT
        cl.id AS cliente_id,
        COALESCE(${nombreDe("cl")}, cl.email, 'Sin nombre') AS cliente,
        cl.telefono,
        COUNT(*)::bigint AS compras,
        SUM(p.total)::numeric(14,2) AS total_comprado,
        AVG(p.total)::numeric(14,2) AS ticket_promedio,
        MAX(${dia(FECHA_VENTA)})::text AS ultima_compra
      FROM ventas.pedidos p
      JOIN clientes.clientes cl ON cl.id = p.cliente_id
      WHERE ${ES_VENTA}
        AND ${enPeriodo(FECHA_VENTA)}
      GROUP BY cl.id
      ORDER BY total_comprado DESC, compras DESC
      LIMIT $3
    `,
    [filters.from, filters.to, filters.limit],
  );
}

export async function getResumenCredito(db, filters) {
  return one(
    db,
    `
      WITH cartera AS (
        SELECT
          COUNT(*) FILTER (WHERE c.estado = 'ACTIVO') AS activos,
          COUNT(*) FILTER (WHERE c.estado = 'EN_MORA') AS en_mora,
          COUNT(*) FILTER (WHERE c.estado = 'INCUMPLIDO') AS incumplidos,
          COUNT(*) FILTER (WHERE ${CREDITO_VIVO} AND c.saldo_pendiente > 0) AS con_saldo,
          COUNT(*) FILTER (
            WHERE c.estado = 'LIQUIDADO' AND ${enPeriodo("c.fecha_liquidacion")}
          ) AS liquidados,
          COALESCE(SUM(c.monto_financiado) FILTER (
            WHERE c.estado <> 'CANCELADO' AND ${enPeriodo("c.fecha_otorgamiento")}
          ), 0) AS financiado,
          COALESCE(SUM(c.saldo_pendiente) FILTER (WHERE ${CREDITO_VIVO}), 0) AS saldo
        FROM clientes.creditos c
      ),
      cobranza AS (
        SELECT
          COALESCE(SUM(${MONTO_PAGO}), 0) AS neta,
          COALESCE(SUM(pa.monto) FILTER (
            WHERE pa.concepto = 'ENGANCHE_CREDITO'
          ), 0) AS enganches,
          COALESCE(SUM(pa.monto) FILTER (
            WHERE pa.concepto IN ('ABONO_CREDITO', 'LIQUIDACION_CREDITO')
          ), 0) AS abonos
        FROM ventas.pagos pa
        WHERE pa.estado = 'CONFIRMADO'
          AND pa.credito_id IS NOT NULL
          AND ${enPeriodo("pa.fecha_pago")}
      ),
      vencido AS (
        SELECT COALESCE(SUM(cc.saldo_pendiente), 0) AS saldo
        FROM clientes.credito_cuotas cc
        JOIN clientes.creditos c ON c.id = cc.credito_id
        WHERE ${CREDITO_VIVO}
          AND c.datos_calendario_completos
          AND cc.estado = 'VENCIDA'
          AND cc.saldo_pendiente > 0
      )
      SELECT
        cartera.activos::int AS creditos_activos,
        cartera.en_mora::int AS creditos_en_mora,
        cartera.incumplidos::int AS creditos_incumplidos,
        cartera.con_saldo::int AS cuentas_con_saldo,
        cartera.liquidados::int AS creditos_liquidados_periodo,
        cartera.financiado::numeric(14,2) AS monto_financiado_periodo,
        cartera.saldo::numeric(14,2) AS saldo_pendiente_total,
        vencido.saldo::numeric(14,2) AS saldo_vencido_total,
        cobranza.neta::numeric(14,2) AS cobranza_periodo,
        cobranza.enganches::numeric(14,2) AS enganches_periodo,
        cobranza.abonos::numeric(14,2) AS abonos_periodo,
        COALESCE(ROUND(
          cobranza.neta * 100 / NULLIF(cartera.financiado, 0), 2
        ), 0) AS tasa_recuperacion
      FROM cartera
      CROSS JOIN cobranza
      CROSS JOIN vencido
    `,
    [filters.from, filters.to],
  );
}

export async function getCuentasPorCobrar(db, filters) {
  return many(
    db,
    `
      SELECT
        c.credito_id,
        c.cliente_id,
        c.cliente_nombre,
        c.telefono,
        c.pedido_folio,
        c.estado::text AS estado,
        c.monto_financiado,
        c.saldo_pendiente,
        c.total_vencido,
        c.cuotas_vencidas,
        c.dias_maximos_atraso,
        c.proximo_vencimiento::text AS proximo_vencimiento,
        c.monto_proxima_cuota,
        c.datos_calendario_completos,
        c.origen::text AS origen
      FROM clientes.v_creditos_resumen c
      WHERE ${CREDITO_VIVO}
        AND c.saldo_pendiente > 0
      ORDER BY
        CASE c.estado WHEN 'INCUMPLIDO' THEN 0 WHEN 'EN_MORA' THEN 1 ELSE 2 END,
        c.total_vencido DESC,
        c.proximo_vencimiento NULLS LAST,
        c.fecha_otorgamiento
      LIMIT $1
    `,
    [filters.limit],
  );
}

const PAGADO_POR_PEDIDO = `
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(${MONTO_PAGO}), 0) AS pagado
    FROM ventas.pagos pa
    WHERE pa.pedido_id = p.id AND pa.estado = 'CONFIRMADO'
  ) pg ON true
`;

const SALDO_APARTADO = `(
  CASE WHEN p.estado = 'ACTIVO' THEN GREATEST(p.total - pg.pagado, 0) ELSE 0 END
)`;

// Activos, saldo y próximos a vencer son la situación de hoy; lo demás
// corresponde al periodo. Total y pagado son de los creados en el periodo.
export async function getResumenApartados(db, filters) {
  return one(
    db,
    `
      SELECT
        COUNT(*) FILTER (WHERE ${enPeriodo("p.fecha_creacion")})::bigint AS apartados_creados,
        COUNT(*) FILTER (WHERE p.estado = 'ACTIVO')::bigint AS apartados_activos,
        COUNT(*) FILTER (
          WHERE p.estado = 'LIQUIDADO' AND ${enPeriodo(FECHA_VENTA)}
        )::bigint AS apartados_liquidados,
        COUNT(*) FILTER (
          WHERE p.estado = 'CANCELADO'
            AND ${enPeriodo("COALESCE(p.fecha_cancelacion, p.fecha_creacion)")}
        )::bigint AS apartados_cancelados,
        COUNT(*) FILTER (
          WHERE p.estado = 'VENCIDO'
            AND COALESCE(${dia("p.vencido_at")}, p.fecha_limite_apartado)
              BETWEEN $1::date AND $2::date
        )::bigint AS apartados_vencidos,
        COALESCE(SUM(p.total) FILTER (
          WHERE ${enPeriodo("p.fecha_creacion")}
        ), 0)::numeric(14,2) AS total_apartado,
        COALESCE(SUM(pg.pagado) FILTER (
          WHERE ${enPeriodo("p.fecha_creacion")}
        ), 0)::numeric(14,2) AS total_pagado,
        COALESCE(SUM(${SALDO_APARTADO}), 0)::numeric(14,2) AS saldo_pendiente,
        COUNT(*) FILTER (
          WHERE p.estado = 'ACTIVO'
            AND p.fecha_limite_apartado BETWEEN ${HOY} AND ${HOY} + 7
        )::bigint AS proximos_a_vencer
      FROM ventas.pedidos p
      ${PAGADO_POR_PEDIDO}
      WHERE p.tipo = 'APARTADO'
    `,
    [filters.from, filters.to],
  );
}

export async function getApartadosDetalle(db, filters) {
  return many(
    db,
    `
      SELECT
        p.id AS pedido_id,
        p.folio,
        p.cliente_id,
        ${nombreDe("cl")} AS cliente,
        cl.telefono,
        COALESCE(${nombreDe("u")}, u.email) AS vendedor,
        p.estado::text AS estado,
        p.total,
        pg.pagado::numeric(14,2) AS total_pagado,
        ${SALDO_APARTADO}::numeric(14,2) AS saldo_pendiente,
        p.fecha_limite_apartado::text AS fecha_limite_apartado,
        (${dia("p.fecha_creacion")})::text AS fecha_creacion
      FROM ventas.pedidos p
      LEFT JOIN clientes.clientes cl ON cl.id = p.cliente_id
      LEFT JOIN seguridad.usuarios u ON u.id = p.vendedor_id
      ${PAGADO_POR_PEDIDO}
      WHERE p.tipo = 'APARTADO'
        AND ${enPeriodo("p.fecha_creacion")}
        AND ($3::text IS NULL OR p.estado::text = $3::text)
      ORDER BY p.fecha_creacion DESC
      LIMIT $4 OFFSET $5
    `,
    [filters.from, filters.to, filters.estado, filters.limit, filters.offset],
  );
}

export async function getResumenFinanciero(db, filters) {
  const base = { ...filters, vendedorId: null, tipo: null, metodo: null };
  const [ventas, credito, cortes, pagos] = await Promise.all([
    getResumenVentas(db, base),
    getResumenCredito(db, base),
    getResumenCortesCaja(db, base),
    one(
      db,
      `
        SELECT
          COALESCE(SUM(${MONTO_PAGO}), 0)::numeric(14,2) AS dinero_cobrado,
          COUNT(*) FILTER (WHERE NOT ${ES_REEMBOLSO})::bigint AS pagos_confirmados,
          COALESCE(SUM(ABS(pa.monto)) FILTER (WHERE ${ES_REEMBOLSO}), 0)::numeric(14,2) AS reembolsos
        FROM ventas.pagos pa
        WHERE pa.estado = 'CONFIRMADO'
          AND ${enPeriodo("pa.fecha_pago")}
      `,
      [filters.from, filters.to],
    ),
  ]);

  return {
    ventas_realizadas: ventas.ventas_totales,
    ...pagos,
    monto_financiado: credito.monto_financiado_periodo,
    saldo_pendiente: credito.saldo_pendiente_total,
    saldo_vencido: credito.saldo_vencido_total,
    cobranza_credito: credito.cobranza_periodo,
    enganches_credito: credito.enganches_periodo,
    abonos_credito: credito.abonos_periodo,
    cortes_cerrados: cortes.cortes_cerrados,
    diferencia_cortes_total: cortes.diferencia_total,
  };
}

export async function getFinancieroPorMetodoPago(db, filters) {
  return many(
    db,
    `
      SELECT
        pa.metodo::text AS metodo,
        SUM(${MONTO_PAGO})::numeric(14,2) AS total,
        COUNT(*)::bigint AS pagos
      FROM ventas.pagos pa
      WHERE pa.estado = 'CONFIRMADO'
        AND ${enPeriodo("pa.fecha_pago")}
      GROUP BY pa.metodo
      ORDER BY total DESC
    `,
    [filters.from, filters.to],
  );
}

export async function getResumenCortesCaja(db, filters) {
  return one(
    db,
    `
      SELECT
        COUNT(*)::bigint AS cortes_cerrados,
        COALESCE(SUM(c.total_sistema), 0)::numeric(14,2) AS total_sistema,
        COALESCE(SUM(c.total_real), 0)::numeric(14,2) AS total_real,
        COALESCE(SUM(c.diferencia), 0)::numeric(14,2) AS diferencia_total,
        COALESCE(SUM(c.diferencia) FILTER (WHERE c.diferencia > 0), 0)::numeric(14,2) AS sobrantes,
        COALESCE(SUM(ABS(c.diferencia)) FILTER (WHERE c.diferencia < 0), 0)::numeric(14,2) AS faltantes
      FROM ventas.corte_caja c
      WHERE ${enPeriodo("c.fin_turno")}
    `,
    [filters.from, filters.to],
  );
}

export async function getCortesCajaDetalle(db, filters) {
  return many(
    db,
    `
      SELECT
        c.id AS corte_id,
        c.usuario_id,
        COALESCE(${nombreDe("u")}, u.email, 'Sin responsable') AS responsable,
        c.inicio_turno,
        c.fin_turno,
        c.fondo_inicial,
        c.total_sistema,
        c.total_real,
        c.diferencia,
        c.observaciones
      FROM ventas.corte_caja c
      LEFT JOIN seguridad.usuarios u ON u.id = c.usuario_id
      WHERE ${enPeriodo("c.fin_turno")}
      ORDER BY c.fin_turno DESC
      LIMIT $3 OFFSET $4
    `,
    [filters.from, filters.to, filters.limit, filters.offset],
  );
}

export async function getResumenCupones(db, filters) {
  return one(
    db,
    `
      SELECT
        COUNT(DISTINCT p.cupon_id)::bigint AS cupones_usados,
        COUNT(*)::bigint AS pedidos_con_cupon,
        COALESCE(SUM(p.descuento), 0)::numeric(14,2) AS descuento_total,
        COALESCE(SUM(p.total), 0)::numeric(14,2) AS ventas_con_cupon,
        COALESCE(AVG(p.total), 0)::numeric(14,2) AS ticket_promedio
      FROM ventas.pedidos p
      WHERE p.cupon_id IS NOT NULL
        AND ${ES_VENTA}
        AND ${enPeriodo(FECHA_VENTA)}
    `,
    [filters.from, filters.to],
  );
}

export async function getCuponesDetalle(db, filters) {
  return many(
    db,
    `
      SELECT
        cu.id AS cupon_id,
        cu.codigo,
        cu.nombre,
        cu.canal,
        cu.activo,
        cu.fecha_inicio::text AS fecha_inicio,
        cu.fecha_fin::text AS fecha_fin,
        COUNT(*)::bigint AS usos,
        COUNT(DISTINCT p.cliente_id)::bigint AS clientes,
        COALESCE(SUM(p.descuento), 0)::numeric(14,2) AS descuento,
        SUM(p.total)::numeric(14,2) AS ventas
      FROM ventas.pedidos p
      JOIN marketing.cupones cu ON cu.id = p.cupon_id
      WHERE ${ES_VENTA}
        AND ${enPeriodo(FECHA_VENTA)}
      GROUP BY cu.id
      ORDER BY usos DESC, ventas DESC
      LIMIT $3
    `,
    [filters.from, filters.to, filters.limit],
  );
}

// Opciones para los filtros de la pantalla.
export async function getOpcionesFiltros(db, puede) {
  const verVendedores = puede("reportes.ventas.view");
  const verCatalogos =
    puede("reportes.productos.view") || puede("reportes.inventario.view");

  const [vendedores, categorias, proveedores] = await Promise.all([
    verVendedores
      ? many(
          db,
          `
            SELECT u.id, COALESCE(${nombreDe("u")}, u.email) AS nombre
            FROM seguridad.usuarios u
            WHERE EXISTS (SELECT 1 FROM ventas.pedidos p WHERE p.vendedor_id = u.id)
            ORDER BY nombre
          `,
        )
      : [],
    verCatalogos
      ? many(db, "SELECT id, nombre FROM inventario.categorias ORDER BY nombre")
      : [],
    verCatalogos
      ? many(
          db,
          "SELECT id, empresa AS nombre FROM inventario.proveedores ORDER BY empresa",
        )
      : [],
  ]);

  return { vendedores, categorias, proveedores };
}

export async function listExportaciones(db, { limit = 50, offset = 0 } = {}) {
  return many(
    db,
    `
      SELECT
        e.id,
        e.tipo_reporte,
        e.formato,
        e.filtros,
        e.usuario_id,
        COALESCE(CONCAT_WS(' ', u.nombres, u.apellido_paterno, u.apellido_materno), u.email, 'Sistema') AS usuario_nombre,
        e.archivo_nombre,
        e.mime_type,
        e.total_registros,
        e.estado,
        e.error_message,
        e.metadata,
        e.created_at
      FROM reportes.exportaciones e
      LEFT JOIN seguridad.usuarios u ON u.id = e.usuario_id
      ORDER BY e.created_at DESC
      LIMIT $1 OFFSET $2
    `,
    [limit, offset],
  );
}

export async function registrarExportacion(db, payload) {
  return one(
    db,
    `
      SELECT *
      FROM reportes.fn_registrar_exportacion(
        $1::text,
        $2::text,
        $3::jsonb,
        $4::uuid,
        $5::text,
        $6::text,
        $7::int,
        $8::text,
        $9::text,
        $10::jsonb
      )
    `,
    [
      payload.tipoReporte,
      payload.formato,
      JSON.stringify(payload.filtros || {}),
      payload.usuarioId || null,
      payload.archivoNombre || null,
      payload.mimeType || null,
      payload.totalRegistros ?? null,
      payload.estado || "GENERADO",
      payload.errorMessage || null,
      JSON.stringify(payload.metadata || {}),
    ],
  );
}