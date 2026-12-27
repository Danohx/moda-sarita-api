import { enviarAvisosVencimiento } from "../services/avisosVencimiento.service.js";

export async function enviarAvisosCron(req, res) {
  try {
    const data = await enviarAvisosVencimiento(req.db);
    return res.json({ ok: true, data });
  } catch (error) {
    console.error("Error enviando avisos de vencimiento:", error);
    return res.status(500).json({ ok: false, msg: "Error enviando avisos de vencimiento" });
  }
}
