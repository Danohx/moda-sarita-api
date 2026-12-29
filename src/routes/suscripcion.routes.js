import { Router } from "express";
import rateLimit from "express-rate-limit";
import { body, param, validationResult } from "express-validator";
import { baja, confirmar, suscribir } from "../controllers/suscripcion.controller.js";
import { useInternalDb } from "../middleware/dbContext.js";

const router = Router();

const validar = (req, res, next) => {
  const errors = validationResult(req);
  if (errors.isEmpty()) return next();
  return res.status(400).json({ ok: false, msg: errors.array()[0].msg });
};

const limite = (max) =>
  rateLimit({
    windowMs: 10 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { ok: false, msg: "Demasiadas solicitudes. Intenta más tarde." },
  });

// El rol de la tienda pública no puede actualizar suscripciones; por eso se usa
// la conexión interna, igual que en los avisos de pago.
router.use(useInternalDb);

router.post(
  "/",
  limite(5),
  body("email").trim().isEmail().withMessage("Escribe un correo válido.").isLength({ max: 150 }).withMessage("El correo es demasiado largo."),
  body("acepta").custom((v) => v === true).withMessage("Acepta recibir correos para suscribirte."),
  validar,
  suscribir,
);
router.post("/confirmar", limite(20), confirmar);
// Gmail y otros proveedores llaman aquí desde pocas direcciones: límite holgado.
router.post("/baja/:token", limite(300), param("token").isUUID().withMessage("El enlace de baja no es válido."), validar, baja);

export default router;
