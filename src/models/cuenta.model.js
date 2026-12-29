import bcrypt from "bcryptjs";
import { obtenerCreditosCliente } from "./credito.model.js";
import { getHorasReservaWeb } from "../services/configuracion.service.js";
import { normalizarUbicacion } from "../services/zonasEntrega.service.js";

function modelError(message, status = 400, code = "VALIDATION") {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function nullableText(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  return text || null;
}

function positiveLimit(value, fallback = 20, max = 100) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) return fallback;
  return Math.min(number, max);
}

function safeOffset(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : 0;
}

async function resolveCliente(client, usuarioId, { forUpdate = false } = {}) {
  const { rows } = await client.query(
    `
      SELECT
        c.id,
        c.usuario_id,
        c.nombres,
        c.apellido_paterno,
        c.apellido_materno,
        c.telefono,
        c.email,
        c.tiene_credito,
        c.limite_credito,
        c.saldo_deudor,
        c.puede_apartar,
        c.fecha_activacion_credito,
        c.fecha_actualizacion_credito,
        c.fecha_registro,
        c.activo
      FROM clientes.clientes c
      WHERE c.usuario_id = $1::uuid
      ${forUpdate ? "FOR UPDATE" : ""}
      LIMIT 1
    `,
    [usuarioId],
  );

  return rows[0] || null;
}

async function requireCliente(client, usuarioId, options) {
  const cliente = await resolveCliente(client, usuarioId, options);

  if (!cliente) {
    throw modelError(
      "La cuenta autenticada no tiene un perfil de cliente asociado.",
      404,
      "CLIENT_PROFILE_NOT_FOUND",
    );
  }

  if (cliente.activo !== true) {
    throw modelError(
      "El perfil del cliente está inactivo.",
      403,
      "CLIENT_INACTIVE",
    );
  }

  return cliente;
}

export async function obtenerMiCuenta(db, usuarioId) {
  const { rows } = await db.query(
    `
      SELECT
        u.id AS usuario_id,
        u.email,
        u.nombres,
        u.apellido_paterno,
        u.apellido_materno,
        u.activo AS usuario_activo,
        u.tfa_enabled,
        u.fecha_creacion,
        r.id AS rol_id,
        r.nombre AS rol,
        c.id AS cliente_id,
        c.telefono,
        c.tiene_credito,
        c.limite_credito,
        c.saldo_deudor,
        GREATEST(COALESCE(c.limite_credito, 0) - COALESCE(c.saldo_deudor, 0), 0)
          AS credito_disponible,
        c.puede_apartar,
        c.fecha_activacion_credito,
        c.fecha_actualizacion_credito,
        c.fecha_registro,
        c.activo AS cliente_activo
      FROM seguridad.usuarios u
      LEFT JOIN seguridad.roles_sistema r ON r.id = u.rol_id
      LEFT JOIN clientes.clientes c ON c.usuario_id = u.id
      WHERE u.id = $1::uuid
      LIMIT 1
    `,
    [usuarioId],
  );

  return rows[0] || null;
}

export async function obtenerMiResumenPortal(db, usuarioId) {
  const cliente = await requireCliente(db, usuarioId);

  const resumenResult = await db.query(
    `
      SELECT
        COUNT(*) FILTER (
          WHERE p.tipo IN ('WEB', 'PUNTO_VENTA')
        )::int AS pedidos_total,
        COUNT(*) FILTER (
          WHERE p.tipo IN ('WEB', 'PUNTO_VENTA')
            AND p.estado IN ('PENDIENTE', 'PAGADO', 'ENVIADO')
        )::int AS pedidos_en_proceso,
        COUNT(*) FILTER (
          WHERE p.tipo = 'APARTADO'
        )::int AS apartados_total,
        COUNT(*) FILTER (
          WHERE p.tipo = 'APARTADO'
            AND p.estado = 'ACTIVO'
        )::int AS apartados_activos,
        (
          SELECT COUNT(*)::int
          FROM clientes.direcciones d
          WHERE d.cliente_id = $1::uuid
        ) AS direcciones_total,
        (
          SELECT COUNT(*)::int
          FROM clientes.creditos cr
          WHERE cr.cliente_id = $1::uuid
        ) AS creditos_total,
        (
          SELECT COUNT(*)::int
          FROM clientes.creditos cr
          WHERE cr.cliente_id = $1::uuid
            AND cr.estado::text IN ('ACTIVO', 'EN_MORA', 'INCUMPLIDO')
        ) AS creditos_activos
      FROM ventas.pedidos p
      WHERE p.cliente_id = $1::uuid
    `,
    [cliente.id],
  );

  const recientesResult = await db.query(
    `
      SELECT
        vpr.*,
        (
          SELECT COALESCE(SUM(d.cantidad), 0)::int
          FROM ventas.detalles_pedido d
          WHERE d.pedido_id = vpr.id
        ) AS items_count
      FROM ventas.v_pedidos_resumen vpr
      WHERE vpr.cliente_id = $1::uuid
        AND vpr.tipo IN ('WEB', 'PUNTO_VENTA')
      ORDER BY vpr.fecha_creacion DESC, vpr.folio DESC
      LIMIT 3
    `,
    [cliente.id],
  );

  const resumen = resumenResult.rows[0] || {};
  const limiteCredito = Number(cliente.limite_credito || 0);
  const saldoDeudor = Number(cliente.saldo_deudor || 0);

  return {
    pedidos_total: Number(resumen.pedidos_total || 0),
    pedidos_en_proceso: Number(resumen.pedidos_en_proceso || 0),
    apartados_total: Number(resumen.apartados_total || 0),
    apartados_activos: Number(resumen.apartados_activos || 0),
    direcciones_total: Number(resumen.direcciones_total || 0),
    creditos_total: Number(resumen.creditos_total || 0),
    creditos_activos: Number(resumen.creditos_activos || 0),
    credito_habilitado: cliente.tiene_credito === true,
    credito_disponible: Math.max(limiteCredito - saldoDeudor, 0),
    pedidos_recientes: recientesResult.rows,
  };
}

export async function actualizarMiPerfil(
  db,
  usuarioId,
  { nombres, apellido_paterno, apellido_materno, telefono } = {},
) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [
      usuarioId,
    ]);

    const cliente = await requireCliente(client, usuarioId, {
      forUpdate: true,
    });

    const nextNombres =
      nombres === undefined ? cliente.nombres : String(nombres).trim();
    const nextApellidoPaterno =
      apellido_paterno === undefined
        ? cliente.apellido_paterno
        : String(apellido_paterno).trim();
    const nextApellidoMaterno =
      apellido_materno === undefined
        ? cliente.apellido_materno
        : nullableText(apellido_materno);
    const nextTelefono =
      telefono === undefined ? cliente.telefono : nullableText(telefono);

    if (!nextNombres) {
      throw modelError("Los nombres son requeridos.");
    }

    if (!nextApellidoPaterno) {
      throw modelError("El apellido paterno es requerido.");
    }

    await client.query(
      `
        UPDATE seguridad.usuarios
        SET
          nombres = $2,
          apellido_paterno = $3,
          apellido_materno = $4
        WHERE id = $1::uuid
      `,
      [usuarioId, nextNombres, nextApellidoPaterno, nextApellidoMaterno],
    );

    await client.query(
      `
        UPDATE clientes.clientes
        SET
          nombres = $2,
          apellido_paterno = $3,
          apellido_materno = $4,
          telefono = $5
        WHERE usuario_id = $1::uuid
      `,
      [
        usuarioId,
        nextNombres,
        nextApellidoPaterno,
        nextApellidoMaterno,
        nextTelefono,
      ],
    );

    await client.query("COMMIT");
    return obtenerMiCuenta(client, usuarioId);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listarMisDirecciones(db, usuarioId) {
  const cliente = await requireCliente(db, usuarioId);

  const { rows } = await db.query(
    `
      SELECT
        id,
        cliente_id,
        calle,
        numero_exterior,
        numero_interior,
        colonia,
        ciudad,
        estado,
        codigo_postal,
        referencias,
        es_principal
      FROM clientes.direcciones
      WHERE cliente_id = $1::uuid
      ORDER BY es_principal DESC, id ASC
    `,
    [cliente.id],
  );

  return rows;
}

export async function crearMiDireccion(db, usuarioId, payload = {}) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [
      usuarioId,
    ]);

    const cliente = await requireCliente(client, usuarioId, {
      forUpdate: true,
    });

    const countResult = await client.query(
      `SELECT COUNT(*)::int AS total FROM clientes.direcciones WHERE cliente_id = $1`,
      [cliente.id],
    );

    const esPrincipal =
      Boolean(payload.es_principal) ||
      Number(countResult.rows[0]?.total || 0) === 0;

    if (esPrincipal) {
      await client.query(
        `UPDATE clientes.direcciones SET es_principal = false WHERE cliente_id = $1`,
        [cliente.id],
      );
    }

    const { rows } = await client.query(
      `
        INSERT INTO clientes.direcciones (
          cliente_id,
          calle,
          numero_exterior,
          numero_interior,
          colonia,
          ciudad,
          estado,
          codigo_postal,
          referencias,
          es_principal
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        RETURNING *
      `,
      [
        cliente.id,
        String(payload.calle).trim(),
        nullableText(payload.numero_exterior),
        nullableText(payload.numero_interior),
        nullableText(payload.colonia),
        String(payload.ciudad).trim(),
        String(payload.estado).trim(),
        String(payload.codigo_postal).trim(),
        nullableText(payload.referencias),
        esPrincipal,
      ],
    );

    await client.query("COMMIT");
    return rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function actualizarMiDireccion(
  db,
  usuarioId,
  direccionId,
  payload = {},
) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [
      usuarioId,
    ]);

    const cliente = await requireCliente(client, usuarioId, {
      forUpdate: true,
    });

    const currentResult = await client.query(
      `
        SELECT *
        FROM clientes.direcciones
        WHERE id = $1::uuid AND cliente_id = $2::uuid
        FOR UPDATE
      `,
      [direccionId, cliente.id],
    );

    const current = currentResult.rows[0];
    if (!current) {
      throw modelError("Dirección no encontrada.", 404, "NOT_FOUND");
    }

    const cambiaUbicacion =
      payload.latitud !== undefined || payload.longitud !== undefined;
    const ubicacion = cambiaUbicacion
      ? normalizarUbicacion(payload.latitud, payload.longitud)
      : current;

    if (payload.es_principal === true) {
      await client.query(
        `UPDATE clientes.direcciones SET es_principal = false WHERE cliente_id = $1`,
        [cliente.id],
      );
    }

    const { rows } = await client.query(
      `
        UPDATE clientes.direcciones
        SET
          calle = $3,
          numero_exterior = $4,
          numero_interior = $5,
          colonia = $6,
          ciudad = $7,
          estado = $8,
          codigo_postal = $9,
          referencias = $10,
          es_principal = $11,
          latitud = $12,
          longitud = $13
        WHERE id = $1::uuid AND cliente_id = $2::uuid
        RETURNING *
      `,
      [
        direccionId,
        cliente.id,
        payload.calle === undefined
          ? current.calle
          : String(payload.calle).trim(),
        payload.numero_exterior === undefined
          ? current.numero_exterior
          : nullableText(payload.numero_exterior),
        payload.numero_interior === undefined
          ? current.numero_interior
          : nullableText(payload.numero_interior),
        payload.colonia === undefined
          ? current.colonia
          : nullableText(payload.colonia),
        payload.ciudad === undefined
          ? current.ciudad
          : String(payload.ciudad).trim(),
        payload.estado === undefined
          ? current.estado
          : String(payload.estado).trim(),
        payload.codigo_postal === undefined
          ? current.codigo_postal
          : String(payload.codigo_postal).trim(),
        payload.referencias === undefined
          ? current.referencias
          : nullableText(payload.referencias),
        payload.es_principal === true ? true : current.es_principal,
        ubicacion?.latitud ?? null,
        ubicacion?.longitud ?? null,
      ],
    );

    await client.query("COMMIT");
    return rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function establecerMiDireccionPrincipal(
  db,
  usuarioId,
  direccionId,
) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");
    const cliente = await requireCliente(client, usuarioId, {
      forUpdate: true,
    });

    const owned = await client.query(
      `SELECT id FROM clientes.direcciones WHERE id = $1::uuid AND cliente_id = $2::uuid`,
      [direccionId, cliente.id],
    );

    if (!owned.rows[0]) {
      throw modelError("Dirección no encontrada.", 404, "NOT_FOUND");
    }

    await client.query(
      `UPDATE clientes.direcciones SET es_principal = false WHERE cliente_id = $1`,
      [cliente.id],
    );

    const { rows } = await client.query(
      `
        UPDATE clientes.direcciones
        SET es_principal = true
        WHERE id = $1::uuid AND cliente_id = $2::uuid
        RETURNING *
      `,
      [direccionId, cliente.id],
    );

    await client.query("COMMIT");
    return rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function eliminarMiDireccion(db, usuarioId, direccionId) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");
    const cliente = await requireCliente(client, usuarioId, {
      forUpdate: true,
    });

    const { rows } = await client.query(
      `
        DELETE FROM clientes.direcciones
        WHERE id = $1::uuid AND cliente_id = $2::uuid
        RETURNING id, es_principal
      `,
      [direccionId, cliente.id],
    );

    const deleted = rows[0];
    if (!deleted) {
      throw modelError("Dirección no encontrada.", 404, "NOT_FOUND");
    }

    if (deleted.es_principal) {
      await client.query(
        `
          UPDATE clientes.direcciones
          SET es_principal = true
          WHERE id = (
            SELECT id
            FROM clientes.direcciones
            WHERE cliente_id = $1::uuid
            ORDER BY id ASC
            LIMIT 1
          )
        `,
        [cliente.id],
      );
    }

    await client.query("COMMIT");
    return deleted;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function obtenerMiCredito(db, usuarioId) {
  const cliente = await requireCliente(db, usuarioId);

  const [metricasResult, proximaCuotaResult, lastResult] = await Promise.all([
    db.query(
      `
        SELECT
          COUNT(DISTINCT c.id) FILTER (
            WHERE c.estado IN ('ACTIVO', 'EN_MORA', 'INCUMPLIDO')
          )::int AS creditos_activos,
          COUNT(DISTINCT c.id) FILTER (
            WHERE cc.saldo_pendiente > 0
                 AND cc.estado IN ('VENCIDA', 'PENDIENTE', 'PARCIAL')
              AND cc.fecha_vencimiento < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date
          )::int AS creditos_en_mora,
          COUNT(DISTINCT c.id) FILTER (
            WHERE c.estado = 'INCUMPLIDO'
          )::int AS creditos_incumplidos,
          COUNT(cc.id) FILTER (
            WHERE cc.saldo_pendiente > 0
              AND cc.estado IN ('VENCIDA', 'PENDIENTE', 'PARCIAL')
              AND cc.fecha_vencimiento < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date
          )::int AS cuotas_vencidas,
          COALESCE(
            SUM(cc.saldo_pendiente) FILTER (
              WHERE cc.saldo_pendiente > 0
                AND cc.estado IN ('VENCIDA', 'PENDIENTE', 'PARCIAL')
                AND cc.fecha_vencimiento < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date
            ),
            0
          )::numeric(12,2) AS total_vencido,
          COALESCE(
            MAX(
              GREATEST(
                (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date - cc.fecha_vencimiento,
                0
              )
            ) FILTER (
              WHERE cc.saldo_pendiente > 0
                AND cc.estado IN ('VENCIDA', 'PENDIENTE', 'PARCIAL')
                AND cc.fecha_vencimiento < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date
            ),
            0
          )::int AS dias_maximos_atraso
        FROM clientes.creditos c
        LEFT JOIN clientes.credito_cuotas cc
          ON cc.credito_id = c.id
        WHERE c.cliente_id = $1::uuid
      `,
      [cliente.id],
    ),
    db.query(
      `
        SELECT
          cc.id AS cuota_id,
          cc.credito_id,
          c.pedido_id,
          p.folio AS pedido_folio,
          cc.numero_cuota,
          cc.fecha_vencimiento AS proxima_fecha_pago,
          cc.saldo_pendiente AS monto_proximo_pago,
          c.frecuencia_pago,
          CASE
            WHEN cc.fecha_vencimiento < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date
              THEN 'VENCIDA'
            ELSE cc.estado::text
          END AS estado_cuota,
          (
            cc.fecha_vencimiento < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date
          ) AS pago_vencido,
          GREATEST(
            (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date - cc.fecha_vencimiento,
            0
          )::int AS dias_atraso
        FROM clientes.credito_cuotas cc
        JOIN clientes.creditos c ON c.id = cc.credito_id
        LEFT JOIN ventas.pedidos p ON p.id = c.pedido_id
        WHERE c.cliente_id = $1::uuid
          AND c.estado IN ('ACTIVO', 'EN_MORA', 'INCUMPLIDO')
          AND cc.saldo_pendiente > 0
          AND cc.estado IN ('VENCIDA', 'PENDIENTE', 'PARCIAL')
        ORDER BY
          CASE
            WHEN cc.fecha_vencimiento < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date THEN 0
            ELSE 1
          END,
          cc.fecha_vencimiento,
          cc.numero_cuota
        LIMIT 1
      `,
      [cliente.id],
    ),
    db.query(
      `
        SELECT
          id,
          credito_id,
          cuota_id,
          fecha,
          tipo,
          descripcion,
          monto,
          saldo_resultante,
          metodo_pago
        FROM clientes.movimientos_credito
        WHERE cliente_id = $1::uuid
        ORDER BY fecha DESC, id DESC
        LIMIT 1
      `,
      [cliente.id],
    ),
  ]);

  const metricas = metricasResult.rows[0] || {};
  const proximaCuota = proximaCuotaResult.rows[0] || {};

  const limite = Number(cliente.limite_credito || 0);
  const saldo = Number(cliente.saldo_deudor || 0);
  const disponible = Math.max(limite - saldo, 0);
  const cuotasVencidas = Number(metricas.cuotas_vencidas || 0);
  const totalVencido = Number(metricas.total_vencido || 0);
  const creditosEnMora = Number(metricas.creditos_en_mora || 0);
  const creditosIncumplidos = Number(metricas.creditos_incumplidos || 0);
  const habilitado = cliente.tiene_credito === true;

  let estado = "AL_CORRIENTE";
  if (!habilitado) estado = "SIN_CREDITO";
  else if (saldo <= 0) estado = "SIN_ADEUDO";
  else if (creditosIncumplidos > 0) estado = "INCUMPLIDO";
  else if (creditosEnMora > 0 || cuotasVencidas > 0) estado = "EN_MORA";
  else if (disponible <= 0) estado = "AL_LIMITE";

  return {
    cliente_id: cliente.id,
    cliente_nombre: [
      cliente.nombres,
      cliente.apellido_paterno,
      cliente.apellido_materno,
    ]
      .filter(Boolean)
      .join(" "),
    habilitado,
    limite,
    limite_credito: limite,
    saldo_deudor: saldo,
    credito_disponible: disponible,
    porcentaje_utilizado:
      limite > 0 ? Math.round((saldo / limite) * 10000) / 100 : 0,
    estado,
    puede_comprar:
      habilitado &&
      disponible > 0 &&
      creditosIncumplidos === 0 &&
      creditosEnMora === 0 &&
      cuotasVencidas === 0,
    puede_apartar: cliente.puede_apartar === true,
    fecha_activacion: cliente.fecha_activacion_credito,
    ultima_actualizacion: cliente.fecha_actualizacion_credito,
    proxima_fecha_pago: proximaCuota.proxima_fecha_pago || null,
    monto_proximo_pago:
      proximaCuota.monto_proximo_pago === null ||
      proximaCuota.monto_proximo_pago === undefined
        ? null
        : Number(proximaCuota.monto_proximo_pago),
    proximo_pago_detalle: proximaCuota.proxima_fecha_pago
      ? {
          credito_id: proximaCuota.credito_id || null,
          pedido_id: proximaCuota.pedido_id || null,
          pedido_folio: proximaCuota.pedido_folio || null,
          cuota_id: proximaCuota.cuota_id || null,
          numero_cuota: Number(proximaCuota.numero_cuota || 0),
          fecha_vencimiento: proximaCuota.proxima_fecha_pago,
          monto_pendiente: Number(proximaCuota.monto_proximo_pago || 0),
          frecuencia_pago: proximaCuota.frecuencia_pago || null,
          estado: proximaCuota.estado_cuota || null,
          vencido: proximaCuota.pago_vencido === true,
          dias_atraso: Number(proximaCuota.dias_atraso || 0),
        }
      : null,
    pagos_vencidos: cuotasVencidas,
    cuotas_vencidas: cuotasVencidas,
    total_vencido: totalVencido,
    dias_maximos_atraso: Number(metricas.dias_maximos_atraso || 0),
    creditos_activos: Number(metricas.creditos_activos || 0),
    creditos_en_mora: creditosEnMora,
    creditos_incumplidos: creditosIncumplidos,
    ultimo_movimiento: lastResult.rows[0] || null,
  };
}

export async function listarMisMovimientosCredito(
  db,
  usuarioId,
  { limit = 20, offset = 0 } = {},
) {
  const cliente = await requireCliente(db, usuarioId);
  const safeLimit = positiveLimit(limit);
  const safeOffsetValue = safeOffset(offset);

  const countResult = await db.query(
    `SELECT COUNT(*)::int AS total FROM clientes.movimientos_credito WHERE cliente_id = $1`,
    [cliente.id],
  );

  const { rows } = await db.query(
    `
      SELECT
        mc.id,
        mc.credito_id,
        mc.cuota_id,
        mc.pedido_id,
        p.folio AS pedido_folio,
        mc.pago_id,
        mc.fecha,
        LOWER(mc.tipo) AS tipo,
        mc.descripcion,
        mc.monto,
        mc.saldo_anterior,
        mc.saldo_resultante AS "saldoResultante",
        mc.metodo_pago,
        mc.referencia_externa,
        mc.observaciones
      FROM clientes.movimientos_credito mc
      LEFT JOIN ventas.pedidos p ON p.id = mc.pedido_id
      WHERE mc.cliente_id = $1::uuid
      ORDER BY mc.fecha DESC, mc.id DESC
      LIMIT $2 OFFSET $3
    `,
    [cliente.id, safeLimit, safeOffsetValue],
  );

  const total = Number(countResult.rows[0]?.total || 0);
  return {
    items: rows,
    total,
    limit: safeLimit,
    offset: safeOffsetValue,
    hasMore: safeOffsetValue + rows.length < total,
  };
}

export async function listarMisCreditos(
  db,
  usuarioId,
  { estado = null, limit = 50, offset = 0 } = {},
) {
  const cliente = await requireCliente(db, usuarioId);

  return obtenerCreditosCliente(db, cliente.id, {
    estado: estado ? String(estado).trim().toUpperCase() : null,
    limit: positiveLimit(limit, 50),
    offset: safeOffset(offset),
  });
}

async function requireOwnedCredito(db, usuarioId, creditoId) {
  const cliente = await requireCliente(db, usuarioId);
  const { rows } = await db.query(
    `
      SELECT c.id, c.pedido_id
      FROM clientes.creditos c
      WHERE c.id = $1::uuid
        AND c.cliente_id = $2::uuid
      LIMIT 1
    `,
    [creditoId, cliente.id],
  );

  if (!rows[0]) return null;
  return { cliente, credito: rows[0] };
}

export async function obtenerMiCreditoDetalle(db, usuarioId, creditoId) {
  const owned = await requireOwnedCredito(db, usuarioId, creditoId);
  if (!owned) return null;

  const { rows: creditRows } = await db.query(
    `
      SELECT *
      FROM clientes.v_creditos_resumen
      WHERE credito_id = $1::uuid
        AND cliente_id = $2::uuid
      LIMIT 1
    `,
    [creditoId, owned.cliente.id],
  );

  const credito = creditRows[0];
  if (!credito) return null;

  let pedido = null;
  if (credito.pedido_id) {
    const { rows } = await db.query(
      `
        SELECT
          id,
          folio,
          cliente_id,
          tipo,
          estado,
          total,
          fecha_creacion,
          tipo_entrega,
          metodo_pago_solicitado
        FROM ventas.v_pedidos_resumen
        WHERE id = $1::uuid
          AND cliente_id = $2::uuid
        LIMIT 1
      `,
      [credito.pedido_id, owned.cliente.id],
    );
    pedido = rows[0] ? { pedido: rows[0] } : null;
  }

  return { credito, pedido };
}

export async function listarMisCuotasCredito(
  db,
  usuarioId,
  creditoId,
  { limit = 12, offset = 0 } = {},
) {
  const owned = await requireOwnedCredito(db, usuarioId, creditoId);
  if (!owned) return null;

  const safeLimit = positiveLimit(limit, 12);
  const safeOffsetValue = safeOffset(offset);
  const countResult = await db.query(
    `SELECT COUNT(*)::int AS total FROM clientes.credito_cuotas WHERE credito_id = $1::uuid`,
    [creditoId],
  );
  const { rows } = await db.query(
    `
      SELECT
        id,
        credito_id,
        numero_cuota,
        fecha_vencimiento,
        monto_programado,
        monto_pagado,
        monto_condonado,
        saldo_pendiente,
        fecha_pago_completo,
        CASE
          WHEN saldo_pendiente > 0
            AND estado IN ('VENCIDA', 'PENDIENTE', 'PARCIAL')
            AND fecha_vencimiento < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date
            THEN 'VENCIDA'
          ELSE estado::text
        END AS estado
      FROM clientes.credito_cuotas
      WHERE credito_id = $1::uuid
      ORDER BY numero_cuota ASC
      LIMIT $2 OFFSET $3
    `,
    [creditoId, safeLimit, safeOffsetValue],
  );
  const total = Number(countResult.rows[0]?.total || 0);
  return { items: rows, total, limit: safeLimit, offset: safeOffsetValue, hasMore: safeOffsetValue + rows.length < total };
}

export async function listarMisPagosCredito(
  db,
  usuarioId,
  creditoId,
  { limit = 4, offset = 0 } = {},
) {
  const owned = await requireOwnedCredito(db, usuarioId, creditoId);
  if (!owned) return null;

  const safeLimit = positiveLimit(limit, 4);
  const safeOffsetValue = safeOffset(offset);
  const countResult = await db.query(
    `SELECT COUNT(*)::int AS total FROM ventas.pagos WHERE credito_id = $1::uuid`,
    [creditoId],
  );
  const { rows } = await db.query(
    `
      SELECT
        p.id,
        p.pedido_id,
        p.credito_id,
        p.monto,
        p.metodo,
        p.referencia_externa,
        p.fecha_pago,
        p.concepto,
        p.estado,
        p.usuario_id,
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'aplicacion_id', ap.id,
              'cuota_id', ap.cuota_id,
              'numero_cuota', cc.numero_cuota,
              'fecha_vencimiento', cc.fecha_vencimiento,
              'monto_aplicado', ap.monto_aplicado,
              'fecha_aplicacion', ap.fecha_aplicacion
            ) ORDER BY cc.numero_cuota ASC, ap.fecha_aplicacion ASC, ap.id ASC
          ) FILTER (WHERE ap.id IS NOT NULL),
          '[]'::jsonb
        ) AS aplicaciones
      FROM ventas.pagos p
      LEFT JOIN clientes.credito_aplicaciones_pago ap ON ap.pago_id = p.id
      LEFT JOIN clientes.credito_cuotas cc ON cc.id = ap.cuota_id
      WHERE p.credito_id = $1::uuid
      GROUP BY p.id
      ORDER BY p.fecha_pago DESC, p.id DESC
      LIMIT $2 OFFSET $3
    `,
    [creditoId, safeLimit, safeOffsetValue],
  );
  const total = Number(countResult.rows[0]?.total || 0);
  return { items: rows, total, limit: safeLimit, offset: safeOffsetValue, hasMore: safeOffsetValue + rows.length < total };
}

export async function listarMisMovimientosCreditoPorCredito(
  db,
  usuarioId,
  creditoId,
  { limit = 4, offset = 0 } = {},
) {
  const owned = await requireOwnedCredito(db, usuarioId, creditoId);
  if (!owned) return null;

  const safeLimit = positiveLimit(limit, 4);
  const safeOffsetValue = safeOffset(offset);
  const countResult = await db.query(
    `SELECT COUNT(*)::int AS total FROM clientes.movimientos_credito WHERE credito_id = $1::uuid`,
    [creditoId],
  );
  const { rows } = await db.query(
    `
      SELECT
        id, cliente_id, pedido_id, pago_id, credito_id, cuota_id,
        fecha, tipo, descripcion, monto, saldo_anterior, saldo_resultante,
        metodo_pago, referencia_externa, observaciones, created_at
      FROM clientes.movimientos_credito
      WHERE credito_id = $1::uuid
      ORDER BY fecha DESC, id DESC
      LIMIT $2 OFFSET $3
    `,
    [creditoId, safeLimit, safeOffsetValue],
  );
  const total = Number(countResult.rows[0]?.total || 0);
  return { items: rows, total, limit: safeLimit, offset: safeOffsetValue, hasMore: safeOffsetValue + rows.length < total };
}

export async function listarMisPedidos(
  db,
  usuarioId,
  { tipo = "PEDIDOS", estado = null, limit = 20, offset = 0 } = {},
) {
  const cliente = await requireCliente(db, usuarioId);
  const safeLimit = positiveLimit(limit);
  const safeOffsetValue = safeOffset(offset);
  const esApartado = String(tipo).toUpperCase() === "APARTADOS";
  const estadoNormalizado = estado ? String(estado).trim().toUpperCase() : null;

  const tipoCondition = esApartado
    ? `vpr.tipo = 'APARTADO'`
    : `vpr.tipo IN ('WEB', 'PUNTO_VENTA')`;

  const params = [cliente.id, estadoNormalizado];
  const where = `
    vpr.cliente_id = $1::uuid
    AND ${tipoCondition}
    AND ($2::text IS NULL OR vpr.estado::text = $2)
  `;

  const countResult = await db.query(
    `SELECT COUNT(*)::int AS total FROM ventas.v_pedidos_resumen vpr WHERE ${where}`,
    params,
  );

  const { rows } = await db.query(
    `
      SELECT
        vpr.*,
        (
          SELECT COALESCE(SUM(d.cantidad), 0)::int
          FROM ventas.detalles_pedido d
          WHERE d.pedido_id = vpr.id
        ) AS items_count,
        CASE
          WHEN EXISTS (SELECT 1 FROM clientes.creditos cr WHERE cr.pedido_id = vpr.id)
            THEN 'FINANCIADO'
          ELSE (
            SELECT pg.estado::text
            FROM ventas.pagos pg
            WHERE pg.pedido_id = vpr.id
            ORDER BY pg.fecha_pago DESC, pg.id DESC
            LIMIT 1
          )
        END AS pago_estado
      FROM ventas.v_pedidos_resumen vpr
      WHERE ${where}
      ORDER BY vpr.fecha_creacion DESC, vpr.folio DESC
      LIMIT $3 OFFSET $4
    `,
    [...params, safeLimit, safeOffsetValue],
  );

  const total = Number(countResult.rows[0]?.total || 0);
  return {
    items: rows,
    total,
    limit: safeLimit,
    offset: safeOffsetValue,
    hasMore: safeOffsetValue + rows.length < total,
  };
}

export async function listarMisPagosPedido(
  db,
  usuarioId,
  pedidoId,
  { limit = 4, offset = 0 } = {},
) {
  const cliente = await requireCliente(db, usuarioId);
  const ownership = await db.query(
    `SELECT id FROM ventas.pedidos WHERE id = $1::uuid AND cliente_id = $2::uuid LIMIT 1`,
    [pedidoId, cliente.id],
  );
  if (!ownership.rows[0]) return null;

  const safeLimit = positiveLimit(limit, 4);
  const safeOffsetValue = safeOffset(offset);
  const countResult = await db.query(
    `SELECT COUNT(*)::int AS total FROM ventas.pagos WHERE pedido_id = $1::uuid`,
    [pedidoId],
  );
  const { rows } = await db.query(
    `
      SELECT id, pedido_id, monto, metodo, referencia_externa, fecha_pago, concepto, estado
      FROM ventas.pagos
      WHERE pedido_id = $1::uuid
      ORDER BY fecha_pago DESC, id DESC
      LIMIT $2 OFFSET $3
    `,
    [pedidoId, safeLimit, safeOffsetValue],
  );
  const total = Number(countResult.rows[0]?.total || 0);
  return { items: rows, total, limit: safeLimit, offset: safeOffsetValue, hasMore: safeOffsetValue + rows.length < total };
}

export async function obtenerMiPedido(db, usuarioId, pedidoId, { pagosLimit = 4 } = {}) {
  const cliente = await requireCliente(db, usuarioId);

  const pedidoResult = await db.query(
    `
      SELECT *
      FROM ventas.v_pedidos_resumen
      WHERE id = $1::uuid AND cliente_id = $2::uuid
      LIMIT 1
    `,
    [pedidoId, cliente.id],
  );

  const pedido = pedidoResult.rows[0];
  if (!pedido) return null;

  const detallesResult = await db.query(
    `
      SELECT
        d.id,
        d.pedido_id,
        d.variante_id,
        d.cantidad,
        d.precio_unitario,
        d.importe,
        v.producto_id,
        v.sku,
        v.codigo_barras,
        p.nombre AS producto_nombre,
        p.descripcion AS producto_descripcion,
        t.nombre AS talla_nombre,
        c.nombre AS color_nombre,
        c.hex AS color_hex,
        (
          SELECT pi.url
          FROM inventario.producto_imagenes pi
          WHERE pi.producto_id = p.id
          ORDER BY pi.es_principal DESC, pi.orden ASC, pi.created_at ASC
          LIMIT 1
        ) AS imagen_principal
      FROM ventas.detalles_pedido d
      JOIN inventario.variantes_producto v ON v.id = d.variante_id
      JOIN inventario.productos p ON p.id = v.producto_id
      LEFT JOIN inventario.tallas t ON t.id = v.talla_id
      LEFT JOIN inventario.colores c ON c.id = v.color_id
      WHERE d.pedido_id = $1::uuid
      ORDER BY p.nombre ASC
    `,
    [pedidoId],
  );

  const pagosData = await listarMisPagosPedido(db, usuarioId, pedidoId, {
    limit: pagosLimit,
    offset: 0,
  });

  const direccionResult = await db.query(
    `
      SELECT
        id,
        nombre_destinatario,
        telefono,
        calle,
        numero_exterior,
        numero_interior,
        colonia,
        ciudad,
        estado,
        codigo_postal,
        referencias
      FROM ventas.direcciones_pedido
      WHERE pedido_id = $1::uuid
      LIMIT 1
    `,
    [pedidoId],
  );

  pedido.direccion = direccionResult.rows[0] || null;

  const horasReserva =
    pedido.tipo === "WEB" && pedido.estado === "PENDIENTE" ? await getHorasReservaWeb(db) : 0;
  pedido.fecha_limite_pago =
    horasReserva > 0
      ? new Date(new Date(pedido.fecha_creacion).getTime() + horasReserva * 3_600_000).toISOString()
      : null;

  const creditoResult = await db.query(
    `
      SELECT
        id AS credito_id,
        estado::text AS credito_estado,
        monto_financiado,
        saldo_pendiente
      FROM clientes.creditos
      WHERE pedido_id = $1::uuid
        AND cliente_id = $2::uuid
      LIMIT 1
    `,
    [pedidoId, cliente.id],
  );

  return {
    pedido,
    detalles: detallesResult.rows,
    pagos: pagosData?.items ?? [],
    pagos_pagination: pagosData ?? { total: 0, limit: pagosLimit, offset: 0, hasMore: false },
    credito: creditoResult.rows[0] || null,
  };
}

/** La clienta avisa que ya transfirió. El pago sigue pendiente hasta que el panel lo confirma. */
export async function avisarMiTransferencia(db, usuarioId, pedidoId, rastreo) {
  const cliente = await requireCliente(db, usuarioId);
  const { rows: pedidos } = await db.query(
    `SELECT id, folio FROM ventas.pedidos
     WHERE id = $1::uuid AND cliente_id = $2::uuid AND tipo = 'WEB'`,
    [pedidoId, cliente.id],
  );
  if (!pedidos[0]) throw modelError("Pedido no encontrado.", 404, "NOT_FOUND");

  const { rows } = await db.query(
    `
      UPDATE ventas.pagos pg
      SET referencia_externa =
        CASE WHEN pg.concepto = 'ENGANCHE_CREDITO' THEN 'ENG-CRED-WEB-' ELSE 'PED-' END
        || p.folio || ' · Rastreo ' || $2::text
      FROM ventas.pedidos p
      WHERE p.id = pg.pedido_id
        AND p.id = $1::uuid
        AND p.estado = 'PENDIENTE'
        AND pg.estado = 'PENDIENTE'
        AND pg.metodo = 'TRANSFERENCIA'
      RETURNING pg.referencia_externa
    `,
    [pedidoId, rastreo],
  );
  if (!rows[0])
    throw modelError("Este pedido no tiene una transferencia pendiente.", 409, "CONFLICT");
  return rows[0];
}

export async function obtenerMisCredenciales(db, usuarioId) {
  const { rows } = await db.query(
    `SELECT id, email, password_hash FROM seguridad.usuarios WHERE id = $1::uuid AND activo = true`,
    [usuarioId],
  );
  return rows[0] || null;
}

/** Un trigger de la base cierra todas las sesiones al cambiar la contraseña. */
export async function cambiarMiContrasena(db, usuarioId, nueva) {
  await db.query(
    `UPDATE seguridad.usuarios SET password_hash = $2 WHERE id = $1::uuid`,
    [usuarioId, await bcrypt.hash(nueva, 10)],
  );
}
