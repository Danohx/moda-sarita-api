import { appDeOrigen } from "../config/origenes.js";

const MINUTO = 60 * 1000;
const DURACION_ACCESO = 15 * MINUTO;
const DURACION_RENOVACION = 7 * 24 * 60 * MINUTO;

// La tienda y el panel comparten la API: cada app usa sus propias cookies para
// que entrar a una no cambie la sesión de la otra. Sin un origen conocido no hay
// app, y por lo tanto tampoco autenticación por cookie.
function nombres(req) {
  const app = appDeOrigen(req.headers.origin);
  return app && { acceso: `ms_${app}_access`, renovacion: `ms_${app}_refresh` };
}

function opciones(path) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path,
  };
}

const RUTA_ACCESO = "/api";
const RUTA_RENOVACION = "/api/auth";

export function usaCookies(req) {
  return nombres(req) !== null;
}

export function leerTokenAcceso(req) {
  return req.cookies?.[nombres(req)?.acceso] || null;
}

export function leerTokenRenovacion(req) {
  return req.cookies?.[nombres(req)?.renovacion] || null;
}

export function guardarSesion(req, res, { accessToken, refreshToken }) {
  const n = nombres(req);
  res.cookie(n.acceso, accessToken, {
    ...opciones(RUTA_ACCESO),
    maxAge: DURACION_ACCESO,
  });
  if (refreshToken) {
    res.cookie(n.renovacion, refreshToken, {
      ...opciones(RUTA_RENOVACION),
      maxAge: DURACION_RENOVACION,
    });
  }
}

export function borrarSesion(req, res) {
  const n = nombres(req);
  if (!n) return;
  res.clearCookie(n.acceso, opciones(RUTA_ACCESO));
  res.clearCookie(n.renovacion, opciones(RUTA_RENOVACION));
}
