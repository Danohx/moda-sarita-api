// Formato común de los correos de marketing: todos llevan enlace de baja.
import { escapeHtml } from "../utils/html.util.js";

const tienda = () => String(process.env.FRONTEND_URL || "").replace(/\/+$/, "");
const api = () => String(process.env.API_PUBLIC_URL || "https://api.moda-sarita.com").replace(/\/+$/, "");

export const enlaceBaja = (token) => `${tienda()}/baja-correos/${token}`;

/** Encabezados para que Gmail y otros muestren su propio botón de baja. */
export const encabezadosBaja = (token) => ({
  "List-Unsubscribe": `<${api()}/api/suscripcion/baja/${token}>`,
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
});

export function correoMarketing({ cuerpoHtml, preheader = "", tokenBaja = null }) {
  const baja = tokenBaja
    ? `<a href="${escapeHtml(enlaceBaja(tokenBaja))}" style="color: #5c4b57;">Dejar de recibir estos correos</a>`
    : "Aquí aparecerá el enlace para dejar de recibir estos correos.";

  return `
    <div style="display: none; max-height: 0; overflow: hidden;">${escapeHtml(preheader)}</div>
    <div style="font-family: Manrope, Arial, sans-serif; max-width: 560px; margin: 20px auto; color: #221019; font-size: 16px; line-height: 1.6;">
      <p style="font-size: 20px; font-weight: 800; color: #c2185b; margin: 0 0 20px;">Moda Sarita</p>
      ${cuerpoHtml}
      <p style="margin: 28px 0;">
        <a href="${escapeHtml(tienda())}" style="background: #c2185b; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: 700;">Visitar la tienda</a>
      </p>
      <p style="border-top: 1px solid #eee; padding-top: 16px; font-size: 13px; color: #5c4b57;">
        Recibes este correo porque te suscribiste a las novedades de Moda Sarita, Av. Juárez #14 B, Huejutla de Reyes, Hidalgo.<br>${baja}
      </p>
    </div>`;
}
