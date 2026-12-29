// Une los pedidos web con sus órdenes de Mercado Pago. El id de la orden se
// guarda en ventas.pagos.referencia_externa y el del pedido viaja en
// external_reference. El estado siempre se consulta a Mercado Pago: nunca se
// confía en el aviso ni en los datos con los que regresa la clienta.
import { confirmarPedidoWeb } from "../models/checkout.model.js";
import { getHorasReservaWeb } from "./configuracion.service.js";
import { enviarAlertaCobro } from "./correoAcceso.service.js";
import { programarCorreoPedido } from "./correoPedidos.service.js";
import { cancelarOrden, consultarOrden, crearOrden } from "./mercadoPago.service.js";

const METODO = "MERCADO_PAGO";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const centavos = (monto) => Math.round(Number(monto) * 100);

function errorCobro(message, status, code) {
  return Object.assign(new Error(message), { status, code });
}

async function getCobro(db, pedidoId, usuarioId = null) {
  const { rows } = await db.query(
    `
      SELECT
        p.id, p.folio, p.estado, p.fecha_creacion,
        c.usuario_id, u.email,
        pg.id AS pago_id, pg.estado AS pago_estado, pg.monto,
        pg.referencia_externa AS orden_id
      FROM ventas.pedidos p
      JOIN clientes.clientes c ON c.id = p.cliente_id
      LEFT JOIN seguridad.usuarios u ON u.id = c.usuario_id
      JOIN LATERAL (
        SELECT id, estado, monto, metodo, referencia_externa
        FROM ventas.pagos
        WHERE pedido_id = p.id AND concepto = 'PAGO_TOTAL'
        ORDER BY fecha_pago DESC, id DESC
        LIMIT 1
      ) pg ON pg.metodo = $2::public.metodo_pago_enum
      WHERE p.id = $1::uuid
        AND p.tipo = 'WEB'
        AND ($3::uuid IS NULL OR c.usuario_id = $3::uuid)
    `,
    [pedidoId, METODO, usuarioId],
  );
  return rows[0] || null;
}

async function avisar(cobro, orden, motivo) {
  console.error(`Cobro por revisar, pedido ${cobro.folio}, orden ${orden.id}: ${motivo}`);
  try {
    await enviarAlertaCobro({ folio: cobro.folio, orden: orden.id, monto: orden.total_paid_amount, motivo });
  } catch (error) {
    console.error("No se pudo enviar la alerta de cobro:", error);
  }
}

/** Confirma el pedido si su orden está pagada. Devuelve true si quedó pagado. */
async function aplicarOrden(db, cobro, orden) {
  if (orden.status !== "processed") return false;

  if (orden.id === cobro.orden_id && cobro.pago_estado === "CONFIRMADO") return true;

  if (cobro.estado !== "PENDIENTE") {
    await avisar(
      cobro,
      orden,
      cobro.estado === "CANCELADO"
        ? "Se pagó un pedido que ya estaba cancelado."
        : "Se recibió un segundo pago del mismo pedido.",
    );
    return cobro.estado !== "CANCELADO";
  }

  const moneda = orden.currency ?? "MXN";
  if (
    orden.status_detail !== "accredited" ||
    moneda !== "MXN" ||
    centavos(orden.total_paid_amount) < centavos(cobro.monto)
  ) {
    await avisar(cobro, orden, "Lo pagado no coincide con el total del pedido.");
    return false;
  }

  const confirmado = await confirmarPedidoWeb(db, cobro.id, null, { referencia_externa: orden.id });
  // El aviso de Mercado Pago y el regreso de la clienta pueden llegar a la vez.
  if (!confirmado.replayed) programarCorreoPedido(db, cobro.id, "PAGADO");
  return true;
}

function ordenVigente(cobro, orden) {
  return (
    ["created", "action_required"].includes(orden?.status) &&
    Boolean(orden.checkout_url) &&
    centavos(orden.total_amount) === centavos(cobro.monto)
  );
}

function datosOrden(cobro, horas) {
  const regreso = `${process.env.FRONTEND_URL}/checkout/confirmacion/${cobro.id}`;
  const dias = Math.floor(horas / 24);

  return {
    type: "online",
    processing_mode: "manual",
    total_amount: Number(cobro.monto).toFixed(2),
    external_reference: cobro.id,
    description: `Pedido #${cobro.folio} de Moda Sarita`,
    expiration_time: `PT${horas}H`,
    payer: { email: cobro.email },
    items: [
      {
        title: `Pedido #${cobro.folio} de Moda Sarita`,
        quantity: 1,
        unit_price: Number(cobro.monto).toFixed(2),
      },
    ],
    config: {
      statement_descriptor: "MODA SARITA",
      // Una ficha de OXXO no debe seguir viva cuando la reserva ya venció.
      ...(dias >= 1
        ? { default_payment_due_date: `P${dias}D` }
        : { payment_method: { not_allowed_types: ["ticket", "atm"] } }),
      online: {
        success_url: regreso,
        failure_url: regreso,
        pending_url: regreso,
        // Mercado Pago solo regresa de forma automática a sitios con HTTPS.
        ...(regreso.startsWith("https://") ? { auto_return: "approved" } : {}),
      },
    },
  };
}

/** Devuelve la página de Mercado Pago donde la clienta paga su pedido. */
export async function iniciarCobro(db, usuarioId, pedidoId) {
  const cobro = await getCobro(db, pedidoId, usuarioId);
  if (!cobro) throw errorCobro("Pedido no encontrado.", 404, "ORDER_NOT_FOUND");
  if (cobro.estado === "PAGADO") return { pagado: true, checkout_url: null };
  if (cobro.estado !== "PENDIENTE")
    throw errorCobro("Este pedido ya no se puede pagar.", 409, "INVALID_ORDER_STATE");

  if (cobro.orden_id) {
    const orden = await consultarOrden(cobro.orden_id);
    if (orden && (await aplicarOrden(db, cobro, orden))) return { pagado: true, checkout_url: null };
    if (ordenVigente(cobro, orden)) return { pagado: false, checkout_url: orden.checkout_url };
    if (["processing", "processed"].includes(orden?.status))
      throw errorCobro("Mercado Pago está revisando tu pago. Consulta tu pedido más tarde.", 409, "PAYMENT_IN_PROCESS");
    if (["created", "action_required"].includes(orden?.status)) await cancelarOrden(orden.id);
  }

  const reserva = (await getHorasReservaWeb(db)) || 72;
  const transcurridas = (Date.now() - new Date(cobro.fecha_creacion).getTime()) / 3_600_000;
  const horas = Math.max(1, Math.floor(reserva - transcurridas));

  // La llave depende de la orden anterior: dos clics seguidos dan la misma orden.
  const orden = await crearOrden(datosOrden(cobro, horas), `${cobro.pago_id}:${cobro.orden_id || "1"}`);
  if (!orden.id || !orden.checkout_url)
    throw errorCobro("Mercado Pago no devolvió la página de pago.", 502, "MP_ERROR");

  await db.query(
    `UPDATE ventas.pagos SET referencia_externa = $2 WHERE id = $1::uuid AND estado = 'PENDIENTE'`,
    [cobro.pago_id, orden.id],
  );
  return { pagado: false, checkout_url: orden.checkout_url };
}

/** Al volver de Mercado Pago: consulta el pago sin esperar la notificación. */
export async function verificarCobro(db, usuarioId, pedidoId) {
  const cobro = await getCobro(db, pedidoId, usuarioId);
  if (!cobro) throw errorCobro("Pedido no encontrado.", 404, "ORDER_NOT_FOUND");
  if (cobro.estado !== "PENDIENTE" || !cobro.orden_id)
    return { pagado: cobro.pago_estado === "CONFIRMADO", estado: null };

  const orden = await consultarOrden(cobro.orden_id);
  const pagado = orden ? await aplicarOrden(db, cobro, orden) : false;
  return { pagado, estado: orden?.status ?? null };
}

/** Notificación de Mercado Pago. Lo que no es un pedido nuestro se ignora. */
export async function procesarNotificacion(db, ordenId) {
  const orden = await consultarOrden(ordenId);
  if (!orden || !UUID.test(orden.external_reference || "")) return false;

  const cobro = await getCobro(db, orden.external_reference);
  return cobro ? aplicarOrden(db, cobro, orden) : false;
}

/**
 * Antes de cancelar un pedido: cierra su orden para que nadie la pague después.
 * Si ya se pagó, confirma el pedido y no deja cancelarlo.
 */
export async function cerrarCobro(db, pedidoId, usuarioId = null) {
  if (!UUID.test(String(pedidoId))) return;
  const cobro = await getCobro(db, pedidoId, usuarioId);
  if (!cobro?.orden_id || cobro.estado !== "PENDIENTE") return;

  const orden = await consultarOrden(cobro.orden_id);
  if (!orden) return;
  if (await aplicarOrden(db, cobro, orden))
    throw errorCobro("El pedido ya se pagó en Mercado Pago: no se canceló.", 409, "ORDER_ALREADY_PAID");
  if (["processing", "processed"].includes(orden.status))
    throw errorCobro("Mercado Pago está revisando el pago. Intenta más tarde.", 409, "PAYMENT_IN_PROCESS");
  if (["created", "action_required"].includes(orden.status)) await cancelarOrden(orden.id);
}

/** El panel no puede dar por pagado algo que Mercado Pago no ha cobrado. */
export async function exigirCobro(db, pedidoId) {
  const cobro = await getCobro(db, pedidoId);
  if (!cobro || cobro.estado !== "PENDIENTE") return;

  const orden = cobro.orden_id ? await consultarOrden(cobro.orden_id) : null;
  if (!orden || !(await aplicarOrden(db, cobro, orden)))
    throw errorCobro("Mercado Pago todavía no reporta este pago.", 409, "PAYMENT_NOT_RECEIVED");
}
