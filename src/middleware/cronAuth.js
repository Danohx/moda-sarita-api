/** Solo deja pasar a las tareas programadas que envían CRON_SECRET. */
export function requireCronSecret(req, res, next) {
  const secreto = String(process.env.CRON_SECRET || "").trim();
  const autorizacion = String(req.get("Authorization") || "").trim();
  const bearer = autorizacion.startsWith("Bearer ")
    ? autorizacion.slice(7).trim()
    : "";
  const encabezado = String(req.get("x-cron-secret") || "").trim();

  if (!secreto || (bearer !== secreto && encabezado !== secreto)) {
    return res.status(401).json({ ok: false, msg: "Cron no autorizado" });
  }

  return next();
}
