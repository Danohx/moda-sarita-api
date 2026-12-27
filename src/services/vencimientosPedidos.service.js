import { cancelarPedidoWeb } from "../models/checkout.model.js";
import { vencerApartadosExpirados } from "../models/pedidos.model.js";
import { cerrarCobro } from "./cobroPedidos.service.js";
import { getConfigApartados, getHorasReservaWeb } from "./configuracion.service.js";

/** Cancela los pedidos web sin pagar que superaron el tiempo de reserva. */
export async function cancelarPedidosWebVencidos(db) {
  const horas = await getHorasReservaWeb(db);
  if (horas === 0) return { cancelados: 0, folios: [], errores: [] };

  const { rows } = await db.query(
    `
      SELECT id, folio
      FROM ventas.pedidos
      WHERE tipo = 'WEB'
        AND estado = 'PENDIENTE'
        AND fecha_creacion < now() - make_interval(hours => $1::int)
      ORDER BY fecha_creacion
    `,
    [Math.ceil(horas)],
  );

  const folios = [];
  const errores = [];

  for (const { id, folio } of rows) {
    try {
      await cerrarCobro(db, id);
      await cancelarPedidoWeb(db, id, null, {
        motivo: `Sin pago en ${horas} horas: la reserva venció`,
      });
      folios.push(folio);
    } catch (error) {
      // Se pagó justo antes de vencer: ya quedó confirmado.
      if (error.code === "ORDER_ALREADY_PAID") continue;
      console.error(`No se pudo cancelar el pedido web ${folio}:`, error);
      errores.push({ id, folio, mensaje: error.message });
    }
  }

  return { cancelados: folios.length, folios, errores };
}

export async function procesarVencimientosPedidos(db) {
  const { vencerAutomaticamente } = await getConfigApartados(db);

  return {
    apartados: vencerAutomaticamente
      ? await vencerApartadosExpirados(db)
      : { vencidos: 0, pedidos: [], errores: [], message: "Desactivado en Ajustes" },
    pedidos_web: await cancelarPedidosWebVencidos(db),
  };
}
