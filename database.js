const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');

const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, 'cuidavet.db');

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new sqlite3.Database(dbPath);

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row || null);
    });
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

async function ensureColumn(table, column, definition) {
  const cols = await dbAll(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) {
    await dbRun(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

async function initDb() {
  await dbRun('PRAGMA journal_mode = WAL');
  await dbRun('PRAGMA foreign_keys = ON');

  // 1. Super Admin (dueño de CuidaVet)
  await dbRun(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // 2. Veterinarias (clientes del sistema SaaS)
  await dbRun(`
    CREATE TABLE IF NOT EXISTS veterinarias (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre_veterinaria TEXT NOT NULL,
      nombre TEXT NOT NULL,
      apellido TEXT NOT NULL,
      dni TEXT NOT NULL,
      direccion TEXT NOT NULL,
      telefono TEXT NOT NULL,
      email TEXT DEFAULT '',
      usuario TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      tipo_licencia TEXT NOT NULL DEFAULT 'MENSUAL',
      pago_validado INTEGER NOT NULL DEFAULT 0,
      activo INTEGER NOT NULL DEFAULT 1,
      fecha_vencimiento TEXT,
      notas_cobro TEXT DEFAULT '',
      pais TEXT NOT NULL DEFAULT 'AR',
      codigo_pais TEXT NOT NULL DEFAULT '549',
      moneda TEXT NOT NULL DEFAULT 'ARS',
      zona_horaria TEXT NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  for (const colSql of [
    "ALTER TABLE veterinarias ADD COLUMN pais TEXT NOT NULL DEFAULT 'AR'",
    "ALTER TABLE veterinarias ADD COLUMN codigo_pais TEXT NOT NULL DEFAULT '549'",
    "ALTER TABLE veterinarias ADD COLUMN moneda TEXT NOT NULL DEFAULT 'ARS'",
    "ALTER TABLE veterinarias ADD COLUMN zona_horaria TEXT NOT NULL DEFAULT 'America/Argentina/Buenos_Aires'"
  ]) {
    try { await dbRun(colSql); } catch (_) {}
  }

  // 3. Clientes (dueños de mascotas / compradores)
  await dbRun(`
    CREATE TABLE IF NOT EXISTS clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      codigo_numero INTEGER NOT NULL,
      codigo_cliente TEXT NOT NULL,
      nombre TEXT NOT NULL,
      telefono TEXT DEFAULT '',
      email TEXT DEFAULT '',
      direccion TEXT DEFAULT '',
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 4. Pacientes
  await dbRun(`
    CREATE TABLE IF NOT EXISTS pacientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      cliente_id INTEGER,
      codigo_numero INTEGER NOT NULL,
      nombre_mascota TEXT NOT NULL,
      tipo_mascota TEXT NOT NULL,
      raza TEXT DEFAULT '',
      edad TEXT DEFAULT '',
      peso TEXT DEFAULT '',
      dueno_nombre TEXT NOT NULL,
      dueno_telefono TEXT NOT NULL,
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(veterinaria_id, codigo_numero),
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 5. Historia clínica
  await dbRun(`
    CREATE TABLE IF NOT EXISTS historia_clinica (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      paciente_id INTEGER NOT NULL,
      fecha TEXT NOT NULL,
      tipo_registro TEXT NOT NULL,
      detalle TEXT NOT NULL,
      monto_atencion REAL DEFAULT 0,
      cobrado_en TEXT DEFAULT 'NO_COBRADO',
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id),
      FOREIGN KEY (paciente_id) REFERENCES pacientes(id)
    )
  `);

  // 6. Productos y Stock
  await dbRun(`
    CREATE TABLE IF NOT EXISTS productos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      nombre TEXT NOT NULL,
      presentacion TEXT DEFAULT '',
      categoria TEXT DEFAULT '',
      marca TEXT DEFAULT '',
      precio_compra REAL NOT NULL DEFAULT 0,
      precio_venta REAL NOT NULL DEFAULT 0,
      cantidad INTEGER NOT NULL DEFAULT 0,
      stock_minimo INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 7. Ventas
  await dbRun(`
    CREATE TABLE IF NOT EXISTS ventas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      fecha TEXT NOT NULL,
      cliente_nombre TEXT,
      cliente_telefono TEXT,
      paciente_id INTEGER,
      producto_id INTEGER,
      producto_nombre TEXT NOT NULL,
      cantidad INTEGER NOT NULL DEFAULT 1,
      precio_unitario REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      forma_pago TEXT NOT NULL,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 8. Cuentas Corrientes
  await dbRun(`
    CREATE TABLE IF NOT EXISTS cuenta_corriente (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      cliente_id INTEGER,
      fecha TEXT NOT NULL,
      cliente_nombre TEXT NOT NULL,
      cliente_telefono TEXT NOT NULL DEFAULT '',
      tipo_movimiento TEXT NOT NULL,
      concepto TEXT NOT NULL,
      monto REAL NOT NULL DEFAULT 0,
      medio_pago TEXT DEFAULT '',
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 9. Turnos
  await dbRun(`
    CREATE TABLE IF NOT EXISTS turnos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      paciente_id INTEGER,
      fecha TEXT NOT NULL,
      hora TEXT NOT NULL,
      mascota_nombre TEXT NOT NULL,
      dueno_nombre TEXT NOT NULL,
      telefono TEXT NOT NULL,
      motivo TEXT DEFAULT '',
      estado TEXT NOT NULL DEFAULT 'PENDIENTE',
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 10. Cierres diarios de caja
  await dbRun(`
    CREATE TABLE IF NOT EXISTS cierres_caja (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      fecha TEXT NOT NULL,
      efectivo REAL NOT NULL DEFAULT 0,
      transferencia REAL NOT NULL DEFAULT 0,
      cuenta_corriente REAL NOT NULL DEFAULT 0,
      total_vendido REAL NOT NULL DEFAULT 0,
      observaciones TEXT DEFAULT '',
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 11. Pagos / Egresos
  await dbRun(`
    CREATE TABLE IF NOT EXISTS pagos_realizados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      fecha TEXT NOT NULL,
      destinatario TEXT NOT NULL,
      factura TEXT DEFAULT '',
      importe REAL NOT NULL,
      forma_pago TEXT NOT NULL,
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 12. Registro de accesos y días de uso por veterinaria (métricas)
  await dbRun(`
    CREATE TABLE IF NOT EXISTS accesos_veterinaria (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      fecha TEXT NOT NULL,
      fecha_hora TEXT NOT NULL,
      tipo TEXT DEFAULT 'LOGIN',
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 13. Configuración Fiscal (AFIP / ARCA) y Bot de WhatsApp por veterinaria
  await dbRun(`
    CREATE TABLE IF NOT EXISTS config_veterinaria (
      veterinaria_id INTEGER PRIMARY KEY,
      razon_social TEXT DEFAULT '',
      cuit TEXT DEFAULT '',
      condicion_iva TEXT DEFAULT 'MONOTRIBUTO',
      punto_venta INTEGER DEFAULT 1,
      ingresos_brutos TEXT DEFAULT '',
      inicio_actividades TEXT DEFAULT '',
      domicilio_fiscal TEXT DEFAULT '',
      afip_activo INTEGER DEFAULT 0,
      afip_entorno TEXT DEFAULT 'HOMOLOGACION',
      afip_modo TEXT DEFAULT 'API_REST',
      afip_cert TEXT DEFAULT '',
      afip_key TEXT DEFAULT '',
      afip_api_url TEXT DEFAULT '',
      afip_api_key TEXT DEFAULT '',
      afip_api_token TEXT DEFAULT '',
      caea_contingencia TEXT DEFAULT '',
      afip_bloqueado INTEGER NOT NULL DEFAULT 0,
      wa_activo INTEGER DEFAULT 0,
      wa_proveedor TEXT DEFAULT 'META_CLOUD',
      wa_phone_number_id TEXT DEFAULT '',
      wa_access_token TEXT DEFAULT '',
      wa_webhook_url TEXT DEFAULT '',
      wa_api_key TEXT DEFAULT '',
      wa_horas_antes INTEGER DEFAULT 24,
      wa_plantilla TEXT DEFAULT 'Hola {dueno}, te recordamos desde *{veterinaria}* que *{mascota}* tiene turno el día *{fecha}* a las *{hora} hs* ({motivo}). Si necesitás reprogramar, respondé este mensaje.',
      actualizado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 14. Comprobantes electrónicos y X emitidos (correlatividad, CAE y QR ARCA)
  await dbRun(`
    CREATE TABLE IF NOT EXISTS comprobantes_emitidos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      fecha TEXT NOT NULL,
      es_fiscal INTEGER NOT NULL DEFAULT 0,
      entorno TEXT DEFAULT 'INTERNO',
      tipo_cbte INTEGER NOT NULL DEFAULT 0,
      letra TEXT NOT NULL DEFAULT 'X',
      punto_venta INTEGER NOT NULL DEFAULT 1,
      numero_cbte INTEGER NOT NULL DEFAULT 1,
      cae TEXT DEFAULT '',
      cae_vencimiento TEXT DEFAULT '',
      qr_url TEXT DEFAULT '',
      qr_base64 TEXT DEFAULT '',
      emisor_razon_social TEXT DEFAULT '',
      emisor_cuit TEXT DEFAULT '',
      emisor_condicion_iva TEXT DEFAULT '',
      receptor_nombre TEXT DEFAULT 'Consumidor final',
      receptor_doc_tipo INTEGER DEFAULT 99,
      receptor_doc_nro TEXT DEFAULT '0',
      receptor_condicion_iva TEXT DEFAULT 'CONSUMIDOR_FINAL',
      receptor_domicilio TEXT DEFAULT '',
      medio_pago TEXT DEFAULT 'EFECTIVO',
      neto_gravado REAL NOT NULL DEFAULT 0,
      iva_monto REAL NOT NULL DEFAULT 0,
      importe_total REAL NOT NULL DEFAULT 0,
      observaciones TEXT DEFAULT '',
      items_json TEXT DEFAULT '[]',
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 15. Historial de envíos del Bot de WhatsApp (recordatorios de turnos)
  await dbRun(`
    CREATE TABLE IF NOT EXISTS whatsapp_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      turno_id INTEGER,
      telefono TEXT NOT NULL,
      mensaje TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'PENDIENTE',
      detalle_respuesta TEXT DEFAULT '',
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 16. Configuración Global del Sistema (Bot de WhatsApp administrado por CuidaVet para todas las veterinarias)
  await dbRun(`
    CREATE TABLE IF NOT EXISTS config_global (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      wa_activo INTEGER NOT NULL DEFAULT 0,
      wa_proveedor TEXT NOT NULL DEFAULT 'META_CLOUD',
      wa_phone_number_id TEXT DEFAULT '',
      wa_access_token TEXT DEFAULT '',
      wa_webhook_url TEXT DEFAULT '',
      wa_api_key TEXT DEFAULT '',
      wa_horas_antes INTEGER NOT NULL DEFAULT 24,
      wa_plantilla TEXT DEFAULT 'Hola {dueno}, te recordamos desde *{veterinaria}* que *{mascota}* tiene turno el día *{fecha}* a las *{hora} hs* ({motivo}). Si necesitás reprogramar, comunicate con la veterinaria.',
      actualizado_en TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // 17. Registro de operaciones sincronizadas desde modo offline (evita duplicados)
  await dbRun(`
    CREATE TABLE IF NOT EXISTS sync_operaciones (
      veterinaria_id INTEGER NOT NULL,
      sync_id TEXT NOT NULL,
      tipo TEXT NOT NULL,
      resultado_json TEXT DEFAULT '{}',
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (veterinaria_id, sync_id),
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // 18. Auditoría de correcciones realizadas por el Super Admin sobre movimientos sensibles
  await dbRun(`
    CREATE TABLE IF NOT EXISTS auditoria_correcciones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      veterinaria_id INTEGER NOT NULL,
      admin_usuario TEXT NOT NULL,
      tipo_entidad TEXT NOT NULL,
      entidad_id INTEGER NOT NULL,
      fecha_movimiento TEXT DEFAULT '',
      descripcion TEXT DEFAULT '',
      cambio_resumen TEXT NOT NULL,
      motivo TEXT DEFAULT '',
      creado_en TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (veterinaria_id) REFERENCES veterinarias(id)
    )
  `);

  // Migraciones seguras para bases ya existentes
  await ensureColumn('config_veterinaria', 'afip_bloqueado', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn('veterinarias', 'email', "TEXT DEFAULT ''");
  await ensureColumn('veterinarias', 'ultimo_acceso', "TEXT DEFAULT ''");
  await ensureColumn('veterinarias', 'total_ingresos', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn('pacientes', 'cliente_id', 'INTEGER');
  await ensureColumn('productos', 'stock_minimo', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn('productos', 'presentacion', "TEXT DEFAULT ''");
  await ensureColumn('productos', 'categoria', "TEXT DEFAULT ''");
  await ensureColumn('productos', 'marca', "TEXT DEFAULT ''");
  await ensureColumn('cuenta_corriente', 'medio_pago', "TEXT DEFAULT ''");
  await ensureColumn('cuenta_corriente', 'cliente_id', 'INTEGER');
  await ensureColumn('ventas', 'costo_unitario', 'REAL DEFAULT 0');
  await ensureColumn('turnos', 'recordatorio_enviado', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn('turnos', 'recordatorio_fecha_hora', "TEXT DEFAULT ''");
  await ensureColumn('turnos', 'recordatorio_error', "TEXT DEFAULT ''");
  await ensureColumn('historia_clinica', 'comprobante_id', 'INTEGER');
  await ensureColumn('cuenta_corriente', 'comprobante_id', 'INTEGER');
  await ensureColumn('productos', 'se_vende_suelto', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn('productos', 'kg_por_bolsa', 'REAL NOT NULL DEFAULT 0');
  await ensureColumn('productos', 'precio_venta_kg', 'REAL NOT NULL DEFAULT 0');
  await ensureColumn('productos', 'stock_suelto_kg', 'REAL NOT NULL DEFAULT 0');
  await ensureColumn('ventas', 'unidad_venta', "TEXT DEFAULT 'UNIDAD'");
  await ensureColumn('pagos_realizados', 'archivo_nombre', "TEXT DEFAULT ''");
  await ensureColumn('pagos_realizados', 'archivo_data', "TEXT DEFAULT ''");

  // Índices útiles para rendimiento por veterinaria/fecha
  await dbRun('CREATE INDEX IF NOT EXISTS idx_ventas_vet_fecha ON ventas(veterinaria_id, fecha)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_hc_vet_fecha ON historia_clinica(veterinaria_id, fecha)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_hc_paciente ON historia_clinica(paciente_id)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_cc_vet_fecha ON cuenta_corriente(veterinaria_id, fecha)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_turnos_vet_fecha ON turnos(veterinaria_id, fecha)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_pagos_vet_fecha ON pagos_realizados(veterinaria_id, fecha)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_prod_vet ON productos(veterinaria_id)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_accesos_vet_fecha ON accesos_veterinaria(veterinaria_id, fecha)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_cbte_vet_num ON comprobantes_emitidos(veterinaria_id, punto_venta, tipo_cbte, numero_cbte)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_walogs_vet ON whatsapp_logs(veterinaria_id, creado_en)');
  await dbRun('CREATE INDEX IF NOT EXISTS idx_audit_vet ON auditoria_correcciones(veterinaria_id, id DESC)');

  // Sembrar Super Admin inicial desde variables de entorno si la tabla está vacía
  const adminCount = await dbGet('SELECT COUNT(*) AS c FROM admins');
  if (!adminCount || adminCount.c === 0) {
    const adminUser = (process.env.ADMIN_USER || '').trim();
    const adminPass = process.env.ADMIN_PASS || '';
    if (adminUser && adminPass) {
      const hash = bcrypt.hashSync(adminPass, 10);
      await dbRun('INSERT INTO admins (usuario, password_hash) VALUES (?, ?)', [adminUser, hash]);
      console.log(`Super Admin inicial creado (${adminUser}).`);
    } else {
      console.warn('AVISO: No hay administradores en la base de datos. Definí ADMIN_USER y ADMIN_PASS en las variables de entorno para crear el primero.');
    }
  }
}

module.exports = { db, dbPath, dbRun, dbGet, dbAll, initDb };
