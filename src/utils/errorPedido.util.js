const ESTADO_POR_CODIGO = {
  VALIDATION: 400,
  "22P02": 400,
  "22007": 400,
  23514: 400,
  P0001: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  STOCK: 409,
  CONFLICT: 409,
  CASH_CUT_REQUIRED: 409,
  INVALID_STATE: 409,
};

const MENSAJE_POR_CODIGO = {
  "22P02": "El identificador o un dato enviado no es válido.",
  "22007": "La fecha no es válida.",
  23514: "La operación no cumple una regla de la base de datos.",
};

/** Traduce los errores de pedidos y apartados a una respuesta HTTP. */
export function responderErrorPedido(res, err, mensaje) {
  const status = err.status || ESTADO_POR_CODIGO[err.code];

  if (status) {
    return res.status(status).json({
      ok: false,
      message: MENSAJE_POR_CODIGO[err.code] ?? err.message,
      code: err.code ?? null,
    });
  }

  console.error(`${mensaje}:`, err);
  return res.status(500).json({ ok: false, message: mensaje });
}
