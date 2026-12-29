import { tienePermiso } from "../services/permisosReportes.service.js";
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
import { enriquecerCorte } from "./corteCaja.model.js";

const DIAS_POR_VENCER = 3;

async function runWithConcurrency(tasks, limit = 3) {
  const results = new Array(tasks.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex++;

      if (index >= tasks.length) {
        return;
      }

      results[index] = await tasks[index]();
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () =>
    worker(),
  );

  await Promise.all(workers);

  return results;
}

function toNumber(value) {
  return Number(value ?? 0);
}

// Qué puede ver cada quien. Quien tiene reportes de ventas ve la tienda
// completa (TIENDA); quien solo vende ve sus propias cifras (PROPIO).
export function resolverAcceso(user) {
  const alguno = (...permisos) => permisos.some((p) => tienePermiso(user, p));
  const tienda = alguno("reportes.ventas.view", "reportes.financiero.view");

  return {
    usuarioId: user.id,
    alcance: tienda ? "TIENDA" : "PROPIO",
    ventas: tienda || alguno("ventas.pedidos.read"),
    caja: alguno(
      "ventas.corte_caja.read",
      "ventas.corte_caja.create",
      "ventas.corte_caja.close",
    ),
    inventario: alguno("inventario.productos.read", "inventario.movimientos.read"),
    topProductos: alguno(
      "reportes.productos.view",
      "ventas.pedidos.read",
      "inventario.productos.read",
    ),
    apartados: alguno("ventas.apartados.read", "ventas.pedidos.read"),
    pedidosWeb: alguno("ventas.pedidos.read"),
    clientes: alguno("clientes.clientes.read"),
    actividad: [
      ["PEDIDO", alguno("ventas.pedidos.read")],
      ["PAGO", alguno("ventas.pagos.read", "ventas.pedidos.read")],
      ["INVENTARIO", alguno("inventario.movimientos.read", "inventario.productos.read")],
      ["CLIENTE", alguno("clientes.clientes.read")],
      ["CORTE_CAJA", alguno("ventas.corte_caja.read")],
    ]
      .filter(([, puede]) => puede)
      .map(([tipo]) => tipo),
  };
}

function normalizeProductoCritico(row) {
  return {
    tipo: row.tipo,
    severidad: row.severidad,
    productoId: row.producto_id,
    varianteId: row.variante_id ?? null,
    nombre: row.nombre,
    detalle: row.detalle,
    stockDisponible:
      row.stock_disponible === null || row.stock_disponible === undefined
        ? null
        : toNumber(row.stock_disponible),
    fecha: row.fecha ?? null,
    prioridad: toNumber(row.prioridad),
  };
}

// $3 = usuario, o null para toda la tienda.
const PEDIDO_VISIBLE = "($3::uuid IS NULL OR p.vendedor_id = $3::uuid)";
const PAGOS_VISIBLES = `
  FROM ventas.pagos pa
  LEFT JOIN ventas.pedidos p ON p.id = pa.pedido_id
  WHERE pa.estado = 'CONFIRMADO'
    AND ${enPeriodo("pa.fecha_pago")}
    AND ($3::uuid IS NULL OR COALESCE(pa.usuario_id, p.vendedor_id) = $3::uuid)
`;

async function getVentas(db, params) {
  const { rows } = await db.query(
    `
      WITH ventas AS (
        SELECT
          COUNT(*) AS cantidad,
          COUNT(*) FILTER (WHERE p.tipo = 'PUNTO_VENTA') AS mostrador,
          COUNT(*) FILTER (WHERE p.tipo = 'WEB') AS web,
          COUNT(*) FILTER (WHERE p.tipo = 'APARTADO') AS apartados,
          COALESCE(SUM(p.total), 0) AS total,
          COALESCE(AVG(p.total), 0) AS ticket
        FROM ventas.pedidos p
        WHERE ${ES_VENTA}
          AND ${enPeriodo(FECHA_VENTA)}
          AND ${PEDIDO_VISIBLE}
      ),
      ingresos AS (
        SELECT
          COALESCE(SUM(${MONTO_PAGO}), 0) AS total,
          COUNT(*) FILTER (WHERE NOT ${ES_REEMBOLSO}) AS pagos
        ${PAGOS_VISIBLES}
      )
      SELECT v.*, ROUND(v.ticket, 2) AS ticket_promedio, i.total AS ingresos, i.pagos
      FROM ventas v CROSS JOIN ingresos i
    `,
    params,
  );
  const r = rows[0];
  return {
    ingresosPeriodo: toNumber(r.ingresos),
    pagosPeriodo: toNumber(r.pagos),
    ventasPeriodo: toNumber(r.cantidad),
    totalVendidoPeriodo: toNumber(r.total),
    ticketPromedioPeriodo: toNumber(r.ticket_promedio),
    ventasPorCanal: {
      mostrador: toNumber(r.mostrador),
      web: toNumber(r.web),
      apartados: toNumber(r.apartados),
    },
  };
}

async function getVentasPorDia(db, params) {
  const { rows } = await db.query(
    `
      WITH por_dia AS (
        SELECT
          ${dia("pa.fecha_pago")} AS fecha,
          SUM(${MONTO_PAGO}) AS total,
          COUNT(DISTINCT pa.pedido_id) AS pedidos
        ${PAGOS_VISIBLES}
        GROUP BY 1
      )
      SELECT
        d.fecha::date::text AS fecha,
        COALESCE(pd.total, 0) AS total,
        COALESCE(pd.pedidos, 0) AS pedidos
      FROM generate_series($1::date::timestamp, $2::date::timestamp, interval '1 day') AS d(fecha)
      LEFT JOIN por_dia pd ON pd.fecha = d.fecha::date
      ORDER BY d.fecha
    `,
    params,
  );
  return rows.map((r) => ({
    fecha: r.fecha,
    totalIngresos: toNumber(r.total),
    pedidosPagados: toNumber(r.pedidos),
  }));
}

async function getPendientes(db) {
  const { rows } = await db.query(
    `
      SELECT
        COUNT(*) FILTER (
          WHERE p.tipo = 'WEB' AND p.estado IN ('PENDIENTE', 'PAGADO')
        ) AS pedidos_web,
        COUNT(*) FILTER (WHERE p.tipo = 'APARTADO') AS activos,
        COUNT(*) FILTER (
          WHERE p.tipo = 'APARTADO'
            AND p.fecha_limite_apartado BETWEEN ${HOY} AND ${HOY} + ${DIAS_POR_VENCER}
        ) AS por_vencer,
        COUNT(*) FILTER (
          WHERE p.tipo = 'APARTADO' AND p.fecha_limite_apartado < ${HOY}
        ) AS vencidos
      FROM ventas.pedidos p
      WHERE (p.tipo = 'WEB' AND p.estado IN ('PENDIENTE', 'PAGADO'))
         OR (p.tipo = 'APARTADO' AND p.estado = 'ACTIVO')
    `,
  );
  return rows[0];
}

async function getInventario(db) {
  const { rows } = await db.query(
    `
      SELECT
        COUNT(*) FILTER (WHERE e.bajo_stock) AS variantes_bajo_stock,
        COUNT(DISTINCT e.producto_id) FILTER (WHERE e.bajo_stock) AS productos_bajo_stock,
        COUNT(*) FILTER (WHERE e.stock_disponible <= 0) AS variantes_sin_stock,
        COUNT(DISTINCT e.producto_id) AS productos_activos
      FROM inventario.v_existencias_detalle e
      WHERE e.producto_activo AND e.variante_activo
    `,
  );
  const r = rows[0];
  return {
    productosBajoStock: toNumber(r.productos_bajo_stock),
    variantesBajoStock: toNumber(r.variantes_bajo_stock),
    variantesSinStock: toNumber(r.variantes_sin_stock),
    productosActivos: toNumber(r.productos_activos),
  };
}

// La caja propia si está abierta; quien ve la tienda completa, si no tiene una,
// ve la última que se abrió. Los importes son los mismos de Corte de caja.
async function getCajaActual(db, { usuarioId, alcance }) {
  const { rows } = await db.query(
    `
      SELECT c.*, COALESCE(${nombreDe("u")}, u.email) AS usuario_nombre,
             COUNT(*) OVER () AS abiertas
      FROM ventas.corte_caja c
      LEFT JOIN seguridad.usuarios u ON u.id = c.usuario_id
      WHERE c.fin_turno IS NULL
        AND ($2::boolean OR c.usuario_id = $1::uuid)
      ORDER BY (c.usuario_id = $1::uuid) DESC NULLS LAST, c.inicio_turno DESC
      LIMIT 1
    `,
    [usuarioId, alcance === "TIENDA"],
  );
  const corte = rows[0];
  if (!corte) return { abierta: false, cajasAbiertas: 0 };

  const { resumen } = await enriquecerCorte(db, corte);
  return {
    abierta: true,
    cajasAbiertas: toNumber(corte.abiertas),
    corteId: corte.id,
    usuarioId: corte.usuario_id,
    usuarioNombre: corte.usuario_nombre,
    inicioTurno: corte.inicio_turno,
    fondoInicial: resumen.fondo_inicial,
    totalCobrado: resumen.total_pagos,
    totalEfectivo: resumen.total_efectivo,
    totalTarjeta: resumen.total_tarjeta,
    totalTransferencia: resumen.total_transferencia,
    efectivoEsperado: resumen.efectivo_esperado,
  };
}

async function getTopProductos(db, { fromDate, toDate, limite, conImportes }) {
  const { rows } = await db.query(
    `
      SELECT
        prod.id,
        prod.nombre,
        (
          SELECT img.imagen_principal
          FROM inventario.v_producto_imagen_principal img
          WHERE img.producto_id = prod.id
          LIMIT 1
        ) AS imagen,
        SUM(dp.cantidad) AS unidades,
        SUM(dp.cantidad * dp.precio_unitario) AS total
      FROM ventas.pedidos p
      JOIN ventas.detalles_pedido dp ON dp.pedido_id = p.id
      JOIN inventario.variantes_producto v ON v.id = dp.variante_id
      JOIN inventario.productos prod ON prod.id = v.producto_id
      WHERE ${ES_VENTA}
        AND ${enPeriodo(FECHA_VENTA)}
      GROUP BY prod.id
      ORDER BY unidades DESC, total DESC
      LIMIT $3
    `,
    [fromDate, toDate, limite],
  );
  return rows.map((r) => ({
    productoId: r.id,
    nombre: r.nombre,
    imagenPrincipal: r.imagen,
    unidadesVendidas: toNumber(r.unidades),
    totalVendido: conImportes ? toNumber(r.total) : null,
  }));
}

const ACTIVIDAD = {
  PEDIDO: `
    SELECT 'PEDIDO' AS tipo,
      CASE p.tipo::text
        WHEN 'APARTADO' THEN 'Apartado registrado'
        WHEN 'PUNTO_VENTA' THEN 'Venta registrada'
        ELSE 'Pedido web registrado'
      END AS titulo,
      'Folio #' || p.folio || ' - ' || COALESCE(${nombreDe("cl")}, 'Público en general') AS detalle,
      p.id::text AS referencia_id,
      p.fecha_creacion AS fecha
    FROM ventas.pedidos p
    LEFT JOIN clientes.clientes cl ON cl.id = p.cliente_id
    WHERE ${enPeriodo("p.fecha_creacion")}`,
  PAGO: `
    SELECT 'PAGO',
      CASE WHEN ${ES_REEMBOLSO} THEN 'Reembolso' ELSE 'Pago confirmado' END,
      '$' || TRIM(TO_CHAR(pa.monto, '999,999,990.00')) || ' - '
        || INITCAP(REPLACE(pa.metodo::text, '_', ' ')),
      pa.id::text,
      pa.fecha_pago
    FROM ventas.pagos pa
    WHERE pa.estado = 'CONFIRMADO' AND ${enPeriodo("pa.fecha_pago")}`,
  INVENTARIO: `
    SELECT 'INVENTARIO',
      'Movimiento de inventario',
      COALESCE(pr.nombre, 'Producto no encontrado') || ' - '
        || INITCAP(m.tipo) || ' ' || ABS(m.cantidad),
      m.id::text,
      m.fecha
    FROM inventario.movimientos m
    LEFT JOIN inventario.variantes_producto v ON v.id = m.variante_id
    LEFT JOIN inventario.productos pr ON pr.id = v.producto_id
    WHERE ${enPeriodo("m.fecha")}`,
  CLIENTE: `
    SELECT 'CLIENTE', 'Cliente registrado', ${nombreDe("cl")}, cl.id::text, cl.fecha_registro
    FROM clientes.clientes cl
    WHERE ${enPeriodo("cl.fecha_registro")}`,
  CORTE_CAJA: `
    SELECT 'CORTE_CAJA',
      CASE WHEN cc.fin_turno IS NULL THEN 'Caja abierta' ELSE 'Corte de caja realizado' END,
      COALESCE(${nombreDe("u")}, u.email, 'Sin responsable'),
      cc.id::text,
      COALESCE(cc.fin_turno, cc.inicio_turno)
    FROM ventas.corte_caja cc
    LEFT JOIN seguridad.usuarios u ON u.id = cc.usuario_id
    WHERE ${enPeriodo("COALESCE(cc.fin_turno, cc.inicio_turno)")}`,
};

async function getActividad(db, { fromDate, toDate, limite, tipos }) {
  if (tipos.length === 0) return [];
  const { rows } = await db.query(
    `
      SELECT *
      FROM (${tipos.map((tipo) => ACTIVIDAD[tipo]).join("\nUNION ALL\n")}) AS a (tipo, titulo, detalle, referencia_id, fecha)
      ORDER BY fecha DESC
      LIMIT $3
    `,
    [fromDate, toDate, limite],
  );
  return rows.map(({ referencia_id, ...r }) => ({
    ...r,
    referenciaId: referencia_id,
  }));
}

async function getAlertas(db, { limite, inventario, apartados }) {
  const fuentes = [
    inventario &&
      `
        SELECT 'BAJO_STOCK' AS tipo,
          CASE WHEN a.stock_disponible <= 0 THEN 'alta' ELSE 'media' END AS severidad,
          CASE WHEN a.stock_disponible <= 0
            THEN 'Producto sin stock' ELSE 'Producto con bajo stock'
          END AS titulo,
          a.producto_nombre
            || COALESCE(' / Talla: ' || a.talla_nombre, '')
            || COALESCE(' / Color: ' || a.color_nombre, '')
            || ' / Disponible: ' || a.stock_disponible
            || ' / Mínimo: ' || COALESCE(a.stock_minimo, 0) AS detalle,
          a.variante_id::text AS referencia_id,
          a.updated_at AS fecha
        FROM configuracion.v_alertas_bajo_stock a`,
    apartados &&
      `
        SELECT
          CASE WHEN p.fecha_limite_apartado < ${HOY}
            THEN 'APARTADO_VENCIDO' ELSE 'APARTADO_POR_VENCER' END,
          CASE WHEN p.fecha_limite_apartado < ${HOY} THEN 'alta' ELSE 'media' END,
          CASE WHEN p.fecha_limite_apartado < ${HOY}
            THEN 'Apartado vencido' ELSE 'Apartado próximo a vencer' END,
          'Folio #' || p.folio || ' - ' || COALESCE(${nombreDe("cl")}, 'Sin cliente')
            || ' / Límite: ' || TO_CHAR(p.fecha_limite_apartado, 'DD/MM/YYYY'),
          p.id::text,
          p.fecha_creacion
        FROM ventas.pedidos p
        LEFT JOIN clientes.clientes cl ON cl.id = p.cliente_id
        WHERE p.tipo = 'APARTADO'
          AND p.estado = 'ACTIVO'
          AND p.fecha_limite_apartado <= ${HOY} + ${DIAS_POR_VENCER}`,
  ].filter(Boolean);
  if (fuentes.length === 0) return [];

  // Primero lo grave y, a igual gravedad, los apartados: tienen fecha límite.
  const { rows } = await db.query(
    `
      SELECT *
      FROM (${fuentes.join("\nUNION ALL\n")}) AS a (tipo, severidad, titulo, detalle, referencia_id, fecha)
      ORDER BY (severidad = 'alta') DESC, (tipo = 'BAJO_STOCK'), fecha DESC
      LIMIT $1
    `,
    [limite],
  );
  return rows.map(({ referencia_id, ...r }) => ({
    ...r,
    referenciaId: referencia_id,
  }));
}

async function getProductosCriticos(db, limite) {
  const { rows } = await db.query(
    `
      SELECT *
      FROM dashboard.v_productos_criticos
      ORDER BY prioridad ASC, fecha DESC NULLS LAST
      LIMIT $1
    `,
    [limite],
  );
  return rows.map(normalizeProductoCritico);
}

async function getClientes(db) {
  const { rows } = await db.query(
    "SELECT COUNT(*) AS total FROM clientes.clientes WHERE activo",
  );
  return { clientesTotales: toNumber(rows[0].total) };
}

// Cada sección se consulta solo si la persona puede verla; si no, llega null.
export async function getDashboardData(db, options) {
  const {
    acceso,
    range,
    fromDate,
    toDate,
    topLimit = 5,
    actividadLimit = 5,
    alertasLimit = 3,
    productosCriticosLimit = 8,
  } = options;
  const params = [
    fromDate,
    toDate,
    acceso.alcance === "TIENDA" ? null : acceso.usuarioId,
  ];
  const nada = async () => null;

  const [
    ventas,
    ventasPorDia,
    pendientes,
    inventario,
    clientes,
    cajaActual,
    topProductos,
    actividadReciente,
    alertasOperativas,
    productosCriticos,
  ] = await runWithConcurrency(
    [
      acceso.ventas ? () => getVentas(db, params) : nada,
      acceso.ventas ? () => getVentasPorDia(db, params) : nada,
      acceso.apartados || acceso.pedidosWeb ? () => getPendientes(db) : nada,
      acceso.inventario ? () => getInventario(db) : nada,
      acceso.clientes ? () => getClientes(db) : nada,
      acceso.caja ? () => getCajaActual(db, acceso) : nada,
      acceso.topProductos
        ? () =>
            getTopProductos(db, {
              fromDate,
              toDate,
              limite: topLimit,
              conImportes: acceso.alcance === "TIENDA",
            })
        : nada,
      () =>
        getActividad(db, {
          fromDate,
          toDate,
          limite: actividadLimit,
          tipos: acceso.actividad,
        }),
      () => getAlertas(db, { ...acceso, limite: alertasLimit }),
      acceso.inventario
        ? () => getProductosCriticos(db, productosCriticosLimit)
        : nada,
    ],
    3,
  );

  return {
    range: { key: range, from: fromDate, to: toDate },
    alcance: acceso.alcance,
    resumen: {
      ...ventas,
      ...inventario,
      ...clientes,
      ...(acceso.apartados && {
        apartadosActivos: toNumber(pendientes.activos),
        apartadosPorVencer: toNumber(pendientes.por_vencer),
        apartadosVencidos: toNumber(pendientes.vencidos),
      }),
      ...(acceso.pedidosWeb && {
        pedidosWebPendientes: toNumber(pendientes.pedidos_web),
      }),
    },
    cajaActual,
    ventasPorDia,
    topProductos,
    actividadReciente,
    alertasOperativas,
    productosCriticos,
  };
}
