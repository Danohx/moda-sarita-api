import {
  listPedidosAdmin,
  getPedidoDetalleAdmin,
  registrarAbonoApartado,
  cancelarApartado,
  liquidarApartado,
  vencerApartadosExpirados,
  getPagoTicketData,
  cambiarEstadoPedidoWeb,
} from "../models/pedidos.model.js";
import {
  generarTicketPedidoPdfStream,
  generarTicketPagoPdfStream,
} from "../utils/pdf/ticketPedido.pdf.js";
import { getConfigTicket } from "../services/configuracion.service.js";
import { procesarVencimientosPedidos } from "../services/vencimientosPedidos.service.js";
import { responderErrorPedido } from "../utils/errorPedido.util.js";

const METODOS_PAGO_VALIDOS = new Set([
  "EFECTIVO",
  "TARJETA_CREDITO",
  "TARJETA_DEBITO",
  "TRANSFERENCIA",
  "PAYPAL",
  "MERCADO_PAGO",
  "CREDITO_TIENDA",
]);

function toInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) ? n : fallback;
}

export async function getPedidosAdmin(req, res) {
  try {
    const tipo = req.query.tipo
      ? String(req.query.tipo).trim().toUpperCase()
      : null;
    const estado = req.query.estado
      ? String(req.query.estado).trim().toUpperCase()
      : null;

    const cliente_id = req.query.cliente_id
      ? String(req.query.cliente_id).trim()
      : null;

    const q = req.query.q ? String(req.query.q).trim() : null;

    const limit = toInt(req.query.limit, 50);
    const offset = toInt(req.query.offset, 0);

    if (limit <= 0 || limit > 200) {
      return res.status(400).json({
        ok: false,
        message: "limit inválido (1-200)",
      });
    }

    if (offset < 0) {
      return res.status(400).json({
        ok: false,
        message: "offset inválido",
      });
    }

    const { items, total } = await listPedidosAdmin(req.db, {
      tipo,
      estado,
      cliente_id,
      q,
      limit,
      offset,
    });

    return res.json({ ok: true, data: items, total });
  } catch (err) {
    return responderErrorPedido(res, err, "Error listando pedidos");
  }
}

export async function getPedidoByIdAdmin(req, res) {
  try {
    const id = String(req.params.id || "").trim();

    if (!id) {
      return res.status(400).json({
        ok: false,
        message: "id requerido",
      });
    }

    const data = await getPedidoDetalleAdmin(req.db, id);

    if (!data) {
      return res.status(404).json({
        ok: false,
        message: "Pedido no encontrado",
      });
    }

    return res.json({ ok: true, data });
  } catch (err) {
    return responderErrorPedido(res, err, "Error obteniendo pedido");
  }
}

export async function postAbonoApartado(req, res) {
  try {
    const pedidoId = String(req.params.id || "").trim();

    if (!pedidoId) {
      return res.status(400).json({
        ok: false,
        message: "id del apartado requerido",
      });
    }

    const { monto, metodo, referencia_externa = null } = req.body || {};

    const montoNumber = Number(monto);

    if (!Number.isFinite(montoNumber) || montoNumber <= 0) {
      return res.status(400).json({
        ok: false,
        message: "monto debe ser un número mayor a 0",
      });
    }

    if (!metodo || !METODOS_PAGO_VALIDOS.has(String(metodo).toUpperCase())) {
      return res.status(400).json({
        ok: false,
        message: "Método de pago inválido",
      });
    }

    const data = await registrarAbonoApartado(req.db, pedidoId, {
      monto: montoNumber,
      metodo: String(metodo).toUpperCase(),
      referencia_externa,
      usuario_id: req.user?.id ?? null,
    });

    return res.status(201).json({
      ok: true,
      message: "Abono registrado correctamente",
      data: data.detalle,
      pago_generado: data.pago_generado,
    });
  } catch (err) {
    return responderErrorPedido(res, err, "Error registrando abono");
  }
}

export async function postCancelarApartado(req, res) {
  try {
    const pedidoId = String(req.params.id || "").trim();

    if (!pedidoId) {
      return res.status(400).json({
        ok: false,
        message: "id del apartado requerido",
      });
    }

    const { motivo_cancelacion, reembolso = { modo: "NINGUNO" } } =
      req.body || {};

    const motivo = String(motivo_cancelacion || "").trim();

    if (motivo.length < 3) {
      return res.status(400).json({
        ok: false,
        message: "El motivo de cancelación es requerido",
      });
    }

    const modoReembolso = String(reembolso?.modo || "NINGUNO")
      .trim()
      .toUpperCase();

    if (!["NINGUNO", "TOTAL", "PARCIAL"].includes(modoReembolso)) {
      return res.status(400).json({
        ok: false,
        message: "Modo de reembolso inválido",
      });
    }

    if (
      modoReembolso !== "NINGUNO" &&
      reembolso?.metodo &&
      !METODOS_PAGO_VALIDOS.has(String(reembolso.metodo).toUpperCase())
    ) {
      return res.status(400).json({
        ok: false,
        message: "Método de reembolso inválido",
      });
    }

    const result = await cancelarApartado(req.db, pedidoId, {
      motivo_cancelacion: motivo,
      usuario_id: req.user?.id ?? null,
      reembolso: {
        modo: modoReembolso,
        monto: reembolso?.monto ?? null,
        metodo: reembolso?.metodo
          ? String(reembolso.metodo).toUpperCase()
          : null,
        referencia_externa: reembolso?.referencia_externa ?? null,
      },
    });

    return res.json({
      ok: true,
      message: "Apartado cancelado correctamente",
      data: result.detalle,
      reembolso_generado: result.reembolso_generado,
      politica_reembolso: result.politica_reembolso,
    });
  } catch (err) {
    return responderErrorPedido(res, err, "Error cancelando apartado");
  }
}

export async function postLiquidarApartado(req, res) {
  try {
    const pedidoId = String(req.params.id || "").trim();

    if (!pedidoId) {
      return res.status(400).json({
        ok: false,
        message: "id del apartado requerido",
      });
    }

    const { metodo, referencia_externa = null } = req.body || {};

    // Sin método solo se acepta cuando el anticipo ya cubrió el total.
    if (metodo && !METODOS_PAGO_VALIDOS.has(String(metodo).toUpperCase())) {
      return res.status(400).json({
        ok: false,
        message: "Método de pago inválido",
      });
    }

    const data = await liquidarApartado(req.db, pedidoId, {
      metodo: metodo ? String(metodo).toUpperCase() : null,
      referencia_externa,
      usuario_id: req.user?.id ?? null,
    });

    return res.json({
      ok: true,
      message: "Apartado liquidado correctamente",
      data: data.detalle,
      pago_generado: data.pago_generado,
    });
  } catch (err) {
    return responderErrorPedido(res, err, "Error liquidando apartado");
  }
}

export async function postVencerApartadosExpirados(req, res) {
  try {
    const data = await vencerApartadosExpirados(req.db, {
      usuarioId: req.user.id,
    });

    return res.json({ ok: true, message: data.message, data });
  } catch (err) {
    return responderErrorPedido(
      res,
      err,
      "Error venciendo apartados expirados",
    );
  }
}

/** Tarea diaria: apartados vencidos y pedidos web que nadie pagó. */
export async function procesarVencimientosPedidosCron(req, res) {
  try {
    const data = await procesarVencimientosPedidos(req.db);
    return res.json({ ok: true, data });
  } catch (err) {
    return responderErrorPedido(res, err, "Error procesando vencimientos");
  }
}

export async function getPedidoTicketPdf(req, res) {
  try {
    if (!req.db) {
      return res.status(500).json({
        ok: false,
        message: "DB context no configurado (req.db)",
      });
    }

    const pedidoId = String(req.params.id || "").trim();

    if (!pedidoId) {
      return res.status(400).json({
        ok: false,
        message: "id del pedido requerido",
      });
    }

    const data = await getPedidoDetalleAdmin(req.db, pedidoId);

    if (!data) {
      return res.status(404).json({
        ok: false,
        message: "Pedido no encontrado",
      });
    }

    const { pedido, detalles, pagos } = data;

    const folioLabel =
      pedido.tipo === "APARTADO"
        ? `APT-${pedido.folio}`
        : `PED-${pedido.folio}`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="ticket-${folioLabel}.pdf"`,
    );

    const ticketConfig = await getConfigTicket(req.db);

    const pdf = generarTicketPedidoPdfStream({
      pedido,
      detalles,
      pagos,
      ticketConfig,
    });

    pdf.pipe(res);
  } catch (err) {
    if (err.code === "22P02") {
      return res.status(400).json({
        ok: false,
        message: "Formato de ID inválido",
      });
    }

    console.error("getPedidoTicketPdf error:", err);

    return res.status(500).json({
      ok: false,
      message: "Error generando ticket PDF",
      detail: err.message,
    });
  }
}

export async function getPagoTicketPdf(req, res) {
  try {
    if (!req.db) {
      return res.status(500).json({
        ok: false,
        message: "DB context no configurado (req.db)",
      });
    }

    const pedidoId = String(req.params.id || "").trim();
    const pagoId = String(req.params.pagoId || "").trim();

    if (!pedidoId || !pagoId) {
      return res.status(400).json({
        ok: false,
        message: "id del pedido y pago son requeridos",
      });
    }

    const data = await getPagoTicketData(req.db, pedidoId, pagoId);

    if (!data) {
      return res.status(404).json({
        ok: false,
        message: "Pago o pedido no encontrado",
      });
    }

    const { pedido, pago } = data;

    const folioLabel =
      pedido.tipo === "APARTADO"
        ? `APT-${pedido.folio}`
        : `PED-${pedido.folio}`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="ticket-pago-${folioLabel}-${pago.id}.pdf"`,
    );

    const ticketConfig = await getConfigTicket(req.db);

    const pdf = generarTicketPagoPdfStream({
      ...data,
      ticketConfig,
    });

    pdf.pipe(res);
  } catch (err) {
    if (err.code === "22P02") {
      return res.status(400).json({
        ok: false,
        message: "Formato de ID inválido",
      });
    }

    console.error("getPagoTicketPdf error:", err);

    return res.status(500).json({
      ok: false,
      message: "Error generando ticket de pago",
      detail: err.message,
    });
  }
}

export async function patchEstadoPedidoWeb(req, res) {
  try {
    const pedidoId = String(req.params.id || "").trim();
    const estado = String(req.body?.estado || "")
      .trim()
      .toUpperCase();

    if (!["ENVIADO", "ENTREGADO"].includes(estado)) {
      return res.status(400).json({
        ok: false,
        message: "Estado no permitido.",
      });
    }

    const data = await cambiarEstadoPedidoWeb(req.db, pedidoId, estado, {
      usuarioId: req.user.id,
    });

    return res.json({
      ok: true,
      message: `Pedido actualizado a ${estado}.`,
      data,
    });
  } catch (err) {
    return responderErrorPedido(res, err, "No se pudo actualizar el pedido");
  }
}
