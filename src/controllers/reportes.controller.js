// src/controllers/reportes.controller.js
import {
  normalizeReportFilters,
  getResumenGeneral,
  getResumenVentas,
  getTendenciaVentas,
  getVentasPorMetodoPago,
  getVentasPorEmpleado,
  getProductosMasVendidos,
  getProductosMenosVendidos,
  getProductosSinVentas,
  getResumenInventario,
  getInventarioCritico,
  getMovimientosInventarioResumen,
  getResumenClientes,
  getClientesNuevosTendencia,
  getClientesFrecuentes,
  getResumenCredito,
  getCuentasPorCobrar,
  getResumenApartados,
  getApartadosDetalle,
  getResumenFinanciero,
  getFinancieroPorMetodoPago,
  getResumenCortesCaja,
  getCortesCajaDetalle,
  getResumenCupones,
  getCuponesDetalle,
  getOpcionesFiltros,
  listExportaciones,
} from "../models/reportes.model.js";
import {
  ocultarSinPermiso,
  tienePermiso,
} from "../services/permisosReportes.service.js";

async function handleReport(req, res, loader) {
  try {
    if (!req.db) {
      return res
        .status(500)
        .json({ ok: false, msg: "DB context no configurado (req.db)" });
    }

    const filters = normalizeReportFilters(req.query);
    const data = await loader(req.db, filters, req);

    return res.json({
      ok: true,
      filters,
      data: ocultarSinPermiso(data, req.user),
    });
  } catch (err) {
    console.error("reportes error:", err);
    return res.status(500).json({
      ok: false,
      msg: "Error generando reporte",
    });
  }
}

export const getReporteResumen = (req, res) =>
  handleReport(req, res, (db, filters) =>
    getResumenGeneral(db, filters, (p) => tienePermiso(req.user, p)),
  );

export const getReporteVentasResumen = (req, res) =>
  handleReport(req, res, getResumenVentas);

export const getReporteVentasTendencia = (req, res) =>
  handleReport(req, res, getTendenciaVentas);

export const getReporteVentasMetodosPago = (req, res) =>
  handleReport(req, res, getVentasPorMetodoPago);

export const getReporteVentasEmpleados = (req, res) =>
  handleReport(req, res, getVentasPorEmpleado);

export const getReporteProductosMasVendidos = (req, res) =>
  handleReport(req, res, getProductosMasVendidos);

export const getReporteProductosMenosVendidos = (req, res) =>
  handleReport(req, res, getProductosMenosVendidos);

export const getReporteProductosSinVentas = (req, res) =>
  handleReport(req, res, getProductosSinVentas);

export const getReporteInventarioResumen = (req, res) =>
  handleReport(req, res, getResumenInventario);

export const getReporteInventarioCritico = (req, res) =>
  handleReport(req, res, getInventarioCritico);

export const getReporteInventarioMovimientos = (req, res) =>
  handleReport(req, res, getMovimientosInventarioResumen);

export const getReporteClientesResumen = (req, res) =>
  handleReport(req, res, getResumenClientes);

export const getReporteClientesTendencia = (req, res) =>
  handleReport(req, res, getClientesNuevosTendencia);

export const getReporteClientesFrecuentes = (req, res) =>
  handleReport(req, res, getClientesFrecuentes);

export const getReporteCreditoResumen = (req, res) =>
  handleReport(req, res, getResumenCredito);

export const getReporteCuentasPorCobrar = (req, res) =>
  handleReport(req, res, getCuentasPorCobrar);

export const getReporteApartadosResumen = (req, res) =>
  handleReport(req, res, getResumenApartados);

export const getReporteApartadosDetalle = (req, res) =>
  handleReport(req, res, getApartadosDetalle);

export const getReporteFinancieroResumen = (req, res) =>
  handleReport(req, res, getResumenFinanciero);

export const getReporteFinancieroMetodosPago = (req, res) =>
  handleReport(req, res, getFinancieroPorMetodoPago);

export const getReporteCortesResumen = (req, res) =>
  handleReport(req, res, getResumenCortesCaja);

export const getReporteCortesDetalle = (req, res) =>
  handleReport(req, res, getCortesCajaDetalle);

export const getReporteCuponesResumen = (req, res) =>
  handleReport(req, res, getResumenCupones);

export const getReporteCuponesDetalle = (req, res) =>
  handleReport(req, res, getCuponesDetalle);

export const getReporteFiltros = (req, res) =>
  handleReport(req, res, (db) =>
    getOpcionesFiltros(db, (p) => tienePermiso(req.user, p)),
  );

export async function getReporteExportaciones(req, res) {
  try {
    const filters = normalizeReportFilters(req.query);
    const data = await listExportaciones(req.db, {
      limit: filters.limit,
      offset: filters.offset,
    });

    return res.json({ ok: true, filters, data });
  } catch (err) {
    console.error("getReporteExportaciones error:", err);
    return res.status(500).json({
      ok: false,
      msg: "Error consultando historial de exportaciones",
    });
  }
}
