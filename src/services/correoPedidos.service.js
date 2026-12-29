// Correos de la clienta sobre su pedido web. Nunca detienen ni revierten la
// compra: si fallan, solo se registran.
import { waitUntil } from "@vercel/functions";
import { enviarCorreo } from "../config/mailer.config.js";
import { escapeHtml } from "../utils/html.util.js";
import { getHorasReservaWeb } from "./configuracion.service.js";

const dinero = (valor) =>
  new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(Number(valor));

const fechaHora = (fecha) =>
  new Intl.DateTimeFormat("es-MX", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "America/Mexico_City",
    hour12: false,
  }).format(fecha);

async function getPedido(db, pedidoId) {
  const { rows } = await db.query(
    `
      SELECT
        p.id, p.folio, p.estado::text AS estado, p.subtotal, p.descuento,
        p.costo_envio, p.total, p.tipo_entrega, p.fecha_creacion,
        p.motivo_cancelacion, p.metodo_pago_solicitado::text AS metodo_solicitado,
        c.nombres, COALESCE(u.email, c.email) AS email,
        pg.metodo::text AS metodo, pg.monto, pg.referencia_externa,
        mp.instrucciones_web, mp.config_publica
      FROM ventas.pedidos p
      JOIN clientes.clientes c ON c.id = p.cliente_id
      LEFT JOIN seguridad.usuarios u ON u.id = c.usuario_id
      LEFT JOIN LATERAL (
        SELECT metodo, monto, referencia_externa
        FROM ventas.pagos
        WHERE pedido_id = p.id AND estado = 'PENDIENTE'
        ORDER BY fecha_pago DESC, id DESC
        LIMIT 1
      ) pg ON true
      LEFT JOIN configuracion.metodos_pago mp ON mp.codigo = pg.metodo
      WHERE p.id = $1::uuid AND p.tipo = 'WEB'
    `,
    [pedidoId],
  );
  if (!rows[0]) return null;

  const { rows: items } = await db.query(
    `
      SELECT pr.nombre, d.cantidad, d.precio_unitario, t.nombre AS talla, co.nombre AS color
      FROM ventas.detalles_pedido d
      JOIN inventario.variantes_producto v ON v.id = d.variante_id
      JOIN inventario.productos pr ON pr.id = v.producto_id
      LEFT JOIN inventario.tallas t ON t.id = v.talla_id
      LEFT JOIN inventario.colores co ON co.id = v.color_id
      WHERE d.pedido_id = $1::uuid
      ORDER BY pr.nombre
    `,
    [pedidoId],
  );
  return { ...rows[0], items };
}

function comoPagar(pedido, limite) {
  const plazo = limite
    ? [`Tus prendas están apartadas hasta el ${fechaHora(limite)}. Si no recibimos el pago, el pedido se cancela.`]
    : [];

  if (pedido.metodo === "MERCADO_PAGO")
    return ["Falta completar el pago en Mercado Pago. Puedes hacerlo desde el detalle de tu pedido.", ...plazo];

  if (pedido.metodo !== "TRANSFERENCIA") return plazo;

  const datos = Object.entries(pedido.config_publica || {})
    .filter(([, valor]) => ["string", "number"].includes(typeof valor) && valor !== "")
    .map(([clave, valor]) => `${/^clabe$/i.test(clave) ? "CLABE" : clave.replaceAll("_", " ")}: ${valor}`);

  return [
    `Transfiere ${dinero(pedido.monto)} y escribe ${pedido.referencia_externa || `PED-${pedido.folio}`} como concepto.`,
    pedido.instrucciones_web,
    ...datos,
    ...plazo,
  ].filter(Boolean);
}

function contenido(pedido, tipo, limite) {
  if (tipo === "PAGADO")
    return {
      asunto: `Recibimos el pago de tu pedido #${pedido.folio}`,
      titulo: "Recibimos tu pago",
      parrafos: ["Tu pedido está confirmado y ya lo estamos preparando."],
    };
  if (tipo === "CANCELADO")
    return {
      asunto: `Se canceló tu pedido #${pedido.folio}`,
      titulo: "Tu pedido se canceló",
      parrafos: ["Las prendas volvieron a la venta. Si ya habías pagado, contacta a la boutique."],
    };
  return {
    asunto: `Recibimos tu pedido #${pedido.folio}`,
    titulo: "Recibimos tu pedido",
    parrafos:
      pedido.estado === "PAGADO"
        ? ["Tu compra quedó registrada en tu crédito de tienda y ya la estamos preparando."]
        : comoPagar(pedido, limite),
  };
}

function plantilla(pedido, { titulo, parrafos }) {
  const celda = "padding: 8px 0; border-bottom: 1px solid #eee; font-size: 15px;";
  const fila = (texto, monto) =>
    `<tr><td style="${celda}">${texto}</td><td style="${celda} text-align: right;">${escapeHtml(dinero(monto))}</td></tr>`;

  const renglones = pedido.items.map((item) => {
    const variante = [item.talla, item.color].filter(Boolean).join(", ");
    return fila(
      `${Number(item.cantidad)} × ${escapeHtml(item.nombre)}${variante ? ` (${escapeHtml(variante)})` : ""}`,
      item.cantidad * item.precio_unitario,
    );
  });
  if (Number(pedido.descuento) > 0) renglones.push(fila("Descuento", -pedido.descuento));
  renglones.push(
    fila(pedido.tipo_entrega === "DOMICILIO" ? "Envío a domicilio" : "Recoger en tienda", pedido.costo_envio),
    fila("<strong>Total</strong>", pedido.total),
  );

  return `
    <div style="font-family: Manrope, Arial, sans-serif; max-width: 560px; margin: 20px auto; color: #221019;">
      <h1 style="font-size: 22px; margin: 0 0 16px;">${escapeHtml(titulo)}</h1>
      <p style="font-size: 16px;">Hola, ${escapeHtml(pedido.nombres)}. Tu folio es <strong>#${escapeHtml(pedido.folio)}</strong>.</p>
      ${parrafos.map((p) => `<p style="font-size: 16px; line-height: 1.5; white-space: pre-line;">${escapeHtml(p)}</p>`).join("")}
      <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">${renglones.join("")}</table>
      <p style="margin: 24px 0;">
        <a href="${escapeHtml(`${process.env.FRONTEND_URL}/mi-cuenta/pedidos/${pedido.id}`)}" style="background: #c2185b; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: 700;">Ver mi pedido</a>
      </p>
      <p style="font-size: 13px; color: #5c4b57;">Moda Sarita</p>
    </div>`;
}

async function enviarCorreoPedido(db, pedidoId, tipo) {
  const pedido = await getPedido(db, pedidoId);
  if (!pedido?.email) return;

  const horas = await getHorasReservaWeb(db);
  const limite =
    pedido.estado === "PENDIENTE" && horas > 0
      ? new Date(new Date(pedido.fecha_creacion).getTime() + horas * 3_600_000)
      : null;
  const datos = contenido(pedido, tipo, limite);
  await enviarCorreo(pedido.email, datos.asunto, plantilla(pedido, datos));
}

/** tipo: RECIBIDO, PAGADO o CANCELADO. Se envía después de responder. */
export function programarCorreoPedido(db, pedidoId, tipo) {
  waitUntil(
    enviarCorreoPedido(db, pedidoId, tipo).catch((error) =>
      console.error(`No se pudo enviar el correo del pedido ${pedidoId}:`, error),
    ),
  );
}
