import { Router } from "express";
import { useInternalDb, usePublicDb } from "../middleware/dbContext.js";
import { requireAuth, requirePermission } from "../middleware/seguridad.js";
import {
  getCupones,
  postCupon,
  patchCupon,
  patchCuponStatus,
  validarCupon,
} from "../controllers/cupones.controller.js";

const router = Router();

router.get("/validar", usePublicDb, validarCupon);
router.get(
  "/",
  useInternalDb,
  requireAuth,
  requirePermission("marketing.cupones.read"),
  getCupones,
);
router.post(
  "/",
  useInternalDb,
  requireAuth,
  requirePermission("marketing.cupones.create"),
  postCupon,
);
router.patch(
  "/:id",
  useInternalDb,
  requireAuth,
  requirePermission("marketing.cupones.update"),
  patchCupon,
);
router.patch(
  "/:id/status",
  useInternalDb,
  requireAuth,
  requirePermission("marketing.cupones.deactivate"),
  patchCuponStatus,
);

export default router;
