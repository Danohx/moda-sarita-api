// Definiciones compartidas por Dashboard y Reportes. Una sola definición de
// "venta" e "ingreso" para que todas las pantallas den la misma cifra.
import { ZONA_NEGOCIO } from "../services/periodo.service.js";

export const HOY = `(now() AT TIME ZONE '${ZONA_NEGOCIO}')::date`;

// Día de México de una columna timestamptz.
export const dia = (columna) =>
  `(${columna} AT TIME ZONE '${ZONA_NEGOCIO}')::date`;

// $1 = primer día, $2 = último día (incluido).
export const enPeriodo = (columna) => `(
  ${columna} >= ($1::date::timestamp AT TIME ZONE '${ZONA_NEGOCIO}')
  AND ${columna} < (($2::date + 1)::timestamp AT TIME ZONE '${ZONA_NEGOCIO}')
)`;

// Venta: pedido cobrado o comprometido, de cualquier canal. Las anuladas
// (CANCELADO, DEVUELTO) y los apartados sin liquidar no cuentan.
export const ES_VENTA =
  "p.estado IN ('PAGADO', 'ENVIADO', 'ENTREGADO', 'LIQUIDADO')";

// Un apartado se vuelve venta el día en que se liquida.
export const FECHA_VENTA = `(
  CASE WHEN p.tipo = 'APARTADO'
    THEN COALESCE(p.liquidado_at, p.fecha_creacion)
    ELSE p.fecha_creacion
  END
)`;

// Ingreso: dinero confirmado. Los reembolsos se guardan en positivo y restan.
export const ES_REEMBOLSO = "pa.concepto::text LIKE 'REEMBOLSO%'";
export const MONTO_PAGO = `(
  CASE WHEN ${ES_REEMBOLSO} THEN -ABS(pa.monto) ELSE pa.monto END
)`;

export const nombreDe = (alias) =>
  `NULLIF(TRIM(CONCAT_WS(' ', ${alias}.nombres, ${alias}.apellido_paterno, ${alias}.apellido_materno)), '')`;
