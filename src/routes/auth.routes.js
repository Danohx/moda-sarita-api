import { Router } from "express";
import { body, validationResult } from "express-validator";
import {
  register,
  verifyEmail,
  login,
  sendMagicLink,
  verifyMagicLink,
  verifyLogin2FA,
  requestPasswordReset,
  resetPassword,
  refreshSession,
  logout,
  revokeAllSessions,
  verifySession,
  getMe,
} from "../controllers/auth.controller.js";
import { useInternalDb } from "../middleware/dbContext.js";
import { requireAuth } from "../middleware/seguridad.js";
import {
  forgotPasswordLimiter,
  loginLimiter,
  magicLinkLimiter,
  registerLimiter,
  tokenLimiter,
} from "../middleware/rateLimit.js";

const router = Router();

const validar = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      ok: false,
      msg: "Datos inválidos",
      errores: errors.array(),
    });
  }
  next();
};

// Conserva el correo tal como lo escribió la persona; solo unifica mayúsculas.
const correoValido = () =>
  body("correo").isString().trim().toLowerCase().isEmail().isLength({ max: 150 });

router.use(useInternalDb);

router.post(
  "/register",
  registerLimiter,
  body("nombre")
    .trim()
    .notEmpty()
    .matches(/^[a-zA-ZÁ-ÿ\u00f1\u00d1\s]+$/),
  body("apellidoPaterno")
    .trim()
    .notEmpty()
    .matches(/^[a-zA-ZÁ-ÿ\u00f1\u00d1\s]+$/),
  body("apellidoMaterno")
    .optional({ nullable: true })
    .trim()
    .matches(/^[a-zA-ZÁ-ÿ\u00f1\u00d1\s]*$/),
  correoValido(),
  body("contrasena").isString().isLength({ min: 8 }),
  body("aceptaTerminos").optional().isBoolean({ strict: true }),
  validar,
  register,
);

router.post(
  "/verify-email",
  tokenLimiter,
  body("token").isString().notEmpty(),
  body("contrasena").isString().notEmpty(),
  validar,
  verifyEmail,
);

router.post(
  "/login",
  loginLimiter,
  correoValido(),
  body("contrasena").isString().notEmpty(),
  validar,
  login,
);

router.post(
  "/magic-link",
  magicLinkLimiter,
  correoValido(),
  validar,
  sendMagicLink,
);

router.post(
  "/magic-verify",
  tokenLimiter,
  body("token").isString().notEmpty(),
  validar,
  verifyMagicLink,
);

router.post(
  "/2fa-verify",
  tokenLimiter,
  body("tempToken").isString().notEmpty(),
  body("otpCode").isString().notEmpty(),
  validar,
  verifyLogin2FA,
);

router.post(
  "/forgot-password",
  forgotPasswordLimiter,
  correoValido(),
  validar,
  requestPasswordReset,
);

router.post(
  "/reset-password",
  tokenLimiter,
  body("token").isString().notEmpty(),
  body("nuevaContrasena").isString().isLength({ min: 8 }),
  validar,
  resetPassword,
);

router.post(
  "/refresh-token",
  body("refreshToken").optional().isString().notEmpty(),
  validar,
  refreshSession,
);

router.post(
  "/logout",
  body("refreshToken").optional().isString(),
  validar,
  logout,
);

router.post("/revoke-all", requireAuth, revokeAllSessions);
router.get("/verify", requireAuth, verifySession);
router.get("/me", requireAuth, getMe);

export default router;
