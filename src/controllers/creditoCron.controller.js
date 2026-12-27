import { procesarVencimientosConRegistro } from "../models/creditoReportes.model.js";

export async function procesarVencimientosCron(req, res) {
  try {
    const execution = await procesarVencimientosConRegistro(req.db, {
      origen: "CRON",
      usuarioId: null,
    });

    return res.json({ ok: true, data: execution });
  } catch (error) {
    console.error("procesarVencimientosCron error:", error);
    return res.status(500).json({
      ok: false,
      msg: "Error procesando vencimientos",
      detail: error?.message,
    });
  }
}
