// Reglas de los segmentos y audiencia que resulta de ellas. Solo entra quien
// tiene la suscripción activa y aceptó recibir correos.
import { ES_VENTA, FECHA_VENTA } from "../models/analisis.sql.js";

const COMPRAS = ["TODAS", "CON", "SIN"];

function invalido(mensaje) {
  return Object.assign(new Error(mensaje), { code: "VALIDATION" });
}

function numero(valor, nombre, { max, entero = false }) {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = Number(valor);
  if (!Number.isFinite(n) || n <= 0 || n > max || (entero && !Number.isInteger(n)))
    throw invalido(`${nombre} no es válido.`);
  return n;
}

export function normalizarCriterios(criterios) {
  if (!criterios || typeof criterios !== "object" || criterios.tipo !== "reglas")
    throw invalido("El segmento no tiene reglas. Edítalo y elige a quién incluye.");

  const compras = criterios.compras ?? "TODAS";
  if (!COMPRAS.includes(compras)) throw invalido("La regla de compras no es válida.");

  const dias = { max: 3650, entero: true };
  const reglas = {
    tipo: "reglas",
    compras,
    compro_en_dias: numero(criterios.compro_en_dias, "Los días de última compra", dias),
    sin_comprar_dias: numero(criterios.sin_comprar_dias, "Los días sin comprar", dias),
    gasto_minimo: numero(criterios.gasto_minimo, "El gasto mínimo", { max: 10_000_000 }),
    alta_en_dias: numero(criterios.alta_en_dias, "Los días de suscripción", dias),
  };

  if (compras === "SIN" && (reglas.compro_en_dias || reglas.sin_comprar_dias || reglas.gasto_minimo))
    throw invalido("Quien nunca ha comprado no puede tener reglas de compra.");
  if (reglas.compro_en_dias && reglas.sin_comprar_dias && reglas.sin_comprar_dias >= reglas.compro_en_dias)
    throw invalido("Las reglas de días se contradicen: ninguna persona las cumpliría.");
  return reglas;
}

/** SQL de la audiencia. Sin criterios: todas las personas suscritas. */
export function sqlAudiencia(criterios = null, primerParametro = 1) {
  const params = [];
  const where = ["s.estado = 'ACTIVO'", "s.acepta_marketing"];
  const agregar = (valor, condicion) => {
    params.push(valor);
    where.push(condicion(`$${primerParametro + params.length - 1}`));
  };

  if (criterios) {
    const r = normalizarCriterios(criterios);
    if (r.compras === "CON") where.push("v.compras > 0");
    if (r.compras === "SIN") where.push("v.compras = 0");
    if (r.compro_en_dias) agregar(r.compro_en_dias, (p) => `v.ultima >= now() - make_interval(days => ${p}::int)`);
    if (r.sin_comprar_dias) agregar(r.sin_comprar_dias, (p) => `v.ultima < now() - make_interval(days => ${p}::int)`);
    if (r.gasto_minimo) agregar(r.gasto_minimo, (p) => `v.gasto >= ${p}::numeric`);
    if (r.alta_en_dias) agregar(r.alta_en_dias, (p) => `s.fecha_registro >= now() - make_interval(days => ${p}::int)`);
  }

  return {
    params,
    sql: `
      FROM marketing.suscripciones s
      LEFT JOIN LATERAL (
        SELECT COUNT(*) AS compras, COALESCE(SUM(p.total), 0) AS gasto, MAX(${FECHA_VENTA}) AS ultima
        FROM ventas.pedidos p
        JOIN clientes.clientes c ON c.id = p.cliente_id
        LEFT JOIN seguridad.usuarios u ON u.id = c.usuario_id
        WHERE lower(COALESCE(u.email, c.email)) = lower(s.email) AND ${ES_VENTA}
      ) v ON true
      WHERE ${where.join(" AND ")}`,
  };
}

export async function contarAudiencia(db, criterios = null) {
  const { sql, params } = sqlAudiencia(criterios);
  const { rows } = await db.query(`SELECT COUNT(*)::int AS total ${sql}`, params);
  return rows[0].total;
}
