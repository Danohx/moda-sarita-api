import { Router } from "express";
import { useInternalDb } from "../middleware/dbContext.js";
import { requireAuth } from "../middleware/seguridad.js";
import {
  deleteDireccion,
  getCredito,
  getDirecciones,
  getMovimientosCredito,
  getPedidoById,
  getPedidos,
  getPerfil,
  patchDireccionPrincipal,
  patchPerfil,
  patchUbicacionDireccion,
  postCancelarPedido,
  postDireccion,
  postPedido,
} from "../controllers/tienda.controller.js";

const router = Router();

router.use(useInternalDb, requireAuth);

router.get("/perfil", getPerfil);
router.patch("/perfil", patchPerfil);

router.get("/direcciones", getDirecciones);
router.post("/direcciones", postDireccion);
router.patch("/direcciones/:id/principal", patchDireccionPrincipal);
router.patch("/direcciones/:id/ubicacion", patchUbicacionDireccion);
router.delete("/direcciones/:id", deleteDireccion);

router.get("/credito", getCredito);
router.get("/credito/movimientos", getMovimientosCredito);

router.get("/pedidos", getPedidos);
router.post("/pedidos", postPedido);
router.get("/pedidos/:id", getPedidoById);
router.post("/pedidos/:id/cancelar", postCancelarPedido);

export default router;
