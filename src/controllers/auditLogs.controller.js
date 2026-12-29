import { listarBitacora, listarModulosBitacora } from "../models/auditLogs.model.js";

export async function getAuditLogs(req, res) {
  try {
    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);
    const { items, total } = await listarBitacora(req.db, {
      q: req.query.q?.trim() || null,
      modulo: req.query.modulo || null,
      desde: req.query.desde,
      hasta: req.query.hasta,
      tecnicos: req.query.tecnicos === "true",
      limit,
      offset,
    });
    return res.json({
      ok: true,
      data: items,
      pagination: { total, limit, offset, hasMore: offset + items.length < total },
    });
  } catch (error) {
    console.error("getAuditLogs error:", error);
    return res.status(500).json({ ok: false, msg: "Error obteniendo bitácora" });
  }
}

export async function getModulosBitacora(req, res) {
  try {
    return res.json({ ok: true, data: await listarModulosBitacora(req.db) });
  } catch (error) {
    console.error("getModulosBitacora error:", error);
    return res.status(500).json({ ok: false, msg: "Error obteniendo las áreas de la bitácora" });
  }
}
