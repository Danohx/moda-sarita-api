// Título y tipo de cada columna de los reportes, para PDF y Excel.
import { ZONA_NEGOCIO } from "../../services/periodo.service.js";

const COLUMNAS = {
  dinero: {
    ventas_totales: "Ventas totales",
    ingresos_confirmados: "Ingresos confirmados",
    ticket_promedio: "Ticket promedio",
    descuentos_totales: "Descuentos",
    costo_envio_total: "Envíos cobrados",
    monto_cancelado: "Monto cancelado",
    total: "Total",
    total_vendido: "Total vendido",
    ingresos: "Ingresos",
    costo_total_estimado: "Costo",
    utilidad_estimada: "Utilidad",
    precio_costo: "Precio costo",
    precio_venta: "Precio venta",
    valor_costo: "Valor al costo",
    valor_inventario: "Valor inventario (costo)",
    valor_venta: "Valor a precio de venta",
    margen_potencial: "Margen potencial",
    saldo_deudor_total: "Saldo por cobrar",
    credito_total_autorizado: "Crédito autorizado",
    total_comprado: "Total comprado",
    monto_financiado_periodo: "Financiado",
    saldo_pendiente_total: "Saldo por cobrar",
    saldo_vencido_total: "Saldo vencido",
    cobranza_periodo: "Cobranza neta",
    enganches_periodo: "Enganches",
    abonos_periodo: "Abonos",
    monto_financiado: "Financiado",
    saldo_pendiente: "Saldo pendiente",
    total_vencido: "Vencido",
    monto_proxima_cuota: "Próxima cuota",
    total_apartado: "Total apartado",
    total_pagado: "Pagado",
    ventas_realizadas: "Ventas realizadas",
    dinero_cobrado: "Dinero cobrado",
    reembolsos: "Reembolsos",
    saldo_vencido: "Saldo vencido",
    cobranza_credito: "Cobranza de crédito",
    enganches_credito: "Enganches",
    abonos_credito: "Abonos",
    diferencia_cortes_total: "Diferencia en cortes",
    total_sistema: "Total sistema",
    total_real: "Total contado",
    diferencia_total: "Diferencia",
    sobrantes: "Sobrantes",
    faltantes: "Faltantes",
    fondo_inicial: "Fondo inicial",
    diferencia: "Diferencia",
    descuento_total: "Descuento otorgado",
    ventas_con_cupon: "Ventas con cupón",
    descuento: "Descuento",
  },
  numero: {
    transacciones: "Ventas",
    productos_vendidos: "Unidades",
    ventas_canceladas: "Ventas canceladas",
    unidades_vendidas: "Unidades",
    stock_disponible: "Disponible",
    productos_activos: "Productos activos",
    variantes_activas: "Variantes activas",
    stock_fisico_total: "Stock físico",
    stock_apartado_total: "Stock apartado",
    stock_disponible_total: "Stock disponible",
    productos_bajo_stock: "Variantes con bajo stock",
    productos_sin_stock: "Variantes sin stock",
    stock_fisico: "Físico",
    stock_apartado: "Apartado",
    stock_minimo: "Mínimo",
    movimientos: "Movimientos",
    entradas_unidades: "Entradas (unidades)",
    salidas_unidades: "Salidas (unidades)",
    reservas_unidades: "Reservas (unidades)",
    ajustes: "Ajustes",
    total_clientes: "Clientes",
    clientes_activos: "Clientes activos",
    clientes_nuevos: "Clientes nuevos",
    clientes_con_credito: "Con crédito",
    clientes_con_saldo_deudor: "Con adeudo",
    clientes_pueden_apartar: "Pueden apartar",
    clientes_con_compras_periodo: "Compraron en el periodo",
    clientes_con_apartados_activos: "Con apartado activo",
    compras: "Compras",
    creditos_activos: "Créditos activos",
    creditos_en_mora: "Créditos en mora",
    creditos_incumplidos: "Créditos incumplidos",
    cuentas_con_saldo: "Cuentas con saldo",
    creditos_liquidados_periodo: "Créditos liquidados",
    cuotas_vencidas: "Cuotas vencidas",
    dias_maximos_atraso: "Días de atraso",
    apartados_creados: "Creados",
    apartados_activos: "Activos hoy",
    apartados_liquidados: "Liquidados",
    apartados_cancelados: "Cancelados",
    apartados_vencidos: "Vencidos",
    proximos_a_vencer: "Vencen en 7 días",
    pagos_confirmados: "Pagos confirmados",
    pagos: "Operaciones",
    cortes_cerrados: "Cortes cerrados",
    cupones_usados: "Cupones usados",
    pedidos_con_cupon: "Ventas con cupón",
    usos: "Usos",
    clientes: "Clientes",
  },
  porcentaje: {
    participacion: "Participación",
    margen_estimado_porcentaje: "Margen",
    tasa_recuperacion: "Cobranza / financiado",
  },
  fecha: {
    periodo: "Periodo",
    ultima_compra: "Última compra",
    proximo_vencimiento: "Próximo pago",
    fecha_limite_apartado: "Fecha límite",
    fecha_creacion: "Creado",
    inicio_turno: "Inicio",
    fin_turno: "Cierre",
    fecha_inicio: "Vigente desde",
    fecha_fin: "Vigente hasta",
  },
  texto: {
    metodo: "Método",
    vendedor: "Vendedor",
    producto: "Producto",
    categoria: "Categoría",
    proveedor: "Proveedor",
    talla: "Talla",
    color: "Color",
    sku: "SKU",
    cliente: "Cliente",
    cliente_nombre: "Cliente",
    telefono: "Teléfono",
    folio: "Folio",
    pedido_folio: "Pedido",
    estado: "Estado",
    origen: "Origen",
    corte_id: "Corte",
    responsable: "Responsable",
    observaciones: "Observaciones",
    codigo: "Código",
    nombre: "Nombre",
    canal: "Canal",
    activo: "Activo",
  },
};

const POR_CLAVE = new Map(
  Object.entries(COLUMNAS).flatMap(([tipo, claves]) =>
    Object.entries(claves).map(([clave, titulo]) => [clave, { titulo, tipo }]),
  ),
);

// "ventas" es un conteo por empleado y dinero en el detalle de cupones.
const POR_SECCION = {
  "Ventas por empleado": { ventas: { titulo: "Ventas", tipo: "numero" } },
  "Detalle cupones": { ventas: { titulo: "Ventas", tipo: "dinero" } },
};

// Los identificadores internos, imágenes y banderas no se exportan.
export function columnasDe(seccion, filas) {
  const propias = POR_SECCION[seccion] ?? {};
  const claves = new Set(filas.flatMap((fila) => Object.keys(fila)));
  return [...claves].flatMap((clave) => {
    const columna = propias[clave] ?? POR_CLAVE.get(clave);
    return columna ? [{ clave, ...columna }] : [];
  });
}

export const AGRUPACIONES = { day: "Día", week: "Semana", month: "Mes" };

const soloFecha = new Intl.DateTimeFormat("es-MX", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const fechaHora = new Intl.DateTimeFormat("es-MX", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: ZONA_NEGOCIO,
});

export function formatearFecha(valor) {
  if (!valor) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(valor)))
    return soloFecha.format(new Date(`${valor}T00:00:00Z`));
  const fecha = new Date(valor);
  return Number.isNaN(fecha.getTime()) ? String(valor) : fechaHora.format(fecha);
}
