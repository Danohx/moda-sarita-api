import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  calcularFechasVencimiento,
  calcularNumeroCuotas,
  calcularPrimerVencimiento,
  centavosADinero,
  dineroACentavos,
  obtenerFechaNegocioISO,
  repartirMontoEnCuotas,
  sumarMesesAncladosISO,
} from "../src/services/credito.service.js";

describe("cálculos de crédito", () => {
  test("los importes se manejan en centavos exactos", () => {
    assert.equal(dineroACentavos("1,234.56"), 123456);
    assert.equal(dineroACentavos(0.1) + dineroACentavos(0.2), 30);
    assert.equal(centavosADinero(1999), 19.99);
    for (const malo of ["", null, "abc", "1.2.3"])
      assert.throws(() => dineroACentavos(malo), { code: "VALIDATION" });
  });

  test("las cuotas suman exactamente lo financiado", () => {
    assert.deepEqual(repartirMontoEnCuotas(100, 3), [33.33, 33.33, 33.34]);
    for (const [monto, cuotas] of [[999.99, 7], [0.12, 12], [5000, 11]]) {
      const suma = repartirMontoEnCuotas(monto, cuotas).reduce((s, c) => s + dineroACentavos(c), 0);
      assert.equal(suma, dineroACentavos(monto));
    }
    assert.throws(() => repartirMontoEnCuotas(0.02, 3));
    assert.throws(() => repartirMontoEnCuotas(0, 3));
  });

  test("el número de cuotas depende de la frecuencia", () => {
    assert.equal(calcularNumeroCuotas(3, "SEMANAL"), 12);
    assert.equal(calcularNumeroCuotas(3, "quincenal"), 6);
    assert.equal(calcularNumeroCuotas(3, "MENSUAL"), 3);
    assert.throws(() => calcularNumeroCuotas(3, "DIARIA"));
    assert.throws(() => calcularNumeroCuotas(0, "MENSUAL"));
  });

  test("el fin de mes no se recorre", () => {
    assert.equal(sumarMesesAncladosISO("2027-01-31", 1), "2027-02-28");
    assert.deepEqual(
      calcularFechasVencimiento({
        fechaPrimerVencimiento: "2027-01-31", numeroCuotas: 3, frecuenciaPago: "MENSUAL",
      }),
      ["2027-01-31", "2027-02-28", "2027-03-31"],
    );
    assert.equal(
      calcularPrimerVencimiento({ fechaInicioCredito: "2026-12-27", frecuenciaPago: "SEMANAL" }),
      "2027-01-03",
    );
  });

  test("el día de negocio es el de México", () => {
    assert.equal(
      obtenerFechaNegocioISO(new Date("2026-12-28T03:00:00Z"), "America/Mexico_City"),
      "2026-12-27",
    );
  });
});
