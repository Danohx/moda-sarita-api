import { Router } from "express";
import { useInternalDb } from "../middleware/dbContext.js";
import {
  requireAuth,
  requireAnyPermission,
  requirePermission,
} from "../middleware/seguridad.js";
import {
  getPedidosAdmin,
  getPedidoByIdAdmin,
  postAbonoApartado,
  postCancelarApartado,
  postLiquidarApartado,
  postVencerApartadosExpirados,
  getPedidoTicketPdf,
  getPagoTicketPdf,
  patchEstadoPedidoWeb,
} from "../controllers/pedidos.controller.js";
const router = Router();

router.use(useInternalDb, requireAuth);

router.get(
  "/",
  requireAnyPermission("ventas.pedidos.read", "ventas.apartados.read"),
  getPedidosAdmin,
);
router.post(
  "/vencer-expirados",
  requireAnyPermission("ventas.apartados.cancel", "ventas.pedidos.update"),
  postVencerApartadosExpirados,
);
router.get(
  "/:id",
  requireAnyPermission("ventas.pedidos.read", "ventas.apartados.read"),
  getPedidoByIdAdmin,
);
router.get(
  "/:id/ticket",
  requireAnyPermission(
    "ventas.pedidos.read",
    "ventas.apartados.read",
    "ventas.pos.ticket.read",
  ),
  getPedidoTicketPdf,
);
router.get(
  "/:id/pagos/:pagoId/ticket",
  requireAnyPermission("ventas.pagos.read", "ventas.apartados.read"),
  getPagoTicketPdf,
);
router.post(
  "/:id/abonos",
  requireAnyPermission("ventas.apartados.abono", "ventas.pedidos.update"),
  postAbonoApartado,
);
router.post(
  "/:id/cancelar",
  requireAnyPermission("ventas.apartados.cancel", "ventas.pedidos.cancel"),
  postCancelarApartado,
);
router.post(
  "/:id/liquidar",
  requireAnyPermission("ventas.apartados.liquidar", "ventas.pedidos.update"),
  postLiquidarApartado,
);
router.patch(
  "/:id/estado-web",
  requirePermission("ventas.pedidos.update"),
  patchEstadoPedidoWeb,
);

export default router;
