import {
  obtenerCorteActualDetallado,
  obtenerCorteDetalladoPorId,
  registrarMovimientoCaja,
} from "../models/corteCaja.model.js";
import { createAuditLog } from "../utils/audit.util.js";

const ESTADO_POR_CODIGO = {
  VALIDATION: 400,
  CASH_CUT_REQUIRED: 409,
  CONFLICT: 409,
  CONFIGURATION: 503,
};

export async function postMovimientoCaja(req, res) {
  try {
    const data = await registrarMovimientoCaja(req.db, {
      usuarioId: req.user.id,
      tipo: req.body?.tipo,
      monto: req.body?.monto,
      motivo: req.body?.motivo,
    });

    try {
      await createAuditLog(req.db, {
        modulo: "ventas.corte_caja",
        accion: data.tipo === "RETIRO" ? "cash_out" : "cash_in",
        descripcion: `${data.tipo === "RETIRO" ? "Retiro" : "Entrada"} de efectivo por $${data.monto.toFixed(2)}: ${data.motivo}.`,
        usuarioId: req.user.id,
        metadata: data,
      });
    } catch (error) {
      console.error("auditoría de movimiento de caja:", error);
    }

    return res.status(201).json({ ok: true, data });
  } catch (error) {
    const status = ESTADO_POR_CODIGO[error.code];
    if (status) {
      return res
        .status(status)
        .json({ ok: false, msg: error.message, code: error.code });
    }

    console.error("postMovimientoCaja error:", error);
    return res
      .status(500)
      .json({ ok: false, msg: "Error registrando el movimiento de caja" });
  }
}

export async function getCorteActualDetallado(req, res) {
  try {
    const data = await obtenerCorteActualDetallado(req.db, req.user.id);
    return res.json({ ok: true, data });
  } catch (error) {
    console.error("getCorteActualDetallado error:", error);
    return res.status(500).json({
      ok: false,
      msg: "Error consultando el corte detallado",
      detail: error.message,
    });
  }
}

export async function getCorteDetalladoPorId(req, res) {
  try {
    const corteId = Number(req.params.id);

    if (!Number.isInteger(corteId) || corteId <= 0) {
      return res.status(400).json({ ok: false, msg: "ID de corte invalido" });
    }

    const data = await obtenerCorteDetalladoPorId(req.db, corteId, req.user);
    return res.json({ ok: true, data });
  } catch (error) {
    console.error("getCorteDetalladoPorId error:", error);

    if (error.code === "NOT_FOUND") {
      return res.status(404).json({ ok: false, msg: error.message });
    }

    if (error.code === "FORBIDDEN") {
      return res.status(403).json({ ok: false, msg: error.message });
    }

    return res.status(500).json({
      ok: false,
      msg: "Error consultando el corte detallado",
      detail: error.message,
    });
  }
}
