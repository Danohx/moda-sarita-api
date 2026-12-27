import { Router } from "express";
import { useInternalDb } from "../middleware/dbContext.js";
import { requireCronSecret } from "../middleware/cronAuth.js";
import { procesarVencimientosPedidosCron } from "../controllers/pedidos.controller.js";

const router = Router();

router.get(
  "/vencimientos",
  requireCronSecret,
  useInternalDb,
  procesarVencimientosPedidosCron,
);

export default router;
