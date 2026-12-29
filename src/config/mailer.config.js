import { Resend } from "resend";
import "dotenv/config";

const resend = new Resend(process.env.ModaSaritaAPI);

export const enviarCorreo = async (destinatario, asunto, html) => {
  try {
    const { data, error } = await resend.emails.send({
      from: "Moda Sarita <comunicados@moda-sarita.com>",
      to: [destinatario],
      subject: asunto,
      html: html,
    });

    if (error) {
      console.error("Error enviando correo:", error);
      return false;
    }

    console.log("Correo enviado con ID:", data.id);
    return true;
  } catch (err) {
    console.error("Error inesperado:", err);
    return false;
  }
};

/**
 * Envía hasta 100 correos en una petición. La clave evita duplicados si se
 * repite el mismo lote. No lanza errores: indica si conviene reintentar.
 */
export const enviarLote = async (mensajes, idempotencyKey) => {
  try {
    const { data, error } = await resend.batch.send(
      mensajes.map((m) => ({ from: "Moda Sarita <comunicados@moda-sarita.com>", ...m })),
      { idempotencyKey, batchValidation: "permissive" },
    );
    if (error)
      return { ok: false, status: error.statusCode ?? null, tipo: error.name, error: error.message };
    return { ok: true, ids: data?.data ?? [], errores: data?.errors ?? [] };
  } catch (err) {
    return { ok: false, status: null, error: err.message };
  }
};
