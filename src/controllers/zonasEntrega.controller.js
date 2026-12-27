import {
  actualizarZona,
  crearZona,
  eliminarZona,
  listarZonas,
} from "../models/zonasEntrega.model.js";

function responderError(res, error) {
  if (error.code === "NOT_FOUND") {
    return res.status(404).json({ ok: false, msg: error.message });
  }
  if (error.code === "VALIDATION") {
    return res.status(400).json({ ok: false, msg: error.message });
  }
  if (error.code === "22P02") {
    return res.status(400).json({ ok: false, msg: "El identificador no es válido." });
  }
  console.error("Error en zonas de entrega:", error);
  return res.status(500).json({ ok: false, msg: "No se pudieron procesar las zonas de entrega." });
}

export async function getZonasTienda(req, res) {
  try {
    return res.json({ ok: true, data: await listarZonas(req.db, { soloActivas: true }) });
  } catch (error) {
    return responderError(res, error);
  }
}

export async function getZonasAdmin(req, res) {
  try {
    return res.json({ ok: true, data: await listarZonas(req.db) });
  } catch (error) {
    return responderError(res, error);
  }
}

export async function postZona(req, res) {
  try {
    const data = await crearZona(req.db, req.body, req.user.id);
    return res.status(201).json({ ok: true, data });
  } catch (error) {
    return responderError(res, error);
  }
}

export async function putZona(req, res) {
  try {
    const data = await actualizarZona(req.db, req.params.id, req.body, req.user.id);
    return res.json({ ok: true, data });
  } catch (error) {
    return responderError(res, error);
  }
}

export async function deleteZona(req, res) {
  try {
    await eliminarZona(req.db, req.params.id);
    return res.json({ ok: true });
  } catch (error) {
    return responderError(res, error);
  }
}
