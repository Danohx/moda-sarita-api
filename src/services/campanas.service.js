import crypto from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { enviarLote } from "../config/mailer.config.js";
import {
  campanasPorProcesar,
  devolverABorrador,
  guardarResultados,
  iniciarCampana,
  soltarLote,
  tomarLote,
} from "../models/campanas.model.js";
import { correoMarketing, encabezadosBaja } from "./correoMarketing.service.js";

const TAMANO_LOTE = 100; // máximo de Resend por petición
const PAUSA_MS = 600; // Resend limita las peticiones por segundo
const TIEMPO_MAXIMO_MS = 40_000;

/** Envía lo pendiente. Si se corta, lo retoma el cron o "Continuar envío". */
export async function procesarCampana(db, id, limite = Date.now() + TIEMPO_MAXIMO_MS) {
  while (Date.now() < limite) {
    const tanda = await tomarLote(db, id, TAMANO_LOTE);
    if (!tanda) return;

    const { lote, repetido, campana, envios } = tanda;
    const r = await enviarLote(
      envios.map((e) => ({
        to: [e.email],
        subject: campana.asunto,
        html: correoMarketing({
          cuerpoHtml: campana.cuerpo_html,
          preheader: campana.preheader,
          tokenBaja: e.token_baja,
        }),
        headers: encabezadosBaja(e.token_baja),
      })),
      lote,
    );

    if (!r.ok) {
      console.error(`Campaña ${id}: el lote falló (${r.status ?? "sin respuesta"}): ${r.error}`);
      // La clave ya se usó con otro contenido: el primer intento sí llegó al proveedor.
      if (r.tipo === "invalid_idempotent_request") {
        await guardarResultados(db, envios.map((e) => ({ id: e.id, error: "No se pudo confirmar si el correo salió" })));
        continue;
      }
      const dudoso = r.status === null || r.status >= 500 || r.tipo === "concurrent_idempotent_requests";
      const motivo =
        r.status === 429
          ? "Se alcanzó el límite de envíos del proveedor. Se retomará en el siguiente envío automático."
          : dudoso
            ? "El proveedor de correo no respondió bien. Se volverá a intentar en el siguiente envío automático."
            : `El proveedor rechazó el envío: ${String(r.error).slice(0, 300)}`;
      await soltarLote(db, id, lote, motivo, !dudoso && !repetido);
      return;
    }

    // Las direcciones rechazadas vienen aparte; el resto conserva su orden.
    const errores = new Map(r.errores.map((x) => [x.index, x.message]));
    let n = 0;
    await guardarResultados(
      db,
      envios.map((e, i) =>
        errores.has(i) ? { id: e.id, error: errores.get(i) } : { id: e.id, messageId: r.ids[n++]?.id },
      ),
    );
    if (envios.length === TAMANO_LOTE) await new Promise((ok) => setTimeout(ok, PAUSA_MS));
  }
}

/** Sigue enviando después de responder a la petición. */
export function continuarEnSegundoPlano(db, id) {
  waitUntil(
    procesarCampana(db, id).catch((error) => console.error(`No se pudo continuar la campaña ${id}:`, error)),
  );
}

/** Cron: lanza las programadas para hoy y retoma las que quedaron a medias. */
export async function procesarCampanasPendientes(db) {
  const limite = Date.now() + TIEMPO_MAXIMO_MS;
  const resumen = { iniciadas: 0, retomadas: 0, devueltas: 0 };

  for (const campana of await campanasPorProcesar(db)) {
    if (Date.now() >= limite) break;
    try {
      if (campana.estado === "PROGRAMADA") {
        await iniciarCampana(db, campana.id, null, ["PROGRAMADA"]);
        resumen.iniciadas++;
      } else resumen.retomadas++;
      await procesarCampana(db, campana.id, limite);
    } catch (error) {
      if (error.code === "VALIDATION") {
        await devolverABorrador(db, campana.id, error.message);
        resumen.devueltas++;
      } else console.error(`Error procesando la campaña ${campana.id}:`, error);
    }
  }
  return resumen;
}

export const metricasActivas = () => Boolean(process.env.RESEND_WEBHOOK_SECRET);

/** Firma de los avisos de Resend (formato Svix). */
export function firmaValida({ id, fecha, firmas, cuerpo }) {
  const secreto = process.env.RESEND_WEBHOOK_SECRET;
  if (!secreto || !id || !fecha || !firmas) return false;
  if (!(Math.abs(Date.now() / 1000 - Number(fecha)) <= 300)) return false;

  const esperada = crypto
    .createHmac("sha256", Buffer.from(secreto.replace(/^whsec_/, ""), "base64"))
    .update(`${id}.${fecha}.`)
    .update(cuerpo)
    .digest();
  return firmas.split(" ").some((f) => {
    const [version, valor] = f.split(",");
    const recibida = Buffer.from(valor || "", "base64");
    return version === "v1" && recibida.length === esperada.length && crypto.timingSafeEqual(recibida, esperada);
  });
}
