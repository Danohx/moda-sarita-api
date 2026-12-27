export async function listProveedores(
  db,
  { q = null, includeInactive = false } = {},
) {
  const sql = `
    SELECT id, empresa, nombre_contacto, telefono, email, direccion, activo
    FROM inventario.proveedores
    WHERE ($2::boolean = true OR activo = true)
      AND (
        $1::text IS NULL
        OR empresa ILIKE '%'||$1||'%'
        OR telefono ILIKE '%'||$1||'%'
        OR COALESCE(email,'') ILIKE '%'||$1||'%'
        OR COALESCE(nombre_contacto,'') ILIKE '%'||$1||'%'
      )
    ORDER BY empresa ASC;
  `;
  const { rows } = await db.query(sql, [q, includeInactive]);
  return rows;
}

export async function createProveedor(db, payload) {
  const {
    empresa,
    nombre_contacto = null,
    telefono,
    email = null,
    direccion = null,
  } = payload;

  const sql = `
    INSERT INTO inventario.proveedores (empresa, nombre_contacto, telefono, email, direccion, activo)
    VALUES ($1,$2,$3,$4,$5,true)
    RETURNING id, empresa, nombre_contacto, telefono, email, direccion, activo;
  `;
  const { rows } = await db.query(sql, [
    empresa,
    nombre_contacto,
    telefono,
    email,
    direccion,
  ]);
  return rows[0];
}

async function getProveedorById(db, id) {
  const { rows } = await db.query(
    `SELECT id, empresa, nombre_contacto, telefono, email, direccion, activo
     FROM inventario.proveedores WHERE id = $1`,
    [id],
  );
  return rows[0] || null;
}

export async function updateProveedor(db, id, payload) {
  // Solo cambia lo que viene en el payload; null borra un dato opcional.
  const campos = [
    "empresa",
    "nombre_contacto",
    "telefono",
    "email",
    "direccion",
  ].filter((campo) => payload[campo] !== undefined);

  if (campos.length === 0) return getProveedorById(db, id);

  const sql = `
    UPDATE inventario.proveedores
    SET ${campos.map((campo, i) => `${campo} = $${i + 2}`).join(", ")}
    WHERE id = $1
    RETURNING id, empresa, nombre_contacto, telefono, email, direccion, activo;
  `;
  const { rows } = await db.query(sql, [
    id,
    ...campos.map((campo) => payload[campo]),
  ]);
  return rows[0] || null;
}

export async function setProveedorStatus(db, id, activo) {
  const sql = `
    UPDATE inventario.proveedores
    SET activo = $2
    WHERE id = $1
    RETURNING id, empresa, activo;
  `;
  const { rows } = await db.query(sql, [id, activo]);
  return rows[0] || null;
}
