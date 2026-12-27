import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";
import { poolInterno } from "../src/config/db.js";
import { enviarAvisosVencimiento } from "../src/services/avisosVencimiento.service.js";
import { clearConfiguracionCache } from "../src/services/configuracion.service.js";
import { procesarVencimientosPedidos } from "../src/services/vencimientosPedidos.service.js";

const PRECIO = 100;
// Las pruebas no dependen de lo que tenga configurado la base local.
const AJUSTES = {
  "apartados.anticipo_no_reembolsable": true,
  "apartados.dias_limite_default": 30,
  "apartados.monto_minimo_anticipo": 0,
  "apartados.permitir_abonos": true,
  "apartados.porcentaje_minimo_anticipo": 10,
  "apartados.solo_clientes_autorizados": true,
  "apartados.vencer_automaticamente": true,
  "inventario.motivo_obligatorio_ajuste": true,
  "pos.descuento_manual_maximo_percent": 20,
  "pos.permitir_descuentos_manuales": true,
  "pos.requerir_corte_abierto": true,
  "ventas.horas_reserva_pedido_web": 72,
};

describe("operación de la boutique", { skip: motivoParaOmitir() }, () => {
  let e, token, usuario, cliente, variante;

  const uno = async (sql, valores) => (await e.query(sql, valores)).rows[0];
  const pedir = (metodo, ruta, body, extra = {}) =>
    e.pedir(metodo, ruta, { token, body, ...extra });
  const ajustar = async (clave, valor) => {
    await e.query(
      "UPDATE configuracion.parametros_sistema SET valor = $2::jsonb WHERE clave = $1",
      [clave, JSON.stringify(valor)],
    );
    clearConfiguracionCache();
  };
  const stock = async () =>
    uno(
      "SELECT stock_fisico AS fisico, stock_apartado AS apartado FROM inventario.variantes_producto WHERE id = $1",
      [variante.id],
    );
  const enDias = async (dias) =>
    (
      await uno(
        "SELECT ((now() AT TIME ZONE 'America/Mexico_City')::date + $1::int)::text AS f",
        [dias],
      )
    ).f;
  const esperado = async () => {
    const r = await pedir("GET", "/corte-caja/actual");
    assert.equal(r.status, 200);
    return r.body.data.resumen.efectivo_esperado;
  };
  const vender = (datos = {}) =>
    e.pedir("POST", "/ventas/pos", {
      token,
      body: {
        items: [{ variante_id: variante.id, cantidad: 1 }],
        metodo_pago: "EFECTIVO",
        ...datos,
        idempotency_key: crypto.randomUUID(),
      },
    });
  const apartar = (datos = {}) =>
    pedir("POST", "/ventas/apartados", {
      cliente_id: cliente.id,
      items: [{ variante_id: variante.id, cantidad: 1 }],
      anticipo: 20,
      metodo_pago: "EFECTIVO",
      ...datos,
    });
  const pedidoWeb = async ({ entrega = "RECOGER", estado = "PENDIENTE", horas = 0 } = {}) => {
    const pedido = await uno(
      `INSERT INTO ventas.pedidos
         (cliente_id, tipo, estado, subtotal, total, tipo_entrega, fecha_creacion)
       VALUES ($1, 'WEB', $2, $3, $3, $4, now() - make_interval(hours => $5))
       RETURNING id, folio`,
      [cliente.id, estado, PRECIO, entrega, horas],
    );
    await e.query(
      "INSERT INTO ventas.detalles_pedido (pedido_id, variante_id, cantidad, precio_unitario) VALUES ($1,$2,1,$3)",
      [pedido.id, variante.id, PRECIO],
    );
    if (estado === "PENDIENTE")
      await e.query(
        "UPDATE inventario.variantes_producto SET stock_apartado = stock_apartado + 1 WHERE id = $1",
        [variante.id],
      );
    return pedido;
  };

  before(async () => {
    e = await crearEntorno();
    for (const [clave, valor] of Object.entries(AJUSTES)) await ajustar(clave, valor);
    usuario = await e.crearUsuario({ rol: "ADMIN" });
    token = (await e.entrar(usuario.email)).accessToken;
    const producto = await uno(
      "INSERT INTO inventario.productos (nombre) VALUES ('Blusa de prueba') RETURNING id",
    );
    variante = await uno(
      `INSERT INTO inventario.variantes_producto (producto_id, sku, precio_venta, precio_costo, stock_fisico)
       VALUES ($1, $2, $3, 40, 50) RETURNING id`,
      [producto.id, `PRB-${crypto.randomUUID().slice(0, 8)}`, PRECIO],
    );
    cliente = await uno(
      `INSERT INTO clientes.clientes
         (nombres, apellido_paterno, telefono, email, puede_apartar, tiene_credito, limite_credito)
       VALUES ('Clienta', 'De Prueba', '7710000000', $1, true, true, 5000) RETURNING id`,
      [e.correoNuevo()],
    );
  });
  after(async () => e?.cerrar());

  describe("productos y proveedores", () => {
    test("lo público no revela costos ni proveedor", async () => {
      const { rows } = await e.query(
        `SELECT p.id FROM inventario.productos p
         WHERE p.activo AND EXISTS (
           SELECT 1 FROM inventario.variantes_producto v WHERE v.producto_id = p.id AND v.activo
         ) AND p.id <> (SELECT producto_id FROM inventario.variantes_producto WHERE id = $1)
         LIMIT 1`,
        [variante.id],
      );
      assert.ok(rows[0], "la base local necesita un producto activo");
      for (const ruta of ["", "/detalle", "/variantes"]) {
        const r = await e.pedir("GET", `/productos/${rows[0].id}${ruta}`);
        assert.equal(r.status, 200);
        assert.doesNotMatch(JSON.stringify(r.body), /precio_costo|costo_desde|costo_hasta|proveedor_id/);
      }
    });

    test("se valida, busca y edita un proveedor sin perder datos", async () => {
      assert.equal((await pedir("POST", "/proveedores", { empresa: "Telas" })).status, 400);
      assert.equal(
        (await pedir("POST", "/proveedores", { empresa: "Telas", telefono: "7711234567", email: "malo" })).status,
        400,
      );
      const alta = await pedir("POST", "/proveedores", {
        empresa: "Telas del Centro", telefono: "7711234567",
        nombre_contacto: "Contacto Zyx", email: "Ventas@Ejemplo.test",
      });
      assert.equal(alta.status, 201);
      assert.equal(alta.body.data.email, "ventas@ejemplo.test");

      const lista = await pedir("GET", "/proveedores?q=Zyx");
      assert.equal(lista.body.data.length, 1);

      const { id } = alta.body.data;
      const cambio = await pedir("PATCH", `/proveedores/${id}`, { email: null });
      assert.equal(cambio.status, 200);
      assert.equal(cambio.body.data.email, null);
      assert.equal(cambio.body.data.nombre_contacto, "Contacto Zyx");
      assert.equal((await pedir("PATCH", `/proveedores/${id}`, { empresa: "" })).status, 400);
    });

    test("el motivo del ajuste es obligatorio solo si Ajustes lo pide", async () => {
      const mover = () => pedir("PATCH", `/variantes/${variante.id}/stock`, { cantidad: 1 });
      assert.equal((await mover()).status, 400);
      await ajustar("inventario.motivo_obligatorio_ajuste", false);
      assert.equal((await mover()).status, 200);
      await ajustar("inventario.motivo_obligatorio_ajuste", true);
    });
  });

  describe("punto de venta y caja", () => {
    test("sin turno abierto no se mueve dinero", async () => {
      assert.equal((await vender()).status, 409);
      assert.equal((await apartar()).status, 409);
      const r = await pedir("POST", "/corte-caja/movimientos", { tipo: "ENTRADA", monto: 5, motivo: "Cambio" });
      assert.equal(r.status, 409);
    });

    test("el corte suma ventas, entradas y retiros en efectivo", async () => {
      assert.equal((await pedir("POST", "/ventas/corte/abrir", { fondo_inicial: 500 })).status, 201);
      assert.equal(await esperado(), 500);
      assert.equal((await vender()).status, 201);
      assert.equal(await esperado(), 600);

      const mover = (tipo, monto, motivo = "Pago de paquetería") =>
        pedir("POST", "/corte-caja/movimientos", { tipo, monto, motivo });
      assert.equal((await mover("RETIRO", 150)).status, 201);
      assert.equal((await mover("ENTRADA", 50)).status, 201);
      assert.equal(await esperado(), 500);
      assert.equal((await mover("RETIRO", 500.01)).status, 409);
      assert.equal((await mover("RETIRO", 10, "x")).status, 400);
      assert.equal((await mover("RETIRO", -5)).status, 400);
      assert.equal((await mover("OTRO", 5)).status, 400);

      const { body } = await pedir("GET", "/corte-caja/actual");
      assert.equal(body.data.movimientos_caja.items.length, 2);
      assert.equal(body.data.movimientos_caja.retiros, 150);
    });

    test("el descuento manual respeta el máximo de Ajustes", async () => {
      assert.equal((await vender({ descuento: 21 })).status, 400);
      const r = await vender({ descuento: 20 });
      assert.equal(r.status, 201);
      assert.equal(Number(r.body.data.total ?? r.body.data.pedido?.total), 80);
    });

    test("el cupón se valida en el servidor y según su canal", async () => {
      const cupon = (codigo, canal, acumulable = false) =>
        e.query(
          `INSERT INTO marketing.cupones
             (codigo, tipo_descuento, valor, fecha_inicio, fecha_fin, canal, acumulable)
           SELECT $1, tipo_descuento, 10, CURRENT_DATE - 1, CURRENT_DATE + 5, $2, $3
           FROM (SELECT 'PORCENTAJE' AS tipo_descuento) t`,
          [codigo, canal, acumulable],
        );
      await cupon("PRBPOS", "POS");
      await cupon("PRBWEB", "WEB");
      await cupon("PRBMIX", "AMBOS", true);

      const validar = (codigo) =>
        pedir("POST", "/ventas/pos/cupon", {
          codigo, items: [{ variante_id: variante.id, cantidad: 1 }],
        });
      assert.equal((await validar("PRBPOS")).body.data.descuento, 10);
      assert.equal((await validar("PRBWEB")).status, 400);
      assert.ok((await validar("NOEXISTE")).status >= 400);

      assert.equal((await vender({ cupon_codigo: "PRBPOS" })).status, 201);
      assert.equal((await vender({ cupon_codigo: "PRBWEB" })).status, 400);
      assert.equal((await vender({ cupon_codigo: "PRBPOS", descuento: 5 })).status, 400);
      const { total, descuento } = await uno(
        `SELECT total, descuento FROM ventas.pedidos WHERE id = $1`,
        [idDe(await vender({ cupon_codigo: "PRBMIX", descuento: 5 }))],
      );
      assert.equal(Number(descuento), 15);
      assert.equal(Number(total), 85);
    });

    test("el mostrador puede leer sus reglas", async () => {
      const r = await pedir("GET", "/ventas/configuracion");
      assert.equal(r.status, 200);
      assert.equal(r.body.data.pos.descuentoManualMaximoPercent, 20);
      assert.equal(r.body.data.apartados.porcentajeMinimoAnticipo, 10);
    });
  });

  describe("apartados", () => {
    test("exigen anticipo mínimo, fecha futura y método válido", async () => {
      assert.equal((await apartar({ anticipo: 9.99 })).status, 400);
      assert.equal((await apartar({ fecha_limite_apartado: await enDias(0) })).status, 400);
      assert.equal((await apartar({ fecha_limite_apartado: "mañana" })).status, 400);
      assert.equal((await apartar({ metodo_pago: "TRANSFERENCIA" })).status, 400);
      assert.equal((await apartar({ metodo_pago: "TARJETA_DEBITO" })).status, 400);
      assert.equal((await apartar({ metodo_pago: "CREDITO_TIENDA" })).status, 400);
    });

    test("guardan notas, usan el plazo por defecto y se liquidan", async () => {
      const antes = await stock();
      const r = await apartar({ notas: "  Pasa el sábado  " });
      assert.equal(r.status, 201);
      const { id } = r.body.data;
      const guardado = await uno(
        "SELECT observaciones, fecha_limite_apartado::text AS fecha FROM ventas.pedidos WHERE id = $1",
        [id],
      );
      assert.equal(guardado.observaciones, "Pasa el sábado");
      assert.equal(guardado.fecha, await enDias(30));
      assert.equal((await stock()).apartado, antes.apartado + 1);

      assert.equal((await pedir("POST", `/pedidos/${id}/abonos`, { monto: 30.1, metodo: "EFECTIVO" })).status, 201);
      assert.equal((await pedir("POST", `/pedidos/${id}/abonos`, { monto: 60, metodo: "EFECTIVO" })).status, 400);
      const fin = await pedir("POST", `/pedidos/${id}/liquidar`, { metodo: "EFECTIVO" });
      assert.equal(fin.status, 200);
      assert.equal(fin.body.data.pedido.estado, "LIQUIDADO");
      assert.equal(Number(fin.body.data.pedido.saldo_pendiente), 0);
      assert.deepEqual(await stock(), { fisico: antes.fisico - 1, apartado: antes.apartado });
    });

    test("si el anticipo cubrió todo, se entregan sin otro cobro", async () => {
      const { id } = (await apartar({ anticipo: 100 })).body.data;
      const r = await pedir("POST", `/pedidos/${id}/liquidar`, {});
      assert.equal(r.status, 200);
      assert.equal(r.body.pago_generado, null);
    });

    test("el reembolso depende de Ajustes", async () => {
      const antes = await stock();
      const { id } = (await apartar()).body.data;
      const cancelar = (reembolso) =>
        pedir("POST", `/pedidos/${id}/cancelar`, { motivo_cancelacion: "Cambió de idea", reembolso });
      assert.equal((await cancelar({ modo: "TOTAL" })).status, 409);

      await ajustar("apartados.anticipo_no_reembolsable", false);
      const caja = await esperado();
      const r = await cancelar({ modo: "TOTAL" });
      assert.equal(r.status, 200);
      assert.equal(r.body.politica_reembolso.monto_reembolsado, 20);
      assert.equal(await esperado(), caja - 20);
      assert.deepEqual(await stock(), antes);
      await ajustar("apartados.anticipo_no_reembolsable", true);
    });

    test("los abonos se pueden desactivar", async () => {
      const { id } = (await apartar()).body.data;
      await ajustar("apartados.permitir_abonos", false);
      const r = await pedir("POST", `/pedidos/${id}/abonos`, { monto: 10, metodo: "EFECTIVO" });
      assert.equal(r.status, 409);
      await ajustar("apartados.permitir_abonos", true);
    });
  });

  describe("pedidos web", () => {
    test("la lista muestra primero los nuevos y dice cuántos hay", async () => {
      const { id } = await pedidoWeb();
      const { body } = await pedir("GET", "/pedidos?tipo=WEB&limit=1");
      assert.equal(body.data.length, 1);
      assert.equal(body.data[0].id, id);
      assert.equal(body.data[0].tipo_entrega, "RECOGER");
      assert.ok(body.data[0].reserva_vence_at);
      assert.ok(body.total >= 1);
    });

    test("el detalle trae contacto y dirección", async () => {
      const { id } = await pedidoWeb({ entrega: "DOMICILIO" });
      await e.query(
        `INSERT INTO ventas.direcciones_pedido (pedido_id, nombre_destinatario, calle, ciudad, estado, codigo_postal)
         VALUES ($1, 'Clienta De Prueba', 'Juárez', 'Huejutla', 'Hidalgo', '43000')`,
        [id],
      );
      const { body } = await pedir("GET", `/pedidos/${id}`);
      assert.equal(body.data.pedido.cliente_telefono, "7710000000");
      assert.equal(body.data.direccion.calle, "Juárez");
    });

    test("cada tipo de entrega tiene su recorrido", async () => {
      const cambiar = (id, estado) => pedir("PATCH", `/pedidos/${id}/estado-web`, { estado });
      const recoger = await pedidoWeb({ estado: "PAGADO" });
      assert.equal((await cambiar(recoger.id, "ENVIADO")).status, 409);
      assert.equal((await cambiar(recoger.id, "ENTREGADO")).status, 200);

      const domicilio = await pedidoWeb({ estado: "PAGADO", entrega: "DOMICILIO" });
      assert.equal((await cambiar(domicilio.id, "ENTREGADO")).status, 409);
      assert.equal((await cambiar(domicilio.id, "ENVIADO")).status, 200);
      assert.equal((await cambiar(domicilio.id, "ENTREGADO")).status, 200);
    });
  });

  describe("vencimientos", () => {
    test("la tarea exige su clave", async () => {
      process.env.CRON_SECRET = "clave-de-prueba";
      assert.equal((await e.pedir("GET", "/cron/pedidos/vencimientos")).status, 401);
      assert.equal((await e.pedir("GET", "/cron/pedidos/vencimientos", { token: "otra" })).status, 401);
      assert.equal((await e.pedir("GET", "/cron/creditos/vencimientos")).status, 401);
    });

    test("cancela un pedido histórico sin reserva y con renglones repetidos", async () => {
      const previo = await stock();
      const viejo = await pedidoWeb({ horas: 90 });
      await e.query(
        "INSERT INTO ventas.detalles_pedido (pedido_id, variante_id, cantidad, precio_unitario) VALUES ($1,$2,1,$3)",
        [viejo.id, variante.id, PRECIO],
      );
      await e.query(
        "UPDATE inventario.variantes_producto SET stock_apartado = 0 WHERE id = $1",
        [variante.id],
      );

      const r = await pedir("POST", `/checkout/pedidos/${viejo.id}/cancelar`, {
        motivo: "Pedido histórico",
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(await stock(), { ...previo, apartado: 0 });

      await e.query(
        "UPDATE inventario.variantes_producto SET stock_apartado = $2 WHERE id = $1",
        [variante.id, previo.apartado],
      );
    });

    test("cancela lo que nadie pagó, vence apartados y libera stock", async () => {
      const viejo = await pedidoWeb({ horas: 73 });
      const reciente = await pedidoWeb({ horas: 71 });
      const { id: apartado } = (await apartar()).body.data;
      const { id: vigente } = (await apartar()).body.data;
      await e.query(
        "UPDATE ventas.pedidos SET fecha_creacion = now() - interval '10 days', fecha_limite_apartado = $2 WHERE id = $1",
        [apartado, await enDias(-1)],
      );
      await e.query("UPDATE ventas.pedidos SET fecha_creacion = now() - interval '10 days', fecha_limite_apartado = $2 WHERE id = $1", [
        vigente, await enDias(0),
      ]);

      const r = await e.pedir("GET", "/cron/pedidos/vencimientos", { token: process.env.CRON_SECRET });
      assert.equal(r.status, 200);
      const estado = async (id) => uno("SELECT estado, motivo_cancelacion AS motivo FROM ventas.pedidos WHERE id = $1", [id]);
      assert.equal((await estado(viejo.id)).estado, "CANCELADO");
      assert.match((await estado(viejo.id)).motivo, /72 horas/);
      assert.equal((await estado(reciente.id)).estado, "PENDIENTE");
      assert.equal((await estado(apartado)).estado, "VENCIDO");
      assert.equal((await estado(vigente)).estado, "ACTIVO");

      const { reservado } = await uno(
        `SELECT COALESCE(SUM(d.cantidad), 0)::int AS reservado
         FROM ventas.detalles_pedido d JOIN ventas.pedidos p ON p.id = d.pedido_id
         WHERE d.variante_id = $1
           AND ((p.tipo = 'WEB' AND p.estado = 'PENDIENTE') OR (p.tipo = 'APARTADO' AND p.estado = 'ACTIVO'))`,
        [variante.id],
      );
      assert.equal((await stock()).apartado, reservado);
    });

    test("Ajustes puede desactivar cada vencimiento", async () => {
      const pedido = await pedidoWeb({ horas: 500 });
      await ajustar("ventas.horas_reserva_pedido_web", 0);
      await ajustar("apartados.vencer_automaticamente", false);
      const r = await procesarVencimientosPedidos(poolInterno);
      assert.equal(r.pedidos_web.cancelados, 0);
      assert.equal(r.apartados.vencidos, 0);
      const { body } = await pedir("GET", `/pedidos/${pedido.id}`);
      assert.equal(body.data.pedido.reserva_vence_at, null);
      await ajustar("ventas.horas_reserva_pedido_web", 72);
      await ajustar("apartados.vencer_automaticamente", true);
    });
  });

  describe("créditos", () => {
    const venderACredito = async () => {
      const r = await vender({
        cliente_id: cliente.id,
        metodo_pago: "CREDITO_TIENDA",
        credito: { enganche: 20, metodo_enganche: "EFECTIVO", plazo_meses: 1, frecuencia_pago: "SEMANAL" },
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return uno("SELECT id FROM clientes.creditos WHERE pedido_id = $1", [idDe(r)]);
    };
    const deuda = async () =>
      Number((await uno("SELECT saldo_deudor FROM clientes.clientes WHERE id = $1", [cliente.id])).saldo_deudor);

    test("cancelar con reembolso devuelve el enganche, el stock y la deuda", async () => {
      const antes = { stock: await stock(), caja: await esperado(), deuda: await deuda() };
      const { id } = await venderACredito();
      assert.equal(await esperado(), antes.caja + 20);
      assert.equal(await deuda(), antes.deuda + 80);

      const r = await pedir("POST", `/creditos/${id}/cancelar`, { motivo: "Devolvió la prenda", reembolsar: true });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.data.monto_reembolsado, 20);
      assert.deepEqual({ stock: await stock(), caja: await esperado(), deuda: await deuda() }, antes);

      const otra = await pedir("POST", `/creditos/${id}/cancelar`, { motivo: "Devolvió la prenda", reembolsar: true });
      assert.equal(otra.status, 200);
      assert.equal(await esperado(), antes.caja, "no se reembolsa dos veces");
    });

    test("la tarjeta exige referencia para devolver", async () => {
      const { id } = await venderACredito();
      const r = await pedir("POST", `/creditos/${id}/cancelar`, {
        motivo: "Devolvió la prenda", reembolsar: true, reembolso: { metodo: "TARJETA_DEBITO" },
      });
      assert.equal(r.status, 400);
      const limpio = await pedir("POST", `/creditos/${id}/cancelar`, { motivo: "Devolvió la prenda" });
      assert.equal(limpio.status, 200, JSON.stringify(limpio.body));
    });

    for (const reembolsar of [false, true])
      test(`con abonos se cancela ${reembolsar ? "y devuelve todo" : "sin devolver nada"}`, async () => {
        const antes = { stock: await stock(), caja: await esperado(), deuda: await deuda() };
        const { id } = await venderACredito();
        const abono = await pedir("POST", `/creditos/${id}/abonos`, { monto: 30, metodo_pago: "EFECTIVO" });
        assert.equal(abono.status, 201, JSON.stringify(abono.body));
        assert.equal(await esperado(), antes.caja + 50);

        const r = await pedir("POST", `/creditos/${id}/cancelar`, { motivo: "Ya no puede pagar", reembolsar });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.data.estado, "CANCELADO");
        assert.equal(r.body.data.monto_pagado, 50);
        assert.equal(r.body.data.monto_reembolsado, reembolsar ? 50 : 0);
        assert.deepEqual(await stock(), antes.stock);
        assert.equal(await deuda(), antes.deuda, "solo se perdona lo que faltaba");
        assert.equal(await esperado(), antes.caja + (reembolsar ? 0 : 50));
      });
  });

  describe("avisos de vencimiento", () => {
    test("avisa una sola vez de cuotas y apartados, y reintenta si falla", async () => {
      await e.query("UPDATE clientes.clientes SET nombres = '<b>Ana</b>' WHERE id = $1", [cliente.id]);
      const { email } = await uno("SELECT email FROM clientes.clientes WHERE id = $1", [cliente.id]);
      const v = await vender({
        cliente_id: cliente.id,
        metodo_pago: "CREDITO_TIENDA",
        credito: { enganche: 20, metodo_enganche: "EFECTIVO", plazo_meses: 1, frecuencia_pago: "SEMANAL" },
      });
      assert.equal(v.status, 201, JSON.stringify(v.body));
      const cuota = await uno(
        `SELECT cc.id FROM clientes.credito_cuotas cc JOIN clientes.creditos c ON c.id = cc.credito_id
         WHERE c.pedido_id = $1 AND cc.numero_cuota = 1`,
        [idDe(v)],
      );
      await e.query("UPDATE clientes.credito_cuotas SET fecha_vencimiento = $2 WHERE id = $1", [cuota.id, await enDias(1)]);
      assert.equal((await apartar({ fecha_limite_apartado: await enDias(2) })).status, 201);

      const correos = [];
      let funciona = false;
      const enviar = async (para, asunto, html) => {
        if (para === email) correos.push({ asunto, html });
        return funciona;
      };
      const mios = () => correos.splice(0);

      await enviarAvisosVencimiento(poolInterno, { enviar });
      assert.equal(mios().length, 2);
      funciona = true;
      await enviarAvisosVencimiento(poolInterno, { enviar });
      const enviados = mios();
      assert.equal(enviados.length, 2, "lo que falló se reintenta");
      assert.match(enviados[0].html, /\$20\.00/);
      assert.ok(!enviados[0].html.includes("<b>Ana"));
      await enviarAvisosVencimiento(poolInterno, { enviar });
      assert.equal(mios().length, 0, "no se repite");
    });

    test("la ruta exige la clave de las tareas programadas", async () => {
      assert.equal((await pedir("GET", "/cron/avisos/vencimientos")).status, 401);
    });
  });

  test("al cerrar, el corte guarda lo mismo que se veía", async () => {
    // Dentro de la transacción todo ocurre en el mismo instante: se separa el
    // turno de sus cobros para poder cerrarlo.
    await e.query(
      "UPDATE ventas.corte_caja SET inicio_turno = now() - interval '2 hours' WHERE usuario_id = $1",
      [usuario.id],
    );
    await e.query(
      "UPDATE ventas.pagos SET fecha_pago = now() - interval '1 hour' WHERE usuario_id = $1",
      [usuario.id],
    );
    const visto = await esperado();
    const { body } = await pedir("GET", "/corte-caja/actual");
    const r = await pedir("POST", `/ventas/corte/${body.data.id}/cerrar`, { total_real: visto - 5 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(Number(r.body.data.total_sistema), visto);
    assert.equal(Number(r.body.data.diferencia), -5);
    const detalle = await pedir("GET", `/corte-caja/${body.data.id}`);
    assert.equal(detalle.body.data.resumen.efectivo_esperado, visto);
  });
});

function idDe(respuesta) {
  const d = respuesta.body?.data;
  return d?.pedido?.id ?? d?.pedido_id ?? d?.id;
}
