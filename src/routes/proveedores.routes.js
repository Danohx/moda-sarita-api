import { Router } from "express";
import { useInternalDb } from "../middleware/dbContext.js";
import { requireAuth, requirePermission } from "../middleware/seguridad.js";
import {
  getProveedores,
  postProveedor,
  patchProveedor,
  patchProveedorStatus,
} from "../controllers/proveedores.controller.js";

const router = Router();

router.use(useInternalDb, requireAuth);

router.get("/", requirePermission("inventario.proveedores.read"), getProveedores);
router.post("/", requirePermission("inventario.proveedores.create"), postProveedor);
router.patch("/:id", requirePermission("inventario.proveedores.update"), patchProveedor);
router.patch(
  "/:id/status",
  requirePermission("inventario.proveedores.deactivate"),
  patchProveedorStatus,
);

export default router;
