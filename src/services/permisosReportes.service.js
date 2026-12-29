// Costos y ganancias tienen permiso aparte. Pantalla y exportación usan la misma
// regla para que un archivo nunca revele más que la vista.
const CAMPOS_PROTEGIDOS = {
  "reportes.costos.view": [
    "precio_costo",
    "valor_costo",
    "valor_inventario",
    "costo_total_estimado",
  ],
  "reportes.ganancias.view": [
    "utilidad_estimada",
    "margen_estimado_porcentaje",
    "margen_potencial",
    "diferencia_cortes_total",
  ],
};

export function tienePermiso(user, permiso) {
  return Array.isArray(user?.permisos) && user.permisos.includes(permiso);
}

export function ocultarSinPermiso(filas, user) {
  const ocultos = new Set(
    Object.entries(CAMPOS_PROTEGIDOS)
      .filter(([permiso]) => !tienePermiso(user, permiso))
      .flatMap(([, campos]) => campos),
  );

  const limpiar = (fila) =>
    fila && typeof fila === "object"
      ? Object.fromEntries(
          Object.entries(fila).filter(([campo]) => !ocultos.has(campo)),
        )
      : fila;

  return Array.isArray(filas) ? filas.map(limpiar) : limpiar(filas);
}
