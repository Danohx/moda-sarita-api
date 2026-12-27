// src/routes/configuracion.routes.js

import { Router } from "express";
import { useInternalDb, usePublicDb } from "../middleware/dbContext.js";
import {
  requireAuth,
  requireAnyPermission,
  requirePermission,
} from "../middleware/seguridad.js";

import {
  getParametrosAdmin,
  getParametrosModuloAdmin,
  getParametrosAgrupadosAdmin,
  getParametrosPublicos,
  patchParametro,
  getMetodosPagoAdmin,
  getMetodosPagoPOS,
  getMetodosPagoWeb,
  patchMetodoPago,
} from "../controllers/configuracion.controller.js";

import {
  deleteZona,
  getZonasAdmin,
  getZonasTienda,
  postZona,
  putZona,
} from "../controllers/zonasEntrega.controller.js";

const router = Router();

router.get("/tienda/parametros", usePublicDb, getParametrosPublicos);
router.get("/tienda/metodos-pago/web", usePublicDb, getMetodosPagoWeb);
router.get("/tienda/zonas-entrega", usePublicDb, getZonasTienda);

const verAjustes = [useInternalDb, requireAuth, requirePermission("configuracion.ajustes.view")];
const editarAjustes = [useInternalDb, requireAuth, requirePermission("configuracion.ajustes.manage")];

router.get("/admin/zonas-entrega", verAjustes, getZonasAdmin);
router.post("/admin/zonas-entrega", editarAjustes, postZona);
router.put("/admin/zonas-entrega/:id", editarAjustes, putZona);
router.delete("/admin/zonas-entrega/:id", editarAjustes, deleteZona);

router.get(
  "/pos/metodos-pago",
  useInternalDb,
  requireAuth,
  requireAnyPermission("ventas.pos.create", "ventas.pedidos.create"),
  getMetodosPagoPOS,
);

router.get(
  "/admin/parametros",
  useInternalDb,
  requireAuth,
  requirePermission("configuracion.ajustes.view"),
  getParametrosAdmin,
);

router.get(
  "/admin/parametros/agrupados",
  useInternalDb,
  requireAuth,
  requirePermission("configuracion.ajustes.view"),
  getParametrosAgrupadosAdmin,
);

router.get(
  "/admin/parametros/modulo/:modulo",
  useInternalDb,
  requireAuth,
  requirePermission("configuracion.ajustes.view"),
  getParametrosModuloAdmin,
);

router.patch(
  "/admin/parametros/:clave",
  useInternalDb,
  requireAuth,
  requirePermission("configuracion.ajustes.manage"),
  patchParametro,
);

router.get(
  "/admin/metodos-pago",
  useInternalDb,
  requireAuth,
  requirePermission("configuracion.metodos_pago.view"),
  getMetodosPagoAdmin,
);

router.patch(
  "/admin/metodos-pago/:codigo",
  useInternalDb,
  requireAuth,
  requirePermission("configuracion.metodos_pago.manage"),
  patchMetodoPago,
);

export default router;