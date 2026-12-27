import { Router } from "express";
import { useInternalDb } from "../middleware/dbContext.js";
import { requireAuth, requirePermission } from "../middleware/seguridad.js";
import { getDashboard } from "../controllers/dashboard.controller.js";

const router = Router();

router.use(useInternalDb, requireAuth, requirePermission("dashboard.view"));

router.get("/", getDashboard);

export default router;