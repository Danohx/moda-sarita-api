import { firmaValida } from "../services/mercadoPago.service.js";
import { iniciarCobro, procesarNotificacion, verificarCobro } from "../services/cobroPedidos.service.js";

const responder = (accion, mensaje) => async (req, res) => {
  try {
    return res.json({ ok: true, data: await accion(req.db, req.user.id, req.params.id) });
  } catch (error) {
    if (!error.status) console.error(mensaje, error);
    return res
      .status(error.status || 500)
      .json({ ok: false, msg: error.status ? error.message : mensaje, code: error.code });
  }
};

export const postIniciarCobro = responder(iniciarCobro, "No se pudo abrir el pago.");
export const postVerificarCobro = responder(verificarCobro, "No se pudo consultar el pago.");

export async function postNotificacion(req, res) {
  const dataId = req.query["data.id"];
  const valida = firmaValida({
    firma: req.get("x-signature"),
    solicitud: req.get("x-request-id"),
    dataId,
  });
  if (!valida) return res.status(401).json({ ok: false, msg: "Firma no válida." });

  const tipo = req.query.type ?? req.body?.type;
  if (tipo !== "order" || !dataId) return res.json({ ok: true });

  try {
    await procesarNotificacion(req.db, String(dataId));
    return res.json({ ok: true });
  } catch (error) {
    // Con un error, Mercado Pago vuelve a enviar la notificación más tarde.
    console.error("Notificación de Mercado Pago:", error);
    return res.status(500).json({ ok: false, msg: "No se pudo procesar la notificación." });
  }
}
