// Los puntos son pares [latitud, longitud].

const MAX_PUNTOS = 100;

function errorValidacion(mensaje) {
  return Object.assign(new Error(mensaje), { code: "VALIDATION" });
}

/** Valida una ubicación. Devuelve null si no se envió. */
export function normalizarUbicacion(latitud, longitud) {
  const vacia = (v) => v === undefined || v === null || v === "";
  if (vacia(latitud) && vacia(longitud)) return null;

  const lat = Number(latitud);
  const lng = Number(longitud);
  if (
    vacia(latitud) ||
    vacia(longitud) ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180
  ) {
    throw errorValidacion("La ubicación en el mapa no es válida.");
  }
  return { latitud: lat, longitud: lng };
}

export function normalizarZona(datos = {}) {
  const nombre = String(datos.nombre ?? "").trim();
  if (!nombre || nombre.length > 80) {
    throw errorValidacion("Escribe un nombre de hasta 80 caracteres para la zona.");
  }

  const costo = Number(datos.costo_envio);
  if (
    datos.costo_envio === null ||
    datos.costo_envio === "" ||
    !Number.isFinite(costo) ||
    costo < 0 ||
    costo > 99999
  ) {
    throw errorValidacion("El costo de envío debe ser un número mayor o igual a cero.");
  }

  const puntos = Array.isArray(datos.poligono) ? datos.poligono : [];
  if (puntos.length < 3) {
    throw errorValidacion("Marca al menos tres puntos en el mapa.");
  }
  if (puntos.length > MAX_PUNTOS) {
    throw errorValidacion(`La zona admite hasta ${MAX_PUNTOS} puntos.`);
  }

  const poligono = puntos.map((punto) => {
    const ubicacion = Array.isArray(punto) && normalizarUbicacion(punto[0], punto[1]);
    if (!ubicacion) throw errorValidacion("La zona tiene un punto no válido.");
    return [ubicacion.latitud, ubicacion.longitud];
  });

  return {
    nombre,
    costoEnvio: Math.round(costo * 100) / 100,
    poligono,
    activo: datos.activo !== false,
  };
}

/** Traza una línea desde el punto: si cruza los bordes un número impar de veces, está dentro. */
export function puntoEnPoligono(lat, lng, poligono) {
  let dentro = false;
  for (let i = 0, j = poligono.length - 1; i < poligono.length; j = i++) {
    const [latA, lngA] = poligono[i];
    const [latB, lngB] = poligono[j];
    if (
      lngA > lng !== lngB > lng &&
      lat < ((latB - latA) * (lng - lngA)) / (lngB - lngA) + latA
    ) {
      dentro = !dentro;
    }
  }
  return dentro;
}

/** Zona que cubre el punto. Si se enciman varias, la de menor costo. */
export function buscarZona(zonas, latitud, longitud) {
  return (
    zonas
      .filter((zona) => puntoEnPoligono(Number(latitud), Number(longitud), zona.poligono))
      .sort((a, b) => a.costo_envio - b.costo_envio)[0] ?? null
  );
}
