import bcrypt from "bcryptjs";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import {
  generateAccessToken,
  generateMagicToken,
  generateRefreshToken,
  generateTempToken,
  verifyMagicToken,
  verifyTempToken,
  verify2FAToken,
  verifyRefreshToken,
  hashToken,
} from "../middleware/seguridad.js";
import {
  activarRegistro,
  buscarRegistroPendiente,
  buscarUsuarioPorCorreo,
  crearSesion,
  estaPendiente,
  excedeLimite,
  existeSesion,
  guardarRegistroPendiente,
  registrarIntento,
} from "../models/acceso.model.js";
import {
  enviarEnlaceMagico,
  enviarRecuperacion,
  enviarVerificacionCorreo,
} from "../services/correoAcceso.service.js";
import {
  borrarSesion,
  guardarSesion,
  leerTokenRenovacion,
  usaCookies,
} from "../services/cookiesSesion.service.js";

const passwordRegex =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&.#_-])[A-Za-z\d@$!%*?&.#_-]{8,}$/;

const HORA = 60 * 60 * 1000;
const DURACION_SESION = 7 * 24 * HORA;

// Se compara contra este hash cuando el correo no existe, para que la
// respuesta tarde lo mismo y no revele qué correos están registrados.
const HASH_INEXISTENTE = bcrypt.hashSync(crypto.randomUUID(), 10);

// req.ip respeta "trust proxy"; no se leen cabeceras que el cliente puede falsificar.
function getIp(req) {
  return String(req.ip || "127.0.0.1")
    .replace(/^::ffff:/, "")
    .replace(/^::1$/, "127.0.0.1");
}

function demasiadosIntentos(res) {
  return res.status(429).json({
    ok: false,
    code: "DEMASIADOS_INTENTOS",
    mensaje: "Demasiados intentos. Espera unos minutos y vuelve a intentarlo.",
  });
}

// En el navegador los tokens viajan solo en cookies HttpOnly, fuera del alcance
// de JavaScript. Los clientes sin origen conocido los reciben en la respuesta.
function entregarTokens(req, res, tokens) {
  if (!usaCookies(req)) return tokens;
  guardarSesion(req, res, tokens);
  return {};
}

async function abrirSesion(req, res, user, { sid = crypto.randomUUID(), tfa }) {
  const refreshToken = generateRefreshToken({ userId: user.id, sid });

  await crearSesion(req.db, {
    sid,
    usuarioId: user.id,
    refreshHash: hashToken(refreshToken),
    userAgent: req.headers["user-agent"] || "Unknown",
    ip: getIp(req),
    expiresAt: new Date(Date.now() + DURACION_SESION),
  });

  const accessToken = generateAccessToken({
    userId: user.id,
    correo: user.email,
    sid,
    tfa,
  });

  return {
    ...entregarTokens(req, res, { accessToken, refreshToken }),
    user: { correo: user.email, tfaEnabled: tfa },
  };
}

// ========================= REGISTER =========================
export const register = async (req, res) => {
  const {
    nombre,
    apellidoPaterno,
    apellidoMaterno,
    correo,
    contrasena,
    aceptaTerminos,
  } = req.body;

  if (aceptaTerminos !== true) {
    return res.status(400).json({
      ok: false,
      mensaje:
        "Debes aceptar el aviso de privacidad y la política de cambios para crear tu cuenta.",
    });
  }

  if (!passwordRegex.test(contrasena)) {
    return res.status(400).json({
      ok: false,
      mensaje:
        "La contraseña debe tener al menos 8 caracteres, una mayúscula, una minúscula, un número y un carácter especial.",
    });
  }

  try {
    const origen = { correo, ip: getIp(req) };
    if (await excedeLimite(req.db, "solicitud_registro", origen)) {
      return demasiadosIntentos(res);
    }
    await registrarIntento(req.db, "solicitud_registro", origen);

    const existente = await buscarUsuarioPorCorreo(req.db, correo);
    if (existente && !estaPendiente(existente)) {
      return res
        .status(409)
        .json({ ok: false, mensaje: "El correo ya está registrado." });
    }

    const token = crypto.randomBytes(32).toString("hex");
    const usuario = await guardarRegistroPendiente(req.db, {
      usuarioId: existente?.id,
      correo,
      passwordHash: await bcrypt.hash(contrasena, 10),
      nombres: nombre,
      apellidoPaterno,
      apellidoMaterno: apellidoMaterno || null,
      tokenHash: hashToken(token),
      expira: new Date(Date.now() + 24 * HORA),
      ip: origen.ip,
    });

    try {
      await enviarVerificacionCorreo(usuario.email, token);
    } catch (error) {
      console.error("Error enviando verificación de correo:", error);
      return res.status(502).json({
        ok: false,
        code: "CORREO_NO_ENVIADO",
        mensaje:
          "No pudimos enviar el correo de confirmación. Intenta registrarte de nuevo en unos minutos.",
      });
    }

    return res.status(201).json({
      ok: true,
      requiereVerificacion: true,
      mensaje: "Te enviamos un correo para confirmar tu cuenta.",
      userId: usuario.id,
    });
  } catch (error) {
    if (error.code === "23505") {
      return res
        .status(409)
        .json({ ok: false, mensaje: "El correo ya está registrado." });
    }

    console.error("Error en el registro:", error);
    return res
      .status(500)
      .json({ ok: false, mensaje: "Error interno del servidor." });
  }
};

// ========================= VERIFY EMAIL =========================
// Pide la contraseña del registro: así, si alguien registró un correo ajeno,
// la dueña del correo no activa sin querer una cuenta que otra persona controla.
export const verifyEmail = async (req, res) => {
  const { token, contrasena } = req.body;

  try {
    const tokenHash = hashToken(token);
    const user = await buscarRegistroPendiente(req.db, tokenHash);

    if (!user) {
      return res.status(400).json({
        ok: false,
        mensaje: "El enlace no es válido, ya se usó o caducó.",
      });
    }

    const origen = { correo: user.email, ip: getIp(req), usuarioId: user.id };
    if (await excedeLimite(req.db, "verificacion_fallida", origen)) {
      return demasiadosIntentos(res);
    }

    if (!(await bcrypt.compare(contrasena, user.password_hash))) {
      await registrarIntento(req.db, "verificacion_fallida", origen);
      return res.status(401).json({
        ok: false,
        mensaje:
          "La contraseña no coincide con la del registro. Si no la recuerdas, regístrate de nuevo.",
      });
    }

    if (!(await activarRegistro(req.db, { usuarioId: user.id, tokenHash }))) {
      return res
        .status(400)
        .json({ ok: false, mensaje: "El enlace ya se usó." });
    }

    return res.json({
      requires2FA: false,
      ...(await abrirSesion(req, res, user, { tfa: false })),
      mensaje: "Correo confirmado. Tu cuenta está activa.",
    });
  } catch (error) {
    if (error.code === "PERFIL_VINCULADO") {
      return res
        .status(409)
        .json({ ok: false, code: error.code, mensaje: error.message });
    }

    console.error("Error al verificar correo:", error);
    return res
      .status(500)
      .json({ ok: false, mensaje: "Error interno del servidor." });
  }
};

// ========================= LOGIN =========================
export const login = async (req, res) => {
  const { correo, contrasena } = req.body;

  try {
    const origen = { correo, ip: getIp(req) };
    if (await excedeLimite(req.db, "login_fallido", origen)) {
      return demasiadosIntentos(res);
    }

    const user = await buscarUsuarioPorCorreo(req.db, correo);
    const ok = await bcrypt.compare(
      contrasena,
      user?.password_hash || HASH_INEXISTENTE,
    );

    if (!user || !ok) {
      await registrarIntento(req.db, "login_fallido", {
        ...origen,
        usuarioId: user?.id,
      });
      return res.status(401).json({ mensaje: "Credenciales inválidas." });
    }

    if (estaPendiente(user)) {
      return res.status(403).json({
        code: "CORREO_NO_VERIFICADO",
        mensaje:
          "Confirma tu correo para entrar. Si ya no tienes el enlace, regístrate de nuevo y te enviaremos otro.",
      });
    }

    if (!user.activo) {
      return res.status(403).json({
        code: "CUENTA_INACTIVA",
        mensaje: "Tu cuenta está desactivada. Comunícate con la boutique.",
      });
    }

    if (user.tfa_enabled) {
      return res.json({
        requires2FA: true,
        tempToken: generateTempToken({ userId: user.id, correo: user.email }),
        mensaje: "Credenciales válidas. Se requiere 2FA.",
      });
    }

    return res.json({
      requires2FA: false,
      ...(await abrirSesion(req, res, user, { tfa: false })),
      mensaje: "Inicio de sesión exitoso.",
    });
  } catch (e) {
    console.error("Error en el login:", e);
    return res.status(500).json({ mensaje: "Error interno del servidor." });
  }
};

// ========================= 2FA VERIFY (LOGIN) =========================
export const verifyLogin2FA = async (req, res) => {
  const { tempToken, otpCode } = req.body;

  let decoded;
  try {
    decoded = verifyTempToken(tempToken);
  } catch {
    return res
      .status(401)
      .json({ mensaje: "La verificación caducó. Inicia sesión de nuevo." });
  }

  try {
    const { rows } = await req.db.query(
      `SELECT id, email, tfa_secret, tfa_enabled
       FROM seguridad.usuarios
       WHERE id = $1 AND activo = true`,
      [decoded.sub],
    );
    const user = rows[0];

    if (!user)
      return res.status(401).json({ mensaje: "La cuenta no está disponible." });
    if (!user.tfa_enabled)
      return res.status(400).json({ mensaje: "2FA no está habilitado." });

    const origen = { correo: user.email, ip: getIp(req), usuarioId: user.id };
    if (await excedeLimite(req.db, "codigo_2fa_fallido", origen)) {
      return demasiadosIntentos(res);
    }

    if (!verify2FAToken(user.tfa_secret, otpCode)) {
      await registrarIntento(req.db, "codigo_2fa_fallido", origen);
      return res
        .status(401)
        .json({ success: false, mensaje: "Código 2FA inválido." });
    }

    return res.json({
      success: true,
      ...(await abrirSesion(req, res, user, { sid: decoded.sid, tfa: true })),
      mensaje: "Inicio de sesión 2FA exitoso.",
    });
  } catch (e) {
    if (e.code === "23505") {
      return res
        .status(401)
        .json({ mensaje: "Esta verificación ya se usó. Inicia sesión de nuevo." });
    }
    console.error("Error al verificar 2FA:", e);
    return res.status(500).json({ mensaje: "Error al verificar 2FA." });
  }
};

// ========================= MAGIC LINK =========================
export const sendMagicLink = async (req, res) => {
  const { correo } = req.body;

  try {
    const origen = { correo, ip: getIp(req) };
    if (await excedeLimite(req.db, "solicitud_enlace_magico", origen)) {
      return demasiadosIntentos(res);
    }

    const user = await buscarUsuarioPorCorreo(req.db, correo);
    await registrarIntento(req.db, "solicitud_enlace_magico", {
      ...origen,
      usuarioId: user?.id,
    });

    if (user?.activo) {
      try {
        await enviarEnlaceMagico(
          user.email,
          generateMagicToken({ userId: user.id, correo: user.email }),
        );
      } catch (error) {
        // Se responde igual para no revelar que la cuenta existe.
        console.error("Error enviando enlace mágico:", error);
      }
    }

    return res.json({
      mensaje:
        "Si el correo está registrado, recibirás un enlace de acceso en unos minutos.",
    });
  } catch (e) {
    console.error("Error magic link:", e);
    return res
      .status(500)
      .json({ mensaje: "Error al enviar el enlace mágico." });
  }
};

export const verifyMagicLink = async (req, res) => {
  const invalido = () =>
    res.status(401).json({ mensaje: "Enlace inválido, usado o expirado." });

  let decoded;
  try {
    decoded = verifyMagicToken(req.body.token);
  } catch {
    return invalido();
  }

  try {
    const { rows } = await req.db.query(
      `SELECT id, email, tfa_enabled
       FROM seguridad.usuarios
       WHERE id = $1 AND email = $2 AND activo = true`,
      [decoded.sub, decoded.correo],
    );
    const user = rows[0];

    // La sesión se crea con el identificador del enlace: si ya existe, se usó.
    if (!user || (await existeSesion(req.db, decoded.jti))) return invalido();

    if (user.tfa_enabled) {
      return res.json({
        requires2FA: true,
        tempToken: generateTempToken({
          userId: user.id,
          correo: user.email,
          sid: decoded.jti,
        }),
        mensaje: "Enlace verificado. Se requiere 2FA.",
      });
    }

    return res.json({
      requires2FA: false,
      ...(await abrirSesion(req, res, user, { sid: decoded.jti, tfa: false })),
      mensaje: "Inicio de sesión exitoso.",
    });
  } catch (e) {
    if (e.code === "23505") return invalido();
    console.error("Error al verificar enlace mágico:", e);
    return res.status(500).json({ mensaje: "Error interno del servidor." });
  }
};

// ========================= PASSWORD RESET =========================
export const requestPasswordReset = async (req, res) => {
  const { correo } = req.body;

  try {
    const origen = { correo, ip: getIp(req) };
    if (await excedeLimite(req.db, "solicitud_recuperacion", origen)) {
      return demasiadosIntentos(res);
    }

    const user = await buscarUsuarioPorCorreo(req.db, correo);
    await registrarIntento(req.db, "solicitud_recuperacion", {
      ...origen,
      usuarioId: user?.id,
    });

    if (user?.activo) {
      const token = crypto.randomBytes(32).toString("hex");
      await req.db.query(
        "UPDATE seguridad.usuarios SET reset_token = $1, reset_expires = $2 WHERE id = $3",
        [hashToken(token), new Date(Date.now() + HORA), user.id],
      );

      try {
        await enviarRecuperacion(user.email, token);
      } catch (error) {
        // Se responde igual para no revelar que la cuenta existe.
        console.error("Error enviando recuperación:", error);
      }
    }

    return res.json({
      mensaje:
        "Si el correo está registrado, recibirás un enlace de recuperación.",
    });
  } catch (e) {
    console.error("Error forgot password:", e);
    return res.status(500).json({ mensaje: "Error interno." });
  }
};

export const resetPassword = async (req, res) => {
  const { token, nuevaContrasena } = req.body;

  if (!passwordRegex.test(nuevaContrasena)) {
    return res.status(400).json({
      mensaje: "La contraseña no cumple con los requisitos de seguridad.",
    });
  }

  try {
    const { rows } = await req.db.query(
      `UPDATE seguridad.usuarios
       SET password_hash = $1, reset_token = NULL, reset_expires = NULL
       WHERE reset_token = $2 AND reset_expires > now() AND activo = true
       RETURNING id`,
      [await bcrypt.hash(nuevaContrasena, 10), hashToken(token)],
    );

    if (rows.length === 0)
      return res.status(400).json({ mensaje: "Enlace inválido o expirado." });

    // revoca sesiones por seguridad
    await req.db.query(
      "UPDATE seguridad.user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
      [rows[0].id],
    );

    return res.json({
      mensaje: "Contraseña actualizada exitosamente. Ya puedes iniciar sesión.",
    });
  } catch (e) {
    console.error("Error reset password:", e);
    return res.status(500).json({ mensaje: "Error al actualizar contraseña." });
  }
};

// ========================= REFRESH TOKEN =========================
export const refreshSession = async (req, res) => {
  const refreshToken = req.body?.refreshToken || leerTokenRenovacion(req);
  if (!refreshToken)
    return res.status(401).json({ mensaje: "Token requerido" });

  const rechazar = (mensaje) => {
    borrarSesion(req, res);
    return res.status(403).json({ mensaje });
  };

  try {
    const decoded = verifyRefreshToken(refreshToken);
    const sid = decoded.sid;
    const userId = decoded.sub;

    const refreshHash = hashToken(refreshToken);

    const { rows: sessions } = await req.db.query(
      `SELECT id, user_id, expires_at, revoked_at
       FROM seguridad.user_sessions
       WHERE id = $1 AND refresh_token_hash = $2`,
      [sid, refreshHash],
    );

    if (sessions.length === 0)
      return rechazar("Sesión inválida o revocada.");

    const s = sessions[0];
    if (s.revoked_at)
      return rechazar("Sesión revocada.");
    if (new Date(s.expires_at) <= new Date())
      return rechazar("Sesión expirada.");

    const { rows: users } = await req.db.query(
      "SELECT id, email, tfa_enabled FROM seguridad.usuarios WHERE id = $1 AND activo = true",
      [userId],
    );
    if (users.length === 0)
      return rechazar("Usuario no existe o inactivo");

    const u = users[0];
    const accessToken = generateAccessToken({
      userId: u.id,
      correo: u.email,
      sid,
      tfa: !!u.tfa_enabled,
    });

    return res.json({
      ok: true,
      ...entregarTokens(req, res, { accessToken }),
    });
  } catch (e) {
    if (e instanceof jwt.JsonWebTokenError)
      return rechazar("Token inválido o expirado");
    console.error("Error al renovar sesión:", e);
    return res.status(500).json({ mensaje: "Error interno del servidor." });
  }
};

// ========================= LOGOUT =========================
export const logout = async (req, res) => {
  const refreshToken = req.body?.refreshToken || leerTokenRenovacion(req);
  borrarSesion(req, res);
  if (!refreshToken) return res.sendStatus(204);

  try {
    const decoded = verifyRefreshToken(refreshToken);
    await req.db.query(
      "UPDATE seguridad.user_sessions SET revoked_at = now() WHERE id = $1",
      [decoded.sid],
    );
  } catch (_) {}

  return res.sendStatus(204);
};

// ========================= REVOKE ALL =========================
export const revokeAllSessions = async (req, res) => {
  const userId = req.user.id;

  try {
    await req.db.query(
      "UPDATE seguridad.user_sessions SET revoked_at = now() WHERE user_id = $1",
      [userId],
    );
    return res.json({
      mensaje: "Se han cerrado todas las sesiones en todos los dispositivos.",
    });
  } catch (e) {
    console.error("Error revoke all:", e);
    return res.status(500).json({ mensaje: "Error al revocar sesiones." });
  }
};

export const verifySession = (req, res) => {
  return res.json({ ok: true, user: req.user });
};

// ========================= ME =========================
export const getMe = async (req, res) => {
  try {
    const { rows } = await req.db.query(
      `
        SELECT
          u.id,
          u.email,
          u.nombres,
          u.apellido_paterno,
          u.apellido_materno,
          u.activo,
          u.tfa_enabled AS "tfaEnabled",
          u.fecha_creacion AS "fechaCreacion",
          r.id AS "rolId",
          r.nombre AS rol,
          c.id AS "clienteId",
          c.telefono,
          c.tiene_credito AS "tieneCredito",
          c.limite_credito AS "limiteCredito",
          c.saldo_deudor AS "saldoDeudor",
          c.puede_apartar AS "puedeApartar"
        FROM seguridad.usuarios u
        LEFT JOIN seguridad.roles_sistema r ON r.id = u.rol_id
        LEFT JOIN clientes.clientes c ON c.usuario_id = u.id
        WHERE u.id = $1::uuid
        LIMIT 1
      `,
      [req.user.id],
    );

    const user = rows[0];
    if (!user) {
      return res
        .status(404)
        .json({ ok: false, mensaje: "Usuario no encontrado." });
    }

    return res.json({
      ...user,
      nombre: [user.nombres, user.apellido_paterno, user.apellido_materno]
        .filter(Boolean)
        .join(" "),
      permisos: req.user.permisos || [],
    });
  } catch (error) {
    console.error("getMe error:", error);
    return res.status(500).json({
      ok: false,
      mensaje: "Error obteniendo la sesión.",
    });
  }
};