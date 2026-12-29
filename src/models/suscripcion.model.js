/** Máximo tres correos de confirmación por dirección al día. Solo guarda su huella. */
export async function puedePedirConfirmacion(db, email) {
  const { rows } = await db.query(
    `INSERT INTO marketing.solicitudes_boletin AS s (huella)
     VALUES (encode(sha256(convert_to($1, 'UTF8')), 'hex'))
     ON CONFLICT (huella) DO UPDATE
     SET veces = CASE WHEN s.desde < now() - interval '1 day' THEN 1 ELSE LEAST(s.veces + 1, 1000) END,
         desde = CASE WHEN s.desde < now() - interval '1 day' THEN now() ELSE s.desde END
     RETURNING veces <= 3 AS permitido`,
    [email],
  );
  return rows[0].permitido;
}

export const borrarSolicitudesViejas = (db) =>
  db.query("DELETE FROM marketing.solicitudes_boletin WHERE desde < now() - interval '2 days'");

export async function estaSuscrita(db, email) {
  const { rows } = await db.query(
    "SELECT 1 FROM marketing.suscripciones WHERE lower(email) = $1 AND estado = 'ACTIVO' AND acepta_marketing",
    [email],
  );
  return rows.length > 0;
}

/**
 * Alta confirmada desde el correo. Un enlace anterior a la baja no reactiva, y
 * una dirección bloqueada (rebote o queja) tampoco.
 */
export async function confirmarSuscripcion(db, { email, solicitadaEn }) {
  const { rows } = await db.query(
    `INSERT INTO marketing.suscripciones AS s (email, origen, estado, acepta_marketing, metadata)
     VALUES ($1, 'TIENDA_WEB', 'ACTIVO', true, jsonb_build_object('consentimiento', now()))
     ON CONFLICT (lower(email)) DO UPDATE
     SET estado = 'ACTIVO', acepta_marketing = true, fecha_baja = NULL, motivo_baja = NULL,
         metadata = s.metadata || EXCLUDED.metadata
     WHERE s.estado <> 'BLOQUEADO' AND (s.fecha_baja IS NULL OR s.fecha_baja < $2)
     RETURNING id`,
    [email, solicitadaEn],
  );
  return rows.length > 0;
}

export async function darDeBaja(db, token) {
  const { rows } = await db.query(
    `UPDATE marketing.suscripciones
     SET estado = CASE WHEN estado = 'BLOQUEADO' THEN estado ELSE 'BAJA' END,
         acepta_marketing = false,
         fecha_baja = CASE WHEN estado = 'BAJA' THEN fecha_baja ELSE clock_timestamp() END,
         motivo_baja = CASE WHEN estado = 'ACTIVO' THEN 'La persona usó el enlace de baja' ELSE motivo_baja END
     WHERE token_baja = $1::uuid RETURNING id`,
    [token],
  );
  return rows.length > 0;
}
