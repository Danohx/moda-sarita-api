import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import ExcelJS from "exceljs";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";
import { hoyMexico, sumarDias } from "../src/services/periodo.service.js";
import { normalizeReportFilters } from "../src/models/reportes.model.js";

// Operaciones controladas en un mes sin datos, con el resultado calculado a mano.
const MAYO = "from=2031-05-01&to=2031-05-31";
const num = (valor) => Number(valor);

describe("fechas de negocio", () => {
  test("el día cambia a medianoche de México, no de UTC", () => {
    assert.equal(hoyMexico(new Date("2031-05-11T05:30:00Z")), "2031-05-10");
    assert.equal(hoyMexico(new Date("2031-05-11T06:00:00Z")), "2031-05-11");
  });

  test("sumar días cruza de mes y de año", () => {
    assert.equal(sumarDias("2031-12-31", 1), "2032-01-01");
    assert.equal(sumarDias("2031-03-01", -1), "2031-02-28");
  });

  test("una fecha imposible no llega a la base de datos", () => {
    const { from, to } = normalizeReportFilters({ from: "2031-02-31", to: "2031-03-10" });
    assert.equal(to, "2031-03-10");
    assert.equal(from, "2031-02-09");
  });
});

describe("dashboard y reportes", { skip: motivoParaOmitir() }, () => {
  let e, admin, vendedora, tokenVendedora, producto1, producto2, categoria;

  const uno = async (sql, valores) => (await e.query(sql, valores)).rows[0];
  const reporte = async (ruta, token = admin) => {
    const r = await e.pedir("GET", `/reportes/${ruta}`, { token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data;
  };
  const dashboard = async (token = admin, consulta = `range=custom&${MAYO}`) => {
    const r = await e.pedir("GET", `/dashboard?${consulta}`, { token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data;
  };
  const tokenCon = async (...permisos) => {
    const rol = await e.crearRol(permisos);
    return (await e.entrar((await e.crearUsuario({ rolId: rol.id })).email)).accessToken;
  };
  const exportar = async (formato, consulta, token = admin) => {
    const res = await fetch(`${e.base}/reportes/export/${formato}?${consulta}&${MAYO}`, {
      headers: { Authorization: `Bearer ${token}`, "X-Forwarded-For": e.ipNueva() },
    });
    assert.equal(res.status, 200);
    return Buffer.from(await res.arrayBuffer());
  };
  const libro = async (consulta, token) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await exportar("excel", consulta, token));
    return wb;
  };

  const pedido = async ({ tipo, estado, fecha, items, vendedor = null, clienta = null, ...resto }) => {
    const subtotal = items.reduce((s, [, cantidad, precio]) => s + cantidad * precio, 0);
    const descuento = resto.descuento ?? 0;
    const envio = resto.envio ?? 0;
    const { id } = await uno(
      `INSERT INTO ventas.pedidos
         (tipo, estado, fecha_creacion, vendedor_id, cliente_id, subtotal, descuento,
          costo_envio, total, cupon_id, fecha_limite_apartado, liquidado_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [tipo, estado, fecha, vendedor, clienta, subtotal, descuento, envio,
        subtotal - descuento + envio, resto.cupon ?? null, resto.limite ?? null,
        resto.liquidado ?? null],
    );
    for (const [variante, cantidad, precio] of items)
      await e.query(
        `INSERT INTO ventas.detalles_pedido
           (pedido_id, variante_id, cantidad, precio_unitario, costo_unitario)
         VALUES ($1,$2,$3,$4,40)`,
        [id, variante, cantidad, precio],
      );
    return id;
  };
  const pago = (pedidoId, monto, fecha, concepto = "PAGO_TOTAL", metodo = "EFECTIVO", creditoId = null) =>
    e.query(
      `INSERT INTO ventas.pagos (pedido_id, monto, fecha_pago, concepto, metodo, estado, credito_id)
       VALUES ($1,$2,$3,$4,$5,'CONFIRMADO',$6)`,
      [pedidoId, monto, fecha, concepto, metodo, creditoId],
    );
  const crearProducto = async (nombre, sku, categoriaId) => {
    const p = await uno(
      "INSERT INTO inventario.productos (nombre, categoria_id) VALUES ($1,$2) RETURNING id",
      [nombre, categoriaId],
    );
    const v = await uno(
      `INSERT INTO inventario.variantes_producto
         (producto_id, sku, precio_venta, precio_costo, stock_fisico, stock_minimo)
       VALUES ($1,$2,100,40,10,1) RETURNING id`,
      [p.id, sku],
    );
    return { id: p.id, variante: v.id, sku };
  };

  before(async () => {
    e = await crearEntorno();
    const usuarioAdmin = await e.crearUsuario({ rol: "ADMIN" });
    admin = (await e.entrar(usuarioAdmin.email)).accessToken;
    const rol = await e.crearRol(["dashboard.view", "ventas.pedidos.read", "ventas.corte_caja.read"]);
    vendedora = await e.crearUsuario({ rolId: rol.id });
    tokenVendedora = (await e.entrar(vendedora.email)).accessToken;

    categoria = await uno(
      "INSERT INTO inventario.categorias (nombre) VALUES ($1) RETURNING id",
      [`Cat ${crypto.randomUUID().slice(0, 8)}`],
    );
    producto1 = await crearProducto("Blusa análisis", `0${Date.now()}`, categoria.id);
    producto2 = await crearProducto("Falda análisis", `FAL-${Date.now()}`, null);
    const v1 = producto1.variante;
    const v2 = producto2.variante;

    const clienta = (
      await uno(
        `INSERT INTO clientes.clientes (nombres, apellido_paterno, telefono, email, fecha_registro)
         VALUES ('Clienta','Análisis','0771000000',$1,'2031-05-10T23:30:00-06:00') RETURNING id`,
        [e.correoNuevo()],
      )
    ).id;
    const cupon = (
      await uno(
        `INSERT INTO marketing.cupones (codigo, nombre, tipo_descuento, valor, fecha_inicio, fecha_fin, activo, canal)
         SELECT $1, 'Cupón análisis', tipo_descuento, 10, '2031-05-01', '2031-05-31', true, canal
         FROM marketing.cupones LIMIT 1 RETURNING id`,
        [`AN${Date.now()}`],
      )
    ).id;

    // Mostrador, 2 renglones, 23:30 de México (ya es día 11 en UTC): 250
    const a = await pedido({
      tipo: "PUNTO_VENTA", estado: "PAGADO", fecha: "2031-05-10T23:30:00-06:00",
      items: [[v1, 2, 100], [v2, 1, 50]], vendedor: vendedora.id, clienta,
    });
    await pago(a, 250, "2031-05-10T23:30:00-06:00");
    // Web enviado con cupón y envío: 100 - 10 + 40 = 130
    const b = await pedido({
      tipo: "WEB", estado: "ENVIADO", fecha: "2031-05-11T12:00:00-06:00",
      items: [[v1, 1, 100]], descuento: 10, envio: 40, cupon, clienta,
    });
    await pago(b, 130, "2031-05-11T12:00:00-06:00", "PAGO_TOTAL", "TRANSFERENCIA");
    // Venta anulada: entra y sale el mismo dinero
    const c = await pedido({
      tipo: "PUNTO_VENTA", estado: "DEVUELTO", fecha: "2031-05-12T12:00:00-06:00",
      items: [[v1, 1, 100]], vendedor: usuarioAdmin.id,
    });
    await pago(c, 100, "2031-05-12T12:00:00-06:00");
    await pago(c, 100, "2031-05-12T13:00:00-06:00", "REEMBOLSO");
    // Apartado de abril que se liquida en mayo: 200
    const d = await pedido({
      tipo: "APARTADO", estado: "LIQUIDADO", fecha: "2031-04-20T12:00:00-06:00",
      items: [[v1, 2, 100]], clienta, limite: "2031-05-20", liquidado: "2031-05-15T12:00:00-06:00",
      vendedor: usuarioAdmin.id,
    });
    await pago(d, 50, "2031-04-20T12:00:00-06:00", "ANTICIPO_APARTADO");
    await pago(d, 150, "2031-05-15T12:00:00-06:00", "LIQUIDACION_APARTADO");
    // Apartado activo: el anticipo es dinero recibido, pero aún no es venta
    const f = await pedido({
      tipo: "APARTADO", estado: "ACTIVO", fecha: "2031-05-16T12:00:00-06:00",
      items: [[v1, 1, 100]], clienta, limite: "2031-06-16", vendedor: usuarioAdmin.id,
    });
    await pago(f, 20, "2031-05-16T12:00:00-06:00", "ANTICIPO_APARTADO");
    await pedido({
      tipo: "WEB", estado: "CANCELADO", fecha: "2031-05-17T12:00:00-06:00",
      items: [[v1, 1, 100]], clienta,
    });
    // Venta a crédito: 300, con 100 de enganche
    const g = await pedido({
      tipo: "PUNTO_VENTA", estado: "PAGADO", fecha: "2031-05-18T12:00:00-06:00",
      items: [[v2, 6, 50]], clienta, vendedor: usuarioAdmin.id,
    });
    const credito = await uno(
      `INSERT INTO clientes.creditos
         (cliente_id, pedido_id, monto_compra, enganche, monto_financiado, saldo_pendiente,
          plazo_meses, frecuencia_pago, numero_cuotas, fecha_otorgamiento, fecha_primer_vencimiento,
          fecha_vencimiento_final, estado, dias_gracia, origen, datos_calendario_completos)
       VALUES ($1,$2,300,100,200,200,1,'MENSUAL',1,'2031-05-18T12:00:00-06:00','2031-06-18',
          '2031-06-18','ACTIVO',0,'POS',true) RETURNING id`,
      [clienta, g],
    );
    await pago(g, 100, "2031-05-18T12:00:00-06:00", "ENGANCHE_CREDITO", "EFECTIVO", credito.id);
  });
  after(async () => e?.cerrar());

  describe("cifras conciliadas", () => {
    test("ventas: incluye enviados y apartados liquidados; excluye anuladas", async () => {
      const r = await reporte(`ventas/resumen?${MAYO}`);
      assert.equal(num(r.ventas_totales), 880);
      assert.equal(num(r.transacciones), 4);
      assert.equal(num(r.ticket_promedio), 220);
      assert.equal(num(r.productos_vendidos), 12);
      assert.equal(num(r.descuentos_totales), 10);
      assert.equal(num(r.costo_envio_total), 40);
      assert.equal(num(r.ventas_canceladas), 2);
    });

    test("ingresos: resta reembolsos y cuenta anticipos y enganches", async () => {
      const [ventas, general, financiero, panel] = await Promise.all([
        reporte(`ventas/resumen?${MAYO}`),
        reporte(`resumen?${MAYO}`),
        reporte(`financiero/resumen?${MAYO}`),
        dashboard(),
      ]);
      assert.equal(num(ventas.ingresos_confirmados), 650);
      assert.equal(num(general.ingresos_confirmados), 650);
      assert.equal(num(financiero.dinero_cobrado), 650);
      assert.equal(num(financiero.reembolsos), 100);
      assert.equal(num(financiero.ventas_realizadas), 880);
      assert.equal(num(general.ventas_totales), 880);
      assert.equal(panel.resumen.ingresosPeriodo, 650);
    });

    test("la tendencia suma lo mismo que el resumen aunque haya varios renglones", async () => {
      const dias = await reporte(`ventas/tendencia?${MAYO}`);
      assert.equal(dias.reduce((s, d) => s + num(d.ventas_totales), 0), 880);
      assert.equal(dias.reduce((s, d) => s + num(d.productos_vendidos), 0), 12);
      const mes = await reporte(`ventas/tendencia?${MAYO}&groupBy=month`);
      assert.deepEqual(mes.map((m) => [m.periodo, num(m.ventas_totales)]), [["2031-05-01", 880]]);
    });

    test("una venta de las 23:30 pertenece a ese día", async () => {
      const r = await reporte("ventas/resumen?from=2031-05-10&to=2031-05-10");
      assert.equal(num(r.ventas_totales), 250);
      const dias = await reporte(`ventas/tendencia?${MAYO}`);
      assert.equal(num(dias.find((d) => d.periodo === "2031-05-10").ventas_totales), 250);
      const altas = await reporte("clientes/tendencia?from=2031-05-10&to=2031-05-10");
      assert.deepEqual(altas, [{ periodo: "2031-05-10", clientes_nuevos: "1" }]);
    });

    test("los métodos de pago suman los ingresos", async () => {
      for (const ruta of ["ventas/metodos-pago", "financiero/metodos-pago"]) {
        const filas = await reporte(`${ruta}?${MAYO}`);
        assert.deepEqual(
          Object.fromEntries(filas.map((f) => [f.metodo, num(f.total)])),
          { EFECTIVO: 520, TRANSFERENCIA: 130 },
        );
      }
    });

    test("un periodo con pagos o cancelaciones pero sin ventas no sale en cero", async () => {
      const anticipo = await reporte("resumen?from=2031-05-16&to=2031-05-16");
      assert.equal(num(anticipo.ingresos_confirmados), 20);
      const cancelado = await reporte("ventas/resumen?from=2031-05-17&to=2031-05-17");
      assert.equal(num(cancelado.ventas_canceladas), 1);
      assert.equal(num(cancelado.monto_cancelado), 100);
    });

    test("filtra por canal, vendedora y método", async () => {
      const ventas = async (filtro) =>
        num((await reporte(`ventas/resumen?${MAYO}&${filtro}`)).ventas_totales);
      assert.equal(await ventas("tipo=WEB"), 130);
      assert.equal(await ventas("metodo=TRANSFERENCIA"), 130);
      assert.equal(await ventas(`vendedorId=${vendedora.id}`), 250);
      const empleados = await reporte(`ventas/empleados?${MAYO}`);
      assert.equal(empleados.reduce((s, x) => s + num(x.total_vendido), 0), 880);
      assert.equal(num(empleados.find((x) => x.vendedor_id === vendedora.id).total_vendido), 250);
    });

    test("productos: unidades, SKU, participación y filtro por categoría", async () => {
      const filas = await reporte(`productos/mas-vendidos?${MAYO}`);
      const [falda, blusa] = [producto2, producto1].map((p) => filas.find((f) => f.producto_id === p.id));
      assert.deepEqual([num(falda.unidades_vendidas), num(falda.ingresos)], [7, 350]);
      assert.deepEqual([num(blusa.unidades_vendidas), num(blusa.ingresos)], [5, 500]);
      assert.equal(blusa.sku, producto1.sku);
      assert.equal(num(blusa.participacion), 58.82);
      assert.equal(num(blusa.utilidad_estimada), 300);
      const soloCategoria = await reporte(`productos/mas-vendidos?${MAYO}&categoriaId=${categoria.id}`);
      assert.deepEqual(soloCategoria.map((f) => f.producto_id), [producto1.id]);
      const primera = await reporte(`productos/mas-vendidos?${MAYO}&limit=1`);
      assert.equal(num(primera[0].participacion), 41.18, "la participación es sobre el total, no sobre la página");
    });

    test("productos sin ventas muestra SKU, existencias y precio", async () => {
      const filas = await reporte(`productos/sin-ventas?from=2031-07-01&to=2031-07-31&categoriaId=${categoria.id}`);
      assert.equal(filas.length, 1);
      assert.equal(filas[0].sku, producto1.sku);
      assert.equal(num(filas[0].stock_disponible), 10);
      assert.equal(num(filas[0].precio_venta), 100);
    });

    test("inventario: valor al costo y sin variantes inactivas", async () => {
      const r = async () => reporte(`inventario/resumen?categoriaId=${categoria.id}`);
      assert.equal(num((await r()).valor_inventario), 400);
      await e.query(
        `INSERT INTO inventario.variantes_producto
           (producto_id, sku, precio_venta, precio_costo, stock_fisico, activo)
         VALUES ($1,$2,100,40,5,false)`,
        [producto1.id, `INA-${Date.now()}`],
      );
      assert.equal(num((await r()).stock_fisico_total), 10);
    });

    test("reservar para un apartado no cuenta como entrada de inventario", async () => {
      for (const [tipo, cantidad] of [["ENTRADA", 8], ["SALIDA", -3], ["APARTADO", 2]])
        await e.query(
          `INSERT INTO inventario.movimientos (variante_id, tipo, cantidad, motivo, fecha)
           VALUES ($1,$2,$3,'Prueba','2031-05-20T12:00:00-06:00')`,
          [producto1.variante, tipo, cantidad],
        );
      const r = await reporte(`inventario/movimientos?${MAYO}`);
      assert.deepEqual(
        [num(r.movimientos), num(r.entradas_unidades), num(r.salidas_unidades), num(r.reservas_unidades)],
        [3, 8, 3, 2],
      );
    });

    test("apartados: el avance de cobro corresponde a los creados en el periodo", async () => {
      const r = await reporte(`apartados/resumen?${MAYO}`);
      assert.equal(num(r.apartados_creados), 1);
      assert.equal(num(r.apartados_liquidados), 1);
      assert.equal(num(r.total_apartado), 100);
      assert.equal(num(r.total_pagado), 20);
      const [fila] = await reporte(`apartados/detalle?${MAYO}`);
      assert.equal(fila.telefono, "0771000000");
      assert.equal(fila.fecha_limite_apartado, "2031-06-16");
      assert.equal(num(fila.saldo_pendiente), 80);
      assert.equal((await reporte(`apartados/detalle?${MAYO}&estado=CANCELADO`)).length, 0);
    });

    test("crédito: financiado y cobranza por separado", async () => {
      const r = await reporte(`credito/resumen?${MAYO}`);
      assert.equal(num(r.monto_financiado_periodo), 200);
      assert.equal(num(r.enganches_periodo), 100);
      assert.equal(num(r.cobranza_periodo), 100);
      const cuentas = await reporte(`credito/cuentas-cobrar?${MAYO}&limit=200`);
      const suma = cuentas.reduce((s, c) => s + num(c.saldo_pendiente), 0);
      assert.equal(suma.toFixed(2), num(r.saldo_pendiente_total).toFixed(2));
    });

    test("cupones: usos, descuento y ventas", async () => {
      const r = await reporte(`cupones/resumen?${MAYO}`);
      assert.deepEqual([num(r.pedidos_con_cupon), num(r.descuento_total), num(r.ventas_con_cupon)], [1, 10, 130]);
      const [fila] = await reporte(`cupones/detalle?${MAYO}`);
      assert.deepEqual([fila.nombre, num(fila.usos)], ["Cupón análisis", 1]);
    });
  });

  describe("permisos de reportes", () => {
    test("costos y ganancias se ocultan en pantalla y en exportación", async () => {
      const token = await tokenCon(
        "reportes.view", "reportes.inventario.view", "reportes.productos.view",
        "reportes.resumen.view", "reportes.export",
      );
      const respuestas = [
        await reporte("inventario/resumen", token),
        await reporte("inventario/critico", token),
        await reporte(`productos/mas-vendidos?${MAYO}`, token),
        await reporte(`resumen?${MAYO}`, token),
      ];
      assert.doesNotMatch(JSON.stringify(respuestas), /costo|valor_inventario|utilidad|margen/);
      for (const nombre of ["inventario", "productos"]) {
        const wb = await libro(`reporte=${nombre}`, token);
        const encabezados = wb.worksheets.flatMap((h) => h.getRow(1).values).join("|");
        assert.doesNotMatch(encabezados, /costo|valor inventario|utilidad|margen/i);
      }
      assert.ok("valor_inventario" in (await reporte("inventario/resumen")));
    });

    test("el resumen general solo entrega lo que cada permiso permite", async () => {
      const token = await tokenCon("reportes.view", "reportes.resumen.view", "reportes.ventas.view");
      const r = await reporte(`resumen?${MAYO}`, token);
      assert.equal(num(r.ventas_totales), 880);
      for (const campo of ["ingresos_confirmados", "saldo_deudor_total", "productos_bajo_stock", "diferencia_cortes_total"])
        assert.ok(!(campo in r), campo);
    });

    test("exportar ventas no revela el desempeño de empleados sin permiso", async () => {
      const permisos = ["reportes.view", "reportes.ventas.view", "reportes.export"];
      const sin = await libro("reporte=ventas", await tokenCon(...permisos));
      assert.ok(!sin.getWorksheet("Ventas por empleado"));
      const con = await libro("reporte=ventas", await tokenCon(...permisos, "reportes.empleados.view"));
      assert.ok(con.getWorksheet("Ventas por empleado"));
    });

    test("cupones y filtros respetan su permiso", async () => {
      const token = await tokenCon("reportes.view", "reportes.inventario.view");
      assert.equal((await e.pedir("GET", "/reportes/cupones/resumen", { token })).status, 403);
      const filtros = await reporte("filtros", token);
      assert.deepEqual(filtros.vendedores, []);
      assert.ok(filtros.categorias.some((c) => c.id === categoria.id));
      assert.ok((await reporte("filtros")).vendedores.some((v) => v.id === vendedora.id));
    });
  });

  describe("exportaciones", () => {
    test("Excel conserva teléfonos y SKU como texto y coincide con la pantalla", async () => {
      const apartados = await libro("reporte=apartados");
      const hoja = apartados.getWorksheet("Detalle apartados");
      const columna = hoja.getRow(1).values.findIndex((v) => /tel[eé]fono/i.test(v ?? ""));
      assert.equal(hoja.getRow(2).getCell(columna).value, "0771000000");

      const productos = (await libro("reporte=productos")).getWorksheet("Más vendidos");
      const titulos = productos.getRow(1).values.map((v) => String(v).toLowerCase());
      const filas = productos.getRows(2, productos.rowCount - 1);
      assert.ok(filas.some((f) => f.getCell(titulos.indexOf("sku")).value === producto1.sku));
      assert.equal(
        filas.reduce((s, f) => s + f.getCell(titulos.indexOf("ingresos")).value, 0),
        850,
      );
    });

    test("todos los reportes se exportan a PDF y Excel ", async () => {
      const nombres = ["ventas", "productos", "inventario", "clientes", "credito", "apartados", "financiero", "cortes", "cupones"];
      for (const nombre of nombres) {
        assert.equal((await exportar("pdf", `reporte=${nombre}`)).subarray(0, 4).toString(), "%PDF");
        assert.equal((await exportar("excel", `reporte=${nombre}`)).subarray(0, 2).toString(), "PK");
      }
    });

    test("el pie del PDF no agrega páginas en blanco", async () => {
      const pdf = (await exportar("pdf", "reporte=cupones")).toString("latin1");
      // Portada y una página de contenido.
      assert.equal(pdf.match(/\/Type \/Page\b/g).length, 2);
    });

    test("cada exportación queda en el historial", async (t) => {
      const { puede } = await uno("SELECT has_table_privilege('reportes.exportaciones', 'INSERT') AS puede");
      if (!puede) return t.skip("falta aplicar docs/sql/2026-12-28-analisis.sql");
      await exportar("excel", "reporte=cupones");
      const historial = await reporte("exportaciones?limit=200");
      assert.ok(historial.some((h) => h.tipo_reporte === "CUPONES" && h.estado === "GENERADO"));
    });
  });

  describe("dashboard", () => {
    test("suma todos los canales y calcula el ticket sobre ventas", async () => {
      const { resumen, ventasPorDia, alcance } = await dashboard();
      assert.equal(alcance, "TIENDA");
      assert.equal(resumen.ventasPeriodo, 4);
      assert.deepEqual(resumen.ventasPorCanal, { mostrador: 2, web: 1, apartados: 1 });
      assert.equal(resumen.ticketPromedioPeriodo, 220);
      assert.equal(ventasPorDia.length, 31);
      assert.equal(ventasPorDia.find((d) => d.fecha === "2031-05-10").totalIngresos, 250);
      assert.equal(ventasPorDia.reduce((s, d) => s + d.totalIngresos, 0), 650);
    });

    test("quien vende solo recibe sus propias cifras", async () => {
      const { resumen, alcance, topProductos } = await dashboard(tokenVendedora);
      assert.equal(alcance, "PROPIO");
      assert.equal(resumen.ventasPeriodo, 1);
      assert.equal(resumen.ingresosPeriodo, 250);
      assert.ok(topProductos.every((p) => p.totalVendido === null));
    });

    test("sin permisos de módulo no llegan cifras ni caja", async () => {
      const r = await dashboard(await tokenCon("dashboard.view"));
      for (const seccion of ["cajaActual", "ventasPorDia", "topProductos", "productosCriticos"])
        assert.equal(r[seccion], null, seccion);
      assert.deepEqual(r.resumen, {});
      assert.deepEqual(r.actividadReciente, []);
      assert.deepEqual(r.alertasOperativas, []);
    });

    test("inventario ve existencias, no dinero", async () => {
      const r = await dashboard(await tokenCon("dashboard.view", "inventario.productos.read", "inventario.movimientos.read"));
      assert.ok(Array.isArray(r.productosCriticos));
      assert.ok("productosBajoStock" in r.resumen);
      assert.ok(!("ingresosPeriodo" in r.resumen));
      assert.equal(r.cajaActual, null);
      assert.ok(r.actividadReciente.every((a) => a.tipo === "INVENTARIO"));
    });

    test("la caja propia resta reembolsos y coincide con Corte de caja", async () => {
      const rol = await e.crearRol(["dashboard.view", "ventas.corte_caja.read"]);
      const cajera = await e.crearUsuario({ rolId: rol.id });
      const token = (await e.entrar(cajera.email)).accessToken;
      assert.equal((await dashboard(token)).cajaActual.abierta, false);
      await e.query(
        `INSERT INTO ventas.corte_caja (usuario_id, inicio_turno, fondo_inicial, total_sistema, total_real)
         VALUES ($1, now() - interval '1 hour', 500, 0, 0)`,
        [cajera.id],
      );
      const id = await pedido({
        tipo: "PUNTO_VENTA", estado: "DEVUELTO", fecha: new Date(),
        items: [[producto1.variante, 1, 100]], vendedor: cajera.id,
      });
      await pago(id, 100, new Date());
      await pago(id, 30, new Date(), "REEMBOLSO");
      const { cajaActual } = await dashboard(token);
      const corte = await e.pedir("GET", "/corte-caja/actual", { token });
      assert.equal(cajaActual.usuarioId, cajera.id);
      assert.equal(cajaActual.efectivoEsperado, 570);
      assert.equal(cajaActual.efectivoEsperado, corte.body.data.resumen.efectivo_esperado);
    });

    test("los errores no revelan detalles internos", async () => {
      const r = await e.pedir("GET", "/reportes/ventas/resumen?from=2031-02-31&to=2031-13-45", { token: admin });
      assert.equal(r.status, 200);
      assert.ok(!("detail" in r.body));
    });
  });
});
