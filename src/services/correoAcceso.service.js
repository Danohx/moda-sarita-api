import nodemailer from "nodemailer";
import { escapeHtml } from "../utils/html.util.js";

function plantilla({ antetitulo, titulo, texto, boton, enlace, aviso, pie }) {
  return `
      <div style="font-family: 'Manrope', Arial, sans-serif; max-width: 600px; margin: 20px auto; border: 1px solid #eee; border-radius: 16px; overflow: hidden;">
        <div style="background-color: #f8f6f7; padding: 30px; text-align: center;">
          <h1 style="color: #221019; margin: 0; font-size: 24px;">${antetitulo}</h1>
          <h2 style="color: #ec1380; margin: 5px 0 0; font-size: 36px; font-weight: 800;">${titulo}</h2>
        </div>

        <div style="padding: 30px 40px; background-color: #ffffff;">
          <p style="font-size: 18px; color: #221019; margin-top: 0;">Hola,</p>

          <p style="font-size: 18px; color: #333; line-height: 1.6;">${texto}</p>

          <div style="text-align: center; margin: 40px 0;">
            <a href="${enlace}"
              style="background-color: #ec1380; color: #ffffff; padding: 18px 35px; text-decoration: none; border-radius: 12px; font-weight: 700; font-size: 18px; display: inline-block;">
              ${boton}
            </a>
          </div>

          <p style="font-size: 16px; color: #555; line-height: 1.6;">${aviso}</p>
        </div>

        <div style="background-color: #f8f6f7; padding: 25px; border-top: 1px solid #eee;">
          <p style="font-size: 12px; color: #888; margin: 0; text-align: center;">${pie}</p>
        </div>
      </div>`;
}

async function enviar(destinatario, subject, html) {
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
  });

  await transporter.sendMail({
    from: `Moda Sarita <${process.env.EMAIL_USER}>`,
    to: destinatario,
    subject,
    html,
  });
}

/** Un cobro de Mercado Pago que el sistema no pudo ligar solo a su pedido. */
export function enviarAlertaCobro({ folio, orden, monto, motivo }) {
  return enviar(
    process.env.CONTACTO_ADMIN_EMAIL || process.env.EMAIL_USER,
    `Revisar cobro del pedido #${folio} - Moda Sarita`,
    plantilla({
      antetitulo: "Cobro por revisar",
      titulo: `Pedido #${escapeHtml(folio)}`,
      texto: `${escapeHtml(motivo)} Orden de Mercado Pago: <strong>${escapeHtml(orden)}</strong>, por $${escapeHtml(monto)}.`,
      boton: "Abrir Mercado Pago",
      enlace: "https://www.mercadopago.com.mx/activities",
      aviso: "Decide si se entrega el pedido o si se devuelve el dinero desde Mercado Pago.",
      pie: "Aviso automático del sistema de Moda Sarita.",
    }),
  );
}

export function enviarVerificacionCorreo(destinatario, token) {
  return enviar(
    destinatario,
    "Confirma tu correo - Moda Sarita",
    plantilla({
      antetitulo: "Confirma tu correo en",
      titulo: "Moda Sarita",
      texto:
        "Para activar tu cuenta, haz clic en el botón y escribe la contraseña que elegiste al registrarte.",
      boton: "Confirmar correo",
      enlace: `${process.env.FRONTEND_URL}/verificar-correo/${token}`,
      aviso:
        "Este enlace caduca en <strong>24 horas</strong> y solo se puede usar una vez.",
      pie: "Si no creaste esta cuenta, ignora este mensaje: no se activará.",
    }),
  );
}

export function enviarEnlaceMagico(destinatario, token) {
  return enviar(
    destinatario,
    "🛍️ Tu acceso directo a Moda Sarita",
    plantilla({
      antetitulo: "Bienvenida de nuevo a",
      titulo: "Moda Sarita",
      texto:
        "Tu acceso exclusivo está listo. Haz clic en el botón de abajo para ingresar de forma segura a tu cuenta.",
      boton: "Iniciar sesión",
      enlace: `${process.env.FRONTEND_URL}/magic-verify/${token}`,
      aviso:
        "<strong>⚠️ Importante:</strong> Este enlace es personal e intransferible.<br>Por seguridad, caduca en <strong>5 minutos</strong> y solo se puede usar una vez.",
      pie: "Si no solicitaste este acceso, por favor ignora este mensaje.",
    }),
  );
}

export function enviarRecuperacion(destinatario, token) {
  return enviar(
    destinatario,
    "🔑 Restablecer tu contraseña - Moda Sarita",
    plantilla({
      antetitulo: "Solicitud de cambio de",
      titulo: "Contraseña",
      texto:
        "Hemos recibido una solicitud para restablecer la contraseña de tu cuenta en <strong>Moda Sarita</strong>.<br><br>Si fuiste tú, haz clic en el botón de abajo para crear una nueva contraseña segura.",
      boton: "Cambiar Contraseña",
      enlace: `${process.env.FRONTEND_URL}/reset-password?token=${token}`,
      aviso:
        "<strong>⚠️ Seguridad:</strong> Este enlace expira en <strong>1 hora</strong>.<br>Si no realizaste esta solicitud, tu cuenta sigue segura y no necesitas hacer nada.",
      pie: "Enviado automáticamente por el sistema de seguridad de Moda Sarita.",
    }),
  );
}
