// src/services/configuracion.service.js

const CACHE_TTL_MS = 60_000;
const cache = new Map();

function now() {
  return Date.now();
}

function getCached(key) {
  const item = cache.get(key);
  if (!item) return null;

  if (item.expiresAt <= now()) {
    cache.delete(key);
    return null;
  }

  return item.value;
}

function setCached(key, value) {
  cache.set(key, {
    value,
    expiresAt: now() + CACHE_TTL_MS,
  });
}

export function clearConfiguracionCache() {
  cache.clear();
}

export async function getParametro(db, clave, fallback = null) {
  const cacheKey = `param:${clave}`;
  const cached = getCached(cacheKey);

  if (cached !== null) return cached;

  const { rows } = await db.query(
    `
      SELECT valor
      FROM configuracion.parametros_sistema
      WHERE clave = $1
      LIMIT 1;
    `,
    [clave],
  );

  if (rows.length === 0) {
    setCached(cacheKey, fallback);
    return fallback;
  }

  const value = rows[0].valor;
  setCached(cacheKey, value);

  return value;
}

export async function getParametroText(db, clave, fallback = "") {
  const value = await getParametro(db, clave, fallback);
  if (value === null || value === undefined) return fallback;
  return String(value);
}

export async function getParametroBool(db, clave, fallback = false) {
  const value = await getParametro(db, clave, fallback);
  if (typeof value === "boolean") return value;
  return fallback;
}

export async function getParametroNumber(db, clave, fallback = 0) {
  const value = await getParametro(db, clave, fallback);
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export async function getConfigTicket(db) {
  const keys = [
    "ticket.nombre_tienda",
    "ticket.telefono",
    "ticket.direccion",
    "ticket.mostrar_logo",
    "ticket.mostrar_vendedor",
    "ticket.mostrar_cliente",
    "ticket.mensaje_final",
    "ticket.politica_cambios",
    "ticket.politica_apartado",
    "ticket.ancho_mm",
  ];

  const { rows } = await db.query(
    `
      SELECT clave, valor
      FROM configuracion.parametros_sistema
      WHERE clave = ANY($1::text[]);
    `,
    [keys],
  );

  const map = Object.fromEntries(rows.map((row) => [row.clave, row.valor]));

  return {
    nombreTienda: map["ticket.nombre_tienda"] ?? "Moda Sarita",
    telefono: map["ticket.telefono"] ?? "",
    direccion: map["ticket.direccion"] ?? "",
    mostrarLogo: map["ticket.mostrar_logo"] ?? true,
    mostrarVendedor: map["ticket.mostrar_vendedor"] ?? true,
    mostrarCliente: map["ticket.mostrar_cliente"] ?? true,
    mensajeFinal: map["ticket.mensaje_final"] ?? "¡Gracias por su compra!",
    politicaCambios: map["ticket.politica_cambios"] ?? "",
    politicaApartado: map["ticket.politica_apartado"] ?? "",
    anchoMm: map["ticket.ancho_mm"] ?? 80,
  };
}

export async function getConfigPOS(db) {
  const keys = [
    "pos.permitir_venta_sin_cliente",
    "pos.permitir_descuentos_manuales",
    "pos.descuento_manual_maximo_percent",
    "pos.requerir_corte_abierto",
    "pos.permitir_cambio_efectivo",
    "pos.imprimir_ticket_al_finalizar",
    "pos.metodo_pago_default",
  ];

  const { rows } = await db.query(
    `
      SELECT clave, valor
      FROM configuracion.parametros_sistema
      WHERE clave = ANY($1::text[]);
    `,
    [keys],
  );

  const map = Object.fromEntries(rows.map((row) => [row.clave, row.valor]));

  return {
    permitirVentaSinCliente: map["pos.permitir_venta_sin_cliente"] ?? true,

    permitirDescuentosManuales: map["pos.permitir_descuentos_manuales"] ?? true,

    descuentoManualMaximoPercent: Number(
      map["pos.descuento_manual_maximo_percent"] ?? 20,
    ),

    requerirCorteAbierto: map["pos.requerir_corte_abierto"] ?? true,

    permitirCambioEfectivo: map["pos.permitir_cambio_efectivo"] ?? true,

    imprimirTicketAlFinalizar: map["pos.imprimir_ticket_al_finalizar"] ?? true,

    metodoPagoDefault: map["pos.metodo_pago_default"] ?? "EFECTIVO",
  };
}

export async function getConfigApartados(db) {
  const { rows } = await db.query(
    `
      SELECT clave, valor
      FROM configuracion.parametros_sistema
      WHERE clave LIKE 'apartados.%';
    `,
  );

  const map = Object.fromEntries(rows.map((row) => [row.clave, row.valor]));
  const numero = (clave, porDefecto) => {
    const n = Number(map[clave] ?? porDefecto);
    return Number.isFinite(n) && n >= 0 ? n : porDefecto;
  };

  return {
    anticipoNoReembolsable: map["apartados.anticipo_no_reembolsable"] ?? true,
    diasAviso: numero("apartados.dias_aviso_vencimiento", 3),
    diasLimiteDefault: numero("apartados.dias_limite_default", 30),
    montoMinimoAnticipo: numero("apartados.monto_minimo_anticipo", 0),
    porcentajeMinimoAnticipo: Math.min(
      numero("apartados.porcentaje_minimo_anticipo", 0),
      100,
    ),
    permitirAbonos: map["apartados.permitir_abonos"] ?? true,
    politica: map["apartados.politica"] ?? "",
    soloClientesAutorizados: map["apartados.solo_clientes_autorizados"] ?? true,
    vencerAutomaticamente: map["apartados.vencer_automaticamente"] ?? true,
  };
}

/** Días antes de cada cuota en que se avisa a la clienta. 0 lo desactiva. */
export async function getDiasAvisoCredito(db) {
  const { rows } = await db.query(
    "SELECT valor FROM configuracion.parametros_sistema WHERE clave = 'credito.dias_aviso_cuota'",
  );
  const dias = Number(rows[0]?.valor ?? 1);
  return Number.isInteger(dias) && dias >= 0 ? dias : 1;
}

/** Horas que se reserva un pedido web sin pagar. 0 desactiva la cancelación. */
export async function getHorasReservaWeb(db) {
  const horas = await getParametroNumber(
    db,
    "ventas.horas_reserva_pedido_web",
    72,
  );
  return Math.max(0, horas);
}

/** Métodos que la tienda no puede cobrar: no hay pasarela conectada para ellos. */
export const METODOS_SIN_COBRO_WEB = ["TARJETA_CREDITO", "TARJETA_DEBITO", "PAYPAL"];

/**
 * Motivo de un ajuste de inventario. Devuelve null si falta y Ajustes lo exige.
 */
export async function resolverMotivoAjuste(db, motivo) {
  const texto = String(motivo ?? "").trim();
  if (texto.length >= 3) return texto;

  const obligatorio = await getParametroBool(
    db,
    "inventario.motivo_obligatorio_ajuste",
    true,
  );
  return obligatorio ? null : texto || "Ajuste sin motivo";
}

export async function getConfigCheckout(db) {
  const [
    habilitado,
    permitirRecoleccionTienda,
    permitirEnvioDomicilio,
    costoEnvioDomicilio,
    envioGratisHabilitado,
    envioGratisDesde,
  ] = await Promise.all([
    getParametroBool(db, "checkout.habilitado", false),

    getParametroBool(db, "checkout.permitir_recoleccion_tienda", true),

    getParametroBool(db, "checkout.permitir_envio_domicilio", false),

    getParametroNumber(db, "checkout.costo_envio_domicilio", 0),

    getParametroBool(db, "checkout.envio_gratis_habilitado", false),

    getParametroNumber(db, "checkout.envio_gratis_desde", 0),
  ]);

  return {
    habilitado,
    permitirRecoleccionTienda,
    permitirEnvioDomicilio,
    costoEnvioDomicilio: Math.max(0, Number(costoEnvioDomicilio)),
    envioGratisHabilitado,
    envioGratisDesde: Math.max(0, Number(envioGratisDesde)),
  };
}