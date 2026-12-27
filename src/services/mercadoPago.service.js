// Cliente mínimo de la API de Orders de Mercado Pago (Checkout Pro).
import crypto from "node:crypto";

const URL_API = "https://api.mercadopago.com";
const ESPERA_MS = 15_000;

/** Sin las dos claves no se ofrece el método: no habría forma de confirmar el pago. */
export function mercadoPagoDisponible() {
  return Boolean(
    process.env.MERCADO_PAGO_ACCESS_TOKEN && process.env.MERCADO_PAGO_WEBHOOK_SECRET,
  );
}

function errorMercadoPago(message, status, code) {
  return Object.assign(new Error(message), { status, code });
}

async function pedir(metodo, ruta, { body, idempotencia } = {}) {
  if (!mercadoPagoDisponible())
    throw errorMercadoPago("El pago con Mercado Pago no está disponible.", 503, "MP_NOT_CONFIGURED");

  let respuesta;
  try {
    respuesta = await fetch(`${process.env.MERCADO_PAGO_API_URL || URL_API}${ruta}`, {
      method: metodo,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${process.env.MERCADO_PAGO_ACCESS_TOKEN}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(idempotencia ? { "X-Idempotency-Key": idempotencia } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(ESPERA_MS),
    });
  } catch (error) {
    console.error(`Mercado Pago no respondió (${metodo} ${ruta}):`, error.message);
    throw errorMercadoPago("Mercado Pago no responde. Intenta en unos minutos.", 502, "MP_UNAVAILABLE");
  }

  if (respuesta.status === 404 && metodo === "GET") return null;

  const datos = await respuesta.json().catch(() => null);
  if (!respuesta.ok || !datos) {
    console.error(`Mercado Pago respondió ${respuesta.status} (${metodo} ${ruta}):`, JSON.stringify(datos));
    throw errorMercadoPago("Mercado Pago rechazó la operación. Intenta de nuevo.", 502, "MP_ERROR");
  }
  return datos;
}

export const crearOrden = (body, idempotencia) =>
  pedir("POST", "/v1/orders", { body, idempotencia });

export const consultarOrden = (id) =>
  pedir("GET", `/v1/orders/${encodeURIComponent(id)}`);

export const cancelarOrden = (id) =>
  pedir("POST", `/v1/orders/${encodeURIComponent(id)}/cancel`, {
    idempotencia: `cancelar-${id}`,
  });

/** Comprueba que la notificación la envió Mercado Pago. */
export function firmaValida({ firma, solicitud, dataId }) {
  const secreto = process.env.MERCADO_PAGO_WEBHOOK_SECRET;
  if (!secreto) return false;

  const partes = Object.fromEntries(
    String(firma || "")
      .split(",")
      .map((parte) => parte.split("=", 2).map((texto) => texto.trim())),
  );
  if (!partes.ts || !partes.v1) return false;

  const manifiesto =
    (dataId ? `id:${String(dataId).toLowerCase()};` : "") +
    (solicitud ? `request-id:${solicitud};` : "") +
    `ts:${partes.ts};`;
  const esperada = Buffer.from(
    crypto.createHmac("sha256", secreto).update(manifiesto).digest("hex"),
  );
  const recibida = Buffer.from(partes.v1);
  return esperada.length === recibida.length && crypto.timingSafeEqual(esperada, recibida);
}
