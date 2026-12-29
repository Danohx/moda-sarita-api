import { Router } from "express";
import { query, validationResult } from "express-validator";
import { useInternalDb } from "../middleware/dbContext.js";
import { requireAuth, requirePermission } from "../middleware/seguridad.js";
import { getAuditLogs, getModulosBitacora } from "../controllers/auditLogs.controller.js";

const router = Router();

const validar = (req, res, next) =>
  validationResult(req).isEmpty() ? next() : res.status(400).json({ ok: false, msg: "Filtros no válidos" });

router.use(useInternalDb, requireAuth, requirePermission("configuracion.bitacora.view"));

router.get(
  "/",
  query("limit").optional().isInt({ min: 1, max: 100 }),
  query("offset").optional().isInt({ min: 0 }),
  query("q").optional().isString().isLength({ max: 100 }),
  query("modulo").optional().isString().isLength({ max: 50 }),
  query(["desde", "hasta"]).optional().isDate({ format: "YYYY-MM-DD" }),
  query("tecnicos").optional().isBoolean(),
  validar,
  getAuditLogs,
);
router.get("/modulos", getModulosBitacora);

export default router;
