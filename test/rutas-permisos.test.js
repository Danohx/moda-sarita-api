import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { crearEntorno, motivoParaOmitir } from "../test-utils/entorno.js";

const ID = "00000000-0000-4000-8000-000000000000";

// Los identificadores no existen: solo importa si la petición pasa el control
// de permisos (cualquier respuesta distinta de 401 y 403).
const RUTAS = [
  ["GET", "/dashboard", "dashboard.view"],
  ["POST", `/checkout/pedidos/${ID}/confirmar`, "ventas.pedidos.update"],
  ["POST", `/checkout/pedidos/${ID}/cancelar`, "ventas.pedidos.cancel"],
  ["POST", "/corte-caja/movimientos", "ventas.corte_caja.create"],
  ["PATCH", `/pedidos/${ID}/estado-web`, "ventas.pedidos.update"],
  ["POST", `/creditos/${ID}/cancelar`, "credito.cancel"],
  ["GET", "/proveedores", "inventario.proveedores.read"],
  ["POST", "/proveedores", "inventario.proveedores.create"],
  ["PATCH", `/proveedores/${ID}`, "inventario.proveedores.update"],
  ["PATCH", `/proveedores/${ID}/status`, "inventario.proveedores.deactivate"],
  ["GET", "/configuracion/admin/zonas-entrega", "configuracion.ajustes.view"],
  ["POST", "/configuracion/admin/zonas-entrega", "configuracion.ajustes.manage"],
  ["PUT", `/configuracion/admin/zonas-entrega/${ID}`, "configuracion.ajustes.manage"],
  ["DELETE", `/configuracion/admin/zonas-entrega/${ID}`, "configuracion.ajustes.manage"],
  ["GET", "/cupones", "marketing.cupones.read"],
  ["POST", "/cupones", "marketing.cupones.create"],
  ["PATCH", `/cupones/${ID}`, "marketing.cupones.update"],
  ["PATCH", `/cupones/${ID}/status`, "marketing.cupones.deactivate"],
];

describe("rutas protegidas por permiso", { skip: motivoParaOmitir() }, () => {
  let e, clienta, tokens;

  before(async () => {
    e = await crearEntorno();
    const entrarConRol = async (datos) =>
      (await e.entrar((await e.crearUsuario(datos)).email)).accessToken;

    clienta = await entrarConRol({ rol: "CLIENTE_WEB" });
    tokens = new Map();
    for (const permiso of new Set(RUTAS.map((r) => r[2]))) {
      const con = await e.crearRol([permiso]);
      const resto = [...new Set(RUTAS.map((r) => r[2]))].filter((p) => p !== permiso);
      const sin = await e.crearRol(resto);
      tokens.set(permiso, {
        con: await entrarConRol({ rolId: con.id }),
        sin: await entrarConRol({ rolId: sin.id }),
      });
    }
  });
  after(() => e?.cerrar());

  for (const [metodo, ruta, permiso] of RUTAS) {
    test(`${metodo} ${ruta.replace(ID, ":id")} exige ${permiso}`, async () => {
      const body = metodo === "GET" ? undefined : {};
      const pedir = async (token) =>
        (await e.pedir(metodo, ruta, { token, body })).status;

      assert.equal(await pedir(clienta), 403, "clienta");
      assert.equal(await pedir(tokens.get(permiso).sin), 403, "sin el permiso");
      const status = await pedir(tokens.get(permiso).con);
      assert.ok(![401, 403].includes(status), `con el permiso: ${status}`);
    });
  }
});
