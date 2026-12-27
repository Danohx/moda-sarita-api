import { normalizarZona } from "../services/zonasEntrega.service.js";

const COLUMNAS = "id, nombre, costo_envio::float8 AS costo_envio, poligono, activo";

async function conNombreUnico(consulta) {
  try {
    return await consulta();
  } catch (error) {
    if (error.code === "23505") {
      throw Object.assign(new Error("Ya existe una zona con ese nombre."), {
        code: "VALIDATION",
      });
    }
    throw error;
  }
}

function zonaNoEncontrada() {
  return Object.assign(new Error("La zona no existe."), { code: "NOT_FOUND" });
}

export async function listarZonas(db, { soloActivas = false } = {}) {
  const { rows } = await db.query(
    `SELECT ${COLUMNAS} FROM ventas.zonas_entrega
     WHERE activo OR NOT $1::boolean
     ORDER BY nombre`,
    [soloActivas],
  );
  return rows;
}

export async function crearZona(db, datos, usuarioId) {
  const zona = normalizarZona(datos);
  const { rows } = await conNombreUnico(() =>
    db.query(
      `INSERT INTO ventas.zonas_entrega (nombre, costo_envio, poligono, activo, actualizado_por)
       VALUES ($1, $2, $3::jsonb, $4, $5)
       RETURNING ${COLUMNAS}`,
      [zona.nombre, zona.costoEnvio, JSON.stringify(zona.poligono), zona.activo, usuarioId],
    ),
  );
  return rows[0];
}

export async function actualizarZona(db, id, datos, usuarioId) {
  const zona = normalizarZona(datos);
  const { rows } = await conNombreUnico(() =>
    db.query(
      `UPDATE ventas.zonas_entrega
       SET nombre = $2, costo_envio = $3, poligono = $4::jsonb, activo = $5,
           actualizado_por = $6, updated_at = now()
       WHERE id = $1::uuid
       RETURNING ${COLUMNAS}`,
      [id, zona.nombre, zona.costoEnvio, JSON.stringify(zona.poligono), zona.activo, usuarioId],
    ),
  );
  if (!rows[0]) throw zonaNoEncontrada();
  return rows[0];
}

export async function eliminarZona(db, id) {
  const { rowCount } = await db.query(
    "DELETE FROM ventas.zonas_entrega WHERE id = $1::uuid",
    [id],
  );
  if (!rowCount) throw zonaNoEncontrada();
}
