import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

function sslDelPool(entorno) {
  const salida = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { poolInterno, poolPublico } from "./src/config/db.js";
       console.log("SSL=" + JSON.stringify([poolInterno.options.ssl, poolPublico.options.ssl]));`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: entorno,
        DATABASE_URL_INTERNA: "postgresql://u:p@localhost/prueba",
        DATABASE_URL_PUBLICA: "postgresql://u:p@localhost/prueba",
      },
    },
  );
  return JSON.parse(salida.match(/SSL=(.*)/)[1]);
}

test("en producción se valida el certificado de la base de datos", () => {
  for (const ssl of sslDelPool("production")) {
    assert.equal(ssl.rejectUnauthorized, true);
  }
});

test("en local se conecta sin SSL", () => {
  assert.deepEqual(sslDelPool("development"), [false, false]);
});
