import crypto from "crypto";

// Los intentos se guardan en la bitácora: así el límite es el mismo en todas
// las instancias de la API y el administrador puede revisarlos. En las solicitudes
// de enlaces, "cuenta" es más alto que "cuentaIp" para que nadie deje sin enlaces
// a otra persona con unas pocas peticiones.
const MODULO = "seguridad.acceso";

const LIMITES = {
  login_fallido: { minutos: 15, cuentaIp: 5, cuenta: 50, ip: 30 },
  codigo_2fa_fallido: { minutos: 15, cuentaIp: 5, cuenta: 5, ip: 30 },
  verificacion_fallida: { minutos: 15, cuentaIp: 5, cuenta: 10, ip: 30 },
  solicitud_registro: { minutos: 60, cuentaIp: 5, cuenta: 5, ip: 10 },
  solicitud_enlace_magico: { minutos: 15, cuentaIp: 3, cuenta: 10, ip: 15 },
  solicitud_recuperacion: { minutos: 15, cuentaIp: 3, cuenta: 10, ip: 15 },
};

const DESCRIPCIONES = {
  login_fallido: "Intento de inicio de sesión fallido",
  codigo_2fa_fallido: "Código 2FA incorrecto",
  verificacion_fallida: "Contraseña incorrecta al confirmar el correo",
  solicitud_registro: "Solicitud de registro de cuenta",
  solicitud_enlace_magico: "Solicitud de enlace mágico",
  solicitud_recuperacion: "Solicitud de recuperación de contraseña",
};

export function huellaCuenta(correo) {
  return crypto
    .createHash("sha256")
    .update(String(correo).trim().toLowerCase())
    .digest("hex");
}

// Quien reserva el intento espera a que terminen las reservas de la misma cuenta
// o IP: sin ese turno, varias peticiones a la vez contarían lo mismo y pasarían.
async function excedeLimite(client, accion, cuenta, ip) {
  const limite = LIMITES[accion];

  for (const clave of [`cuenta:${cuenta}`, `ip:${ip}`]) {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`${MODULO}:${accion}:${clave}`],
    );
  }

  const { rows } = await client.query(
    `
    SELECT
      COUNT(*) FILTER (WHERE metadata->>'cuenta' = $3 AND metadata->>'ip' = $4)::integer AS cuenta_ip,
      COUNT(*) FILTER (WHERE metadata->>'cuenta' = $3)::integer AS cuenta,
      COUNT(*) FILTER (WHERE metadata->>'ip' = $4)::integer AS ip
    FROM monitoreo.audit_logs
    WHERE modulo = $1
      AND accion = $2
      AND created_at > now() - make_interval(mins => $5)
    `,
    [MODULO, accion, cuenta, ip, limite.minutos],
  );

  const total = rows[0];
  return (
    total.cuenta_ip >= limite.cuentaIp ||
    total.cuenta >= limite.cuenta ||
    total.ip >= limite.ip
  );
}

/**
 * Registra el intento antes de comprobar la contraseña o el código. Devuelve su
 * id, o null si ya se alcanzó el límite. Si el intento resulta correcto, hay que
 * quitarlo con descartarIntento.
 */
export async function reservarIntento(
  db,
  accion,
  { correo, ip, usuarioId = null },
) {
  const cuenta = huellaCuenta(correo);
  const client = await db.connect();

  try {
    await client.query("BEGIN");

    if (await excedeLimite(client, accion, cuenta, ip)) {
      await client.query("ROLLBACK");
      return null;
    }

    const { rows } = await client.query(
      `
      INSERT INTO monitoreo.audit_logs
        (modulo, accion, descripcion, usuario_id, metadata)
      VALUES ($1, $2, $3, $4, $5::jsonb)
      RETURNING id
      `,
      [
        MODULO,
        accion,
        DESCRIPCIONES[accion],
        usuarioId,
        JSON.stringify({ cuenta, ip }),
      ],
    );

    await client.query("COMMIT");
    return rows[0].id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function descartarIntento(db, intentoId) {
  await db.query(
    "DELETE FROM monitoreo.audit_logs WHERE id = $1 AND modulo = $2",
    [intentoId, MODULO],
  );
}

// Antes los correos se guardaban normalizados (Gmail sin puntos ni "+alias").
// Se busca primero el correo exacto y después esa forma antigua.
function formaAntigua(correo) {
  const corte = correo.lastIndexOf("@");
  let usuario = correo.slice(0, corte);
  let dominio = correo.slice(corte + 1);

  if (["gmail.com", "googlemail.com"].includes(dominio)) {
    usuario = usuario.split("+")[0].replace(/\./g, "");
    dominio = "gmail.com";
  } else if (/^(outlook|hotmail|live|msn|icloud|me)\./.test(dominio)) {
    usuario = usuario.split("+")[0];
  } else if (/^(yahoo|ymail|rocketmail)\./.test(dominio)) {
    usuario = usuario.split("-")[0];
  }

  return `${usuario}@${dominio}`;
}

export async function buscarUsuarioPorCorreo(db, correo) {
  const { rows } = await db.query(
    `
    SELECT id, email, password_hash, tfa_enabled, activo, reset_token
    FROM seguridad.usuarios
    WHERE LOWER(email) = ANY($1::text[])
    ORDER BY (LOWER(email) = $2) DESC
    LIMIT 1
    `,
    [[correo, formaAntigua(correo)], correo],
  );
  return rows[0] || null;
}

export async function crearSesion(
  db,
  { sid, usuarioId, refreshHash, userAgent, ip, expiresAt },
) {
  await db.query(
    `
    INSERT INTO seguridad.user_sessions
      (id, user_id, refresh_token_hash, user_agent, ip_address, expires_at)
    VALUES ($1, $2, $3, $4, $5::inet, $6)
    `,
    [sid, usuarioId, refreshHash, userAgent, ip, expiresAt],
  );
}

export async function existeSesion(db, sid) {
  const { rows } = await db.query(
    "SELECT 1 FROM seguridad.user_sessions WHERE id = $1",
    [sid],
  );
  return rows.length > 0;
}

// ===== Registro con verificación de correo =====
// Una cuenta pendiente está inactiva y tiene en reset_token el prefijo
// "verify:". El prefijo la distingue de una cuenta bloqueada por el
// administrador y evita que el token sirva para cambiar la contraseña.
const PREFIJO_VERIFICACION = "verify:";

export function estaPendiente(usuario) {
  return (
    !usuario.activo &&
    String(usuario.reset_token || "").startsWith(PREFIJO_VERIFICACION)
  );
}

export async function guardarRegistroPendiente(
  db,
  {
    usuarioId = null,
    correo,
    passwordHash,
    nombres,
    apellidoPaterno,
    apellidoMaterno,
    tokenHash,
    expira,
    ip,
  },
) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const valores = [
      passwordHash,
      nombres,
      apellidoPaterno,
      apellidoMaterno,
      PREFIJO_VERIFICACION + tokenHash,
      expira,
    ];
    let usuario;

    if (usuarioId) {
      const { rows } = await client.query(
        `
        UPDATE seguridad.usuarios
        SET password_hash = $1, nombres = $2, apellido_paterno = $3,
            apellido_materno = $4, reset_token = $5, reset_expires = $6
        WHERE id = $7
          AND activo = false
          AND reset_token LIKE '${PREFIJO_VERIFICACION}%'
        RETURNING id, email
        `,
        [...valores, usuarioId],
      );
      usuario = rows[0];
      if (!usuario) {
        const error = new Error("El correo ya está registrado.");
        error.code = "23505";
        throw error;
      }
    } else {
      const { rows: roles } = await client.query(
        `
        SELECT id
        FROM seguridad.roles_sistema
        WHERE UPPER(nombre) IN ('CLIENTE_WEB', 'CLIENTE')
          AND activo = true
        ORDER BY CASE WHEN UPPER(nombre) = 'CLIENTE_WEB' THEN 0 ELSE 1 END
        LIMIT 1
        `,
      );
      if (!roles[0]) throw new Error("No existe un rol CLIENTE_WEB activo.");

      const { rows } = await client.query(
        `
        INSERT INTO seguridad.usuarios
          (password_hash, nombres, apellido_paterno, apellido_materno,
           reset_token, reset_expires, email, rol_id, activo, tfa_enabled)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, false)
        RETURNING id, email
        `,
        [...valores, correo, roles[0].id],
      );
      usuario = rows[0];
    }

    await client.query(
      `
      INSERT INTO monitoreo.audit_logs
        (modulo, accion, descripcion, usuario_id, metadata)
      VALUES ('seguridad.registro', 'aceptacion_terminos',
              'La clienta aceptó el aviso de privacidad y la política de cambios',
              $1, $2::jsonb)
      `,
      [
        usuario.id,
        JSON.stringify({ documentos: ["PRIVACIDAD", "POLITICA_CAMBIOS"], ip }),
      ],
    );

    await client.query("COMMIT");
    return usuario;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function buscarRegistroPendiente(db, tokenHash) {
  const { rows } = await db.query(
    `
    SELECT id, email, password_hash
    FROM seguridad.usuarios
    WHERE reset_token = $1
      AND reset_expires > now()
      AND activo = false
    `,
    [PREFIJO_VERIFICACION + tokenHash],
  );
  return rows[0] || null;
}

/**
 * Activa la cuenta y le asigna su perfil de cliente. Si la boutique ya la había
 * dado de alta con ese correo, vincula ese perfil. Devuelve false si el enlace
 * ya se usó.
 */
export async function activarRegistro(db, { usuarioId, tokenHash }) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [
      usuarioId,
    ]);

    const { rows } = await client.query(
      `
      UPDATE seguridad.usuarios
      SET activo = true, reset_token = NULL, reset_expires = NULL
      WHERE id = $1
        AND reset_token = $2
        AND activo = false
      RETURNING id, email, nombres, apellido_paterno, apellido_materno
      `,
      [usuarioId, PREFIJO_VERIFICACION + tokenHash],
    );
    const usuario = rows[0];

    if (!usuario) {
      await client.query("ROLLBACK");
      return false;
    }

    const { rows: perfiles } = await client.query(
      `
      SELECT id, usuario_id
      FROM clientes.clientes
      WHERE LOWER(email) = LOWER($1)
      FOR UPDATE
      `,
      [usuario.email],
    );
    const perfil = perfiles[0];

    if (perfil?.usuario_id) {
      const error = new Error(
        "Ese correo pertenece al perfil de otra cuenta. Comunícate con la boutique.",
      );
      error.code = "PERFIL_VINCULADO";
      throw error;
    }

    if (perfil) {
      await client.query(
        "UPDATE clientes.clientes SET usuario_id = $1 WHERE id = $2",
        [usuario.id, perfil.id],
      );
    } else {
      await client.query(
        `
        INSERT INTO clientes.clientes
          (usuario_id, nombres, apellido_paterno, apellido_materno, email, activo)
        VALUES ($1, $2, $3, $4, $5, true)
        `,
        [
          usuario.id,
          usuario.nombres,
          usuario.apellido_paterno,
          usuario.apellido_materno,
          usuario.email,
        ],
      );
    }

    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
