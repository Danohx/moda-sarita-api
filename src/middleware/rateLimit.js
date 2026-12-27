import rateLimit from "express-rate-limit";

// Primera barrera, en memoria y por IP. El límite por cuenta, compartido entre
// instancias, está en models/acceso.model.js.
const limitar = (minutos, max) =>
  rateLimit({
    windowMs: minutos * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      ok: false,
      msg: "Demasiados intentos. Espera unos minutos y vuelve a intentarlo.",
    },
  });

export const loginLimiter = limitar(5, 5);
export const magicLinkLimiter = limitar(5, 5);
export const forgotPasswordLimiter = limitar(5, 3);
export const registerLimiter = limitar(60, 10);
export const tokenLimiter = limitar(5, 20);
