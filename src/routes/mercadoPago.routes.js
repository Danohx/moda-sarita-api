import { Router } from "express";
import { useInternalDb } from "../middleware/dbContext.js";
import { postNotificacion } from "../controllers/mercadoPago.controller.js";

const router = Router();

// Sin sesión: la autenticidad la da la firma de Mercado Pago.
router.post("/notificaciones", useInternalDb, postNotificacion);

export default router;
