import crypto from "node:crypto";
import {
  crearCreditoEnTransaccion,
  obtenerParametrosCredito,
} from "./credito.model.js";
import { calcularCupon } from "./checkout.model.js";
import { enriquecerCorte, exigirCorteAbierto } from "./corteCaja.model.js";
import { calcularPlanCredito } from "../services/credito.service.js";
import {
  normalizeStockItems,
  lockVariantesForUpdate,
  assertStockDisponible,
} from "./stock.model.js";
import {
  validarIdempotencyKey,
  validarPayloadCreditoPOS,
} from "../validators/credito.validator.js";

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }

  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }

  return JSON.stringify(value);
}

function buildPosRequestHash(payload) {
  return crypto
    .createHash("sha256")
    .update(stableStringify(payload))
    .digest("hex");
}

function toMoney(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 100) / 100;
}

function toInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) ? n : fallback;
}

async function getMetodoPagoPOS(client, metodo) {
  const { rows } = await client.query(
    `
      SELECT
        codigo,
        nombre,
        activo_pos,
        requiere_referencia,
        permite_cambio,
        requiere_confirmacion_manual,
        es_credito
      FROM configuracion.metodos_pago
      WHERE codigo = $1
      LIMIT 1;
    `,
    [metodo],
  );

  return rows[0] || null;
}

export async function crearVentaPOS(
  db,
  {
    cliente_id = null,
    vendedor_id,
    items,
    descuento = 0,
    costo_envio = 0,
    cupon_codigo = null,
    metodo_pago,
    referencia_externa = null,
    credito = null,
    idempotency_key = null,
    posConfig = {},
  },
) {
  if (!Array.isArray(items) || items.length === 0) {
    const error = new Error("items requerido");
    error.code = "VALIDATION";
    throw error;
  }

  if (!metodo_pago) {
    const error = new Error("metodo_pago requerido");
    error.code = "VALIDATION";
    throw error;
  }

  const config = {
    permitirVentaSinCliente: true,
    permitirDescuentosManuales: true,
    descuentoManualMaximoPercent: 20,
    requerirCorteAbierto: true,
    metodoPagoDefault: "EFECTIVO",
    ...posConfig,
  };

  const metodoPagoFinal = String(metodo_pago || config.metodoPagoDefault)
    .trim()
    .toUpperCase();
  const idempotencyKey = validarIdempotencyKey(idempotency_key);

  if (!idempotencyKey) {
    const error = new Error(
      "Idempotency-Key es requerido para registrar una venta POS.",
    );
    error.code = "VALIDATION";
    throw error;
  }

  const idempotencyHash = buildPosRequestHash({
        cliente_id,
        vendedor_id,
        items,
        descuento,
        costo_envio,
        cupon_codigo,
        metodo_pago: metodoPagoFinal,
      referencia_externa,
      credito,
    });
  const client = await db.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [
      vendedor_id ? String(vendedor_id) : "",
    ]);

    {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`${vendedor_id}:${idempotencyKey}`],
      );

      const { rows: existingRows } = await client.query(
        `
          SELECT p.*
          FROM ventas.pedidos p
          WHERE p.vendedor_id = $1::uuid
            AND p.idempotency_key = $2
          LIMIT 1
        `,
        [vendedor_id, idempotencyKey],
      );

      if (existingRows[0]) {
        const existing = existingRows[0];

        if (
          existing.idempotency_hash &&
          existing.idempotency_hash !== idempotencyHash
        ) {
          const error = new Error(
            "La llave de idempotencia ya fue utilizada con un payload diferente.",
          );
          error.code = "CONFLICT";
          throw error;
        }

        const { rows: creditRows } = await client.query(
          `SELECT * FROM clientes.creditos WHERE pedido_id = $1::uuid LIMIT 1`,
          [existing.id],
        );
        const existingCredit = creditRows[0] || null;
        let cuotas = [];
        let enganchePago = null;

        if (existingCredit) {
          const { rows } = await client.query(
            `
              SELECT *
              FROM clientes.credito_cuotas
              WHERE credito_id = $1::uuid
              ORDER BY numero_cuota
            `,
            [existingCredit.id],
          );
          cuotas = rows;

          const { rows: downPaymentRows } = await client.query(
            `
              SELECT *
              FROM ventas.pagos
              WHERE credito_id = $1::uuid
                AND concepto = 'ENGANCHE_CREDITO'
                AND estado = 'CONFIRMADO'
              ORDER BY fecha_pago, id
              LIMIT 1
            `,
            [existingCredit.id],
          );
          enganchePago = downPaymentRows[0] || null;
        }

        await client.query("COMMIT");
        return {
          ...existing,
          credito: existingCredit,
          cuotas,
          enganche_pago: enganchePago,
          idempotent_replay: true,
        };
      }
    }

    if (!config.permitirVentaSinCliente && !cliente_id) {
      const error = new Error(
        "La configuración actual requiere seleccionar un cliente para vender.",
      );
      error.code = "VALIDATION";
      throw error;
    }

    if (!config.permitirDescuentosManuales && Number(descuento || 0) > 0) {
      const error = new Error(
        "Los descuentos manuales están desactivados en POS.",
      );
      error.code = "VALIDATION";
      throw error;
    }

    if (config.requerirCorteAbierto) {
      await exigirCorteAbierto(
        client,
        vendedor_id,
        "Debes abrir turno/corte antes de vender.",
      );
    }

    const metodoPagoConfig = await getMetodoPagoPOS(client, metodoPagoFinal);

    if (!metodoPagoConfig || metodoPagoConfig.activo_pos !== true) {
      const error = new Error(
        "El método de pago seleccionado no está activo para POS.",
      );
      error.code = "VALIDATION";
      throw error;
    }

    const esPagoCredito = metodoPagoConfig.es_credito === true;

    if (esPagoCredito && !cliente_id) {
      const error = new Error(
        "Para vender a crédito debes seleccionar un cliente.",
      );
      error.code = "VALIDATION";
      throw error;
    }

    if (!esPagoCredito && credito) {
      const error = new Error(
        "El bloque credito solo puede enviarse con CREDITO_TIENDA.",
      );
      error.code = "VALIDATION";
      throw error;
    }

    if (
      !esPagoCredito &&
      metodoPagoConfig.requiere_referencia === true &&
      !String(referencia_externa || "").trim()
    ) {
      const error = new Error("Este método de pago requiere referencia.");
      error.code = "VALIDATION";
      throw error;
    }

    const creditoInput = esPagoCredito
      ? validarPayloadCreditoPOS(credito)
      : null;

    const compactItems = normalizeStockItems(items);
    const variantesMap = await lockVariantesForUpdate(
      client,
      compactItems.map((item) => item.variante_id),
    );

    if (variantesMap.size !== compactItems.length) {
      const faltantes = compactItems
        .filter((item) => !variantesMap.has(item.variante_id))
        .map((item) => item.variante_id);
      const error = new Error(`Variante no encontrada: ${faltantes.join(", ")}`);
      error.code = "NOT_FOUND";
      throw error;
    }

    const normalizedItems = compactItems.map((item) => {
      const variante = variantesMap.get(item.variante_id);
      assertStockDisponible(variante, item.cantidad);

      // El precio de venta es autoridad del backend. El frontend no puede
      // sobrescribirlo modificando el payload HTTP.
      const precioUnitario = toMoney(variante.precio_venta);

      if (precioUnitario <= 0) {
        const error = new Error(
          `La variante ${item.variante_id} no tiene un precio de venta válido.`,
        );
        error.code = "VALIDATION";
        throw error;
      }

      return {
        variante_id: item.variante_id,
        cantidad: item.cantidad,
        precio_unitario: precioUnitario,
      };
    });

    const subtotal = toMoney(
      normalizedItems.reduce(
        (sum, item) => sum + item.precio_unitario * item.cantidad,
        0,
      ),
    );
    const descuentoManual = toMoney(descuento || 0);
    const envioNum = toMoney(costo_envio || 0);

    if (descuentoManual < 0) {
      const error = new Error("El descuento no puede ser negativo.");
      error.code = "VALIDATION";
      throw error;
    }

    const descuentoMaximo = toMoney(
      subtotal * (Number(config.descuentoManualMaximoPercent || 0) / 100),
    );

    if (descuentoManual > descuentoMaximo) {
      const error = new Error(
        `El descuento excede el máximo permitido (${config.descuentoManualMaximoPercent}%).`,
      );
      error.code = "VALIDATION";
      throw error;
    }

    const cupon = await calcularCupon(
      client,
      cupon_codigo,
      subtotal,
      cliente_id,
      { canal: "POS" },
    );

    if (cupon.cupon_id && descuentoManual > 0 && !cupon.acumulable) {
      const error = new Error(
        "Este cupón no se puede combinar con un descuento manual.",
      );
      error.code = "VALIDATION";
      throw error;
    }

    const descNum = Math.min(
      toMoney(descuentoManual + cupon.descuento),
      subtotal,
    );
    const total = toMoney(subtotal - descNum + envioNum);

    if (total <= 0) {
      const error = new Error("El total de la venta debe ser mayor a 0.");
      error.code = "VALIDATION";
      throw error;
    }

    let planCredito = null;

    if (esPagoCredito) {
      const parametrosCredito = await obtenerParametrosCredito(client);
      planCredito = calcularPlanCredito({
        totalCompra: total,
        enganche: creditoInput.enganche,
        plazoMeses: creditoInput.plazo_meses,
        frecuenciaPago: creditoInput.frecuencia_pago,
        configuracion: parametrosCredito,
      });
    }

    const { rows: pedidoRows } = await client.query(
      `
        INSERT INTO ventas.pedidos (
          cliente_id,
          vendedor_id,
          tipo,
          estado,
          subtotal,
          descuento,
          costo_envio,
          total,
          cupon_id,
          metodo_pago_solicitado,
          idempotency_key,
          idempotency_hash
        )
        VALUES (
          $1, $2, 'PUNTO_VENTA', 'PENDIENTE',
          $3, $4, $5, $6, $7, $8, $9, $10
        )
        RETURNING *
      `,
      [
        cliente_id,
        vendedor_id,
        subtotal,
        descNum,
        envioNum,
        total,
        cupon.cupon_id,
        metodoPagoFinal,
        idempotencyKey,
        idempotencyHash,
      ],
    );

    const pedido = pedidoRows[0];

    for (const item of normalizedItems) {
      await client.query(
        `
          INSERT INTO ventas.detalles_pedido (
            pedido_id,
            variante_id,
            cantidad,
            precio_unitario
          )
          VALUES ($1, $2, $3, $4)
        `,
        [pedido.id, item.variante_id, item.cantidad, item.precio_unitario],
      );

      const { rows: stockRows } = await client.query(
        `
          UPDATE inventario.variantes_producto
          SET
            stock_fisico = stock_fisico - $2,
            updated_at = now()
          WHERE id = $1::uuid
            AND (stock_fisico - stock_apartado) >= $2
          RETURNING id, stock_fisico, stock_apartado
        `,
        [item.variante_id, item.cantidad],
      );

      if (stockRows.length === 0) {
        const error = new Error(
          `No se pudo descontar stock de la variante ${item.variante_id}.`,
        );
        error.code = "STOCK";
        throw error;
      }

      await client.query(
        `
          INSERT INTO inventario.movimientos (
            variante_id,
            usuario_id,
            cantidad,
            motivo,
            tipo
          )
          VALUES ($1, $2, $3, $4, 'SALIDA')
        `,
        [
          item.variante_id,
          vendedor_id,
          -Math.abs(item.cantidad),
          `VENTA POS folio ${pedido.folio}`,
        ],
      );
    }

    let creditoResult = null;

    if (esPagoCredito) {
      creditoResult = await crearCreditoEnTransaccion(client, {
        clienteId: cliente_id,
        pedidoId: pedido.id,
        plan: planCredito,
        origen: "POS",
        usuarioId: vendedor_id,
        pagoEnganche:
          planCredito.enganche > 0
            ? {
                metodo: creditoInput.metodo_enganche,
                referenciaExterna: creditoInput.referencia_enganche,
                canal: "POS",
              }
            : null,
      });
    } else {
      await client.query(
        `
          INSERT INTO ventas.pagos (
            pedido_id,
            monto,
            metodo,
            referencia_externa,
            concepto,
            estado,
            usuario_id
          )
          VALUES (
            $1, $2, $3::public.metodo_pago_enum, $4,
            'PAGO_TOTAL', 'CONFIRMADO', $5
          )
        `,
        [
          pedido.id,
          total,
          metodoPagoFinal,
          referencia_externa || null,
          vendedor_id,
        ],
      );
    }

    const { rows: finalRows } = await client.query(
      `
        UPDATE ventas.pedidos
        SET estado = 'PAGADO'
        WHERE id = $1::uuid
        RETURNING *
      `,
      [pedido.id],
    );

    await client.query("COMMIT");

    return {
      ...finalRows[0],
      credito: creditoResult?.credito || null,
      cuotas: creditoResult?.cuotas || [],
      enganche_pago: creditoResult?.enganche_pago || null,
      elegibilidad_credito: creditoResult?.elegibilidad || null,
      idempotent_replay: false,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
/** Calcula el descuento de un cupón sobre el carrito, sin registrar nada. */
export async function validarCuponPOS(
  db,
  { codigo, items, cliente_id = null },
) {
  if (!String(codigo || "").trim()) {
    const error = new Error("Escribe el código del cupón.");
    error.code = "VALIDATION";
    throw error;
  }

  const compactItems = normalizeStockItems(items);
  const { rows } = await db.query(
    `
      SELECT id, precio_venta
      FROM inventario.variantes_producto
      WHERE id = ANY($1::uuid[]) AND activo = true
    `,
    [compactItems.map((item) => item.variante_id)],
  );
  const precios = new Map(
    rows.map((row) => [String(row.id), Number(row.precio_venta)]),
  );

  if (precios.size !== compactItems.length) {
    const error = new Error("Uno de los productos ya no está disponible.");
    error.code = "VALIDATION";
    throw error;
  }

  const subtotal = toMoney(
    compactItems.reduce(
      (sum, item) => sum + precios.get(item.variante_id) * item.cantidad,
      0,
    ),
  );
  const cupon = await calcularCupon(db, codigo, subtotal, cliente_id, {
    canal: "POS",
  });

  return {
    codigo: cupon.codigo,
    acumulable: cupon.acumulable,
    subtotal,
    descuento: cupon.descuento,
  };
}

export async function cancelarVentaPOS(
  db,
  {
    pedido_id,
    usuario_id,
    motivo,
    metodo_reembolso = null,
    referencia_reembolso = null,
    puede_reembolsar_cualquier_venta = false,
  },
) {
  const motivoFinal = String(motivo || "").trim();

  if (motivoFinal.length < 3) {
    const error = new Error("El motivo de cancelación/devolución es requerido.");
    error.code = "VALIDATION";
    throw error;
  }

  const client = await db.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [
      usuario_id ? String(usuario_id) : "",
    ]);

    await exigirCorteAbierto(
      client,
      usuario_id,
      "Debes tener un corte de caja abierto para registrar una devolución POS.",
    );

    const { rows: pedidoRows } = await client.query(
      `
        SELECT id, folio, tipo, estado, total, vendedor_id
        FROM ventas.pedidos
        WHERE id = $1::uuid
        FOR UPDATE
      `,
      [pedido_id],
    );

    const pedido = pedidoRows[0];

    if (!pedido) {
      const error = new Error("Venta POS no encontrada.");
      error.code = "NOT_FOUND";
      throw error;
    }

    if (pedido.tipo !== "PUNTO_VENTA") {
      const error = new Error("El pedido indicado no corresponde a una venta POS.");
      error.code = "VALIDATION";
      throw error;
    }

    if (["CANCELADO", "DEVUELTO"].includes(String(pedido.estado))) {
      const error = new Error("La venta ya fue cancelada o devuelta.");
      error.code = "CONFLICT";
      throw error;
    }

    const ventaPropia =
      Boolean(usuario_id) &&
      Boolean(pedido.vendedor_id) &&
      String(pedido.vendedor_id) === String(usuario_id);

    if (!ventaPropia && !puede_reembolsar_cualquier_venta) {
      const error = new Error(
        "Esta venta fue realizada por otro cajero. Necesitas el permiso para devolver ventas de cualquier cajero.",
      );
      error.code = "REFUND_SCOPE_FORBIDDEN";
      error.vendedor_id = pedido.vendedor_id ?? null;
      throw error;
    }

    if (pedido.estado !== "PAGADO") {
      const error = new Error(
        `Solo se pueden devolver ventas POS pagadas. Estado actual: ${pedido.estado}`,
      );
      error.code = "CONFLICT";
      throw error;
    }

    const { rows: creditRows } = await client.query(
      `
        SELECT id, estado
        FROM clientes.creditos
        WHERE pedido_id = $1::uuid
        LIMIT 1
      `,
      [pedido_id],
    );

    if (creditRows[0]) {
      const error = new Error(
        "Esta venta pertenece a un crédito de tienda. Cancela/revierte el crédito desde el módulo de Créditos para conservar la conciliación.",
      );
      error.code = "CREDIT_REFUND_REQUIRED";
      throw error;
    }

    const { rows: detalles } = await client.query(
      `
        SELECT variante_id, SUM(cantidad)::int AS cantidad
        FROM ventas.detalles_pedido
        WHERE pedido_id = $1::uuid
        GROUP BY variante_id
        ORDER BY variante_id
      `,
      [pedido_id],
    );

    if (detalles.length === 0) {
      const error = new Error("La venta no tiene productos para reintegrar.");
      error.code = "CONFLICT";
      throw error;
    }

    const variantesMap = await lockVariantesForUpdate(
      client,
      detalles.map((item) => item.variante_id),
    );

    if (variantesMap.size !== detalles.length) {
      const error = new Error(
        "Una o más variantes de la venta ya no existen; no se puede hacer una devolución automática.",
      );
      error.code = "CONFLICT";
      throw error;
    }

    const { rows: pagoRows } = await client.query(
      `
        SELECT
          COALESCE(
            SUM(
              CASE
                WHEN concepto::text LIKE 'REEMBOLSO%' THEN -ABS(monto)
                ELSE monto
              END
            ),
            0
          )::numeric(12,2) AS monto_neto,
          (
            ARRAY_AGG(metodo ORDER BY fecha_pago DESC, id DESC)
            FILTER (WHERE concepto::text NOT LIKE 'REEMBOLSO%')
          )[1] AS ultimo_metodo
        FROM ventas.pagos
        WHERE pedido_id = $1::uuid
          AND estado = 'CONFIRMADO'
      `,
      [pedido_id],
    );

    const montoReembolso = toMoney(pagoRows[0]?.monto_neto ?? 0);

    if (montoReembolso <= 0) {
      const error = new Error(
        "La venta no tiene un monto confirmado pendiente de reembolso.",
      );
      error.code = "CONFLICT";
      throw error;
    }

    if (Math.abs(montoReembolso - toMoney(pedido.total)) > 0.01) {
      const error = new Error(
        `La venta requiere conciliación manual antes de devolverla. Total=${toMoney(pedido.total).toFixed(2)}, pagos netos=${montoReembolso.toFixed(2)}.`,
      );
      error.code = "PAYMENT_RECONCILIATION";
      throw error;
    }

    const metodoReembolso = String(
      metodo_reembolso || pagoRows[0]?.ultimo_metodo || "",
    )
      .trim()
      .toUpperCase();

    if (!metodoReembolso) {
      const error = new Error("No se pudo determinar el método de reembolso.");
      error.code = "VALIDATION";
      throw error;
    }

    for (const detalle of detalles) {
      const cantidad = Number(detalle.cantidad);

      await client.query(
        `
          UPDATE inventario.variantes_producto
          SET stock_fisico = stock_fisico + $2,
              updated_at = now()
          WHERE id = $1::uuid
        `,
        [detalle.variante_id, cantidad],
      );

      await client.query(
        `
          INSERT INTO inventario.movimientos (
            variante_id,
            usuario_id,
            cantidad,
            motivo,
            tipo
          )
          VALUES ($1::uuid, $2::uuid, $3, $4, 'ENTRADA')
        `,
        [
          detalle.variante_id,
          usuario_id,
          Math.abs(cantidad),
          `DEVOLUCIÓN POS folio ${pedido.folio}: ${motivoFinal}`,
        ],
      );
    }

    const { rows: refundRows } = await client.query(
      `
        INSERT INTO ventas.pagos (
          pedido_id,
          monto,
          metodo,
          referencia_externa,
          concepto,
          estado,
          usuario_id
        )
        VALUES (
          $1::uuid,
          $2,
          $3::public.metodo_pago_enum,
          $4,
          'REEMBOLSO',
          'CONFIRMADO',
          $5::uuid
        )
        RETURNING id, pedido_id, monto, metodo, referencia_externa,
                  concepto, estado, fecha_pago, usuario_id
      `,
      [
        pedido_id,
        montoReembolso,
        metodoReembolso,
        referencia_reembolso ? String(referencia_reembolso).trim() : null,
        usuario_id,
      ],
    );

    const { rows: updatedRows } = await client.query(
      `
        UPDATE ventas.pedidos
        SET estado = 'DEVUELTO',
            motivo_cancelacion = $2,
            fecha_cancelacion = now()
        WHERE id = $1::uuid
        RETURNING *
      `,
      [pedido_id, motivoFinal],
    );

    await client.query("COMMIT");

    return {
      venta: updatedRows[0],
      reembolso: refundRows[0],
      stock_reintegrado: detalles.map((item) => ({
        variante_id: item.variante_id,
        cantidad: Number(item.cantidad),
      })),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function abrirCorte(db, { usuario_id, fondo_inicial = 0 }) {
  const fondoInicialNum = toMoney(fondo_inicial);

  if (fondoInicialNum < 0) {
    const e = new Error("fondo_inicial debe ser >= 0");
    e.code = "VALIDATION";
    throw e;
  }

  const { rows } = await db.query(
    `
    INSERT INTO ventas.corte_caja
      (usuario_id, inicio_turno, fin_turno, fondo_inicial, total_sistema, total_real, observaciones)
    VALUES
      ($1, now(), NULL, $2, 0, 0, null)
    RETURNING *
    `,
    [usuario_id, fondoInicialNum],
  );

  return rows[0];
}

export async function cerrarCorte(
  db,
  { corte_id, usuario_id, total_real, observaciones = null },
) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const { rows: cRows } = await client.query(
      `
      SELECT *
      FROM ventas.corte_caja
      WHERE id = $1
        AND usuario_id = $2
      FOR UPDATE
      `,
      [corte_id, usuario_id],
    );

    if (cRows.length === 0) {
      const e = new Error("Corte no encontrado");
      e.code = "NOT_FOUND";
      throw e;
    }

    const corte = cRows[0];

    if (corte.fin_turno) {
      const e = new Error("Corte ya cerrado");
      e.code = "VALIDATION";
      throw e;
    }

    const totalRealNum = toMoney(total_real);

    if (totalRealNum < 0) {
      const e = new Error("total_real debe ser >= 0");
      e.code = "VALIDATION";
      throw e;
    }

    // Mismo cálculo que ve el cajero en pantalla antes de cerrar.
    const detalle = await enriquecerCorte(client, corte);
    const total_sistema = detalle.resumen.efectivo_esperado;

    const out = await client.query(
      `
      UPDATE ventas.corte_caja
      SET fin_turno = now(),
          total_sistema = $3,
          total_real = $4,
          observaciones = $5
      WHERE id = $1
        AND usuario_id = $2
        AND fin_turno IS NULL
      RETURNING *
      `,
      [corte_id, usuario_id, total_sistema, totalRealNum, observaciones],
    );

    const corteCerrado = out.rows[0];

    const { rows: usuarioRows } = await client.query(
      `
      SELECT
        COALESCE(u.nombres, 'Usuario') || ' ' || COALESCE(u.apellido_paterno, '') AS usuario_nombre
      FROM seguridad.usuarios u
      WHERE u.id = $1
      `,
      [corteCerrado.usuario_id],
    );

    const usuario_nombre = usuarioRows[0]?.usuario_nombre ?? "Usuario";

    await client.query("COMMIT");

    return { ...detalle, ...corteCerrado, usuario_nombre };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function getHistorialCortes(db) {
  const { rows } = await db.query(`
    SELECT 
      c.id,
      c.usuario_id,
      c.inicio_turno,
      c.fin_turno,
      c.fondo_inicial,
      c.total_sistema,
      c.total_real,
      c.observaciones,
      COALESCE(u.nombres, 'Usuario') || ' ' || COALESCE(u.apellido_paterno, '') AS usuario_nombre
    FROM ventas.corte_caja c
    LEFT JOIN seguridad.usuarios u ON c.usuario_id = u.id
    ORDER BY c.inicio_turno DESC
  `);

  return rows;
}

export async function listarHistorialVentas(
  db,
  {
    q = null,
    estado = null,
    fecha_inicio = null,
    fecha_fin = null,
    metodo = null,
    vendedor_id = null,
    cliente_id = null,
    limit = 50,
    offset = 0,
  } = {},
) {
  const safeLimit = Math.min(Math.max(toInt(limit, 50), 1), 200);
  const safeOffset = Math.max(toInt(offset, 0), 0);

  const params = [];
  const where = [`p.tipo = 'PUNTO_VENTA'`];

  if (q) {
    params.push(`%${String(q).trim()}%`);
    where.push(`
      (
        p.folio::text ILIKE $${params.length}
        OR CONCAT_WS(' ', c.nombres, c.apellido_paterno, c.apellido_materno) ILIKE $${params.length}
        OR c.telefono ILIKE $${params.length}
        OR c.email ILIKE $${params.length}
        OR CONCAT_WS(' ', u.nombres, u.apellido_paterno, u.apellido_materno) ILIKE $${params.length}
        OR u.email ILIKE $${params.length}
      )
    `);
  }

  if (estado) {
    params.push(String(estado).trim().toUpperCase());
    where.push(`p.estado = $${params.length}`);
  }

  if (fecha_inicio) {
    params.push(fecha_inicio);
    where.push(`p.fecha_creacion >= $${params.length}::timestamptz`);
  }

  if (fecha_fin) {
    params.push(fecha_fin);
    where.push(
      `p.fecha_creacion < ($${params.length}::date + INTERVAL '1 day')`,
    );
  }

  if (vendedor_id) {
    params.push(vendedor_id);
    where.push(`p.vendedor_id = $${params.length}`);
  }

  if (cliente_id) {
    params.push(cliente_id);
    where.push(`p.cliente_id = $${params.length}`);
  }

  if (metodo) {
    params.push(String(metodo).trim().toUpperCase());
    where.push(`
      EXISTS (
        SELECT 1
        FROM ventas.pagos px
        WHERE px.pedido_id = p.id
          AND px.metodo = $${params.length}
      )
    `);
  }

  const whereSql = where.join("\n AND ");

  const countSql = `
    SELECT COUNT(DISTINCT p.id)::integer AS total
    FROM ventas.pedidos p
    LEFT JOIN clientes.clientes c ON c.id = p.cliente_id
    LEFT JOIN seguridad.usuarios u ON u.id = p.vendedor_id
    WHERE ${whereSql}
  `;

  const { rows: countRows } = await db.query(countSql, params);
  const total = countRows[0]?.total ?? 0;

  params.push(safeLimit);
  const limitParam = params.length;

  params.push(safeOffset);
  const offsetParam = params.length;

  const sql = `
    SELECT
      p.id,
      p.folio,
      p.estado,
      p.subtotal,
      p.descuento,
      p.costo_envio,
      p.total,
      p.fecha_creacion,
      p.fecha_cancelacion,
      p.motivo_cancelacion,
      p.observaciones,

      p.cliente_id,
      COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', c.nombres, c.apellido_paterno, c.apellido_materno)), ''),
        'Público general'
      ) AS cliente_nombre,

      p.vendedor_id,
      COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', u.nombres, u.apellido_paterno, u.apellido_materno)), ''),
        u.email,
        'N/A'
      ) AS vendedor_nombre,

      COUNT(DISTINCT d.id)::integer AS total_productos,

      COALESCE(
        SUM(
          CASE
            WHEN pg.estado = 'CONFIRMADO'
              AND pg.concepto::text LIKE 'REEMBOLSO%'
              THEN -ABS(pg.monto)
            WHEN pg.estado = 'CONFIRMADO' THEN pg.monto
            ELSE 0
          END
        ),
        0
      ) AS total_pagado,

      COALESCE(
        STRING_AGG(DISTINCT pg.metodo::text, ', '),
        'N/A'
      ) AS metodos_pago

    FROM ventas.pedidos p
    LEFT JOIN clientes.clientes c ON c.id = p.cliente_id
    LEFT JOIN seguridad.usuarios u ON u.id = p.vendedor_id
    LEFT JOIN ventas.detalles_pedido d ON d.pedido_id = p.id
    LEFT JOIN ventas.pagos pg ON pg.pedido_id = p.id

    WHERE ${whereSql}

    GROUP BY
      p.id,
      c.id,
      u.id

    ORDER BY p.fecha_creacion DESC
    LIMIT $${limitParam}
    OFFSET $${offsetParam}
  `;

  const { rows } = await db.query(sql, params);

  return {
    rows,
    total,
    limit: safeLimit,
    offset: safeOffset,
  };
}

export async function getVentaHistorialDetalle(db, ventaId) {
  const ventaSql = `
    SELECT
      p.id,
      p.folio,
      p.estado,
      p.subtotal,
      p.descuento,
      p.costo_envio,
      p.total,
      p.fecha_creacion,
      p.fecha_cancelacion,
      p.motivo_cancelacion,
      p.observaciones,

      p.cliente_id,
      COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', c.nombres, c.apellido_paterno, c.apellido_materno)), ''),
        'Público general'
      ) AS cliente_nombre,
      c.telefono AS cliente_telefono,
      c.email AS cliente_email,

      p.vendedor_id,
      COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', u.nombres, u.apellido_paterno, u.apellido_materno)), ''),
        u.email,
        'N/A'
      ) AS vendedor_nombre,
      u.email AS vendedor_email

    FROM ventas.pedidos p
    LEFT JOIN clientes.clientes c ON c.id = p.cliente_id
    LEFT JOIN seguridad.usuarios u ON u.id = p.vendedor_id
    WHERE p.id = $1
      AND p.tipo = 'PUNTO_VENTA'
    LIMIT 1
  `;

  const { rows: ventaRows } = await db.query(ventaSql, [ventaId]);
  const venta = ventaRows[0] || null;

  if (!venta) return null;

  const detallesSql = `
    SELECT
      d.id,
      d.variante_id,
      d.cantidad,
      d.precio_unitario,
      d.importe,

      vp.sku,
      vp.codigo_barras,

      p.id AS producto_id,
      p.nombre AS producto_nombre,

      t.nombre AS talla_nombre,
      c.nombre AS color_nombre,
      c.hex AS color_hex

    FROM ventas.detalles_pedido d
    JOIN inventario.variantes_producto vp ON vp.id = d.variante_id
    JOIN inventario.productos p ON p.id = vp.producto_id
    LEFT JOIN inventario.tallas t ON t.id = vp.talla_id
    LEFT JOIN inventario.colores c ON c.id = vp.color_id
    WHERE d.pedido_id = $1
    ORDER BY p.nombre ASC
  `;

  const pagosSql = `
    SELECT
      pg.id,
      pg.monto,
      pg.metodo,
      pg.referencia_externa,
      pg.fecha_pago,
      pg.concepto,
      pg.estado,

      COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', u.nombres, u.apellido_paterno, u.apellido_materno)), ''),
        u.email,
        'N/A'
      ) AS usuario_nombre

    FROM ventas.pagos pg
    LEFT JOIN seguridad.usuarios u ON u.id = pg.usuario_id
    WHERE pg.pedido_id = $1
    ORDER BY pg.fecha_pago ASC
  `;

  const [{ rows: detalles }, { rows: pagos }] = await Promise.all([
    db.query(detallesSql, [ventaId]),
    db.query(pagosSql, [ventaId]),
  ]);

  return {
    venta,
    detalles,
    pagos,
  };
}
