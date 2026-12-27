import { Router } from "express";
import { useInternalDb } from "../middleware/dbContext.js";
import { requireCronSecret } from "../middleware/cronAuth.js";
import { enviarAvisosCron } from "../controllers/avisosCron.controller.js";

const router = Router();

router.get("/vencimientos", requireCronSecret, useInternalDb, enviarAvisosCron);

export default router;
