import { enPeriodo } from "./analisis.sql.js";

// Los cambios que anota la BD por su cuenta son "técnicos", salvo los de
// configuración: son justo los que interesa revisar.
const DE_NEGOCIO = "(al.descripcion LIKE 'Se %' OR al.modulo LIKE 'configuracion.%')";

export async function listarBitacora(db, { q, modulo, desde, hasta, tecnicos, limit, offset }) {
  const params = [desde || "2000-01-01", hasta || "2999-12-31"];
  const where = [enPeriodo("al.created_at")];

  if (!tecnicos) where.push(DE_NEGOCIO);
  if (modulo) {
    params.push(modulo);
    where.push(`al.modulo = $${params.length}`);
  }
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, "\\$&")}%`);
    const p = `$${params.length}`;
    where.push(`(al.descripcion ILIKE ${p} OR al.modulo ILIKE ${p} OR u.email ILIKE ${p}
      OR al.metadata->'nuevo'->>'nombre' ILIKE ${p})`);
  }

  const desdeSql = `
    FROM monitoreo.audit_logs al
    LEFT JOIN seguridad.usuarios u ON u.id = al.usuario_id
    WHERE ${where.join(" AND ")}`;
  const { rows: cuenta } = await db.query(`SELECT COUNT(*)::int AS total ${desdeSql}`, params);
  const { rows } = await db.query(
    `SELECT al.id, al.modulo, al.accion, al.descripcion, al.metadata, al.created_at, u.email AS usuario_email
     ${desdeSql}
     ORDER BY al.created_at DESC, al.id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  return { items: rows, total: cuenta[0].total };
}

export async function listarModulosBitacora(db) {
  const { rows } = await db.query("SELECT DISTINCT modulo FROM monitoreo.audit_logs ORDER BY modulo");
  return rows.map((r) => r.modulo);
}
