// Fechas de negocio: el día va de medianoche a medianoche en la Ciudad de
// México, sin importar la zona horaria del servidor (Vercel y Neon usan UTC).
export const ZONA_NEGOCIO = "America/Mexico_City";

const formato = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONA_NEGOCIO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function hoyMexico(ahora = new Date()) {
  const p = Object.fromEntries(
    formato.formatToParts(ahora).map((parte) => [parte.type, parte.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

export function sumarDias(ymd, dias) {
  const fecha = new Date(`${ymd}T00:00:00Z`);
  fecha.setUTCDate(fecha.getUTCDate() + dias);
  return fecha.toISOString().slice(0, 10);
}

// Devuelve la fecha si existe en el calendario; si no, null.
export function fechaValida(valor) {
  const texto = String(valor ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return null;
  const fecha = new Date(`${texto}T00:00:00Z`);
  return !Number.isNaN(fecha.getTime()) &&
    fecha.toISOString().slice(0, 10) === texto
    ? texto
    : null;
}
