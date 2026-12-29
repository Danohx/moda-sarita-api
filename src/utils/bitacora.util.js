import { createAuditLog } from "./audit.util.js";

/** Anota una acción del panel. Si falla, la acción ya hecha no se pierde. */
export async function anotar(req, modulo, accion, descripcion, metadata = null) {
  try {
    await createAuditLog(req.db, { modulo, accion, descripcion, usuarioId: req.user?.id ?? null, metadata });
  } catch (error) {
    console.error("No se pudo escribir en la bitácora:", error);
  }
}
