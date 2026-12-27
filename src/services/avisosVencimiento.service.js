import { enviarCorreo } from "../config/mailer.config.js";
import { getConfigApartados, getDiasAvisoCredito } from "./configuracion.service.js";
import { escapeHtml } from "../utils/html.util.js";

const MODULO = "avisos.vencimiento";
const HOY = "(now() AT TIME ZONE 'America/Mexico_City')::date";
const MAXIMO_POR_EJECUCION = 200;

const dinero = (valor) =>
  new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(Number(valor));

const fechaLarga = (iso) =>
  new Intl.DateTimeFormat("es-MX", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));

function correoAviso({ nombre, titulo, parrafos, enlace, boton }) {
  return `
    <div style="font-family: Manrope, Arial, sans-serif; max-width: 560px; margin: 20px auto; color: #221019;">
      <h1 style="font-size: 22px; margin: 0 0 16px;">${escapeHtml(titulo)}</h1>
      <p style="font-size: 16px;">Hola, ${escapeHtml(nombre)}:</p>
      ${parrafos.map((p) => `<p style="font-size: 16px; line-height: 1.5;">${escapeHtml(p)}</p>`).join("")}
      <p style="margin: 24px 0;">
        <a href="${escapeHtml(enlace)}" style="background: #c2185b; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: 700;">${escapeHtml(boton)}</a>
      </p>
      <p style="font-size: 13px; color: #5c4b57;">Si ya pagaste, ignora este mensaje. Moda Sarita</p>
    </div>`;
}

async function cuotasPorVencer(db, dias) {
  const { rows } = await db.query(
    `
      SELECT 'cuota:' || cc.id || ':' || cc.fecha_vencimiento AS clave,
             cl.email, cl.nombres, cc.numero_cuota, c.numero_cuotas,
             cc.saldo_pendiente AS monto, cc.fecha_vencimiento::text AS fecha,
             p.folio
      FROM clientes.credito_cuotas cc
      JOIN clientes.creditos c ON c.id = cc.credito_id
      JOIN clientes.clientes cl ON cl.id = c.cliente_id
      LEFT JOIN ventas.pedidos p ON p.id = c.pedido_id
      WHERE c.estado IN ('ACTIVO', 'EN_MORA', 'INCUMPLIDO')
        AND cc.saldo_pendiente > 0
        AND cc.fecha_vencimiento > ${HOY}
        AND cc.fecha_vencimiento <= ${HOY} + $1::int
        AND cl.activo
        AND NULLIF(btrim(cl.email), '') IS NOT NULL
      ORDER BY cc.fecha_vencimiento, cc.id
    `,
    [dias],
  );

  return rows.map((r) => ({
    clave: r.clave,
    email: r.email,
    asunto: `Tu pago de ${dinero(r.monto)} vence el ${fechaLarga(r.fecha)}`,
    html: correoAviso({
      nombre: r.nombres,
      titulo: "Se acerca tu día de pago",
      parrafos: [
        `La cuota ${r.numero_cuota} de ${r.numero_cuotas} de tu crédito${r.folio ? ` (compra ${r.folio})` : ""} vence el ${fechaLarga(r.fecha)}.`,
        `Te falta pagar ${dinero(r.monto)}.`,
      ],
      enlace: `${process.env.FRONTEND_URL}/mi-cuenta/credito`,
      boton: "Ver mi crédito",
    }),
  }));
}

async function apartadosPorVencer(db, dias) {
  const { rows } = await db.query(
    `
      SELECT 'apartado:' || p.id || ':' || p.fecha_limite_apartado::date AS clave,
             cl.email, cl.nombres, p.folio,
             p.fecha_limite_apartado::date::text AS fecha,
             p.total - COALESCE((
               SELECT SUM(pg.monto) FROM ventas.pagos pg
               WHERE pg.pedido_id = p.id AND pg.estado = 'CONFIRMADO'
             ), 0) AS saldo
      FROM ventas.pedidos p
      JOIN clientes.clientes cl ON cl.id = p.cliente_id
      WHERE p.tipo = 'APARTADO'
        AND p.estado = 'ACTIVO'
        AND p.fecha_limite_apartado::date > ${HOY}
        AND p.fecha_limite_apartado::date <= ${HOY} + $1::int
        AND cl.activo
        AND NULLIF(btrim(cl.email), '') IS NOT NULL
      ORDER BY p.fecha_limite_apartado, p.id
    `,
    [dias],
  );

  return rows.map((r) => ({
    clave: r.clave,
    email: r.email,
    asunto: `Tu apartado vence el ${fechaLarga(r.fecha)}`,
    html: correoAviso({
      nombre: r.nombres,
      titulo: "Tu apartado está por vencer",
      parrafos: [
        `El apartado APT-${r.folio} vence el ${fechaLarga(r.fecha)}. Te falta pagar ${dinero(r.saldo)}.`,
        "Si no se liquida a tiempo, la mercancía vuelve a la venta.",
      ],
      enlace: `${process.env.FRONTEND_URL}/mi-cuenta/apartados`,
      boton: "Ver mis apartados",
    }),
  }));
}

/**
 * Reserva el aviso antes de enviarlo: Vercel puede repetir una tarea y la
 * clienta no debe recibir dos veces el mismo correo. Devuelve null si ya existe.
 */
async function reservar(db, clave) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [clave]);
    const { rows } = await client.query(
      `
        INSERT INTO monitoreo.audit_logs (modulo, accion, descripcion, metadata)
        SELECT $1::text, 'correo', 'Aviso de vencimiento enviado a la clienta',
               jsonb_build_object('clave', $2::text)
        WHERE NOT EXISTS (
          SELECT 1 FROM monitoreo.audit_logs
          WHERE modulo = $1::text AND accion = 'correo' AND metadata ->> 'clave' = $2::text
        )
        RETURNING id
      `,
      [MODULO, clave],
    );
    await client.query("COMMIT");
    return rows[0]?.id ?? null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Avisa por correo de las cuotas y los apartados que están por vencer. */
export async function enviarAvisosVencimiento(db, { enviar = enviarCorreo } = {}) {
  const [diasCredito, { diasAviso }] = [
    await getDiasAvisoCredito(db),
    await getConfigApartados(db),
  ];

  // Cero días desactiva el aviso.
  const cuotas = diasCredito > 0 ? await cuotasPorVencer(db, diasCredito) : [];
  const apartados = diasAviso > 0 ? await apartadosPorVencer(db, diasAviso) : [];

  const resumen = { enviados: 0, repetidos: 0, fallidos: 0 };

  for (const aviso of [...cuotas, ...apartados]) {
    if (resumen.enviados + resumen.fallidos >= MAXIMO_POR_EJECUCION) break;

    const reserva = await reservar(db, aviso.clave);
    if (!reserva) {
      resumen.repetidos += 1;
      continue;
    }

    if (await enviar(aviso.email, aviso.asunto, aviso.html)) {
      resumen.enviados += 1;
    } else {
      // Queda registrado como fallido y se intenta en la siguiente ejecución.
      await db.query(
        "UPDATE monitoreo.audit_logs SET accion = 'correo_fallido', descripcion = 'No se pudo enviar el aviso de vencimiento' WHERE id = $1",
        [reserva],
      );
      resumen.fallidos += 1;
    }
  }

  return resumen;
}
