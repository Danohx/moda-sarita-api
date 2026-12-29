import { getDashboardData, resolverAcceso } from "../models/dashboard.model.js";
import { fechaValida, hoyMexico, sumarDias } from "../services/periodo.service.js";

const VALID_RANGES = new Set(["today", "7d", "30d", "month", "custom"]);

function toSafeLimit(value, fallback, max) {
  const n = Number(value);

  if (!Number.isInteger(n)) return fallback;
  if (n <= 0) return fallback;
  if (n > max) return max;

  return n;
}

// Ambas fechas están incluidas en el periodo.
function resolveDateRange(query = {}) {
  const hoy = hoyMexico();
  const range = VALID_RANGES.has(query.range) ? query.range : "7d";

  if (range === "today") return { range, fromDate: hoy, toDate: hoy };
  if (range === "30d")
    return { range, fromDate: sumarDias(hoy, -29), toDate: hoy };
  if (range === "month")
    return { range, fromDate: `${hoy.slice(0, 8)}01`, toDate: hoy };

  if (range === "custom") {
    const fromDate = fechaValida(query.from);
    const toDate = fechaValida(query.to);
    // Se limita a un año: la gráfica es diaria.
    if (
      fromDate &&
      toDate &&
      fromDate <= toDate &&
      sumarDias(fromDate, 366) >= toDate
    )
      return { range, fromDate, toDate };
  }

  return { range: "7d", fromDate: sumarDias(hoy, -6), toDate: hoy };
}

export async function getDashboard(req, res) {
  try {
    if (!req.db) {
      return res.status(500).json({
        ok: false,
        msg: "DB context no configurado (req.db)",
      });
    }

    const { range, fromDate, toDate } = resolveDateRange(req.query);

    const topLimit = toSafeLimit(req.query.topLimit, 5, 20);
    const actividadLimit = toSafeLimit(req.query.actividadLimit, 5, 30);
    const alertasLimit = toSafeLimit(req.query.alertasLimit, 3, 30);
    const productosCriticosLimit = toSafeLimit(
      req.query.productosCriticosLimit,
      8,
      30,
    );

    const data = await getDashboardData(req.db, {
      acceso: resolverAcceso(req.user),
      range,
      fromDate,
      toDate,
      topLimit,
      actividadLimit,
      alertasLimit,
      productosCriticosLimit,
    });

    return res.json({
      ok: true,
      data,
    });
  } catch (err) {
    console.error("getDashboard error:", err);

    return res.status(500).json({
      ok: false,
      msg: "Error cargando dashboard",
    });
  }
}