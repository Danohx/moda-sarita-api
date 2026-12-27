import { Router } from "express";
import { useInternalDb } from "../middleware/dbContext.js";
import { requireCronSecret } from "../middleware/cronAuth.js";
import { procesarVencimientosCron } from "../controllers/creditoCron.controller.js";

const router = Router();

router.get("/vencimientos", requireCronSecret, useInternalDb, procesarVencimientosCron);
router.post("/vencimientos", requireCronSecret, useInternalDb, procesarVencimientosCron);

export default router;
