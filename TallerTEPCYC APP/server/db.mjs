/**
 * Base de datos local (SQLite vía better-sqlite3).
 * Guarda clientes, ingresos de equipos, estados, fotos e facturas.
 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { normalizePhone } from './phone.mjs'

const here = dirname(fileURLToPath(import.meta.url))
export const projectDir = join(here, '..')
const dataDir = process.env.DATA_DIR ?? join(projectDir, 'data')
mkdirSync(dataDir, { recursive: true })

const db = new Database(process.env.DB_PATH ?? join(dataDir, 'taller.db'))
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  document_id TEXT,
  email TEXT,
  type TEXT NOT NULL DEFAULT 'clientePropio',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT UNIQUE NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  device_type TEXT NOT NULL DEFAULT 'consola',
  device_brand TEXT,
  device_model TEXT,
  device_serial TEXT,
  device_color TEXT,
  reported_fault TEXT,
  fault_tags TEXT NOT NULL DEFAULT '[]',
  accessories TEXT NOT NULL DEFAULT '[]',
  physical_notes TEXT,
  estimated_cost REAL NOT NULL DEFAULT 0,
  deposit REAL NOT NULL DEFAULT 0,
  estimated_date TEXT,
  technician TEXT,
  status TEXT NOT NULL DEFAULT 'pendiente',
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'servicio',
  price REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS order_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  taken_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS status_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  at TEXT NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS order_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  author TEXT,
  text TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  type TEXT NOT NULL,
  subtotal REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  deposit REAL NOT NULL DEFAULT 0,
  balance REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(order_id, type)
);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_date TEXT,
  items TEXT NOT NULL DEFAULT '[]',
  total REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ventas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_number TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  customer_name TEXT,
  customer_phone TEXT,
  payment_method TEXT NOT NULL DEFAULT 'efectivo',
  total REAL NOT NULL DEFAULT 0,
  total_cost REAL NOT NULL DEFAULT 0,
  profit REAL NOT NULL DEFAULT 0,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_ventas_created ON ventas(created_at);
CREATE INDEX IF NOT EXISTS idx_ventas_method ON ventas(payment_method);

CREATE TABLE IF NOT EXISTS venta_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  quantity INTEGER NOT NULL DEFAULT 1,
  subtotal REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_venta_items_venta ON venta_items(venta_id);

CREATE TABLE IF NOT EXISTS whatsapp_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT UNIQUE NOT NULL,
  name TEXT,
  source TEXT NOT NULL DEFAULT 'chat',
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_contacts_phone ON whatsapp_contacts(phone);

CREATE TABLE IF NOT EXISTS estados_programados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT,
  caption TEXT,
  media_url TEXT,
  media_type TEXT,
  background_color TEXT,
  scheduled_at TEXT,
  status TEXT NOT NULL DEFAULT 'pendiente',
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_estados_status ON estados_programados(status, scheduled_at);

CREATE TABLE IF NOT EXISTS estados_planes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT,
  caption TEXT,
  media_url TEXT,
  media_type TEXT,
  background_color TEXT,
  days TEXT NOT NULL,
  hora TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'America/Bogota',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_fired_at TEXT,
  last_fired_date TEXT
);

CREATE TABLE IF NOT EXISTS whatsapp_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS whatsapp_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  phone TEXT,
  kind TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_audit_at ON whatsapp_audit(at);
`)

/* Migraciones incrementales (SQLite no soporta ADD COLUMN IF NOT EXISTS). */
function ensureColumn(table, column, definition) {
  const exists = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((c) => c.name === column)
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}
ensureColumn('orders', 'warranty_days', 'INTEGER')
ensureColumn('orders', 'warranty_screen_excluded', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('orders', 'warranty_no_after_review', 'INTEGER NOT NULL DEFAULT 1')
// Órdenes archivadas: no salen en la lista, no se pierde nada y se pueden restaurar.
ensureColumn('orders', 'archived_at', 'TEXT')
// Automáticos «cada N días» (p. ej. día sí y día no): every_days > 1 cuenta desde
// `anchor_date` (YYYY-MM-DD local) en vez de mirar el día de la semana.
ensureColumn('estados_planes', 'every_days', 'INTEGER NOT NULL DEFAULT 1')
ensureColumn('estados_planes', 'anchor_date', 'TEXT')

// Pagos de las órdenes: el abono del ingreso es el primero; al entregar se cobra el saldo.
// `orders.deposit` queda como la suma de los pagos (lo siguen leyendo los comprobantes).
db.exec(`
CREATE TABLE IF NOT EXISTS order_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'efectivo',
  paid_at TEXT NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_order_payments_order ON order_payments(order_id);
CREATE INDEX IF NOT EXISTS idx_order_payments_paid ON order_payments(paid_at);
`)

/* El abono que ya tenían las órdenes pasa a ser su primer pago (una sola vez por orden). */
function migrateDepositsToPayments() {
  const pending = db
    .prepare(
      `SELECT id, deposit, created_at FROM orders
        WHERE deposit > 0 AND NOT EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = orders.id)`,
    )
    .all()
  if (pending.length === 0) return
  const insert = db.prepare('INSERT INTO order_payments (order_id, amount, method, paid_at, note) VALUES (?,?,?,?,?)')
  db.transaction(() => {
    for (const o of pending) insert.run(o.id, o.deposit, 'efectivo', o.created_at, 'Abono del ingreso')
  })()
}
migrateDepositsToPayments()

// Catálogo: lo que se vende en el local y en la tienda de la web.
// `stock` NULL = no se llevan existencias; un número = se descuenta al vender.
db.exec(`
CREATE TABLE IF NOT EXISTS productos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'nuevas',
  description TEXT,
  price REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  photo_url TEXT,
  available INTEGER NOT NULL DEFAULT 1,
  stock INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_productos_category ON productos(category);
`)
// Qué producto del catálogo se vendió en cada línea (para devolver existencias al editar o borrar).
ensureColumn('venta_items', 'product_id', 'INTEGER')
// Tipo de venta (consola nueva / consola usada / producto): define la garantía del recibo.
ensureColumn('ventas', 'kind', "TEXT NOT NULL DEFAULT 'producto'")

// Fase 4: solicitudes de la web (vienen de leads.jsonl, ver leads.mjs) y recordatorios automáticos.
// `ref` es el código W-XXXX del formulario: así una solicitud no se importa dos veces.
// Un recordatorio se manda una sola vez por orden, tipo y momento en que la orden entró al estado (`since`).
db.exec(`
CREATE TABLE IF NOT EXISTS solicitudes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT UNIQUE NOT NULL,
  received_at TEXT NOT NULL,
  name TEXT,
  device TEXT,
  model TEXT,
  fault TEXT,
  since TEXT,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'nueva',
  order_number TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_solicitudes_status ON solicitudes(status, received_at);

CREATE TABLE IF NOT EXISTS order_reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  since TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  detail TEXT,
  UNIQUE(order_id, kind, since)
);
CREATE INDEX IF NOT EXISTS idx_order_reminders_sent ON order_reminders(sent_at);
`)

/* ------------------------------- lectura -------------------------------- */

function rows(sql, params = []) {
  return db.prepare(sql).all(...params)
}

function groupByOrder(table, orderIds) {
  const map = new Map()
  if (orderIds.length === 0) return map
  const list = rows(`SELECT * FROM ${table} WHERE order_id IN (${orderIds.map(() => '?').join(',')}) ORDER BY id`, orderIds)
  for (const row of list) {
    if (!map.has(row.order_id)) map.set(row.order_id, [])
    map.get(row.order_id).push(row)
  }
  return map
}

function rowToOrder(row, items, photos, events, comments = [], payments = []) {
  return {
    id: row.order_number,
    createdAt: row.created_at,
    status: row.status,
    customer: {
      name: row.customer_name,
      phone: row.customer_phone ?? '',
      documentId: row.customer_document || undefined,
      email: row.customer_email || undefined,
    },
    device: {
      type: row.device_type,
      brand: row.device_brand || 'Otra',
      model: row.device_model || '',
      serial: row.device_serial || undefined,
      color: row.device_color || undefined,
    },
    reportedFault: row.reported_fault || '',
    faultTags: JSON.parse(row.fault_tags || '[]'),
    accessories: JSON.parse(row.accessories || '[]'),
    physicalNotes: row.physical_notes || undefined,
    photos: photos.map((p) => ({ id: String(p.id), url: p.url, takenAt: p.taken_at })),
    estimatedCost: row.estimated_cost,
    deposit: row.deposit,
    estimatedDate: row.estimated_date || undefined,
    warrantyDays: row.warranty_days ?? undefined,
    warrantyScreenExcluded: Boolean(row.warranty_screen_excluded),
    warrantyNoAfterReview: row.warranty_no_after_review === undefined ? true : Boolean(row.warranty_no_after_review),
    technician: row.technician || undefined,
    items: items.map((i) => ({ id: String(i.id), description: i.description, kind: i.kind, price: i.price })),
    history: events.map((e) => ({ status: e.status, at: e.at, note: e.note || undefined })),
    comments: comments.map((c) => ({ id: String(c.id), author: c.author || undefined, text: c.text, at: c.at })),
    payments: payments.map((p) => ({
      id: String(p.id),
      amount: p.amount,
      method: p.method,
      paidAt: p.paid_at,
      note: p.note || undefined,
    })),
    deliveredAt: row.delivered_at || undefined,
    archivedAt: row.archived_at || undefined,
  }
}

const SELECT_ORDERS = `
SELECT o.*, c.name AS customer_name, c.phone AS customer_phone,
       c.document_id AS customer_document, c.email AS customer_email
  FROM orders o JOIN customers c ON c.id = o.customer_id`

export function listOrders() {
  const orders = rows(`${SELECT_ORDERS} ORDER BY o.created_at DESC, o.id DESC`)
  const ids = orders.map((o) => o.id)
  const items = groupByOrder('order_items', ids)
  const photos = groupByOrder('order_photos', ids)
  const events = groupByOrder('status_events', ids)
  const comments = groupByOrder('order_comments', ids)
  const payments = groupByOrder('order_payments', ids)
  return orders.map((o) =>
    rowToOrder(
      o,
      items.get(o.id) ?? [],
      photos.get(o.id) ?? [],
      events.get(o.id) ?? [],
      comments.get(o.id) ?? [],
      payments.get(o.id) ?? [],
    ),
  )
}

/**
 * Lista resumida para la pantalla de órdenes: solo lo que pinta la tarjeta, los filtros y la búsqueda.
 * Sin historial, comentarios, pagos ni ítems (se suman aquí); la ficha pide la orden completa.
 */
export function listOrderSummaries() {
  const list = rows(`
    SELECT o.order_number, o.created_at, o.status, o.device_type, o.device_brand, o.device_model,
           o.device_serial, o.reported_fault, o.estimated_cost, o.deposit, o.delivered_at, o.archived_at,
           c.name AS customer_name, c.phone AS customer_phone,
           (SELECT COALESCE(SUM(price), 0) FROM order_items i WHERE i.order_id = o.id) AS items_total,
           (SELECT COUNT(*) FROM order_photos p WHERE p.order_id = o.id) AS photo_count,
           (SELECT url FROM order_photos p WHERE p.order_id = o.id ORDER BY p.id LIMIT 1) AS photo
      FROM orders o JOIN customers c ON c.id = o.customer_id
     ORDER BY o.created_at DESC, o.id DESC`)
  return list.map((r) => ({
    id: r.order_number,
    createdAt: r.created_at,
    status: r.status,
    customer: { name: r.customer_name, phone: r.customer_phone ?? '' },
    device: {
      type: r.device_type,
      brand: r.device_brand || 'Otra',
      model: r.device_model || '',
      serial: r.device_serial || undefined,
    },
    reportedFault: r.reported_fault || '',
    estimatedCost: r.estimated_cost,
    deposit: r.deposit,
    itemsTotal: r.items_total,
    photo: r.photo || undefined,
    photoCount: r.photo_count,
    deliveredAt: r.delivered_at || undefined,
    archivedAt: r.archived_at || undefined,
  }))
}

export function getOrder(orderNumber) {
  const row = db.prepare(`${SELECT_ORDERS} WHERE o.order_number = ?`).get(orderNumber)
  if (!row) return undefined
  const items = groupByOrder('order_items', [row.id]).get(row.id) ?? []
  const photos = groupByOrder('order_photos', [row.id]).get(row.id) ?? []
  const events = groupByOrder('status_events', [row.id]).get(row.id) ?? []
  const comments = groupByOrder('order_comments', [row.id]).get(row.id) ?? []
  const payments = groupByOrder('order_payments', [row.id]).get(row.id) ?? []
  return rowToOrder(row, items, photos, events, comments, payments)
}

/* ------------------------------- escritura ------------------------------ */

function upsertCustomer(input) {
  const now = new Date().toISOString()
  const phone = (input.phone ?? '').trim()
  const found = phone
    ? db.prepare('SELECT * FROM customers WHERE phone = ? ORDER BY id LIMIT 1').get(phone)
    : undefined
  if (found) {
    db.prepare('UPDATE customers SET name = ?, document_id = ?, email = ? WHERE id = ?').run(
      (input.name ?? '').trim(),
      input.documentId || found.document_id,
      input.email || found.email,
      found.id,
    )
    return found.id
  }
  const info = db
    .prepare('INSERT INTO customers (name, phone, document_id, email, type, created_at) VALUES (?,?,?,?,?,?)')
    .run((input.name ?? '').trim(), phone, input.documentId || null, input.email || null, 'clientePropio', now)
  return Number(info.lastInsertRowid)
}

function allocateOrderNumber() {
  // Fuera con UNIQUE en order_number: quien escribe comprueba y reserva dentro
  // de la misma transacción, así dos altas simultáneas no chocan y, si aun así
  // choca (otra conexión), se reintenta con el siguiente hueco.
  for (let intento = 0; intento < 5; intento += 1) {
    const used = new Set(db.prepare('SELECT order_number FROM orders').all().map((r) => r.order_number))
    const max = [...used].reduce((m, value) => {
      const digits = Number(String(value).replace(/\D/g, ''))
      return Number.isFinite(digits) ? Math.max(m, digits) : m
    }, 0)
    let candidate = Math.max(max + 1, 12341) + intento
    while (used.has(`ORD-${candidate}`)) candidate += 1
    if (!used.has(`ORD-${candidate}`)) return `ORD-${candidate}`
  }
  throw new Error('No se pudo asignar número de orden libre.')
}

function invoiceTotals(orderId) {
  const items = rows('SELECT price FROM order_items WHERE order_id = ?', [orderId])
  const order = db.prepare('SELECT estimated_cost, deposit FROM orders WHERE id = ?').get(orderId)
  const subtotal = items.reduce((s, i) => s + i.price, 0)
  const total = subtotal || order.estimated_cost || 0
  const deposit = order.deposit || 0
  return { subtotal, total, deposit, balance: Math.max(total - deposit, 0) }
}

function addInvoice(orderId, type, orderNumber) {
  const existing = db.prepare('SELECT id FROM invoices WHERE order_id = ? AND type = ?').get(orderId, type)
  if (existing) return
  const { subtotal, total, deposit, balance } = invoiceTotals(orderId)
  db.prepare(
    'INSERT INTO invoices (order_id, number, type, subtotal, total, deposit, balance, created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(orderId, `${type === 'entrega' ? 'E' : 'R'}-${orderNumber}`, type, subtotal, total, deposit, balance, new Date().toISOString())
}

export function createOrder(input) {
  const now = new Date().toISOString()
  const insert = db.transaction(() => {
    const orderNumber = allocateOrderNumber()
    const customerId = upsertCustomer({ ...(input.customer ?? {}), type: 'clientePropio' })
    const info = db
      .prepare(`INSERT INTO orders (order_number, customer_id, device_type, device_brand, device_model,
        device_serial, device_color, reported_fault, fault_tags, accessories, physical_notes,
        estimated_cost, deposit, estimated_date, warranty_days, warranty_screen_excluded,
        warranty_no_after_review, technician, status, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        orderNumber,
        customerId,
        input.device?.type ?? 'consola',
        input.device?.brand ?? null,
        input.device?.model ?? null,
        input.device?.serial ?? null,
        input.device?.color ?? null,
        input.reportedFault ?? null,
        JSON.stringify(input.faultTags ?? []),
        JSON.stringify(input.accessories ?? []),
        input.physicalNotes ?? null,
        Number.isFinite(Number(input.estimatedCost)) ? Number(input.estimatedCost) : 0,
        Number.isFinite(Number(input.deposit)) ? Number(input.deposit) : 0,
        input.estimatedDate ?? null,
        input.warrantyDays == null ? null : Number(input.warrantyDays),
        input.warrantyScreenExcluded ? 1 : 0,
        input.warrantyNoAfterReview === false ? 0 : 1,
        input.technician ?? null,
        'pendiente',
        now,
        now,
      )
    const orderId = Number(info.lastInsertRowid)
    for (const photo of input.photos ?? []) {
      // Solo rutas propias de /uploads (sin «..»): la url acaba en readFileSync.
      const url = typeof photo?.url === 'string' ? photo.url : ''
      if (!url.startsWith('/uploads/') || url.includes('..')) continue
      db.prepare('INSERT INTO order_photos (order_id, url, taken_at) VALUES (?,?,?)').run(
        orderId,
        url,
        photo.takenAt ?? now,
      )
    }
    db.prepare('INSERT INTO status_events (order_id, status, at, note) VALUES (?,?,?,?)').run(
      orderId,
      'pendiente',
      now,
      'Equipo ingresado al taller',
    )
    const deposit = Number(input.deposit)
    if (Number.isFinite(deposit) && deposit > 0) {
      db.prepare('INSERT INTO order_payments (order_id, amount, method, paid_at, note) VALUES (?,?,?,?,?)').run(
        orderId,
        deposit,
        PAYMENT_METHODS.includes(input.depositMethod) ? input.depositMethod : 'efectivo',
        now,
        'Abono del ingreso',
      )
    }
    addInvoice(orderId, 'recepcion', orderNumber)
    return orderNumber
  })
  let orderNumber
  for (let intento = 0; ; intento += 1) {
    try {
      orderNumber = insert()
      break
    } catch (error) {
      // Colisión de número con otra conexión/proceso: se reintenta el alta entera.
      const colision = String(error?.code ?? '').includes('SQLITE_CONSTRAINT') || /UNIQUE constraint failed: orders\.order_number/.test(String(error?.message))
      if (!colision || intento >= 3) throw error
    }
  }
  return getOrder(orderNumber)
}

const CLOSED_STATUSES = ['completada', 'rechazada', 'fallida']

function findRow(orderNumber) {
  return db.prepare('SELECT * FROM orders WHERE order_number = ?').get(orderNumber)
}

export function updateOrderStatus(orderNumber, status) {
  const row = findRow(orderNumber)
  if (!row) return undefined
  const now = new Date().toISOString()
  // Cerrar una orden ya no es entregarla: la entrega se marca aparte (deliverOrder).
  const closed = CLOSED_STATUSES.includes(status)
  const tx = db.transaction(() => {
    db.prepare('UPDATE orders SET status = ?, delivered_at = ?, updated_at = ? WHERE id = ?').run(
      status,
      closed ? row.delivered_at : null,
      now,
      row.id,
    )
    db.prepare('INSERT INTO status_events (order_id, status, at, note) VALUES (?,?,?,?)').run(row.id, status, now, null)
  })
  tx()
  if (status === 'completada') addInvoice(row.id, 'entrega', orderNumber)
  return getOrder(orderNumber)
}

export function updateOrderItems(orderNumber, items) {
  const row = findRow(orderNumber)
  if (!row) return undefined
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM order_items WHERE order_id = ?').run(row.id)
    for (const item of items) {
      db.prepare('INSERT INTO order_items (order_id, description, kind, price) VALUES (?,?,?,?)').run(
        row.id,
        item.description ?? '',
        item.kind === 'repuesto' ? 'repuesto' : 'servicio',
        Number(item.price ?? 0),
      )
    }
    db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), row.id)
    db.prepare('DELETE FROM invoices WHERE order_id = ? AND type = ?').run(row.id, 'recepcion')
    addInvoice(row.id, 'recepcion', orderNumber)
    if (row.status === 'completada') {
      db.prepare('DELETE FROM invoices WHERE order_id = ? AND type = ?').run(row.id, 'entrega')
      addInvoice(row.id, 'entrega', orderNumber)
    }
  })
  tx()
  return getOrder(orderNumber)
}

export function updateOrderDetails(orderNumber, patch = {}) {
  const row = findRow(orderNumber)
  if (!row) return undefined
  const now = new Date().toISOString()
  const d = patch.device ?? {}
  const c = patch.customer ?? {}
  const sets = []
  const params = []

  const columns = [
    ['device_type', patch.deviceType ?? d.type],
    ['device_brand', patch.brand ?? d.brand],
    ['device_model', patch.model ?? d.model],
    ['device_serial', patch.serial ?? d.serial],
    ['device_color', patch.color ?? d.color],
    ['reported_fault', patch.reportedFault],
    ['physical_notes', patch.physicalNotes],
    ['estimated_date', patch.estimatedDate],
    ['technician', patch.technician],
  ]
  for (const [column, value] of columns) {
    if (value === undefined) continue
    sets.push(`${column} = ?`)
    params.push(value || null)
  }
  // El abono ya no se edita aquí: es la suma de los pagos (order_payments).
  for (const [column, key] of [['estimated_cost', 'estimatedCost']]) {
    if (patch[key] === undefined) continue
    sets.push(`${column} = ?`)
    params.push(Number(patch[key]) || 0)
  }
  if (patch.warrantyDays !== undefined) {
    sets.push('warranty_days = ?')
    params.push(patch.warrantyDays === null || patch.warrantyDays === '' ? null : Number(patch.warrantyDays))
  }
  for (const [column, key] of [
    ['warranty_screen_excluded', 'warrantyScreenExcluded'],
    ['warranty_no_after_review', 'warrantyNoAfterReview'],
  ]) {
    if (patch[key] === undefined) continue
    sets.push(`${column} = ?`)
    params.push(patch[key] ? 1 : 0)
  }
  for (const [column, key] of [['fault_tags', 'faultTags'], ['accessories', 'accessories']]) {
    if (patch[key] === undefined) continue
    sets.push(`${column} = ?`)
    params.push(JSON.stringify(patch[key] ?? []))
  }

  const nextStatus = patch.status && patch.status !== row.status ? patch.status : null
  if (nextStatus) {
    sets.push('status = ?')
    params.push(nextStatus)
    sets.push('delivered_at = ?')
    params.push(CLOSED_STATUSES.includes(nextStatus) ? row.delivered_at : null)
  }
  sets.push('updated_at = ?')
  params.push(now)

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE customers SET name = COALESCE(?, name), phone = COALESCE(?, phone),
         document_id = COALESCE(?, document_id), email = COALESCE(?, email) WHERE id = ?`,
    ).run(
      c.name?.trim() || null,
      c.phone?.trim() || null,
      c.documentId?.trim() || null,
      c.email?.trim() || null,
      row.customer_id,
    )
    db.prepare(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`).run(...params, row.id)
    if (nextStatus) {
      db.prepare('INSERT INTO status_events (order_id, status, at, note) VALUES (?,?,?,?)').run(
        row.id,
        nextStatus,
        now,
        'Datos editados',
      )
    }
    // Los importes pueden haber cambiado: regenera los comprobantes de la orden.
    db.prepare('DELETE FROM invoices WHERE order_id = ?').run(row.id)
    addInvoice(row.id, 'recepcion', orderNumber)
    if ((patch.status ?? row.status) === 'completada') addInvoice(row.id, 'entrega', orderNumber)
  })
  tx()
  return getOrder(orderNumber)
}

export function addOrderComment(orderNumber, text, author = null) {
  const row = findRow(orderNumber)
  if (!row) return undefined
  db.prepare('INSERT INTO order_comments (order_id, author, text, at) VALUES (?,?,?,?)').run(
    row.id,
    author,
    String(text).trim(),
    new Date().toISOString(),
  )
  return getOrder(orderNumber)
}

/** Archiva o restaura una orden (reversible). Devuelve la orden, o undefined si no existe. */
export function setOrderArchived(orderNumber, archived) {
  const row = findRow(orderNumber)
  if (!row) return undefined
  db.prepare('UPDATE orders SET archived_at = ? WHERE id = ?').run(archived ? new Date().toISOString() : null, row.id)
  return getOrder(orderNumber)
}

/* -------------------------- pagos y entrega -------------------------- */

/** Recalcula `orders.deposit` (lo pagado) y los comprobantes tras un cambio en los pagos. */
function syncPaid(row) {
  const paid = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM order_payments WHERE order_id = ?').get(row.id).s
  db.prepare('UPDATE orders SET deposit = ?, updated_at = ? WHERE id = ?').run(paid, new Date().toISOString(), row.id)
  db.prepare('DELETE FROM invoices WHERE order_id = ?').run(row.id)
  addInvoice(row.id, 'recepcion', row.order_number)
  const status = db.prepare('SELECT status FROM orders WHERE id = ?').get(row.id).status
  if (status === 'completada') addInvoice(row.id, 'entrega', row.order_number)
}

function insertPayment(orderId, { amount, method, note, paidAt }) {
  db.prepare('INSERT INTO order_payments (order_id, amount, method, paid_at, note) VALUES (?,?,?,?,?)').run(
    orderId,
    amount,
    method,
    paidAt ?? new Date().toISOString(),
    note?.trim() ? note.trim().slice(0, 200) : null,
  )
}

/** Registra un pago (valor > 0, método válido: lo comprueba quien llama). */
export function addOrderPayment(orderNumber, payment) {
  const row = findRow(orderNumber)
  if (!row) return undefined
  db.transaction(() => {
    insertPayment(row.id, payment)
    syncPaid(row)
  })()
  return getOrder(orderNumber)
}

/** Borra un pago mal registrado. Devuelve null si el pago no es de esa orden. */
export function deleteOrderPayment(orderNumber, paymentId) {
  const row = findRow(orderNumber)
  if (!row) return undefined
  const id = intId(paymentId)
  const found = db.prepare('SELECT id FROM order_payments WHERE id = ? AND order_id = ?').get(id, row.id)
  if (!found) return null
  db.transaction(() => {
    db.prepare('DELETE FROM order_payments WHERE id = ?').run(found.id)
    syncPaid(row)
  })()
  return getOrder(orderNumber)
}

/**
 * Entrega el equipo al cliente: marca la fecha de entrega (desde ahí cuenta la garantía)
 * y, si se cobra algo, lo registra como pago. Solo para órdenes cerradas
 * (lista, rechazada o fallida). Devuelve { error } si no se puede.
 */
export function deliverOrder(orderNumber, payment) {
  const row = findRow(orderNumber)
  if (!row) return { error: 'not_found' }
  if (!CLOSED_STATUSES.includes(row.status)) return { error: 'not_ready' }
  if (row.delivered_at) return { error: 'already' }
  const now = new Date().toISOString()
  db.transaction(() => {
    if (payment) insertPayment(row.id, { ...payment, paidAt: now, note: payment.note || 'Saldo al entregar' })
    db.prepare('UPDATE orders SET delivered_at = ?, updated_at = ? WHERE id = ?').run(now, now, row.id)
    db.prepare('INSERT INTO status_events (order_id, status, at, note) VALUES (?,?,?,?)').run(
      row.id,
      row.status,
      now,
      'Entregada al cliente',
    )
    syncPaid(row)
  })()
  return { order: getOrder(orderNumber) }
}

/** Corrige una entrega marcada por error (no toca los pagos). */
export function undeliverOrder(orderNumber) {
  const row = findRow(orderNumber)
  if (!row) return undefined
  if (row.delivered_at) {
    const now = new Date().toISOString()
    db.transaction(() => {
      db.prepare('UPDATE orders SET delivered_at = NULL, updated_at = ? WHERE id = ?').run(now, row.id)
      db.prepare('INSERT INTO status_events (order_id, status, at, note) VALUES (?,?,?,?)').run(
        row.id,
        row.status,
        now,
        'Entrega deshecha (corrección)',
      )
    })()
  }
  return getOrder(orderNumber)
}

/**
 * Caja: lo que entró entre `from` y `to` (ISO), sumando ventas y pagos de reparaciones,
 * por método de pago, con la lista de movimientos.
 */
export function cashSummary({ from, to }) {
  const pagos = rows(
    `SELECT p.id, p.amount, p.method, p.paid_at, p.note, o.order_number, c.name AS customer_name,
            o.device_brand, o.device_model
       FROM order_payments p
       JOIN orders o ON o.id = p.order_id
       JOIN customers c ON c.id = o.customer_id
      WHERE p.paid_at >= ? AND p.paid_at <= ?
      ORDER BY p.paid_at DESC, p.id DESC`,
    [from, to],
  )
  const ventas = rows(
    `SELECT id, sale_number, created_at, customer_name, payment_method, total
       FROM ventas WHERE created_at >= ? AND created_at <= ? ORDER BY created_at DESC, id DESC`,
    [from, to],
  )
  const empty = () => Object.fromEntries(PAYMENT_METHODS.map((m) => [m, 0]))
  const block = () => ({ count: 0, total: 0, byMethod: empty() })
  const reparaciones = block()
  const ventasBlock = block()
  const byMethod = empty()
  for (const p of pagos) {
    reparaciones.count += 1
    reparaciones.total += p.amount
    reparaciones.byMethod[p.method] = (reparaciones.byMethod[p.method] ?? 0) + p.amount
    byMethod[p.method] = (byMethod[p.method] ?? 0) + p.amount
  }
  for (const v of ventas) {
    ventasBlock.count += 1
    ventasBlock.total += v.total
    ventasBlock.byMethod[v.payment_method] = (ventasBlock.byMethod[v.payment_method] ?? 0) + v.total
    byMethod[v.payment_method] = (byMethod[v.payment_method] ?? 0) + v.total
  }
  const movimientos = [
    ...pagos.map((p) => ({
      kind: 'pago',
      id: `p${p.id}`,
      ref: p.order_number,
      label: [p.customer_name, [p.device_brand, p.device_model].filter(Boolean).join(' ')].filter(Boolean).join(' · '),
      note: p.note || undefined,
      method: p.method,
      amount: p.amount,
      at: p.paid_at,
    })),
    ...ventas.map((v) => ({
      kind: 'venta',
      id: `v${v.id}`,
      ref: v.sale_number,
      label: v.customer_name || 'Venta de mostrador',
      method: v.payment_method,
      amount: v.total,
      at: v.created_at,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at))
  return {
    from,
    to,
    total: reparaciones.total + ventasBlock.total,
    byMethod,
    reparaciones,
    ventas: ventasBlock,
    movimientos,
  }
}

/**
 * Borrado definitivo, solo de una orden ya archivada.
 * Devuelve { ok: false, reason: 'not_found' | 'not_archived' } o { ok: true, photos }:
 * `photos` son las rutas /uploads/... que ya no usa ninguna otra orden (las borra quien llama).
 */
export function deleteOrder(orderNumber) {
  const row = findRow(orderNumber)
  if (!row) return { ok: false, reason: 'not_found' }
  if (!row.archived_at) return { ok: false, reason: 'not_archived' }
  let photos = []
  const tx = db.transaction(() => {
    const urls = rows('SELECT url FROM order_photos WHERE order_id = ?', [row.id]).map((p) => p.url)
    db.prepare('DELETE FROM order_items WHERE order_id = ?').run(row.id)
    db.prepare('DELETE FROM order_photos WHERE order_id = ?').run(row.id)
    db.prepare('DELETE FROM status_events WHERE order_id = ?').run(row.id)
    db.prepare('DELETE FROM order_comments WHERE order_id = ?').run(row.id)
    db.prepare('DELETE FROM order_payments WHERE order_id = ?').run(row.id)
    db.prepare('DELETE FROM invoices WHERE order_id = ?').run(row.id)
    db.prepare('DELETE FROM orders WHERE id = ?').run(row.id)
    // Si el cliente no tiene más órdenes, se elimina también para no dejar registros huérfanos.
    const left = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE customer_id = ?').get(row.customer_id).c
    if (left === 0) db.prepare('DELETE FROM customers WHERE id = ?').run(row.customer_id)
    // Solo se devuelven las fotos que ninguna otra orden comparte.
    const shared = db.prepare('SELECT COUNT(*) AS c FROM order_photos WHERE url = ?')
    photos = [...new Set(urls)].filter((u) => shared.get(u).c === 0)
  })
  tx()
  return { ok: true, photos }
}

export function listInvoices(orderNumber) {
  return rows(
    'SELECT i.* FROM invoices i JOIN orders o ON o.id = i.order_id WHERE o.order_number = ? ORDER BY i.id',
    [orderNumber],
  )
}

/* --------------------------------- ventas -------------------------------- */

export const PAYMENT_METHODS = ['efectivo', 'nequi', 'daviplata', 'llave', 'tarjeta']

/** Tipos de venta válidos; la garantía impresa sale de aquí (lib/ventas.ts). */
export const SALE_KINDS = ['consola-nueva', 'consola-usada', 'producto']

function groupByVenta(ventaIds) {
  const map = new Map()
  if (ventaIds.length === 0) return map
  const list = rows(
    `SELECT * FROM venta_items WHERE venta_id IN (${ventaIds.map(() => '?').join(',')}) ORDER BY id`,
    ventaIds,
  )
  for (const row of list) {
    if (!map.has(row.venta_id)) map.set(row.venta_id, [])
    map.get(row.venta_id).push(row)
  }
  return map
}

function rowToVenta(row, items) {
  return {
    id: row.sale_number,
    dbId: row.id,
    createdAt: row.created_at,
    customerName: row.customer_name || undefined,
    customerPhone: row.customer_phone || undefined,
    paymentMethod: row.payment_method,
    kind: row.kind || 'producto',
    total: row.total,
    totalCost: row.total_cost,
    profit: row.profit,
    notes: row.notes || undefined,
    items: items.map((i) => ({
      id: String(i.id),
      name: i.name,
      price: i.price,
      cost: i.cost,
      quantity: i.quantity,
      subtotal: i.subtotal,
      productId: i.product_id ?? undefined,
    })),
  }
}

function nextSaleNumber() {
  const used = new Set(db.prepare('SELECT sale_number FROM ventas').all().map((r) => r.sale_number))
  const max = [...used].reduce((m, value) => {
    const digits = Number(String(value).replace(/\D/g, ''))
    return Number.isFinite(digits) ? Math.max(m, digits) : m
  }, 0)
  let candidate = Math.max(max + 1, 1001)
  while (used.has(`VTA-${candidate}`)) candidate += 1
  return `VTA-${candidate}`
}

export function listVentas(filters = {}) {
  const where = []
  const params = []
  if (filters.from) {
    where.push('v.created_at >= ?')
    params.push(filters.from)
  }
  if (filters.to) {
    where.push('v.created_at <= ?')
    params.push(filters.to)
  }
  if (filters.method && PAYMENT_METHODS.includes(filters.method)) {
    where.push('v.payment_method = ?')
    params.push(filters.method)
  }
  const q = (filters.q ?? '').trim()
  if (q) {
    const like = `%${q}%`
    where.push(`(
      COALESCE(v.customer_name, '') LIKE ? OR
      COALESCE(v.customer_phone, '') LIKE ? OR
      v.sale_number LIKE ? OR
      EXISTS (SELECT 1 FROM venta_items vi WHERE vi.venta_id = v.id AND vi.name LIKE ?)
    )`)
    params.push(like, like, like, like)
  }
  const sql = `SELECT v.* FROM ventas v ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY v.created_at DESC, v.id DESC`
  const list = rows(sql, params)
  const items = groupByVenta(list.map((v) => v.id))
  return list.map((v) => rowToVenta(v, items.get(v.id) ?? []))
}

/** Acepta el id interno (9) o el número visible de la venta («VTA-1006»). */
/** Id entero estricto: «5» → 5; «5.00», «5e0», « 5 » o «0x5» → NaN (no coincide con ninguna fila). */
function intId(id) {
  const raw = String(id ?? '')
  return /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : NaN
}

function ventaRowId(id) {
  const raw = String(id ?? '').trim()
  const numeric = intId(raw)
  if (Number.isFinite(numeric)) return numeric
  const match = raw.toUpperCase().match(/^VTA-?(\d+)$/)
  if (!match) return NaN
  const row = db.prepare('SELECT id FROM ventas WHERE sale_number = ?').get(`VTA-${match[1]}`)
  return row ? row.id : NaN
}

export function getVenta(id) {
  const row = db.prepare('SELECT * FROM ventas WHERE id = ?').get(ventaRowId(id))
  if (!row) return undefined
  const items = groupByVenta([row.id]).get(row.id) ?? []
  return rowToVenta(row, items)
}

/* Existencias del catálogo: se descuentan al vender y se devuelven al editar o borrar la venta. */
function stockError(message) {
  return Object.assign(new Error(message), { status: 409 })
}

/** Id de producto válido y existente, o null (la línea queda como artículo libre). */
function productRef(value) {
  const id = intId(value)
  if (!Number.isFinite(id)) return null
  return db.prepare('SELECT id FROM productos WHERE id = ?').get(id) ? id : null
}

/** Descuenta las existencias de las líneas del catálogo. Lanza 409 si no alcanzan. */
function takeStock(items) {
  const need = new Map()
  for (const item of items) {
    if (item.productId) need.set(item.productId, (need.get(item.productId) ?? 0) + item.quantity)
  }
  for (const [productId, quantity] of need) {
    const product = db.prepare('SELECT name, stock FROM productos WHERE id = ?').get(productId)
    if (!product || product.stock === null || product.stock === undefined) continue
    if (product.stock < quantity) {
      throw stockError(
        product.stock > 0
          ? `Solo ${product.stock === 1 ? 'queda 1' : `quedan ${product.stock}`} de «${product.name}». Ajusta la cantidad o las existencias en el catálogo.`
          : `«${product.name}» está agotado en el catálogo. Ajusta las existencias si sí lo tienes.`,
      )
    }
    db.prepare('UPDATE productos SET stock = stock - ?, updated_at = ? WHERE id = ?').run(quantity, new Date().toISOString(), productId)
  }
}

/** Devuelve al catálogo las existencias de las líneas ya guardadas de una venta. */
function returnStock(ventaId) {
  const lines = rows('SELECT product_id, quantity FROM venta_items WHERE venta_id = ? AND product_id IS NOT NULL', [ventaId])
  const now = new Date().toISOString()
  for (const line of lines) {
    db.prepare('UPDATE productos SET stock = stock + ?, updated_at = ? WHERE id = ? AND stock IS NOT NULL').run(
      line.quantity,
      now,
      line.product_id,
    )
  }
}

export function createVenta(input = {}) {
  const now = new Date().toISOString()
  const items = (Array.isArray(input.items) ? input.items : []).map((i) => ({
    name: String(i?.name ?? '').trim(),
    price: Math.max(0, Number(i?.price) || 0),
    cost: Math.max(0, Number(i?.cost) || 0),
    quantity: Math.max(1, Math.trunc(Number(i?.quantity) || 1)),
    productId: productRef(i?.productId),
  }))
  const total = items.reduce((s, i) => s + i.price * i.quantity, 0)
  const totalCost = items.reduce((s, i) => s + i.cost * i.quantity, 0)

  const tx = db.transaction(() => {
    const info = db
      .prepare(`INSERT INTO ventas (sale_number, created_at, customer_name, customer_phone,
        payment_method, kind, total, total_cost, profit, notes) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(
        nextSaleNumber(),
        input.createdAt || now,
        input.customerName?.trim() || null,
        input.customerPhone?.trim() || null,
        input.paymentMethod,
        SALE_KINDS.includes(input.kind) ? input.kind : 'producto',
        total,
        totalCost,
        total - totalCost,
        input.notes?.trim() || null,
      )
    const ventaId = Number(info.lastInsertRowid)
    const insertItem = db.prepare(
      'INSERT INTO venta_items (venta_id, name, price, cost, quantity, subtotal, product_id) VALUES (?,?,?,?,?,?,?)',
    )
    for (const item of items) {
      insertItem.run(ventaId, item.name, item.price, item.cost, item.quantity, item.price * item.quantity, item.productId)
    }
    takeStock(items)
    return ventaId
  })
  return getVenta(tx())
}

export function deleteVenta(id) {
  const row = db.prepare('SELECT id FROM ventas WHERE id = ?').get(ventaRowId(id))
  if (!row) return false
  const tx = db.transaction(() => {
    returnStock(row.id)
    db.prepare('DELETE FROM venta_items WHERE venta_id = ?').run(row.id)
    db.prepare('DELETE FROM ventas WHERE id = ?').run(row.id)
  })
  tx()
  return true
}

/**
 * Edita una venta ya registrada. Los totales siempre se recalculan desde los
 * ítems (nunca se aceptan del cliente).
 */
export function updateVenta(id, patch = {}) {
  const row = db.prepare('SELECT id FROM ventas WHERE id = ?').get(ventaRowId(id))
  if (!row) return undefined

  const tx = db.transaction(() => {
    if (Array.isArray(patch.items)) {
      // Primero vuelven las existencias de las líneas viejas; luego se descuentan las nuevas.
      returnStock(row.id)
      db.prepare('DELETE FROM venta_items WHERE venta_id = ?').run(row.id)
      const insert = db.prepare(
        'INSERT INTO venta_items (venta_id, name, price, cost, quantity, subtotal, product_id) VALUES (?,?,?,?,?,?,?)',
      )
      const items = patch.items.map((item) => ({ ...item, productId: productRef(item.productId) }))
      for (const item of items) {
        insert.run(row.id, item.name, item.price, item.cost, item.quantity, item.price * item.quantity, item.productId)
      }
      takeStock(items)
    }

    const items = rows('SELECT * FROM venta_items WHERE venta_id = ? ORDER BY id', [row.id])
    const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    const totalCost = items.reduce((sum, item) => sum + item.cost * item.quantity, 0)

    const sets = []
    const params = []
    if (patch.customerName !== undefined) {
      sets.push('customer_name = ?')
      params.push(patch.customerName?.trim() || null)
    }
    if (patch.customerPhone !== undefined) {
      sets.push('customer_phone = ?')
      params.push(patch.customerPhone?.trim() || null)
    }
    if (patch.paymentMethod !== undefined) {
      sets.push('payment_method = ?')
      params.push(patch.paymentMethod)
    }
    if (patch.kind !== undefined && SALE_KINDS.includes(patch.kind)) {
      sets.push('kind = ?')
      params.push(patch.kind)
    }
    if (patch.notes !== undefined) {
      sets.push('notes = ?')
      params.push(patch.notes?.trim() || null)
    }
    sets.push('total = ?', 'total_cost = ?', 'profit = ?')
    params.push(total, totalCost, total - totalCost)

    db.prepare(`UPDATE ventas SET ${sets.join(', ')} WHERE id = ?`).run(...params, row.id)
  })
  tx()
  return getVenta(row.id)
}

/**
 * Migra la vieja tabla `sales` (ítems en JSON) a `ventas`/`venta_items` la
 * primera vez, para que el historial no arranque vacío. No borra `sales`.
 */
function migrateLegacySales() {
  const already = db.prepare('SELECT COUNT(*) AS c FROM ventas').get().c
  if (already > 0) return
  const legacy = rows('SELECT * FROM sales ORDER BY id')
  if (legacy.length === 0) return
  const tx = db.transaction(() => {
    const insertVenta = db.prepare(`INSERT INTO ventas (sale_number, created_at, customer_name,
      customer_phone, payment_method, total, total_cost, profit, notes) VALUES (?,?,?,?,?,?,?,?,?)`)
    const insertItem = db.prepare(
      'INSERT INTO venta_items (venta_id, name, price, cost, quantity, subtotal) VALUES (?,?,?,?,?,?)',
    )
    for (const sale of legacy) {
      let items = []
      try {
        items = JSON.parse(sale.items || '[]')
      } catch {
        items = []
      }
      if (!Array.isArray(items) || items.length === 0) continue
      const parsed = items.map((i) => ({
        name: String(i?.name ?? 'Artículo').trim() || 'Artículo',
        price: Math.max(0, Number(i?.price) || 0),
        cost: Math.max(0, Number(i?.costPrice ?? i?.cost) || 0),
        quantity: Math.max(1, Math.trunc(Number(i?.quantity) || 1)),
      }))
      const total = parsed.reduce((s, i) => s + i.price * i.quantity, 0)
      const totalCost = parsed.reduce((s, i) => s + i.cost * i.quantity, 0)
      const info = insertVenta.run(
        `VTA-L${String(sale.id).padStart(4, '0')}`,
        sale.sale_date || new Date().toISOString(),
        null,
        null,
        'efectivo',
        total,
        totalCost,
        total - totalCost,
        'Venta histórica migrada',
      )
      const ventaId = Number(info.lastInsertRowid)
      for (const item of parsed) {
        insertItem.run(ventaId, item.name, item.price, item.cost, item.quantity, item.price * item.quantity)
      }
    }
  })
  tx()
}

migrateLegacySales()

/* ------------------------------- whatsapp -------------------------------- */

export function upsertWhatsappContact({ phone, name, source = 'chat' }) {
  const normalized = normalizePhone(phone)
  if (!normalized) return null
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO whatsapp_contacts (phone, name, source, created_at, last_seen)
     VALUES (?,?,?,?,?)
     ON CONFLICT(phone) DO UPDATE SET
       name = COALESCE(NULLIF(TRIM(excluded.name), ''), whatsapp_contacts.name),
       source = CASE
         WHEN whatsapp_contacts.source = 'chat' OR excluded.source = 'chat' THEN 'chat'
         WHEN whatsapp_contacts.source IN ('orden', 'venta') THEN whatsapp_contacts.source
         WHEN excluded.source IN ('orden', 'venta') THEN excluded.source
         ELSE COALESCE(whatsapp_contacts.source, excluded.source)
       END,
       last_seen = excluded.last_seen`,
  ).run(normalized, (name ?? '').trim() || null, source, now, now)
  return normalized
}

export function listWhatsappContacts(limit = 500) {
  return rows('SELECT * FROM whatsapp_contacts ORDER BY last_seen DESC LIMIT ?', [limit]).map((r) => ({
    phone: r.phone,
    name: r.name || undefined,
    source: r.source,
    lastSeen: r.last_seen,
  }))
}

export function countWhatsappContacts() {
  return db.prepare('SELECT COUNT(*) c FROM whatsapp_contacts').get().c
}

/** Sincroniza los teléfonos de órdenes, ventas y clientes hacia los contactos de WhatsApp. */
export function syncWhatsappContacts() {
  const sources = [
    {
      source: 'orden',
      list: rows(
        `SELECT c.phone AS phone, c.name AS name FROM orders o
           JOIN customers c ON c.id = o.customer_id
          WHERE TRIM(COALESCE(c.phone, '')) <> ''`,
      ),
    },
    {
      source: 'venta',
      list: rows(
        `SELECT customer_phone AS phone, customer_name AS name FROM ventas
          WHERE TRIM(COALESCE(customer_phone, '')) <> ''`,
      ),
    },
  ]
  let count = 0
  const tx = db.transaction(() => {
    for (const { source, list } of sources) {
      for (const person of list) {
        if (upsertWhatsappContact({ phone: person.phone, name: person.name, source })) count += 1
      }
    }
  })
  tx()
  return count
}

/** Números sincronizados (sin sufijo) para armar el `statusJidList`. */
export function statusJidPhones(limit = 2000) {
  return rows('SELECT phone FROM whatsapp_contacts ORDER BY last_seen DESC LIMIT ?', [limit]).map((r) => r.phone)
}

/* --------------------- bitácora y estado del servicio WA ------------------ */

export function getMeta(key) {
  const row = db.prepare('SELECT value FROM whatsapp_meta WHERE key = ?').get(String(key))
  return row?.value ?? null
}

export function setMeta(key, value) {
  db.prepare(
    `INSERT INTO whatsapp_meta (key, value) VALUES (?,?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(String(key), String(value))
  return String(value)
}

/** Registra cada envío (o intento) para auditar los límites anti-bloqueo. */
export function logAudit({ phone = null, kind, ok = true, detail = null } = {}) {
  db.prepare('INSERT INTO whatsapp_audit (at, phone, kind, ok, detail) VALUES (?,?,?,?,?)').run(
    new Date().toISOString(),
    phone ? String(phone).slice(0, 20) : null,
    String(kind ?? 'texto').slice(0, 20),
    ok ? 1 : 0,
    detail ? String(detail).slice(0, 200) : null,
  )
}

export function countAudit({ since, kind, onlyOk = false } = {}) {
  const where = ['at >= ?']
  const params = [since]
  if (kind) {
    where.push('kind = ?')
    params.push(kind)
  }
  if (onlyOk) where.push('ok = 1')
  return db.prepare(`SELECT COUNT(*) c FROM whatsapp_audit WHERE ${where.join(' AND ')}`).get(...params).c
}

export function lastAudit({ kind, onlyOk = true } = {}) {
  const where = []
  const params = []
  if (kind) {
    where.push('kind = ?')
    params.push(kind)
  }
  if (onlyOk) where.push('ok = 1')
  const row = db
    .prepare(`SELECT at FROM whatsapp_audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC LIMIT 1`)
    .get(...params)
  return row?.at ?? null
}

export function pruneAudit(days = 30) {
  const limit = new Date(Date.now() - days * 86_400_000).toISOString()
  return db.prepare('DELETE FROM whatsapp_audit WHERE at < ?').run(limit).changes
}

function rowToEstado(row) {
  return {
    id: row.id,
    text: row.text || undefined,
    caption: row.caption || undefined,
    mediaUrl: row.media_url || undefined,
    mediaType: row.media_type || undefined,
    backgroundColor: row.background_color || undefined,
    scheduledAt: row.scheduled_at || undefined,
    status: row.status,
    error: row.error || undefined,
    createdAt: row.created_at,
    sentAt: row.sent_at || undefined,
  }
}

export function createEstado(input = {}) {
  const info = db
    .prepare(
      `INSERT INTO estados_programados (text, caption, media_url, media_type, background_color,
        scheduled_at, status, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(
      input.text?.trim() || null,
      input.caption?.trim() || null,
      input.mediaUrl || null,
      input.mediaType || null,
      input.backgroundColor || null,
      input.scheduledAt || null,
      input.status || 'pendiente',
      new Date().toISOString(),
    )
  return getEstado(Number(info.lastInsertRowid))
}

export function getEstado(id) {
  const row = db.prepare('SELECT * FROM estados_programados WHERE id = ?').get(intId(id))
  return row ? rowToEstado(row) : undefined
}

export function listEstados(limit = 60) {
  return rows(
    `SELECT * FROM estados_programados ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT ?`,
    [limit],
  ).map(rowToEstado)
}

export function deleteEstado(id) {
  return db.prepare('DELETE FROM estados_programados WHERE id = ?').run(intId(id)).changes > 0
}

export function pendingEstados(nowIso = new Date().toISOString(), limit = 3) {
  return rows(
    `SELECT * FROM estados_programados
      WHERE status = 'pendiente' AND (scheduled_at IS NULL OR scheduled_at <= ?)
      ORDER BY COALESCE(scheduled_at, created_at) LIMIT ?`,
    [nowIso, limit],
  ).map(rowToEstado)
}

/* ------------------- estados automáticos (recurrentes semanales) ------------------- */

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/** Día de la semana (0=domingo) y hora «HH:MM» en la zona del taller. */
export function localClock(date = new Date(), timeZone = 'America/Bogota') {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  )
  const hour = parts.hour === '24' ? '00' : parts.hour
  return {
    weekday: WEEKDAYS[parts.weekday] ?? new Date(date).getUTCDay(),
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${hour}:${parts.minute}`,
  }
}

/** Días completos entre dos fechas locales YYYY-MM-DD (`b - a`); null si no se pueden leer. */
function daysBetween(a, b) {
  const parse = (value) => {
    const [y, m, d] = String(value ?? '').split('-').map(Number)
    if (!y || !m || !d) return null
    return Date.UTC(y, m - 1, d)
  }
  const from = parse(a)
  const to = parse(b)
  if (from === null || to === null) return null
  return Math.round((to - from) / 86400000)
}

function rowToPlan(row) {
  return {
    id: row.id,
    text: row.text || undefined,
    caption: row.caption || undefined,
    mediaUrl: row.media_url || undefined,
    mediaType: row.media_type || undefined,
    backgroundColor: row.background_color || undefined,
    days: String(row.days || '')
      .split(',')
      .filter((d) => String(d).trim() !== '')
      .map((d) => Number(d))
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
    everyDays: Number(row.every_days) > 1 ? Number(row.every_days) : 1,
    anchorDate: row.anchor_date || undefined,
    time: row.hora,
    timezone: row.timezone,
    active: Boolean(row.active),
    createdAt: row.created_at,
    lastFiredAt: row.last_fired_at || undefined,
    lastFiredDate: row.last_fired_date || undefined,
  }
}

export function listPlanes() {
  return rows('SELECT * FROM estados_planes ORDER BY hora, id').map(rowToPlan)
}

export function getPlan(id) {
  const row = db.prepare('SELECT * FROM estados_planes WHERE id = ?').get(intId(id))
  return row ? rowToPlan(row) : undefined
}

export function createPlan(input = {}) {
  const days = [...new Set((input.days ?? []).map(Number))]
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    .sort()
    .join(',')
  const everyDays = Number(input.everyDays) > 1 ? Math.min(Math.trunc(Number(input.everyDays)), 30) : 1
  const anchorDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.anchorDate ?? ''))
    ? String(input.anchorDate)
    : everyDays > 1
      ? localClock(new Date(), input.timezone || 'America/Bogota').date
      : null
  const info = db
    .prepare(
      `INSERT INTO estados_planes (text, caption, media_url, media_type, background_color,
        days, hora, timezone, active, created_at, every_days, anchor_date) VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`,
    )
    .run(
      input.text?.trim() || null,
      input.caption?.trim() || null,
      input.mediaUrl || null,
      input.mediaType || null,
      input.backgroundColor || null,
      days,
      input.time,
      input.timezone || 'America/Bogota',
      new Date().toISOString(),
      everyDays,
      anchorDate,
    )
  return getPlan(Number(info.lastInsertRowid))
}

export function setPlanActive(id, active) {
  return (
    db
      .prepare('UPDATE estados_planes SET active = ? WHERE id = ?')
      .run(active ? 1 : 0, intId(id)).changes > 0
  )
}

/** Edita día/hora de un plan (lo que usa el «aplicar a todos» de la UI). */
export function updatePlan(id, { days, time, everyDays, anchorDate } = {}) {
  const plan = getPlan(id)
  if (!plan) return false
  let nextDays = plan.days
  if (Array.isArray(days)) {
    nextDays = [...new Set(days.map(Number))]
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort()
    if (!nextDays.length) return false
  }
  if (everyDays !== undefined) {
    const n = Number(everyDays)
    if (!Number.isInteger(n) || n < 1 || n > 30) return false
    db.prepare('UPDATE estados_planes SET every_days = ? WHERE id = ?').run(n, intId(id))
  }
  if (anchorDate !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(anchorDate))) return false
    db.prepare('UPDATE estados_planes SET anchor_date = ? WHERE id = ?').run(String(anchorDate), intId(id))
  }
  const nextTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(time ?? '')) ? String(time) : plan.time
  db.prepare('UPDATE estados_planes SET days = ?, hora = ? WHERE id = ?').run(
    nextDays.join(','),
    nextTime,
    intId(id),
  )
  return true
}

export function deletePlan(id) {
  return db.prepare('DELETE FROM estados_planes WHERE id = ?').run(intId(id)).changes > 0
}

export function markPlanFired(id, now = new Date(), localDate) {
  const clock = localClock(now, getPlan(id)?.timezone)
  db.prepare('UPDATE estados_planes SET last_fired_at = ?, last_fired_date = ? WHERE id = ?').run(
    now.toISOString(),
    localDate ?? clock.date,
    intId(id),
  )
}

/**
 * Planes activos cuya hora ya llegó hoy y que aún no se dispararon hoy.
 * Con `everyDays > 1` (día sí y día no) se cuenta desde `anchorDate` en vez de
 * mirar el día de la semana; la primera publicación es la fecha ancla.
 */
export function planesDue(now = new Date()) {
  const due = []
  for (const plan of listPlanes()) {
    if (!plan.active) continue
    const clock = localClock(now, plan.timezone)
    if (clock.time < plan.time) continue
    if (plan.lastFiredDate === clock.date) continue
    if (plan.everyDays > 1) {
      const diff = daysBetween(plan.anchorDate, clock.date)
      if (diff === null || diff < 0 || diff % plan.everyDays !== 0) continue
    } else if (plan.days.length === 0 || !plan.days.includes(clock.weekday)) {
      continue
    }
    due.push({ ...plan, _localDate: clock.date })
  }
  return due
}

export function markEstado(id, status, error = null) {
  db.prepare('UPDATE estados_programados SET status = ?, error = ?, sent_at = ? WHERE id = ?').run(
    status,
    error,
    status === 'publicado' ? new Date().toISOString() : null,
    intId(id),
  )
}

/* -------------------------------- catálogo ------------------------------- */

export const PRODUCT_CATEGORIES = ['nuevas', 'usadas', 'controles', 'accesorios']

function rowToProducto(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    description: row.description || undefined,
    price: row.price,
    cost: row.cost,
    photoUrl: row.photo_url || undefined,
    available: Boolean(row.available),
    stock: row.stock ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function listProductos() {
  return rows('SELECT * FROM productos ORDER BY available DESC, category, name COLLATE NOCASE').map(rowToProducto)
}

export function getProducto(id) {
  const row = db.prepare('SELECT * FROM productos WHERE id = ?').get(intId(id))
  return row ? rowToProducto(row) : undefined
}

/** Lo que ve la web: disponibles y con existencias (o sin control de existencias). */
export function listProductosPublicos() {
  return rows(
    `SELECT * FROM productos WHERE available = 1 AND (stock IS NULL OR stock > 0)
      ORDER BY category, price, name COLLATE NOCASE`,
  ).map(rowToProducto)
}

/** `input` ya viene validado desde la API. */
export function createProducto(input) {
  const now = new Date().toISOString()
  const info = db
    .prepare(`INSERT INTO productos (name, category, description, price, cost, photo_url, available, stock, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(
      input.name,
      input.category,
      input.description || null,
      input.price,
      input.cost ?? 0,
      input.photoUrl || null,
      input.available === false ? 0 : 1,
      input.stock ?? null,
      now,
      now,
    )
  return getProducto(Number(info.lastInsertRowid))
}

const PRODUCT_COLUMNS = {
  name: 'name',
  category: 'category',
  description: 'description',
  price: 'price',
  cost: 'cost',
  photoUrl: 'photo_url',
  available: 'available',
  stock: 'stock',
}

export function updateProducto(id, patch = {}) {
  const current = getProducto(id)
  if (!current) return undefined
  const sets = []
  const params = []
  for (const [key, column] of Object.entries(PRODUCT_COLUMNS)) {
    if (patch[key] === undefined) continue
    let value = patch[key]
    if (key === 'available') value = value ? 1 : 0
    else if (key === 'description' || key === 'photoUrl') value = value || null
    sets.push(`${column} = ?`)
    params.push(value)
  }
  if (sets.length === 0) return current
  sets.push('updated_at = ?')
  params.push(new Date().toISOString())
  db.prepare(`UPDATE productos SET ${sets.join(', ')} WHERE id = ?`).run(...params, current.id)
  return getProducto(current.id)
}

/** Borra el producto; las ventas ya hechas conservan su nombre y precio. Devuelve el producto borrado. */
export function deleteProducto(id) {
  const current = getProducto(id)
  if (!current) return undefined
  db.transaction(() => {
    db.prepare('UPDATE venta_items SET product_id = NULL WHERE product_id = ?').run(current.id)
    db.prepare('DELETE FROM productos WHERE id = ?').run(current.id)
  })()
  return current
}

/** ¿Otro producto usa esta foto? (para no borrar del disco una foto compartida). */
export function productPhotoInUse(url) {
  return Boolean(db.prepare('SELECT 1 FROM productos WHERE photo_url = ?').get(url))
}

/* ------------------------- clientes recurrentes ------------------------- */

/**
 * Cliente y órdenes anteriores por teléfono. Los teléfonos se guardaron como se escribieron
 * («300 123 4567», «573001234567»…), así que se comparan normalizados.
 */
export function findCustomerHistory(phone, limit = 10) {
  const target = normalizePhone(phone)
  if (!target) return { customer: null, orders: [], total: 0 }
  const ids = rows("SELECT id, phone FROM customers WHERE phone IS NOT NULL AND phone <> ''")
    .filter((c) => normalizePhone(c.phone) === target)
    .map((c) => c.id)
  if (ids.length === 0) return { customer: null, orders: [], total: 0 }
  const marks = ids.map(() => '?').join(',')
  const list = rows(`${SELECT_ORDERS} WHERE o.customer_id IN (${marks}) ORDER BY o.created_at DESC, o.id DESC`, ids)
  const first = list[0] ?? db.prepare(`SELECT name AS customer_name, phone AS customer_phone, document_id AS customer_document FROM customers WHERE id = ?`).get(ids[0])
  return {
    customer: {
      name: first.customer_name ?? '',
      phone: first.customer_phone ?? '',
      documentId: first.customer_document || undefined,
    },
    total: list.length,
    orders: list.slice(0, limit).map((o) => ({
      id: o.order_number,
      createdAt: o.created_at,
      status: o.status,
      device: { type: o.device_type, brand: o.device_brand || '', model: o.device_model || '' },
      reportedFault: o.reported_fault || '',
      deliveredAt: o.delivered_at || undefined,
      archivedAt: o.archived_at || undefined,
    })),
  }
}

/* ------------------------- solicitudes de la web ------------------------ */

export const SOLICITUD_STATUSES = ['nueva', 'convertida', 'descartada']

function rowToSolicitud(r) {
  return {
    id: r.id,
    ref: r.ref,
    receivedAt: r.received_at,
    name: r.name || '',
    device: r.device || '',
    model: r.model || '',
    fault: r.fault || '',
    since: r.since || undefined,
    phone: r.phone || undefined,
    status: r.status,
    orderId: r.order_number || undefined,
  }
}

/** Agrega las solicitudes que aún no estén (por `ref`). Devuelve cuántas entraron. */
export function importSolicitudes(list) {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO solicitudes (ref, received_at, name, device, model, fault, since, status, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  )
  let added = 0
  db.transaction(() => {
    for (const s of list) {
      const info = insert.run(s.ref, s.receivedAt, s.name, s.device, s.model, s.fault, s.since, s.status ?? 'nueva', s.receivedAt)
      added += Number(info.changes)
    }
  })()
  return added
}

export function listSolicitudes(limit = 300) {
  return rows('SELECT * FROM solicitudes ORDER BY received_at DESC, id DESC LIMIT ?', [limit]).map(rowToSolicitud)
}

export function getSolicitud(id) {
  const n = intId(id)
  const row = n ? db.prepare('SELECT * FROM solicitudes WHERE id = ?').get(n) : undefined
  return row ? rowToSolicitud(row) : undefined
}

export function countSolicitudesNuevas() {
  return db.prepare("SELECT COUNT(*) c FROM solicitudes WHERE status = 'nueva'").get().c
}

/** Descartar o volver a «nueva». Una convertida ya tiene su orden y no cambia. */
export function setSolicitudStatus(id, status) {
  const current = getSolicitud(id)
  if (!current) return { error: 'not_found' }
  if (current.status === 'convertida') return { error: 'converted' }
  db.prepare('UPDATE solicitudes SET status = ?, updated_at = ? WHERE id = ?').run(status, new Date().toISOString(), current.id)
  return { solicitud: getSolicitud(current.id) }
}

/** El cliente escribió por WhatsApp con su código W-XXXX: queda su número en la solicitud. */
export function linkSolicitudPhone(ref, phone) {
  if (!ref || !phone) return false
  const info = db
    .prepare("UPDATE solicitudes SET phone = ?, updated_at = ? WHERE ref = ? AND (phone IS NULL OR phone = '')")
    .run(String(phone), new Date().toISOString(), String(ref).toUpperCase())
  return Number(info.changes) > 0
}

export function markSolicitudConverted(id, orderNumber) {
  const current = getSolicitud(id)
  if (!current) return undefined
  db.prepare("UPDATE solicitudes SET status = 'convertida', order_number = ?, updated_at = ? WHERE id = ?").run(
    orderNumber,
    new Date().toISOString(),
    current.id,
  )
  return getSolicitud(current.id)
}

export function getSolicitudByRef(ref) {
  const row = ref ? db.prepare('SELECT * FROM solicitudes WHERE ref = ?').get(String(ref).toUpperCase()) : undefined
  return row ? rowToSolicitud(row) : undefined
}

/* ----------------------- recordatorios automáticos ---------------------- */

/**
 * Órdenes que podrían necesitar recordatorio: esperando confirmación del presupuesto, o
 * listas y sin entregar. `since` = cuándo entraron a ese estado (las notas de entrega no cuentan).
 */
export function reminderCandidates() {
  return rows(`
    SELECT o.id, o.order_number, o.status, o.device_brand, o.device_model, o.estimated_cost, o.deposit,
           c.name AS customer_name, c.phone AS customer_phone,
           (SELECT MAX(e.at) FROM status_events e
             WHERE e.order_id = o.id AND e.status = o.status AND (e.note IS NULL OR e.note NOT LIKE 'Entrega%')) AS since,
           (SELECT COALESCE(SUM(i.price), 0) FROM order_items i WHERE i.order_id = o.id) AS items_total
      FROM orders o JOIN customers c ON c.id = o.customer_id
     WHERE o.archived_at IS NULL
       AND (o.status = 'esperandoConfirmacion' OR (o.status = 'completada' AND o.delivered_at IS NULL))`)
}

export function reminderKeys() {
  return new Set(rows('SELECT order_id, kind, since FROM order_reminders').map((r) => `${r.order_id}|${r.kind}|${r.since}`))
}

export function recordReminder({ orderId, kind, since, ok = true, detail = null }) {
  db.prepare(
    'INSERT OR IGNORE INTO order_reminders (order_id, kind, since, sent_at, ok, detail) VALUES (?,?,?,?,?,?)',
  ).run(orderId, kind, since, new Date().toISOString(), ok ? 1 : 0, detail ? String(detail).slice(0, 300) : null)
}

export function countRemindersSince(iso) {
  return db.prepare('SELECT COUNT(*) c FROM order_reminders WHERE ok = 1 AND sent_at >= ?').get(iso).c
}

export function listReminders(limit = 30) {
  return rows(
    `SELECT r.*, o.order_number, c.name AS customer_name
       FROM order_reminders r JOIN orders o ON o.id = r.order_id JOIN customers c ON c.id = o.customer_id
      ORDER BY r.sent_at DESC, r.id DESC LIMIT ?`,
    [limit],
  ).map((r) => ({
    id: r.id,
    orderId: r.order_number,
    customer: r.customer_name,
    kind: r.kind,
    since: r.since,
    sentAt: r.sent_at,
    ok: Boolean(r.ok),
    detail: r.detail || undefined,
  }))
}

/** Último mensaje que salió bien a ese número (para no escribirle dos veces el mismo día). */
export function lastSentTo(phone) {
  const target = normalizePhone(phone)
  if (!target) return null
  return db.prepare('SELECT MAX(at) at FROM whatsapp_audit WHERE ok = 1 AND phone = ?').get(target)?.at ?? null
}

export function stats() {
  return {
    orders: db.prepare('SELECT COUNT(*) c FROM orders').get().c,
    customers: db.prepare('SELECT COUNT(*) c FROM customers').get().c,
    photos: db.prepare('SELECT COUNT(*) c FROM order_photos').get().c,
    invoices: db.prepare('SELECT COUNT(*) c FROM invoices').get().c,
    sales: db.prepare('SELECT COUNT(*) c FROM ventas').get().c,
    products: db.prepare('SELECT COUNT(*) c FROM productos').get().c,
  }
}

export { db, dataDir }
