import { sqlAudiencia } from "../services/segmentos.service.js";
import { HOY } from "./analisis.sql.js";

export function errorCampana(mensaje, code = "VALIDATION") {
  return Object.assign(new Error(mensaje), { code });
}

export async function enTransaccion(db, fn) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const resultado = await fn(client);
    await client.query("COMMIT");
    return resultado;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const SELECT_CAMPANA = `
  SELECT
    c.id, c.nombre, c.plantilla_id, c.segmento_id, c.estado,
    c.programada_para::text AS programada_para, c.ultimo_error,
    c.iniciada_en, c.finalizada_en, c.created_at, c.updated_at,
    p.nombre AS plantilla_nombre, COALESCE(c.asunto, p.asunto) AS asunto,
    s.nombre AS segmento_nombre, u.email AS creado_por_email,
    e.total, e.pendientes, e.enviados, e.errores, e.omitidos,
    e.entregados, e.abiertos, e.clics, e.rebotados, e.quejas
  FROM marketing.campanas c
  JOIN marketing.plantillas_email p ON p.id = c.plantilla_id
  LEFT JOIN marketing.segmentos s ON s.id = c.segmento_id
  LEFT JOIN seguridad.usuarios u ON u.id = c.creado_por
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE estado IN ('PENDIENTE', 'ENVIANDO'))::int AS pendientes,
      COUNT(*) FILTER (WHERE estado = 'ENVIADO')::int AS enviados,
      COUNT(*) FILTER (WHERE estado = 'ERROR')::int AS errores,
      COUNT(*) FILTER (WHERE estado = 'OMITIDO')::int AS omitidos,
      COUNT(entregado_en)::int AS entregados,
      COUNT(abierto_en)::int AS abiertos,
      COUNT(clic_en)::int AS clics,
      COUNT(rebotado_en)::int AS rebotados,
      COUNT(queja_en)::int AS quejas
    FROM marketing.campana_envios
    WHERE campana_id = c.id
  ) e ON true`;

export async function listarCampanas(db, { limit = 25, offset = 0 } = {}) {
  const { rows } = await db.query(
    `${SELECT_CAMPANA} ORDER BY c.created_at DESC, c.id LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const total = await db.query("SELECT COUNT(*)::int AS total FROM marketing.campanas");
  return { items: rows, total: total.rows[0].total };
}

export async function obtenerCampana(db, id) {
  const { rows } = await db.query(`${SELECT_CAMPANA} WHERE c.id = $1::uuid`, [id]);
  return rows[0] || null;
}

export async function crearCampana(db, { nombre, plantillaId, segmentoId, usuarioId }) {
  const { rows } = await db.query(
    `INSERT INTO marketing.campanas (nombre, plantilla_id, segmento_id, creado_por, actualizado_por)
     VALUES ($1, $2, $3, $4, $4) RETURNING id`,
    [nombre, plantillaId, segmentoId, usuarioId],
  );
  return obtenerCampana(db, rows[0].id);
}

export async function actualizarCampana(db, id, { nombre, plantillaId, segmentoId, usuarioId }) {
  const { rowCount } = await db.query(
    `UPDATE marketing.campanas
     SET nombre = $2, plantilla_id = $3, segmento_id = $4, actualizado_por = $5, ultimo_error = NULL
     WHERE id = $1::uuid AND estado = 'BORRADOR'`,
    [id, nombre, plantillaId, segmentoId, usuarioId],
  );
  const campana = await obtenerCampana(db, id);
  if (campana && !rowCount) throw errorCampana("Solo se editan las campañas en borrador.", "ESTADO");
  return campana;
}

/** Bloquea la campaña y comprueba que su plantilla y segmento sirvan. */
async function tomarParaEnviar(client, id, estados) {
  const { rows } = await client.query("SELECT * FROM marketing.campanas WHERE id = $1::uuid FOR UPDATE", [id]);
  const campana = rows[0];
  if (!campana) throw errorCampana("Campaña no encontrada.", "NOT_FOUND");
  if (!estados.includes(campana.estado)) throw errorCampana("La campaña ya se envió o se canceló.", "ESTADO");

  const plantilla = (
    await client.query("SELECT * FROM marketing.plantillas_email WHERE id = $1", [campana.plantilla_id])
  ).rows[0];
  if (!plantilla.activo) throw errorCampana("La plantilla está inactiva.");
  if (plantilla.tipo !== "MARKETING") throw errorCampana("La plantilla debe ser de tipo Marketing.");
  if (!plantilla.cuerpo_html.trim()) throw errorCampana("La plantilla no tiene contenido.");

  let criterios = null;
  if (campana.segmento_id) {
    const segmento = (
      await client.query("SELECT activo, criterios FROM marketing.segmentos WHERE id = $1", [campana.segmento_id])
    ).rows[0];
    if (!segmento.activo) throw errorCampana("El segmento está inactivo.");
    criterios = segmento.criterios;
  }
  return { campana, plantilla, criterios };
}

/** Fija la audiencia y deja la campaña lista para enviarse por lotes. */
export function iniciarCampana(db, id, usuarioId = null, estados = ["BORRADOR", "PROGRAMADA"]) {
  return enTransaccion(db, async (client) => {
    const { plantilla, criterios } = await tomarParaEnviar(client, id, estados);
    const audiencia = sqlAudiencia(criterios, 2);
    const { rowCount } = await client.query(
      `INSERT INTO marketing.campana_envios (campana_id, suscripcion_id, email)
       SELECT $1::uuid, s.id, s.email ${audiencia.sql}`,
      [id, ...audiencia.params],
    );
    if (!rowCount) throw errorCampana("Ninguna persona suscrita cumple las reglas de esta campaña.");

    await client.query(
      `UPDATE marketing.campanas
       SET estado = 'ENVIANDO', iniciada_en = now(), ultimo_error = NULL,
           asunto = $2, preheader = $3, cuerpo_html = $4,
           actualizado_por = COALESCE($5, actualizado_por)
       WHERE id = $1`,
      [id, plantilla.asunto, plantilla.preheader, plantilla.cuerpo_html, usuarioId],
    );
    return rowCount;
  });
}

export function programarCampana(db, id, fecha, usuarioId) {
  return enTransaccion(db, async (client) => {
    await tomarParaEnviar(client, id, ["BORRADOR", "PROGRAMADA"]);
    const { rows } = await client.query(`SELECT $1::date > ${HOY} AS futura`, [fecha]);
    if (!rows[0].futura) throw errorCampana("Elige una fecha a partir de mañana.");
    await client.query(
      `UPDATE marketing.campanas
       SET estado = 'PROGRAMADA', programada_para = $2::date, ultimo_error = NULL, actualizado_por = $3
       WHERE id = $1`,
      [id, fecha, usuarioId],
    );
  });
}

/** Una programada vuelve a borrador; una en curso deja de enviar lo que falta. */
export function cancelarCampana(db, id, usuarioId) {
  return enTransaccion(db, async (client) => {
    const { rows } = await client.query("SELECT estado FROM marketing.campanas WHERE id = $1::uuid FOR UPDATE", [id]);
    if (!rows[0]) throw errorCampana("Campaña no encontrada.", "NOT_FOUND");
    const { estado } = rows[0];
    if (!["PROGRAMADA", "ENVIANDO"].includes(estado))
      throw errorCampana("Solo se cancelan campañas programadas o en envío.", "ESTADO");

    if (estado === "ENVIANDO")
      await client.query(
        `UPDATE marketing.campana_envios SET estado = 'OMITIDO', error = 'Campaña cancelada'
         WHERE campana_id = $1 AND estado = 'PENDIENTE'`,
        [id],
      );
    // Un lote en curso termina solo; uno que ya nadie atiende se cierra aquí.
    await cerrarSinConfirmar(client, "campana_id = $1 AND bloqueado_hasta <= now()", [id]);
    await client.query(
      `UPDATE marketing.campanas
       SET estado = $2::varchar, programada_para = NULL, ultimo_error = NULL, actualizado_por = $3,
           finalizada_en = CASE WHEN $2::varchar = 'CANCELADA' THEN now() END
       WHERE id = $1`,
      [id, estado === "ENVIANDO" ? "CANCELADA" : "BORRADOR", usuarioId],
    );
  });
}

const cerrarSinConfirmar = (client, condicion, valores) =>
  client.query(
    `UPDATE marketing.campana_envios
     SET estado = 'ERROR', error = 'No se pudo confirmar si el correo salió', bloqueado_hasta = NULL
     WHERE estado = 'ENVIANDO' AND ${condicion}`,
    valores,
  );

export async function campanasPorProcesar(db) {
  // Lotes que quedaron a medias en una campaña que después se canceló.
  await cerrarSinConfirmar(
    db,
    `bloqueado_hasta <= now()
     AND campana_id IN (SELECT id FROM marketing.campanas WHERE estado = 'CANCELADA')`,
    [],
  );
  const { rows } = await db.query(
    `SELECT id, estado FROM marketing.campanas
     WHERE estado = 'ENVIANDO' OR (estado = 'PROGRAMADA' AND programada_para <= ${HOY})
     ORDER BY created_at`,
  );
  return rows;
}

export async function devolverABorrador(db, id, motivo) {
  await db.query(
    `UPDATE marketing.campanas SET estado = 'BORRADOR', programada_para = NULL, ultimo_error = $2
     WHERE id = $1 AND estado = 'PROGRAMADA'`,
    [id, motivo],
  );
}

/**
 * Aparta el siguiente lote. Un lote que quedó a medias se repite con la misma
 * clave, para que el proveedor no lo envíe dos veces; esa clave dura 24 horas.
 */
export function tomarLote(db, campanaId, tamano) {
  return enTransaccion(db, async (client) => {
    const { rows } = await client.query(
      "SELECT * FROM marketing.campanas WHERE id = $1 AND estado = 'ENVIANDO' FOR UPDATE",
      [campanaId],
    );
    const campana = rows[0];
    if (!campana) return null;

    await cerrarSinConfirmar(client, "campana_id = $1 AND tomado_en < now() - interval '23 hours'", [campanaId]);
    // Repetir un lote exige mandarlo idéntico. Si alguien se dio de baja desde el
    // primer intento ya no se puede: se cierra para no escribirle ni duplicar.
    await cerrarSinConfirmar(
      client,
      `campana_id = $1 AND bloqueado_hasta <= now() AND lote IN (
         SELECT e.lote FROM marketing.campana_envios e
         JOIN marketing.suscripciones s ON s.id = e.suscripcion_id
         WHERE e.campana_id = $1 AND e.estado = 'ENVIANDO' AND NOT (s.estado = 'ACTIVO' AND s.acepta_marketing))`,
      [campanaId],
    );
    await client.query(
      `UPDATE marketing.campana_envios e
       SET estado = 'OMITIDO', error = 'La persona se dio de baja'
       FROM marketing.suscripciones s
       WHERE s.id = e.suscripcion_id AND e.campana_id = $1
         AND e.estado = 'PENDIENTE'
         AND NOT (s.estado = 'ACTIVO' AND s.acepta_marketing)`,
      [campanaId],
    );

    let lote = (
      await client.query(
        `SELECT lote FROM marketing.campana_envios
         WHERE campana_id = $1 AND estado = 'ENVIANDO' AND bloqueado_hasta <= now() LIMIT 1`,
        [campanaId],
      )
    ).rows[0]?.lote;

    const repetido = Boolean(lote);
    if (!lote) {
      const nuevo = await client.query(
        `WITH siguiente AS (
           SELECT id FROM marketing.campana_envios
           WHERE campana_id = $1 AND estado = 'PENDIENTE' ORDER BY id LIMIT $2
         ), clave AS (SELECT gen_random_uuid() AS lote)
         UPDATE marketing.campana_envios e
         SET estado = 'ENVIANDO', lote = clave.lote, tomado_en = now()
         FROM siguiente, clave WHERE e.id = siguiente.id
         RETURNING e.lote`,
        [campanaId, tamano],
      );
      lote = nuevo.rows[0]?.lote;
    }

    if (!lote) {
      // Otro proceso puede tener un lote en curso: él cerrará la campaña.
      await client.query(
        `UPDATE marketing.campanas SET estado = 'ENVIADA', finalizada_en = now(), ultimo_error = NULL
         WHERE id = $1 AND NOT EXISTS (
           SELECT 1 FROM marketing.campana_envios
           WHERE campana_id = $1 AND estado IN ('PENDIENTE', 'ENVIANDO'))`,
        [campanaId],
      );
      return null;
    }

    await client.query(
      `UPDATE marketing.campana_envios SET bloqueado_hasta = now() + interval '2 minutes'
       WHERE campana_id = $1 AND lote = $2 AND estado = 'ENVIANDO'`,
      [campanaId, lote],
    );
    const envios = await client.query(
      `SELECT e.id, e.suscripcion_id, e.email, s.token_baja
       FROM marketing.campana_envios e
       JOIN marketing.suscripciones s ON s.id = e.suscripcion_id
       WHERE e.campana_id = $1 AND e.lote = $2 AND e.estado = 'ENVIANDO' ORDER BY e.id`,
      [campanaId, lote],
    );
    return { lote, repetido, campana, envios: envios.rows };
  });
}

/** resultados: [{ id, messageId, error }] */
export function guardarResultados(db, resultados) {
  return enTransaccion(db, async (client) => {
    await client.query(
      `UPDATE marketing.campana_envios e
       SET estado = CASE WHEN r.error IS NULL THEN 'ENVIADO' ELSE 'ERROR' END,
           proveedor_message_id = r.message_id, error = r.error, bloqueado_hasta = NULL,
           enviado_en = CASE WHEN r.error IS NULL THEN now() END
       FROM unnest($1::bigint[], $2::text[], $3::text[]) AS r(id, message_id, error)
       WHERE e.id = r.id`,
      [resultados.map((r) => r.id), resultados.map((r) => r.messageId ?? null), resultados.map((r) => r.error ?? null)],
    );
    await client.query(
      `UPDATE marketing.suscripciones SET ultimo_envio_en = now()
       WHERE id IN (SELECT suscripcion_id FROM marketing.campana_envios
                    WHERE id = ANY($1::bigint[]) AND estado = 'ENVIADO')`,
      [resultados.map((r) => r.id)],
    );
  });
}

/**
 * Deja el lote para otro intento. seguro = es el primer intento y el proveedor
 * lo rechazó, así que puede rehacerse con otra clave sin duplicar correos.
 */
export function soltarLote(db, campanaId, lote, motivo, seguro) {
  return enTransaccion(db, async (client) => {
    const { rows } = await client.query("SELECT estado FROM marketing.campanas WHERE id = $1 FOR UPDATE", [campanaId]);
    const cancelada = rows[0].estado === "CANCELADA";

    if (!seguro && cancelada) await cerrarSinConfirmar(client, "campana_id = $1 AND lote = $2", [campanaId, lote]);
    else if (!seguro)
      await client.query(
        `UPDATE marketing.campana_envios SET bloqueado_hasta = now()
         WHERE campana_id = $1 AND lote = $2 AND estado = 'ENVIANDO'`,
        [campanaId, lote],
      );
    else
      await client.query(
        `UPDATE marketing.campana_envios
         SET estado = $3::varchar, error = $4, lote = NULL, tomado_en = NULL, bloqueado_hasta = NULL
         WHERE campana_id = $1 AND lote = $2 AND estado = 'ENVIANDO'`,
        [campanaId, lote, cancelada ? "OMITIDO" : "PENDIENTE", cancelada ? "Campaña cancelada" : null],
      );
    if (!cancelada)
      await client.query("UPDATE marketing.campanas SET ultimo_error = $2 WHERE id = $1", [campanaId, motivo]);
  });
}

const COLUMNA_EVENTO = {
  "email.delivered": "entregado_en",
  "email.opened": "abierto_en",
  "email.clicked": "clic_en",
  "email.bounced": "rebotado_en",
  "email.complained": "queja_en",
};

/** Devuelve false si el correo todavía no se guarda y conviene repetir el aviso. */
export async function registrarEvento(db, { tipo, messageId, rebotePermanente = false }) {
  const columna = COLUMNA_EVENTO[tipo];
  if (!columna || !messageId) return true;

  const { rows } = await db.query(
    `UPDATE marketing.campana_envios SET ${columna} = COALESCE(${columna}, now())
     WHERE proveedor_message_id = $1 RETURNING suscripcion_id`,
    [messageId],
  );
  if (!rows[0]) {
    const enCurso = await db.query(
      `SELECT 1 FROM marketing.campana_envios
       WHERE estado = 'ENVIANDO' AND tomado_en > now() - interval '10 minutes' LIMIT 1`,
    );
    return enCurso.rows.length === 0;
  }

  if (tipo === "email.complained" || (tipo === "email.bounced" && rebotePermanente))
    await db.query(
      `UPDATE marketing.suscripciones
       SET estado = 'BLOQUEADO', acepta_marketing = false, motivo_baja = $2, fecha_baja = COALESCE(fecha_baja, now())
       WHERE id = $1 AND estado <> 'BLOQUEADO'`,
      [rows[0].suscripcion_id, tipo === "email.complained" ? "Marcó un correo como no deseado" : "El correo no existe o rechaza mensajes"],
    );
  return true;
}
