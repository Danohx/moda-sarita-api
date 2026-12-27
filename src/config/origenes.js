// Orígenes que pueden usar la API desde el navegador, y la app de cada uno.
const APP_POR_ORIGEN = {
  "http://localhost:5173": "tienda",
  "http://localhost:4173": "tienda",
  "https://moda-sarita.com": "tienda",
  "https://www.moda-sarita.com": "tienda",
  "http://localhost:5174": "panel",
  "https://admin.moda-sarita.com": "panel",
  "https://moda-sarita-admin.pages.dev": "panel",
};

const OTROS_ORIGENES = [
  "http://localhost:3000",
  "https://api.moda-sarita.com",
  "https://moda-sarita-api.vercel.app",
];

export function origenPermitido(origen) {
  return Object.hasOwn(APP_POR_ORIGEN, origen) || OTROS_ORIGENES.includes(origen);
}

export function appDeOrigen(origen) {
  return Object.hasOwn(APP_POR_ORIGEN, origen ?? "")
    ? APP_POR_ORIGEN[origen]
    : null;
}
