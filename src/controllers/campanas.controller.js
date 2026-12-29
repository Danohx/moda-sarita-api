import {
  actualizarCampana,
  cancelarCampana,
  crearCampana,
  iniciarCampana,
  listarCampanas,
  obtenerCampana,
  programarCampana,
  registrarEvento,
} from "../models/campanas.model.js";
import {
  continuarEnSegundoPlano,
  firmaValida,
  metricasActivas,
  procesarCampanasPendientes,
} from "../services/campanas.service.js";
import { borrarSolicitudesViejas } from "../models/suscripcion.model.js";
import { contarAudiencia } from "../services/segmentos.service.js";
import { anotar } from "../utils/bitacora.util.js";

const ESTADO_HTTP = { VALIDATION: 400, NOT_FOUND: 404, ESTADO: 409, 23503: 400 };

const manejar = (accion, respaldo) => async (req, res) => {
  try {
    await accion(req, res);
  } catch (error) {
    const status = ESTADO_HTTP[error.code];
    if (!status) console.error(respaldo, error);
    const msg = error.code === "23503" ? "La plantilla o el segmento no existe." : status ? error.message : respaldo;
    res.status(status || 500).json({ ok: false, msg });
  }
};

const datos = (req) => ({
  nombre: String(req.body.nombre).trim(),
  plantillaId: req.body.plantilla_id,
  segmentoId: req.body.segmento_id || null,
  usuarioId: req.user.id,
});

const responder = async (req, res, msg, status = 200) =>
  res.status(status).json({ ok: true, msg, data: await obtenerCampana(req.db, req.params.id) });

export const getCampanas = manejar(async (req, res) => {
  const limit = Number(req.query.limit ?? 25);
  const offset = Number(req.query.offset ?? 0);
  const { items, total } = await listarCampanas(req.db, { limit, offset });
  res.json({
    ok: true,
    data: items,
    metricas_activas: metricasActivas(),
    pagination: { total, limit, offset, hasMore: offset + items.length < total },
  });
}, "Error listando campañas");

export const postCampana = manejar(async (req, res) => {
  const data = await crearCampana(req.db, datos(req));
  await anotar(req, "marketing.campanas", "create", `Se creó la campaña «${data.nombre}».`, { id: data.id });
  res.status(201).json({ ok: true, msg: "Campaña guardada como borrador", data });
}, "Error creando campaña");

export const patchCampana = manejar(async (req, res) => {
  const data = await actualizarCampana(req.db, req.params.id, datos(req));
  if (!data) return res.status(404).json({ ok: false, msg: "Campaña no encontrada." });
  await anotar(req, "marketing.campanas", "update", `Se editó la campaña «${data.nombre}».`, { id: data.id });
  return res.json({ ok: true, msg: "Campaña actualizada", data });
}, "Error actualizando campaña");

export const postAudiencia = manejar(async (req, res) => {
  res.json({ ok: true, data: { total: await contarAudiencia(req.db, req.body?.criterios ?? null) } });
}, "Error calculando la audiencia");

export const postEnviar = manejar(async (req, res) => {
  const { id } = req.params;
  const total = await iniciarCampana(req.db, id, req.user.id);
  const campana = await obtenerCampana(req.db, id);
  await anotar(req, "marketing.campanas", "send", `Se envió la campaña «${campana.nombre}» a ${total} personas.`, { id, total });
  res.status(202).json({ ok: true, msg: `Enviando a ${total} personas`, data: campana });
  continuarEnSegundoPlano(req.db, id);
}, "Error enviando campaña");

export const postContinuar = manejar(async (req, res) => {
  const campana = await obtenerCampana(req.db, req.params.id);
  if (!campana) return res.status(404).json({ ok: false, msg: "Campaña no encontrada." });
  if (campana.estado !== "ENVIANDO") return res.status(409).json({ ok: false, msg: "No hay envíos pendientes." });
  res.status(202).json({ ok: true, msg: "Se retomó el envío", data: campana });
  return continuarEnSegundoPlano(req.db, campana.id);
}, "Error retomando campaña");

export const postProgramar = manejar(async (req, res) => {
  await programarCampana(req.db, req.params.id, req.body.fecha, req.user.id);
  await anotar(req, "marketing.campanas", "schedule", `Se programó una campaña para el ${req.body.fecha}.`, { id: req.params.id });
  await responder(req, res, "Campaña programada");
}, "Error programando campaña");

export const postCancelar = manejar(async (req, res) => {
  await cancelarCampana(req.db, req.params.id, req.user.id);
  await anotar(req, "marketing.campanas", "cancel", "Se canceló el envío de una campaña.", { id: req.params.id });
  await responder(req, res, "Envío cancelado");
}, "Error cancelando campaña");

export const cronCampanas = manejar(async (req, res) => {
  await borrarSolicitudesViejas(req.db);
  res.json({ ok: true, data: await procesarCampanasPendientes(req.db) });
}, "Error procesando campañas");

export const postEventoResend = manejar(async (req, res) => {
  if (!metricasActivas()) return res.status(503).json({ ok: false, msg: "Métricas sin configurar" });
  const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const valida = firmaValida({
    id: req.get("svix-id"),
    fecha: req.get("svix-timestamp"),
    firmas: req.get("svix-signature"),
    cuerpo,
  });
  if (!valida) return res.status(401).json({ ok: false, msg: "Firma no válida" });

  const evento = JSON.parse(cuerpo.toString("utf8"));
  const guardado = await registrarEvento(req.db, {
    tipo: evento.type,
    messageId: evento.data?.email_id,
    rebotePermanente: evento.data?.bounce?.type === "Permanent",
  });
  // Resend repite el aviso si no recibe un 200.
  return res.status(guardado ? 200 : 503).json({ ok: guardado });
}, "Error guardando evento de correo");
