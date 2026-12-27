import {
  listProveedores,
  createProveedor,
  updateProveedor,
  setProveedorStatus,
} from "../models/proveedores.model.js";

const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Devuelve los campos presentes ya limpios, o el mensaje del primer error.
function leerProveedor(body, { parcial = false } = {}) {
  const datos = {};

  for (const campo of [
    "empresa",
    "telefono",
    "nombre_contacto",
    "email",
    "direccion",
  ]) {
    if (body?.[campo] === undefined) continue;
    datos[campo] = String(body[campo] ?? "").trim() || null;
  }

  const validar = (campo) => !parcial || datos[campo] !== undefined;

  if (validar("empresa") && (datos.empresa ?? "").length < 2) {
    return { error: "empresa es requerida (mínimo 2 caracteres)" };
  }
  if (validar("telefono") && (datos.telefono ?? "").length < 6) {
    return { error: "telefono es requerido (mínimo 6 caracteres)" };
  }
  if (datos.email && !EMAIL_VALIDO.test(datos.email)) {
    return { error: "El correo no es válido" };
  }

  if (datos.email) datos.email = datos.email.toLowerCase();
  return { datos };
}

export async function getProveedores(req, res) {
  try {
    const q = req.query.q ? String(req.query.q).trim() : null;
    const includeInactive = req.query.includeInactive === "true";
    const data = await listProveedores(req.db, { q, includeInactive });
    return res.json({ ok: true, data });
  } catch (err) {
    console.error("getProveedores error:", err);
    return res
      .status(500)
      .json({
        ok: false,
        msg: "Error listando proveedores",
        detail: err.message,
      });
  }
}

export async function postProveedor(req, res) {
  try {
    const { datos, error } = leerProveedor(req.body);
    if (error) return res.status(400).json({ ok: false, msg: error });

    const created = await createProveedor(req.db, datos);

    return res.status(201).json({ ok: true, data: created });
  } catch (err) {
    if (err.code === "23505") {
      return res
        .status(409)
        .json({
          ok: false,
          msg: "Proveedor duplicado (teléfono/email)",
          detail: err.detail,
        });
    }
    console.error("postProveedor error:", err);
    return res
      .status(500)
      .json({ ok: false, msg: "Error creando proveedor", detail: err.message });
  }
}

export async function patchProveedor(req, res) {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ ok: false, msg: "id inválido" });

    const { datos, error } = leerProveedor(req.body, { parcial: true });
    if (error) return res.status(400).json({ ok: false, msg: error });

    const updated = await updateProveedor(req.db, id, datos);
    if (!updated)
      return res
        .status(404)
        .json({ ok: false, msg: "Proveedor no encontrado" });

    return res.json({ ok: true, data: updated });
  } catch (err) {
    if (err.code === "23505") {
      return res
        .status(409)
        .json({
          ok: false,
          msg: "Proveedor duplicado (teléfono/email)",
          detail: err.detail,
        });
    }
    console.error("patchProveedor error:", err);
    return res
      .status(500)
      .json({
        ok: false,
        msg: "Error actualizando proveedor",
        detail: err.message,
      });
  }
}

export async function patchProveedorStatus(req, res) {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ ok: false, msg: "id inválido" });

    const { activo } = req.body || {};
    if (typeof activo !== "boolean")
      return res
        .status(400)
        .json({ ok: false, msg: "activo debe ser boolean" });

    const row = await setProveedorStatus(req.db, id, activo);
    if (!row)
      return res
        .status(404)
        .json({ ok: false, msg: "Proveedor no encontrado" });

    return res.json({ ok: true, data: row });
  } catch (err) {
    console.error("patchProveedorStatus error:", err);
    return res
      .status(500)
      .json({ ok: false, msg: "Error cambiando estatus", detail: err.message });
  }
}
