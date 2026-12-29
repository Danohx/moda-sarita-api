import { Router } from "express";
import { cronCampanas } from "../controllers/campanas.controller.js";
import { requireCronSecret } from "../middleware/cronAuth.js";
import { useInternalDb } from "../middleware/dbContext.js";

const router = Router();

router.get("/campanas", requireCronSecret, useInternalDb, cronCampanas);

export default router;
