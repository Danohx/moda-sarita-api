import jwt from "jsonwebtoken";
import { enviarCorreo } from "../config/mailer.config.js";
import { confirmarSuscripcion, darDeBaja, estaSuscrita, puedePedirConfirmacion } from "../models/suscripcion.model.js";
import { escapeHtml } from "../utils/html.util.js";

const USO = "confirmar_boletin";
// La misma respuesta en todos los casos: no revela quién está suscrita.
const RESPUESTA = "Te enviamos un correo. Ábrelo para confirmar tu suscripción.";

function correoConfirmacion(enlace) {
  return `
    <div style="font-family: Manrope, Arial, sans-serif; max-width: 560px; margin: 20px auto; color: #221019;">
      <h1 style="font-size: 22px; margin: 0 0 16px;">Confirma tu suscripción</h1>
      <p style="font-size: 16px; line-height: 1.6;">Pediste recibir novedades y promociones de Moda Sarita. Confirma que este correo es tuyo.</p>
      <p style="margin: 24px 0;">
        <a href="${escapeHtml(enlace)}" style="background: #c2185b; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: 700;">Confirmar suscripción</a>
      </p>
      <p style="font-size: 13px; color: #5c4b57;">El enlace dura 48 horas. Si no lo pediste, ignora este mensaje: no te suscribiremos.</p>
    </div>`;
}

export async function suscribir(req, res) {
  const email = String(req.body.email).trim().toLowerCase();
  try {
    if (!(await estaSuscrita(req.db, email)) && (await puedePedirConfirmacion(req.db, email))) {
      const token = jwt.sign({ email, uso: USO }, process.env.JWT_SECRET, { expiresIn: "48h" });
      const enviado = await enviarCorreo(
        email,
        "Confirma tu suscripción a Moda Sarita",
        correoConfirmacion(`${process.env.FRONTEND_URL}/confirmar-suscripcion/${token}`),
      );
      if (!enviado)
        return res.status(502).json({ ok: false, msg: "No pudimos enviar el correo. Intenta más tarde." });
    }
    return res.status(202).json({ ok: true, msg: RESPUESTA });
  } catch (error) {
    console.error("Error en suscripción:", error);
    return res.status(500).json({ ok: false, msg: "No pudimos procesar tu solicitud." });
  }
}

export async function confirmar(req, res) {
  let datos;
  try {
    datos = jwt.verify(String(req.body?.token || ""), process.env.JWT_SECRET);
  } catch {
    datos = null;
  }
  try {
    const ok =
      datos?.uso === USO &&
      (await confirmarSuscripcion(req.db, { email: datos.email, solicitadaEn: new Date(datos.iat * 1000) }));
    if (!ok)
      return res.status(400).json({ ok: false, msg: "El enlace caducó o ya no es válido. Suscríbete de nuevo." });
    return res.json({ ok: true, msg: "Listo: recibirás nuestras novedades." });
  } catch (error) {
    console.error("Error confirmando suscripción:", error);
    return res.status(500).json({ ok: false, msg: "No pudimos confirmar tu suscripción." });
  }
}

export async function baja(req, res) {
  try {
    if (!(await darDeBaja(req.db, req.params.token)))
      return res.status(404).json({ ok: false, msg: "El enlace de baja no es válido." });
    return res.json({ ok: true, msg: "Ya no recibirás correos de promociones." });
  } catch (error) {
    console.error("Error en baja de correos:", error);
    return res.status(500).json({ ok: false, msg: "No pudimos procesar la baja. Intenta de nuevo." });
  }
}
