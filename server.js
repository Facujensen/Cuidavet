const fs = require('fs');
const path = require('path');

// Cargar .env antes de inicializar módulos que leen process.env
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) {
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!process.env[k]) process.env[k] = v;
    }
  }
}

const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { firmarToken, requerirAuth } = require('./jwt_auth');
const { dbPath, dbRun, dbGet, dbAll, initDb } = require('./database');
const { enviarRecuperacionPassword, enviarConsultaComercial, enviarBienvenidaVeterinaria } = require('./mailer');
const { validarCuit, normalizarCondicionIva, determinarTipoComprobante, determinarDocumentoReceptor, emitirComprobante } = require('./afip_arca');
const {
  DEFAULT_TEMPLATE,
  normalizarTelefonoWhatsApp,
  renderizarPlantillaTurno,
  enviarMensajeWhatsApp,
  procesarRecordatoriosPendientes
} = require('./whatsapp_bot');
// pdf-parse se carga bajo demanda en la ruta de análisis de facturas PDF

const app = express();
const PORT = process.env.PORT || 3000;
const APP_TZ = process.env.APP_TIMEZONE || 'America/Argentina/Buenos_Aires';

const PAISES_CONFIG = {
  AR: { nombre: 'Argentina', codigo_pais: '549', moneda: 'ARS', zona_horaria: 'America/Argentina/Buenos_Aires', arca_habilitada: true },
  CO: { nombre: 'Colombia', codigo_pais: '57', moneda: 'COP', zona_horaria: 'America/Bogota', arca_habilitada: false },
  MX: { nombre: 'México', codigo_pais: '52', moneda: 'MXN', zona_horaria: 'America/Mexico_City', arca_habilitada: false },
  CL: { nombre: 'Chile', codigo_pais: '56', moneda: 'CLP', zona_horaria: 'America/Santiago', arca_habilitada: false },
  UY: { nombre: 'Uruguay', codigo_pais: '598', moneda: 'UYU', zona_horaria: 'America/Montevideo', arca_habilitada: false },
  PY: { nombre: 'Paraguay', codigo_pais: '595', moneda: 'PYG', zona_horaria: 'America/Asuncion', arca_habilitada: false },
  PE: { nombre: 'Perú', codigo_pais: '51', moneda: 'PEN', zona_horaria: 'America/Lima', arca_habilitada: false },
  EC: { nombre: 'Ecuador', codigo_pais: '593', moneda: 'USD', zona_horaria: 'America/Guayaquil', arca_habilitada: false },
  BO: { nombre: 'Bolivia', codigo_pais: '591', moneda: 'BOB', zona_horaria: 'America/La_Paz', arca_habilitada: false },
  ES: { nombre: 'España', codigo_pais: '34', moneda: 'EUR', zona_horaria: 'Europe/Madrid', arca_habilitada: false },
  OTRO: { nombre: 'Otro país', codigo_pais: '', moneda: 'USD', zona_horaria: 'UTC', arca_habilitada: false }
};

function obtenerConfigPais(paisCode) {
  const k = String(paisCode || 'AR').trim().toUpperCase();
  return { pais: PAISES_CONFIG[k] ? k : 'AR', ...(PAISES_CONFIG[k] || PAISES_CONFIG.AR) };
}

app.set('trust proxy', 1);
app.use(express.json({ limit: '8mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Fecha local YYYY-MM-DD consistente en Windows y servidores UTC (Railway)
function hoyISO() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch (_) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}

function ahoraFechaHoraLocal(tz = APP_TZ) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || APP_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date());
    const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  } catch (_) {
    return `${hoyISO()} ${new Date().toTimeString().slice(0, 5)}`;
  }
}

function fechaMenosDiasISO(diasAtras) {
  const hoy = hoyISO();
  const [y, m, d] = hoy.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - diasAtras));
  return dt.toISOString().slice(0, 10);
}

function calcularDiasHastaVencimiento(fechaVenc) {
  const fv = String(fechaVenc || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fv)) return null;
  const [yv, mv, dv] = fv.split('-').map(Number);
  const [yh, mh, dh] = hoyISO().split('-').map(Number);
  const tVenc = Date.UTC(yv, mv - 1, dv);
  const tHoy = Date.UTC(yh, mh - 1, dh);
  return Math.round((tVenc - tHoy) / 86400000);
}

function construirAlertaVencimiento(vet) {
  if (!vet || vet.tipo_licencia === 'COMPLETA' || !vet.fecha_vencimiento) return null;
  const dias = calcularDiasHastaVencimiento(vet.fecha_vencimiento);
  if (dias === null || dias < 0 || dias > 10) return null;

  let mensaje = '';
  if (dias === 0) {
    mensaje = `Tu licencia mensual vence HOY (${vet.fecha_vencimiento}). Comunicate con el administrador para renovar y evitar la suspensión del acceso.`;
  } else if (dias === 1) {
    mensaje = `Tu licencia mensual está por vencer MAÑANA (${vet.fecha_vencimiento}). Queda 1 día disponible.`;
  } else {
    mensaje = `Tu licencia mensual está próxima a vencer (${vet.fecha_vencimiento}). Faltan ${dias} días.`;
  }
  return {
    dias_restantes: dias,
    fecha_vencimiento: vet.fecha_vencimiento,
    mensaje
  };
}

async function sincronizarVencimientoMensual(vet) {
  if (!vet || vet.tipo_licencia === 'COMPLETA' || !vet.fecha_vencimiento) return;
  const dias = calcularDiasHastaVencimiento(vet.fecha_vencimiento);
  if (dias !== null && dias < 0 && Number(vet.pago_validado) === 1) {
    await dbRun('UPDATE veterinarias SET pago_validado = 0 WHERE id = ?', [vet.id]);
    vet.pago_validado = 0;
  }
}

async function registrarAccesoVeterinaria(vetId, esLogin = false) {
  const hoy = hoyISO();
  const ahora = ahoraFechaHoraLocal();
  if (esLogin) {
    await dbRun(
      'UPDATE veterinarias SET ultimo_acceso = ?, total_ingresos = COALESCE(total_ingresos, 0) + 1 WHERE id = ?',
      [ahora, vetId]
    );
    await dbRun(
      "INSERT INTO accesos_veterinaria (veterinaria_id, fecha, fecha_hora, tipo) VALUES (?, ?, ?, 'LOGIN')",
      [vetId, hoy, ahora]
    );
  } else {
    await dbRun('UPDATE veterinarias SET ultimo_acceso = ? WHERE id = ?', [ahora, vetId]);
    const yaHoy = await dbGet(
      'SELECT id FROM accesos_veterinaria WHERE veterinaria_id = ? AND fecha = ? LIMIT 1',
      [vetId, hoy]
    );
    if (!yaHoy) {
      await dbRun(
        "INSERT INTO accesos_veterinaria (veterinaria_id, fecha, fecha_hora, tipo) VALUES (?, ?, ?, 'SESION')",
        [vetId, hoy, ahora]
      );
    }
  }
}

function normalizarMedioPago(raw, permitirNoCobrado = false) {
  const val = String(raw || '').toUpperCase().trim();
  if (permitirNoCobrado && (val === 'NO_COBRADO' || val === '')) return 'NO_COBRADO';
  if (val.includes('CUENTA') || val === 'CC' || val === 'CTA_CTE') return 'CUENTA_CORRIENTE';
  if (val.includes('TRANS')) return 'TRANSFERENCIA';
  return 'EFECTIVO';
}

function verificarLicenciaActiva(vet) {
  if (!vet.activo) {
    return 'Tu cuenta de CuidaVet se encuentra bloqueada. Contactá al administrador.';
  }
  const dias = vet.tipo_licencia !== 'COMPLETA' ? calcularDiasHastaVencimiento(vet.fecha_vencimiento) : null;
  if (dias !== null && dias < 0) {
    return `Tu licencia mensual venció el ${vet.fecha_vencimiento}. No podés ingresar hasta que el administrador verifique el pago de renovación.`;
  }
  if (!vet.pago_validado) {
    return 'El pago de tu licencia aún no fue verificado. Contactá al administrador para habilitar el acceso.';
  }
  return null;
}

// Middleware de aislamiento multi-cliente y licencia vigente
function requerirVetAcceso(req, res, next) {
  requerirAuth(['veterinaria', 'admin'])(req, res, async () => {
    try {
      const user = req.authUser;
      const paramVetId = req.params.vetId ? Number(req.params.vetId) : null;

      if (user.rol === 'admin') {
        return next();
      }

      const tokenVetId = Number(user.vetId);
      if (!tokenVetId || (paramVetId !== null && paramVetId !== tokenVetId)) {
        return res.status(403).json({ error: 'No tenés permiso para acceder a otra veterinaria.' });
      }

      const vet = await dbGet(
        'SELECT id, activo, pago_validado, tipo_licencia, fecha_vencimiento FROM veterinarias WHERE id = ?',
        [tokenVetId]
      );
      if (!vet) {
        return res.status(401).json({ error: 'Veterinaria inexistente.' });
      }

      await sincronizarVencimientoMensual(vet);
      const motivoBloqueo = verificarLicenciaActiva(vet);
      if (motivoBloqueo) {
        return res.status(403).json({ error: motivoBloqueo });
      }

      next();
    } catch (err) {
      console.error('Error en requerirVetAcceso:', err);
      res.status(500).json({ error: 'Error al validar permisos.' });
    }
  });
}

async function obtenerRecursoPropio(tabla, id, authUser) {
  const row = await dbGet(`SELECT * FROM ${tabla} WHERE id = ?`, [id]);
  if (!row) return { status: 404, error: 'Registro no encontrado.' };
  if (authUser.rol !== 'admin' && Number(row.veterinaria_id) !== Number(authUser.vetId)) {
    return { status: 403, error: 'No tenés permiso sobre este registro.' };
  }
  return { row };
}

async function construirMovimientosDia(vetId, fecha) {
  const [ventas, clinica, cta, pagos] = await Promise.all([
    dbAll('SELECT * FROM ventas WHERE veterinaria_id = ? AND fecha = ? ORDER BY id DESC', [vetId, fecha]),
    dbAll(
      `SELECT hc.*, p.nombre_mascota, p.dueno_nombre
       FROM historia_clinica hc
       LEFT JOIN pacientes p ON p.id = hc.paciente_id
       WHERE hc.veterinaria_id = ? AND hc.fecha = ?
       ORDER BY hc.id DESC`,
      [vetId, fecha]
    ),
    dbAll('SELECT * FROM cuenta_corriente WHERE veterinaria_id = ? AND fecha = ? ORDER BY id DESC', [vetId, fecha]),
    dbAll('SELECT * FROM pagos_realizados WHERE veterinaria_id = ? AND fecha = ? ORDER BY id DESC', [vetId, fecha])
  ]);

  const detalles = {
    EFECTIVO: [],
    TRANSFERENCIA: [],
    CUENTA_CORRIENTE: []
  };

  let efectivo = 0;
  let transferencia = 0;
  let ctaCte = 0;
  let totalVendido = 0;
  let entregasHoy = 0;
  let egresosEfectivo = 0;
  let egresosTransferencia = 0;
  const pagosCtaCte = [];

  for (const v of ventas) {
    const t = Number(v.total || 0);
    const pago = v.forma_pago || 'EFECTIVO';
    totalVendido += t;

    const item = {
      origen: 'Producto',
      cliente: v.cliente_nombre || 'Consumidor final',
      telefono: v.cliente_telefono || '',
      detalle: `${v.cantidad}x ${v.producto_nombre}`,
      monto: t,
      fecha: v.fecha,
      forma_pago: pago
    };

    if (pago === 'EFECTIVO') {
      efectivo += t;
      detalles.EFECTIVO.push(item);
    } else if (pago === 'TRANSFERENCIA') {
      transferencia += t;
      detalles.TRANSFERENCIA.push(item);
    } else if (pago === 'CUENTA_CORRIENTE') {
      ctaCte += t;
      detalles.CUENTA_CORRIENTE.push(item);
    }
  }

  for (const h of clinica) {
    const m = Number(h.monto_atencion || 0);
    const cobro = h.cobrado_en || 'NO_COBRADO';
    if (m > 0 && cobro !== 'NO_COBRADO') {
      totalVendido += m;
      const clienteTxt = h.dueno_nombre
        ? `${h.dueno_nombre}${h.nombre_mascota ? ` (${h.nombre_mascota})` : ''}`
        : h.nombre_mascota || 'Paciente';

      const item = {
        origen: 'Atención médica',
        cliente: clienteTxt,
        telefono: '',
        detalle: `${h.tipo_registro}: ${h.detalle}`,
        monto: m,
        fecha: h.fecha,
        forma_pago: cobro
      };

      if (cobro === 'EFECTIVO') {
        efectivo += m;
        detalles.EFECTIVO.push(item);
      } else if (cobro === 'TRANSFERENCIA') {
        transferencia += m;
        detalles.TRANSFERENCIA.push(item);
      } else if (cobro === 'CUENTA_CORRIENTE') {
        ctaCte += m;
        detalles.CUENTA_CORRIENTE.push(item);
      }
    }
  }

  for (const mov of cta) {
    const montoMov = Number(mov.monto || 0);
    if (mov.tipo_movimiento === 'ENTREGA' && montoMov > 0) {
      const esTransf =
        String(mov.medio_pago || '').toUpperCase() === 'TRANSFERENCIA' ||
        /transfer/i.test(mov.concepto || '');
      const medio = esTransf ? 'TRANSFERENCIA' : 'EFECTIVO';

      const itemPago = {
        origen: 'Entrega a cuenta',
        cliente: mov.cliente_nombre || 'Cliente',
        telefono: mov.cliente_telefono || '',
        detalle: mov.concepto || 'Entrega a cuenta',
        medio_pago: medio,
        forma_pago: medio,
        monto: montoMov,
        fecha: mov.fecha
      };

      entregasHoy += montoMov;
      pagosCtaCte.push(itemPago);

      if (esTransf) {
        transferencia += montoMov;
        detalles.TRANSFERENCIA.push(itemPago);
      } else {
        efectivo += montoMov;
        detalles.EFECTIVO.push(itemPago);
      }
    }
  }

  for (const pg of pagos) {
    const imp = Math.abs(Number(pg.importe || 0));
    const med = String(pg.forma_pago || 'EFECTIVO').toUpperCase() === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'EFECTIVO';
    if (med === 'TRANSFERENCIA') egresosTransferencia += imp;
    else egresosEfectivo += imp;

    const itemEgreso = {
      origen: 'Egreso',
      cliente: pg.destinatario || 'Proveedor',
      telefono: '',
      detalle: pg.factura ? `${pg.destinatario} (${pg.factura})` : pg.destinatario,
      monto: -imp,
      fecha: pg.fecha,
      forma_pago: med
    };
    detalles[med].push(itemEgreso);
  }

  const totalEgresos = egresosEfectivo + egresosTransferencia;
  const efectivoNeto = efectivo - egresosEfectivo;
  const transferenciaNeta = transferencia - egresosTransferencia;

  return {
    fecha,
    efectivo: efectivoNeto,
    transferencia: transferenciaNeta,
    cuenta_corriente: ctaCte,
    total_vendido: totalVendido,
    total_neto: totalVendido - totalEgresos,
    entregas_cta_cte_hoy: entregasHoy,
    egresos_efectivo: egresosEfectivo,
    egresos_transferencia: egresosTransferencia,
    total_egresos: totalEgresos,
    pagos_cta_cte: pagosCtaCte,
    detalles
  };
}

async function asegurarCliente(vetId, nombre, telefono) {
  const nom = String(nombre || '').trim();
  const tel = String(telefono || '').trim();
  if (!nom) return null;

  const row = tel
    ? await dbGet(
        'SELECT * FROM clientes WHERE veterinaria_id = ? AND lower(trim(nombre)) = lower(trim(?)) AND trim(telefono) = trim(?) LIMIT 1',
        [vetId, nom, tel]
      )
    : await dbGet(
        'SELECT * FROM clientes WHERE veterinaria_id = ? AND lower(trim(nombre)) = lower(trim(?)) ORDER BY id ASC LIMIT 1',
        [vetId, nom]
      );
  if (row) return row;

  const r2 = await dbGet('SELECT COALESCE(MAX(codigo_numero), 0) + 1 AS prox FROM clientes WHERE veterinaria_id = ?', [vetId]);
  const num = Number((r2 && r2.prox) || 1);
  const cod = 'CLI-' + String(num).padStart(4, '0');
  const ins = await dbRun(
    'INSERT INTO clientes (veterinaria_id, codigo_numero, codigo_cliente, nombre, telefono) VALUES (?, ?, ?, ?, ?)',
    [vetId, num, cod, nom, tel]
  );
  return dbGet('SELECT * FROM clientes WHERE id = ?', [ins.lastID]);
}

// Healthcheck para Railway
app.get('/health', (req, res) => {
  res.json({ ok: true, status: 'up', fecha: hoyISO() });
});

// ================= AUTH =================

app.post('/api/login', async (req, res) => {
  try {
    const { rol, usuario, password } = req.body || {};
    if (!usuario || !password) {
      return res.status(400).json({ error: 'Ingresá usuario y contraseña.' });
    }

    if (rol === 'admin') {
      const admin = await dbGet('SELECT * FROM admins WHERE usuario = ?', [String(usuario).trim()]);
      if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
        return res.status(401).json({ error: 'Credenciales de administrador inválidas.' });
      }
      const token = firmarToken({ sub: admin.id, rol: 'admin', usuario: admin.usuario });
      return res.json({ rol: 'admin', usuario: admin.usuario, token });
    }

    const vet = await dbGet('SELECT * FROM veterinarias WHERE usuario = ?', [String(usuario).trim()]);
    if (!vet || !bcrypt.compareSync(password, vet.password_hash)) {
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
    }

    await sincronizarVencimientoMensual(vet);
    const bloqueo = verificarLicenciaActiva(vet);
    if (bloqueo) {
      return res.status(403).json({ error: bloqueo });
    }

    await registrarAccesoVeterinaria(vet.id, true);
    const alertaVencimiento = construirAlertaVencimiento(vet);
    const token = firmarToken({ sub: vet.id, vetId: vet.id, rol: 'veterinaria', usuario: vet.usuario });
    return res.json({
      rol: 'veterinaria',
      token,
      alerta_vencimiento: alertaVencimiento,
      veterinaria: {
        id: vet.id,
        nombre_veterinaria: vet.nombre_veterinaria,
        nombre: vet.nombre,
        apellido: vet.apellido,
        direccion: vet.direccion,
        telefono: vet.telefono,
        email: vet.email,
        tipo_licencia: vet.tipo_licencia,
        fecha_vencimiento: vet.fecha_vencimiento,
        pais: vet.pais || 'AR',
        codigo_pais: vet.codigo_pais || '549',
        moneda: vet.moneda || 'ARS',
        zona_horaria: vet.zona_horaria || APP_TZ
      }
    });
  } catch (err) {
    console.error('Error en /api/login:', err);
    res.status(500).json({ error: 'Error de servidor.' });
  }
});

// Auto-registro público paso a paso (prueba gratis 15 días)
app.get('/api/registro-negocio/disponible', async (req, res) => {
  try {
    const usuario = String(req.query.usuario || '').trim();
    if (!usuario || usuario.length < 3) {
      return res.json({ disponible: false, motivo: 'El usuario debe tener al menos 3 caracteres.' });
    }
    const existe = await dbGet('SELECT id FROM veterinarias WHERE LOWER(usuario) = LOWER(?)', [usuario]);
    res.json({ disponible: !existe });
  } catch (_) {
    res.json({ disponible: true });
  }
});

app.post('/api/registro-negocio', async (req, res) => {
  try {
    const b = req.body || {};
    const telefono = String(b.telefono || '').trim();
    const email = String(b.email || '').trim();
    const nombre = String(b.nombre || '').trim();
    const apellido = String(b.apellido || '').trim();
    const nombre_veterinaria = String(b.nombre_veterinaria || '').trim();
    const direccion = String(b.direccion || '').trim() || 'Sin especificar';
    const usuario = String(b.usuario || '').trim();
    const password = String(b.password || '');
    const cargaInicial = Boolean(b.carga_inicial);
    const paisCfg = obtenerConfigPais(b.pais);

    if (!telefono || !email || !nombre || !nombre_veterinaria || !usuario || password.length < 4) {
      return res.status(400).json({ error: 'Completá todos los pasos (contraseña mínimo 4 caracteres).' });
    }

    const existe = await dbGet('SELECT id FROM veterinarias WHERE LOWER(usuario) = LOWER(?)', [usuario]);
    if (existe) {
      return res.status(400).json({ error: 'Ese usuario ya existe. Elegí otro nombre de usuario.' });
    }

    const hoy = hoyISO();
    const [yy, mm, dd] = hoy.split('-').map(Number);
    const dtFin = new Date(Date.UTC(yy, mm - 1, dd) + 15 * 86400000);
    const fechaVenc = dtFin.toISOString().slice(0, 10);
    const hash = bcrypt.hashSync(password, 10);

    const r = await dbRun(
      `INSERT INTO veterinarias
        (nombre_veterinaria, nombre, apellido, dni, direccion, telefono, email, usuario, password_hash,
         tipo_licencia, pago_validado, activo, fecha_vencimiento, notas_cobro, pais, codigo_pais, moneda, zona_horaria)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'MENSUAL', 1, 1, ?, ?, ?, ?, ?, ?)`,
      [
        nombre_veterinaria,
        nombre,
        apellido || '-',
        '-',
        direccion,
        telefono,
        email,
        usuario,
        hash,
        fechaVenc,
        `Prueba gratis 15 días (${paisCfg.nombre})`,
        paisCfg.pais,
        paisCfg.codigo_pais,
        paisCfg.moneda,
        paisCfg.zona_horaria
      ]
    );
    const vetId = r.lastID;

    await dbRun(
      `INSERT OR IGNORE INTO config_veterinaria (veterinaria_id, razon_social, domicilio_fiscal, punto_venta)
       VALUES (?, ?, ?, 1)`,
      [vetId, nombre_veterinaria, direccion]
    );

    if (cargaInicial) {
      const demoProds = [
        ['Alimento Balanceado Perro Adulto', 'Bolsa 15 kg', 'Alimentos Balanceados', 'Ejemplo', 28000, 39500, 10, 2, 1, 15, 3200],
        ['Pipeta Antipulgas Perro 10-20 kg', 'Unidad', 'Farmacia', 'Ejemplo', 4200, 6800, 15, 3, 0, 0, 0],
        ['Vacuna Séxtuple Canina', 'Dosis', 'Vacunas', 'Ejemplo', 7500, 15000, 12, 2, 0, 0, 0],
        ['Collar Ajustable Paseo', 'Talle M', 'Accesorios', 'Ejemplo', 3100, 5200, 8, 2, 0, 0, 0]
      ];
      for (const p of demoProds) {
        await dbRun(
          `INSERT INTO productos
            (veterinaria_id, nombre, presentacion, categoria, marca, precio_compra, precio_venta, cantidad, stock_minimo, se_vende_suelto, kg_por_bolsa, precio_venta_kg)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [vetId, ...p]
        );
      }
    }

    await registrarAccesoVeterinaria(vetId, true);
    const token = firmarToken({ sub: vetId, vetId, rol: 'veterinaria', usuario });

    const fechaBonita = dtFin.toLocaleDateString('es-AR', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
    enviarBienvenidaVeterinaria({
      nombre: `${nombre}${apellido ? ' ' + apellido : ''}`,
      nombreVeterinaria: nombre_veterinaria,
      usuario,
      email,
      fechaFinPrueba: fechaBonita
    }).catch((e) => console.error('Error enviando email bienvenida:', e.message));

    res.status(201).json({
      ok: true,
      rol: 'veterinaria',
      token,
      veterinaria: {
        id: vetId,
        nombre_veterinaria,
        nombre,
        apellido: apellido || '-',
        direccion,
        telefono,
        email,
        tipo_licencia: 'MENSUAL',
        fecha_vencimiento: fechaVenc,
        pais: paisCfg.pais,
        codigo_pais: paisCfg.codigo_pais,
        moneda: paisCfg.moneda,
        zona_horaria: paisCfg.zona_horaria
      }
    });
  } catch (err) {
    console.error('Error en /api/registro-negocio:', err);
    res.status(500).json({ error: 'No se pudo activar la cuenta en este momento.' });
  }
});

app.get('/api/me', requerirAuth(), async (req, res) => {
  try {
    const user = req.authUser;
    if (user.rol === 'admin') {
      return res.json({ rol: 'admin', usuario: user.usuario });
    }
    const vet = await dbGet(
      `SELECT id, nombre_veterinaria, nombre, apellido, direccion, telefono, email,
              tipo_licencia, pago_validado, activo, fecha_vencimiento,
              COALESCE(pais, 'AR') AS pais,
              COALESCE(codigo_pais, '549') AS codigo_pais,
              COALESCE(moneda, 'ARS') AS moneda,
              COALESCE(zona_horaria, 'America/Argentina/Buenos_Aires') AS zona_horaria
       FROM veterinarias WHERE id = ?`,
      [user.vetId]
    );
    if (!vet) return res.status(401).json({ error: 'Veterinaria inexistente.' });
    await sincronizarVencimientoMensual(vet);
    const bloqueo = verificarLicenciaActiva(vet);
    if (bloqueo) return res.status(403).json({ error: bloqueo });
    await registrarAccesoVeterinaria(vet.id, false);
    return res.json({
      rol: 'veterinaria',
      veterinaria: vet,
      alerta_vencimiento: construirAlertaVencimiento(vet)
    });
  } catch (err) {
    res.status(500).json({ error: 'Error validando sesión.' });
  }
});

app.post('/api/recuperar-password', async (req, res) => {
  try {
    const identificador = String((req.body && req.body.identificador) || '').trim();
    if (!identificador) {
      return res.status(400).json({ error: 'Ingresá tu usuario o email de veterinaria.' });
    }

    const vet = await dbGet(
      'SELECT * FROM veterinarias WHERE usuario = ? OR LOWER(email) = LOWER(?)',
      [identificador, identificador]
    );
    if (!vet) {
      return res.status(404).json({ error: 'No se encontró una veterinaria con ese usuario o email.' });
    }

    const nuevaPassword = crypto.randomBytes(4).toString('hex');
    const hash = bcrypt.hashSync(nuevaPassword, 10);
    const hashAnterior = vet.password_hash;

    await dbRun('UPDATE veterinarias SET password_hash = ? WHERE id = ?', [hash, vet.id]);

    try {
      await enviarRecuperacionPassword({
        veterinaria: vet.nombre_veterinaria,
        usuario: vet.usuario,
        emailClinica: vet.email,
        nuevaPassword
      });
      return res.json({
        mensaje: 'Solicitud enviada. Se notificó al administrador para restablecer la contraseña.'
      });
    } catch (mailErr) {
      // Revertir contraseña si el envío de correo falló para no dejar bloqueada a la clínica
      await dbRun('UPDATE veterinarias SET password_hash = ? WHERE id = ?', [hashAnterior, vet.id]);
      console.error('Error enviando mail:', mailErr);
      return res.status(500).json({
        error: 'No se pudo enviar el correo de recuperación. Revisá SMTP_USER y SMTP_PASS.'
      });
    }
  } catch (err) {
    console.error('Error en /api/recuperar-password:', err);
    res.status(500).json({ error: 'Error de servidor.' });
  }
});

// Consulta comercial desde la pantalla de inicio (para quienes aún no son clientes)
app.post('/api/contacto-comercial', async (req, res) => {
  try {
    const b = req.body || {};
    const nombre = String(b.nombre || '').trim();
    const contacto = String(b.contacto || '').trim();
    const mensaje = String(b.mensaje || '').trim();

    if (!nombre || !contacto || !mensaje) {
      return res.status(400).json({ error: 'Completá tu nombre/veterinaria, contacto y mensaje.' });
    }

    await enviarConsultaComercial({ nombre, contacto, mensaje });
    return res.json({
      ok: true,
      mensaje: '¡Consulta enviada! Facundo se pondrá en contacto con vos a la brevedad.'
    });
  } catch (err) {
    if (String(err.message || '').includes('SMTP_NO_CONFIGURADO')) {
      return res.status(503).json({
        smtp_pendiente: true,
        error: 'El envío directo desde el servidor requiere configurar SMTP_USER/SMTP_PASS, pero podés enviarlo al instante usando el botón "Abrir en Gmail Web".'
      });
    }
    console.error('Error en /api/contacto-comercial:', err);
    res.status(500).json({ error: 'No se pudo enviar el correo desde el servidor. Usá el botón "Abrir en Gmail Web".' });
  }
});

// ================= SUPER ADMIN =================

app.get('/api/admin/veterinarias', requerirAuth(['admin']), async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT v.id, v.nombre_veterinaria, v.nombre, v.apellido, v.dni, v.direccion, v.telefono, v.email, v.usuario,
              v.tipo_licencia, v.pago_validado, v.activo, v.fecha_vencimiento, v.notas_cobro, v.creado_en,
              v.ultimo_acceso, v.total_ingresos,
              COALESCE(c.cuit, '') AS arca_cuit,
              COALESCE(c.condicion_iva, 'MONOTRIBUTO') AS arca_condicion_iva,
              COALESCE(c.punto_venta, 1) AS arca_punto_venta,
              COALESCE(c.afip_entorno, 'HOMOLOGACION') AS arca_entorno,
              COALESCE(c.afip_bloqueado, 0) AS arca_bloqueado
       FROM veterinarias v
       LEFT JOIN config_veterinaria c ON c.veterinaria_id = v.id
       ORDER BY v.id DESC`
    );
    for (const v of rows) {
      await sincronizarVencimientoMensual(v);
      v.dias_vencimiento = v.tipo_licencia !== 'COMPLETA' ? calcularDiasHastaVencimiento(v.fecha_vencimiento) : null;
    }
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al consultar veterinarias.' });
  }
});

app.post('/api/admin/veterinarias/:id/arca-bloqueo', requerirAuth(['admin']), async (req, res) => {
  try {
    const vetId = Number(req.params.id || 0);
    if (!(vetId > 0)) return res.status(400).json({ error: 'ID inválido.' });
    const bloqueado = req.body && req.body.bloqueado ? 1 : 0;
    await obtenerOCrearConfigVet(vetId);
    await dbRun('UPDATE config_veterinaria SET afip_bloqueado = ?, actualizado_en = CURRENT_TIMESTAMP WHERE veterinaria_id = ?', [bloqueado, vetId]);
    res.json({
      ok: true,
      afip_bloqueado: Boolean(bloqueado),
      mensaje: bloqueado
        ? 'Configuración ARCA bloqueada nuevamente.'
        : 'Configuración ARCA desbloqueada. La veterinaria podrá editarla y volverá a bloquearse al guardar.'
    });
  } catch (err) {
    res.status(500).json({ error: 'Error al cambiar el bloqueo ARCA.' });
  }
});

app.post('/api/admin/veterinarias', requerirAuth(['admin']), async (req, res) => {
  try {
    const {
      nombre_veterinaria,
      nombre,
      apellido,
      dni,
      direccion,
      telefono,
      email,
      usuario,
      password,
      tipo_licencia,
      pago_validado,
      activo,
      fecha_vencimiento,
      notas_cobro
    } = req.body || {};

    if (!nombre_veterinaria || !nombre || !apellido || !dni || !direccion || !telefono || !usuario || !password) {
      return res.status(400).json({ error: 'Completá todos los campos obligatorios.' });
    }

    const hash = bcrypt.hashSync(password, 10);
    const lic = tipo_licencia === 'COMPLETA' ? 'COMPLETA' : 'MENSUAL';
    const pagado = pago_validado ? 1 : 0;
    const habilitado = activo !== undefined ? (activo ? 1 : 0) : 1;

    const r = await dbRun(
      `INSERT INTO veterinarias
        (nombre_veterinaria, nombre, apellido, dni, direccion, telefono, email, usuario, password_hash,
         tipo_licencia, pago_validado, activo, fecha_vencimiento, notas_cobro)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        nombre_veterinaria.trim(),
        nombre.trim(),
        apellido.trim(),
        dni.trim(),
        direccion.trim(),
        telefono.trim(),
        (email || '').trim(),
        usuario.trim(),
        hash,
        lic,
        pagado,
        habilitado,
        fecha_vencimiento || null,
        notas_cobro || ''
      ]
    );
    res.status(201).json({ id: r.lastID, mensaje: 'Veterinaria registrada con éxito.' });
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE')) {
      return res.status(400).json({ error: 'Ese nombre de usuario ya existe.' });
    }
    res.status(500).json({ error: 'Error al crear la veterinaria.' });
  }
});

app.put('/api/admin/veterinarias/:id', requerirAuth(['admin']), async (req, res) => {
  try {
    const { id } = req.params;
    const vet = await dbGet('SELECT * FROM veterinarias WHERE id = ?', [id]);
    if (!vet) return res.status(404).json({ error: 'Veterinaria no encontrada.' });

    const b = req.body || {};
    const nomVet = b.nombre_veterinaria !== undefined ? String(b.nombre_veterinaria).trim() : vet.nombre_veterinaria;
    const nom = b.nombre !== undefined ? String(b.nombre).trim() : vet.nombre;
    const ape = b.apellido !== undefined ? String(b.apellido).trim() : vet.apellido;
    const doc = b.dni !== undefined ? String(b.dni).trim() : vet.dni;
    const dir = b.direccion !== undefined ? String(b.direccion).trim() : vet.direccion;
    const tel = b.telefono !== undefined ? String(b.telefono).trim() : vet.telefono;
    const mail = b.email !== undefined ? String(b.email).trim() : (vet.email || '');
    const usr = b.usuario !== undefined ? String(b.usuario).trim() : vet.usuario;
    const lic = b.tipo_licencia || vet.tipo_licencia;
    const pagado = b.pago_validado !== undefined ? (b.pago_validado ? 1 : 0) : vet.pago_validado;
    const habilitado = b.activo !== undefined ? (b.activo ? 1 : 0) : vet.activo;
    const venc = b.fecha_vencimiento !== undefined ? (b.fecha_vencimiento || null) : vet.fecha_vencimiento;
    const notas = b.notas_cobro !== undefined ? b.notas_cobro : vet.notas_cobro;
    const hash = b.nueva_password ? bcrypt.hashSync(b.nueva_password, 10) : vet.password_hash;

    await dbRun(
      `UPDATE veterinarias
       SET nombre_veterinaria = ?, nombre = ?, apellido = ?, dni = ?, direccion = ?, telefono = ?,
           email = ?, usuario = ?, tipo_licencia = ?, pago_validado = ?, activo = ?,
           fecha_vencimiento = ?, notas_cobro = ?, password_hash = ?
       WHERE id = ?`,
      [nomVet, nom, ape, doc, dir, tel, mail, usr, lic, pagado, habilitado, venc, notas, hash, id]
    );
    res.json({ mensaje: 'Veterinaria actualizada correctamente.' });
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE')) {
      return res.status(400).json({ error: 'Ese nombre de usuario ya está en uso.' });
    }
    res.status(500).json({ error: 'Error al actualizar veterinaria.' });
  }
});

app.post('/api/admin/veterinarias/:id/vaciar', requerirAuth(['admin']), async (req, res) => {
  try {
    const vetId = Number(req.params.id || 0);
    if (!(vetId > 0)) return res.status(400).json({ ok: false, error: 'ID de veterinaria inválido.' });

    const vet = await dbGet('SELECT id FROM veterinarias WHERE id = ?', [vetId]);
    if (!vet) return res.status(404).json({ ok: false, error: 'Veterinaria no encontrada.' });

    const tablasTenant = [
      'auditoria_correcciones',
      'sync_operaciones',
      'whatsapp_logs',
      'comprobantes_emitidos',
      'accesos_veterinaria',
      'historia_clinica',
      'turnos',
      'ventas',
      'cuenta_corriente',
      'cierres_caja',
      'pagos_realizados',
      'productos',
      'pacientes',
      'clientes'
    ];

    let borradas = 0;
    await dbRun('BEGIN TRANSACTION');
    try {
      for (const tbl of tablasTenant) {
        const r = await dbRun(`DELETE FROM ${tbl} WHERE veterinaria_id = ?`, [vetId]);
        borradas += Number(r.changes || 0);
      }
      await dbRun('COMMIT');
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      throw innerErr;
    }

    res.json({ ok: true, vetId, borradas });
  } catch (err) {
    console.error('Error al vaciar veterinaria:', err);
    res.status(500).json({ ok: false, error: 'Error al vaciar datos de la veterinaria.' });
  }
});

// Eliminar veterinaria definitivamente (y todos sus registros asociados)
app.delete('/api/admin/veterinarias/:id', requerirAuth(['admin']), async (req, res) => {
  try {
    const vetId = Number(req.params.id || 0);
    if (!(vetId > 0)) return res.status(400).json({ ok: false, error: 'ID de veterinaria inválido.' });

    const vet = await dbGet('SELECT id, nombre_veterinaria FROM veterinarias WHERE id = ?', [vetId]);
    if (!vet) return res.status(404).json({ ok: false, error: 'Veterinaria no encontrada.' });

    const tablasTenant = [
      'auditoria_correcciones',
      'sync_operaciones',
      'whatsapp_logs',
      'comprobantes_emitidos',
      'config_veterinaria',
      'accesos_veterinaria',
      'historia_clinica',
      'turnos',
      'ventas',
      'cuenta_corriente',
      'cierres_caja',
      'pagos_realizados',
      'productos',
      'pacientes',
      'clientes'
    ];

    await dbRun('BEGIN TRANSACTION');
    try {
      for (const tbl of tablasTenant) {
        await dbRun(`DELETE FROM ${tbl} WHERE veterinaria_id = ?`, [vetId]);
      }
      await dbRun('DELETE FROM veterinarias WHERE id = ?', [vetId]);
      await dbRun('COMMIT');
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      throw innerErr;
    }

    res.json({ ok: true, eliminado: vetId, nombre: vet.nombre_veterinaria });
  } catch (err) {
    console.error('Error al eliminar veterinaria:', err);
    res.status(500).json({ ok: false, error: 'Error al eliminar la veterinaria.' });
  }
});

// Respaldo de Seguridad (Base de Datos SQLite y Exportación Completa JSON)
app.get('/api/admin/backup/db', requerirAuth(['admin']), async (req, res) => {
  try {
    await dbRun('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
    if (!fs.existsSync(dbPath)) {
      return res.status(404).json({ error: 'Archivo de base de datos no encontrado.' });
    }
    res.download(dbPath, `cuidavet_backup_${hoyISO()}.sqlite`);
  } catch (err) {
    res.status(500).json({ error: 'Error al generar el respaldo de la base de datos.' });
  }
});

app.get('/api/admin/backup/completo', requerirAuth(['admin']), async (req, res) => {
  try {
    const tablas = [
      'veterinarias',
      'config_veterinaria',
      'config_global',
      'clientes',
      'pacientes',
      'historia_clinica',
      'productos',
      'ventas',
      'cuenta_corriente',
      'cierres_caja',
      'pagos_realizados',
      'turnos',
      'comprobantes_emitidos',
      'whatsapp_logs',
      'auditoria_correcciones'
    ];
    const datos = {};
    for (const t of tablas) {
      datos[t] = await dbAll(`SELECT * FROM ${t}`).catch(() => []);
    }
    const payload = {
      sistema: 'CuidaVet',
      version: '2.1',
      exportado_en: ahoraFechaHoraLocal(),
      db_path: dbPath,
      entorno: {
        tiene_jwt_secret: Boolean(process.env.JWT_SECRET),
        tiene_resend_api_key: Boolean(process.env.RESEND_API_KEY),
        resend_from: process.env.RESEND_FROM || '',
        tiene_smtp: Boolean(process.env.SMTP_USER && process.env.SMTP_PASS),
        tiene_gemini_api_key: Boolean(process.env.GEMINI_API_KEY),
        timezone: APP_TZ
      },
      tablas: datos
    };
    const jsonStr = JSON.stringify(payload, null, 2);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="cuidavet_respaldo_completo_${hoyISO()}.json"`);
    res.send(jsonStr);
  } catch (err) {
    res.status(500).json({ error: 'Error al exportar respaldo completo.' });
  }
});

// Métricas detalladas de uso y rendimiento por veterinaria
app.get('/api/admin/veterinarias/:id/metricas', requerirAuth(['admin']), async (req, res) => {
  try {
    const vetId = Number(req.params.id || 0);
    const vet = await dbGet(
      `SELECT id, nombre_veterinaria, nombre, apellido, usuario, tipo_licencia,
              pago_validado, activo, fecha_vencimiento, creado_en, ultimo_acceso, total_ingresos
       FROM veterinarias WHERE id = ?`,
      [vetId]
    );
    if (!vet) return res.status(404).json({ error: 'Veterinaria no encontrada.' });

    const desde30 = fechaMenosDiasISO(30);

    const [
      pacStat,
      cliStat,
      hcStat,
      hc30Stat,
      prodStat,
      ventaStat,
      venta30Stat,
      turnoStat,
      turno30Stat,
      egrStat,
      cajaStat,
      ccRows,
      fechasActivasRows,
      ultFechaOpRow
    ] = await Promise.all([
      dbGet('SELECT COUNT(*) AS total FROM pacientes WHERE veterinaria_id = ?', [vetId]),
      dbGet('SELECT COUNT(*) AS total FROM clientes WHERE veterinaria_id = ?', [vetId]),
      dbGet(
        `SELECT COUNT(*) AS total,
                COUNT(DISTINCT paciente_id) AS pacientes_unicos,
                COALESCE(SUM(monto_atencion), 0) AS monto_total
         FROM historia_clinica WHERE veterinaria_id = ?`,
        [vetId]
      ),
      dbGet('SELECT COUNT(*) AS total FROM historia_clinica WHERE veterinaria_id = ? AND fecha >= ?', [vetId, desde30]),
      dbGet(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(cantidad), 0) AS unidades_totales,
                SUM(CASE WHEN stock_minimo > 0 AND cantidad <= stock_minimo THEN 1 ELSE 0 END) AS bajo_minimo
         FROM productos WHERE veterinaria_id = ?`,
        [vetId]
      ),
      dbGet(
        `SELECT COUNT(*) AS operaciones,
                COALESCE(SUM(cantidad), 0) AS unidades_vendidas,
                COALESCE(SUM(total), 0) AS monto_total
         FROM ventas WHERE veterinaria_id = ?`,
        [vetId]
      ),
      dbGet(
        `SELECT COUNT(*) AS operaciones, COALESCE(SUM(total), 0) AS monto_total
         FROM ventas WHERE veterinaria_id = ? AND fecha >= ?`,
        [vetId, desde30]
      ),
      dbGet(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN UPPER(estado) = 'PENDIENTE' THEN 1 ELSE 0 END) AS pendientes,
                SUM(CASE WHEN UPPER(estado) = 'VINO' THEN 1 ELSE 0 END) AS asistieron,
                SUM(CASE WHEN UPPER(estado) = 'NO_VINO' THEN 1 ELSE 0 END) AS ausentes
         FROM turnos WHERE veterinaria_id = ?`,
        [vetId]
      ),
      dbGet('SELECT COUNT(*) AS total FROM turnos WHERE veterinaria_id = ? AND fecha >= ?', [vetId, desde30]),
      dbGet('SELECT COUNT(*) AS total, COALESCE(SUM(importe), 0) AS monto_total FROM pagos_realizados WHERE veterinaria_id = ?', [vetId]),
      dbGet('SELECT COUNT(*) AS total, MAX(fecha) AS ultimo_cierre FROM cierres_caja WHERE veterinaria_id = ?', [vetId]),
      dbAll('SELECT cliente_nombre, cliente_telefono, tipo_movimiento, monto FROM cuenta_corriente WHERE veterinaria_id = ?', [vetId]),
      dbAll(
        `SELECT DISTINCT fecha FROM (
           SELECT fecha FROM accesos_veterinaria WHERE veterinaria_id = ? AND fecha >= ?
           UNION SELECT fecha FROM ventas WHERE veterinaria_id = ? AND fecha >= ?
           UNION SELECT fecha FROM historia_clinica WHERE veterinaria_id = ? AND fecha >= ?
           UNION SELECT fecha FROM turnos WHERE veterinaria_id = ? AND fecha >= ?
           UNION SELECT fecha FROM pagos_realizados WHERE veterinaria_id = ? AND fecha >= ?
           UNION SELECT fecha FROM cierres_caja WHERE veterinaria_id = ? AND fecha >= ?
         )`,
        [vetId, desde30, vetId, desde30, vetId, desde30, vetId, desde30, vetId, desde30, vetId, desde30]
      ),
      dbGet(
        `SELECT MAX(fecha) AS ultima_fecha FROM (
           SELECT MAX(fecha) AS fecha FROM ventas WHERE veterinaria_id = ?
           UNION ALL SELECT MAX(fecha) AS fecha FROM historia_clinica WHERE veterinaria_id = ?
           UNION ALL SELECT MAX(fecha) AS fecha FROM turnos WHERE veterinaria_id = ?
           UNION ALL SELECT MAX(fecha) AS fecha FROM pagos_realizados WHERE veterinaria_id = ?
           UNION ALL SELECT MAX(fecha) AS fecha FROM cierres_caja WHERE veterinaria_id = ?
         )`,
        [vetId, vetId, vetId, vetId, vetId]
      )
    ]);

    // Saldos de cuentas corrientes
    const saldosMap = new Map();
    for (const r of ccRows) {
      const k = `${String(r.cliente_nombre || '').trim().toLowerCase()}|${String(r.cliente_telefono || '').trim()}`;
      const prev = saldosMap.get(k) || 0;
      const m = Math.abs(Number(r.monto || 0));
      const esEntrega = /ENTREGA|PAGO/i.test(String(r.tipo_movimiento || ''));
      saldosMap.set(k, esEntrega ? prev - m : prev + m);
    }
    let clientesConDeuda = 0;
    let deudaTotal = 0;
    for (const val of saldosMap.values()) {
      if (val > 0.01) {
        clientesConDeuda++;
        deudaTotal += val;
      }
    }

    const diasActivos30 = fechasActivasRows.filter((x) => x && x.fecha).length;
    let nivelUso = 'Sin uso en los últimos 30 días';
    if (diasActivos30 >= 15) nivelUso = 'Uso frecuente (lo abren casi todos los días)';
    else if (diasActivos30 >= 5) nivelUso = 'Uso regular';
    else if (diasActivos30 >= 1) nivelUso = 'Poco uso reciente';

    res.json({
      veterinaria: vet,
      actividad: {
        ultimo_acceso: vet.ultimo_acceso || null,
        ultima_operacion_fecha: (ultFechaOpRow && ultFechaOpRow.ultima_fecha) || null,
        total_ingresos: Number(vet.total_ingresos || 0),
        dias_activos_30d: diasActivos30,
        nivel_uso: nivelUso
      },
      pacientes: {
        cargados: Number((pacStat && pacStat.total) || 0),
        clientes_registrados: Number((cliStat && cliStat.total) || 0),
        atendidos_unicos: Number((hcStat && hcStat.pacientes_unicos) || 0),
        atenciones_totales: Number((hcStat && hcStat.total) || 0),
        atenciones_30d: Number((hc30Stat && hc30Stat.total) || 0),
        facturado_atenciones: Number((hcStat && hcStat.monto_total) || 0)
      },
      stock_ventas: {
        productos_cargados: Number((prodStat && prodStat.total) || 0),
        unidades_en_stock: Number((prodStat && prodStat.unidades_totales) || 0),
        productos_bajo_minimo: Number((prodStat && prodStat.bajo_minimo) || 0),
        ventas_totales: Number((ventaStat && ventaStat.operaciones) || 0),
        ventas_30d: Number((venta30Stat && venta30Stat.operaciones) || 0),
        unidades_vendidas: Number((ventaStat && ventaStat.unidades_vendidas) || 0),
        facturado_ventas: Number((ventaStat && ventaStat.monto_total) || 0),
        facturado_ventas_30d: Number((venta30Stat && venta30Stat.monto_total) || 0)
      },
      turnos: {
        totales: Number((turnoStat && turnoStat.total) || 0),
        ultimos_30d: Number((turno30Stat && turno30Stat.total) || 0),
        pendientes: Number((turnoStat && turnoStat.pendientes) || 0),
        asistieron: Number((turnoStat && turnoStat.asistieron) || 0),
        ausentes: Number((turnoStat && turnoStat.ausentes) || 0)
      },
      administracion: {
        cierres_caja: Number((cajaStat && cajaStat.total) || 0),
        ultimo_cierre_caja: (cajaStat && cajaStat.ultimo_cierre) || null,
        egresos_cargados: Number((egrStat && egrStat.total) || 0),
        monto_egresos: Number((egrStat && egrStat.monto_total) || 0),
        movimientos_cta_cte: ccRows.length,
        clientes_con_deuda: clientesConDeuda,
        deuda_pendiente: Math.round(deudaTotal * 100) / 100
      }
    });
  } catch (err) {
    console.error('Error calculando métricas:', err);
    res.status(500).json({ error: 'Error al calcular métricas de la veterinaria.' });
  }
});

// ================= SUPERUSUARIO: CORRECCIÓN AUDITADA DE MOVIMIENTOS =================

app.get('/api/admin/veterinarias/:id/movimientos', requerirAuth(['admin']), async (req, res) => {
  try {
    const vetId = Number(req.params.id || 0);
    const fecha = String(req.query.fecha || '').trim();
    const vet = await dbGet('SELECT id, nombre_veterinaria FROM veterinarias WHERE id = ?', [vetId]);
    if (!vet) return res.status(404).json({ error: 'Veterinaria no encontrada.' });

    let sqlHc = `
      SELECT hc.*, p.nombre_mascota, p.dueno_nombre, p.dueno_telefono
      FROM historia_clinica hc
      LEFT JOIN pacientes p ON p.id = hc.paciente_id
      WHERE hc.veterinaria_id = ?
    `;
    let sqlV = 'SELECT * FROM ventas WHERE veterinaria_id = ?';
    const pHc = [vetId];
    const pV = [vetId];

    if (fecha) {
      sqlHc += ' AND hc.fecha = ?';
      sqlV += ' AND fecha = ?';
      pHc.push(fecha);
      pV.push(fecha);
    }
    sqlHc += ' ORDER BY hc.fecha DESC, hc.id DESC LIMIT 60';
    sqlV += ' ORDER BY fecha DESC, id DESC LIMIT 60';

    const [atenciones, ventas, auditoria] = await Promise.all([
      dbAll(sqlHc, pHc),
      dbAll(sqlV, pV),
      dbAll('SELECT * FROM auditoria_correcciones WHERE veterinaria_id = ? ORDER BY id DESC LIMIT 40', [vetId])
    ]);

    res.json({ veterinaria: vet, atenciones, ventas, auditoria });
  } catch (err) {
    console.error('Error listando movimientos admin:', err);
    res.status(500).json({ error: 'Error al consultar movimientos de la veterinaria.' });
  }
});

app.patch('/api/admin/veterinarias/:id/historia/:hcId/cobro', requerirAuth(['admin']), async (req, res) => {
  try {
    const vetId = Number(req.params.id || 0);
    const hcId = Number(req.params.hcId || 0);
    const b = req.body || {};
    const nuevoCobro = String(b.cobrado_en || '').toUpperCase();
    const motivo = String(b.motivo || '').trim() || 'Corrección solicitada por la veterinaria';

    if (!['NO_COBRADO', 'EFECTIVO', 'TRANSFERENCIA', 'CUENTA_CORRIENTE'].includes(nuevoCobro)) {
      return res.status(400).json({ error: 'Método de cobro inválido.' });
    }

    const hc = await dbGet(
      `SELECT hc.*, p.nombre_mascota, p.dueno_nombre, p.dueno_telefono
       FROM historia_clinica hc
       LEFT JOIN pacientes p ON p.id = hc.paciente_id
       WHERE hc.id = ? AND hc.veterinaria_id = ?`,
      [hcId, vetId]
    );
    if (!hc) return res.status(404).json({ error: 'Atención clínica no encontrada.' });

    const cobroAnterior = String(hc.cobrado_en || 'NO_COBRADO').toUpperCase();
    const montoAnterior = Number(hc.monto_atencion || 0);
    const nuevoMonto = b.monto_atencion !== undefined ? Math.max(0, Number(b.monto_atencion || 0)) : montoAnterior;

    if (cobroAnterior === nuevoCobro && Math.abs(montoAnterior - nuevoMonto) < 0.01) {
      return res.status(400).json({ error: 'No hubo cambios respecto al estado actual.' });
    }

    const cliNombre = String(hc.dueno_nombre || 'Cliente').trim();
    const cliTel = String(hc.dueno_telefono || '').trim();
    const descMasc = `${hc.nombre_mascota || 'Paciente'} (${hc.tipo_registro || 'Atención'})`;

    await dbRun('BEGIN TRANSACTION');
    try {
      await dbRun(
        'UPDATE historia_clinica SET cobrado_en = ?, monto_atencion = ? WHERE id = ? AND veterinaria_id = ?',
        [nuevoCobro, nuevoMonto, hcId, vetId]
      );

      // Si antes estaba en Cuenta Corriente y ahora pasó a otro método, quitar el cargo correspondiente
      if (cobroAnterior === 'CUENTA_CORRIENTE' && nuevoCobro !== 'CUENTA_CORRIENTE') {
        await dbRun(
          `DELETE FROM cuenta_corriente
           WHERE id = (
             SELECT id FROM cuenta_corriente
             WHERE veterinaria_id = ? AND fecha = ? AND tipo_movimiento = 'CARGO_ATENCION'
               AND lower(trim(cliente_nombre)) = lower(trim(?))
               AND ABS(monto - ?) < 0.05
             ORDER BY id DESC LIMIT 1
           )`,
          [vetId, hc.fecha, cliNombre, montoAnterior]
        );
      }

      // Si antes NO estaba en Cuenta Corriente y ahora pasa a Cuenta Corriente, crear cargo
      if (cobroAnterior !== 'CUENTA_CORRIENTE' && nuevoCobro === 'CUENTA_CORRIENTE' && nuevoMonto > 0) {
        const cliObj = await asegurarCliente(vetId, cliNombre, cliTel);
        await dbRun(
          `INSERT INTO cuenta_corriente
            (veterinaria_id, cliente_id, fecha, cliente_nombre, cliente_telefono, tipo_movimiento, concepto, monto)
           VALUES (?, ?, ?, ?, ?, 'CARGO_ATENCION', ?, ?)`,
          [vetId, cliObj ? cliObj.id : null, hc.fecha, cliNombre, cliTel, `${hc.tipo_registro}: ${hc.nombre_mascota || ''}`, nuevoMonto]
        );
      }

      // Si sigue en Cuenta Corriente pero cambió el monto, actualizar el cargo
      if (cobroAnterior === 'CUENTA_CORRIENTE' && nuevoCobro === 'CUENTA_CORRIENTE' && Math.abs(montoAnterior - nuevoMonto) >= 0.01) {
        await dbRun(
          `UPDATE cuenta_corriente SET monto = ?
           WHERE id = (
             SELECT id FROM cuenta_corriente
             WHERE veterinaria_id = ? AND fecha = ? AND tipo_movimiento = 'CARGO_ATENCION'
               AND lower(trim(cliente_nombre)) = lower(trim(?))
               AND ABS(monto - ?) < 0.05
             ORDER BY id DESC LIMIT 1
           )`,
          [nuevoMonto, vetId, hc.fecha, cliNombre, montoAnterior]
        );
      }

      const cambioTxt = `Cobro: ${cobroAnterior} ($${montoAnterior}) → ${nuevoCobro} ($${nuevoMonto})`;
      const ahora = ahoraFechaHoraLocal();
      await dbRun(
        `INSERT INTO auditoria_correcciones
          (veterinaria_id, admin_usuario, tipo_entidad, entidad_id, fecha_movimiento, descripcion, cambio_resumen, motivo, creado_en)
         VALUES (?, ?, 'HISTORIA_CLINICA', ?, ?, ?, ?, ?, ?)`,
        [vetId, req.authUser.usuario, hcId, hc.fecha, `${cliNombre} — ${descMasc}`, cambioTxt, motivo, ahora]
      );

      await dbRun('COMMIT');
      res.json({ ok: true, mensaje: 'Atención corregida y registrada en auditoría.', cambio: cambioTxt });
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      throw innerErr;
    }
  } catch (err) {
    console.error('Error corrigiendo atención:', err);
    res.status(500).json({ error: 'Error al corregir el cobro de la atención.' });
  }
});

app.patch('/api/admin/veterinarias/:id/ventas/:ventaId/pago', requerirAuth(['admin']), async (req, res) => {
  try {
    const vetId = Number(req.params.id || 0);
    const ventaId = Number(req.params.ventaId || 0);
    const b = req.body || {};
    const nuevoPago = String(b.forma_pago || '').toUpperCase();
    const motivo = String(b.motivo || '').trim() || 'Corrección solicitada por la veterinaria';

    if (!['EFECTIVO', 'TRANSFERENCIA', 'CUENTA_CORRIENTE'].includes(nuevoPago)) {
      return res.status(400).json({ error: 'Forma de pago inválida.' });
    }

    const v = await dbGet('SELECT * FROM ventas WHERE id = ? AND veterinaria_id = ?', [ventaId, vetId]);
    if (!v) return res.status(404).json({ error: 'Venta no encontrada.' });

    const pagoAnterior = String(v.forma_pago || 'EFECTIVO').toUpperCase();
    if (pagoAnterior === nuevoPago) {
      return res.status(400).json({ error: 'La venta ya tiene ese medio de pago.' });
    }

    const cliNombre = String(v.cliente_nombre || 'Consumidor final').trim();
    const cliTel = String(v.cliente_telefono || '').trim();
    const total = Number(v.total || 0);

    await dbRun('BEGIN TRANSACTION');
    try {
      await dbRun('UPDATE ventas SET forma_pago = ? WHERE id = ? AND veterinaria_id = ?', [nuevoPago, ventaId, vetId]);

      if (pagoAnterior === 'CUENTA_CORRIENTE' && nuevoPago !== 'CUENTA_CORRIENTE') {
        await dbRun(
          `DELETE FROM cuenta_corriente
           WHERE id = (
             SELECT id FROM cuenta_corriente
             WHERE veterinaria_id = ? AND fecha = ? AND tipo_movimiento = 'CARGO_PRODUCTO'
               AND lower(trim(cliente_nombre)) = lower(trim(?))
               AND ABS(monto - ?) < 0.05
             ORDER BY id DESC LIMIT 1
           )`,
          [vetId, v.fecha, cliNombre, total]
        );
      }

      if (pagoAnterior !== 'CUENTA_CORRIENTE' && nuevoPago === 'CUENTA_CORRIENTE' && total > 0) {
        const cliObj = await asegurarCliente(vetId, cliNombre, cliTel);
        await dbRun(
          `INSERT INTO cuenta_corriente
            (veterinaria_id, cliente_id, fecha, cliente_nombre, cliente_telefono, tipo_movimiento, concepto, monto)
           VALUES (?, ?, ?, ?, ?, 'CARGO_PRODUCTO', ?, ?)`,
          [vetId, cliObj ? cliObj.id : null, v.fecha, cliNombre, cliTel, `${v.cantidad}x ${v.producto_nombre}`, total]
        );
      }

      const cambioTxt = `Medio de pago: ${pagoAnterior} → ${nuevoPago} ($${total})`;
      const ahora = ahoraFechaHoraLocal();
      await dbRun(
        `INSERT INTO auditoria_correcciones
          (veterinaria_id, admin_usuario, tipo_entidad, entidad_id, fecha_movimiento, descripcion, cambio_resumen, motivo, creado_en)
         VALUES (?, ?, 'VENTA', ?, ?, ?, ?, ?, ?)`,
        [vetId, req.authUser.usuario, ventaId, v.fecha, `${cliNombre} — ${v.cantidad}x ${v.producto_nombre}`, cambioTxt, motivo, ahora]
      );

      await dbRun('COMMIT');
      res.json({ ok: true, mensaje: 'Venta corregida y registrada en auditoría.', cambio: cambioTxt });
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      throw innerErr;
    }
  } catch (err) {
    console.error('Error corrigiendo venta:', err);
    res.status(500).json({ error: 'Error al corregir la forma de pago de la venta.' });
  }
});

// Historial visible para la veterinaria de correcciones hechas por el Administrador
app.get('/api/vet/:vetId/auditoria', requerirVetAcceso, async (req, res) => {
  try {
    const rows = await dbAll(
      'SELECT * FROM auditoria_correcciones WHERE veterinaria_id = ? ORDER BY id DESC LIMIT 30',
      [Number(req.params.vetId)]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al consultar historial de correcciones.' });
  }
});

// ================= PANEL VETERINARIA =================

// 1. Resumen del día ("Mi Veterinaria")
app.get('/api/vet/:vetId/resumen-hoy', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const fecha = String(req.query.fecha || hoyISO());
    const [turnosHoy, movData] = await Promise.all([
      dbAll('SELECT * FROM turnos WHERE veterinaria_id = ? AND fecha = ? ORDER BY hora ASC', [vetId, fecha]),
      construirMovimientosDia(vetId, fecha)
    ]);

    res.json({
      fecha,
      turnos: turnosHoy,
      resumen: {
        total_vendido: movData.total_vendido,
        total_neto: movData.total_neto,
        cobrado_efectivo: movData.efectivo,
        cobrado_transferencia: movData.transferencia,
        en_cuenta_corriente: movData.cuenta_corriente,
        entregas_cta_cte_hoy: movData.entregas_cta_cte_hoy,
        egresos_efectivo: movData.egresos_efectivo,
        egresos_transferencia: movData.egresos_transferencia,
        total_egresos: movData.total_egresos,
        pagos_cta_cte: movData.pagos_cta_cte
      },
      detalles: movData.detalles
    });
  } catch (err) {
    console.error('Error en resumen-hoy:', err);
    res.status(500).json({ error: 'Error al cargar el resumen del día.' });
  }
});

// 2. Egresos y pagos realizados
async function listarEgresos(req, res) {
  try {
    const vetId = Number(req.params.vetId);
    const { fecha, desde, hasta, medio } = req.query;
    let sql = 'SELECT * FROM pagos_realizados WHERE veterinaria_id = ?';
    const params = [vetId];

    if (desde && hasta) {
      sql += ' AND fecha >= ? AND fecha <= ?';
      params.push(String(desde), String(hasta));
    } else {
      sql += ' AND fecha = ?';
      params.push(String(fecha || hoyISO()));
    }

    if (medio && String(medio).toUpperCase() !== 'TODOS') {
      sql += ' AND UPPER(forma_pago) = ?';
      params.push(String(medio).toUpperCase());
    }

    sql += ' ORDER BY id DESC';
    const lista = await dbAll(sql, params);
    const totalEfectivo = lista
      .filter((x) => String(x.forma_pago || '').toUpperCase() !== 'TRANSFERENCIA')
      .reduce((acc, x) => acc + Math.abs(Number(x.importe || 0)), 0);
    const totalTransferencia = lista
      .filter((x) => String(x.forma_pago || '').toUpperCase() === 'TRANSFERENCIA')
      .reduce((acc, x) => acc + Math.abs(Number(x.importe || 0)), 0);

    res.json({
      fecha: fecha || hoyISO(),
      egresos: lista,
      pagos: lista,
      totales: {
        efectivo: totalEfectivo,
        transferencia: totalTransferencia,
        total: totalEfectivo + totalTransferencia
      }
    });
  } catch (err) {
    res.status(500).json({ error: 'Error al consultar egresos.' });
  }
}

async function crearEgreso(req, res) {
  try {
    const vetId = Number(req.params.vetId);
    const b = req.body || {};
    const desc = String(b.destinatario || b.concepto || b.detalle || '').trim();
    const comp = String(b.factura || b.comprobante || 'Factura').trim();
    const val = Number(b.importe ?? b.monto);
    const rawMedio = String(b.forma_pago || b.medio || 'EFECTIVO').toUpperCase();
    const mPago = rawMedio === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'EFECTIVO';
    const fEgreso = String(b.fecha || hoyISO()).trim();

    if (!desc) return res.status(400).json({ error: 'Indicá el concepto o destinatario del egreso.' });
    if (!Number.isFinite(val) || val <= 0) return res.status(400).json({ error: 'Indicá un monto válido mayor a 0.' });

    const r = await dbRun(
      'INSERT INTO pagos_realizados (veterinaria_id, fecha, destinatario, factura, importe, forma_pago, archivo_nombre, archivo_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        vetId,
        fEgreso,
        desc,
        comp,
        val,
        mPago,
        String(b.archivo_nombre || '').slice(0, 180),
        String(b.archivo_data || '').slice(0, 4500000)
      ]
    );
    const obj = {
      id: r.lastID,
      veterinaria_id: vetId,
      fecha: fEgreso,
      destinatario: desc,
      factura: comp,
      importe: val,
      forma_pago: mPago,
      archivo_nombre: String(b.archivo_nombre || '')
    };
    res.status(201).json({ id: r.lastID, egreso: obj, pago: obj });
  } catch (err) {
    res.status(500).json({ error: 'Error al registrar el egreso.' });
  }
}

// Analizar factura de proveedor (PDF digital o foto con Gemini Vision si GEMINI_API_KEY está configurada)
app.post('/api/vet/:vetId/facturas-compra/analizar', requerirVetAcceso, async (req, res) => {
  try {
    const b = req.body || {};
    const dataUrl = String(b.archivo_data || '');
    const nombre = String(b.archivo_nombre || 'factura').trim();
    const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/s);
    if (!m) {
      return res.status(400).json({ error: 'Adjuntá un archivo PDF o imagen válido.' });
    }
    const mimeType = m[1].toLowerCase();
    const base64Data = m[2];
    const buf = Buffer.from(base64Data, 'base64');

    const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
    if (geminiKey) {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { inline_data: { mime_type: mimeType, data: base64Data } },
                {
                  text: 'Extraé de esta factura/remito de proveedor un JSON estricto con este formato: {"proveedor":"","factura_nro":"","fecha":"YYYY-MM-DD","total":0,"items":[{"nombre":"","cantidad":1,"precio_unitario":0}]}. Ignorá anotaciones manuscritas hechas a mano al costado y usá únicamente los datos impresos de la tabla (Descripción, Cantidad y Precio Unitario). Usá números sin símbolos para cantidades y precios. Devolvé SOLO JSON válido.'
                }
              ]
            }],
            generationConfig: { responseMimeType: 'application/json' }
          })
        }
      );
      if (resp.ok) {
        const j = await resp.json();
        const rawTxt = j?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const parsed = JSON.parse(rawTxt);
        return res.json({ ok: true, modo: 'IA_VISION', ...parsed });
      }
      const errTxt = await resp.text().catch(() => '');
      console.error('Error Gemini Vision:', resp.status, errTxt.slice(0, 300));
    }

    // Fallback gratuito sin IA para PDFs digitales (facturas electrónicas ARCA de proveedores)
    if (mimeType.includes('pdf') || nombre.toLowerCase().endsWith('.pdf')) {
      const { PDFParse } = require('pdf-parse');
      const parser = new PDFParse({ data: buf });
      const textRes = await parser.getText();
      const texto = String((textRes && textRes.text) || '');
      const lineas = texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

      const items = [];
      for (const ln of lineas) {
        // Busca líneas típicas de detalle con cantidad y precios al final (ej: "Alimento Perro 15kg 2 35000.00 70000.00")
        const match = ln.match(/^(.{4,75}?)\s+(\d+(?:[.,]\d+)?)\s+(?:unidades|u\.|un|kg|bolsas?)?\s*\$?\s*(\d[\d.,]*)\s+(?:\d+(?:[.,]\d+)?\s+){0,2}\$?\s*(\d[\d.,]*)$/i);
        if (match) {
          const normNum = (s) => {
            const clean = String(s).replace(/\./g, '').replace(',', '.');
            return parseFloat(clean) || 0;
          };
          const desc = match[1].trim();
          const cant = parseFloat(match[2].replace(',', '.')) || 1;
          const pUnit = normNum(match[3]);
          if (desc && pUnit > 0 && !/subtotal|total|importe|iva/i.test(desc)) {
            items.push({ nombre: desc, cantidad: cant, precio_unitario: pUnit });
          }
        }
      }

      const totMatch = texto.match(/(?:Importe Total|TOTAL)\s*:?\s*\$?\s*(\d[\d.,]*)/i);
      const total = totMatch ? (parseFloat(totMatch[1].replace(/\./g, '').replace(',', '.')) || 0) : 0;
      const compMatch = texto.match(/Punto de Venta\s*:?\s*(\d+)\s*Comp\.?\s*Nro\s*:?\s*(\d+)/i);
      const factura_nro = compMatch ? `${compMatch[1].padStart(5, '0')}-${compMatch[2].padStart(8, '0')}` : '';

      return res.json({
        ok: true,
        modo: 'PDF_LOCAL',
        proveedor: lineas[0] && !/ORIGINAL|DUPLICADO|FACTURA/i.test(lineas[0]) ? lineas[0] : '',
        factura_nro,
        total,
        items,
        aviso: items.length
          ? `Se detectaron ${items.length} ítem(s) en el PDF. Revisalos antes de sumar al stock.`
          : 'PDF adjuntado. No se detectaron líneas tabulares automáticas; podés cargar los ítems manualmente abajo.'
      });
    }

    return res.json({
      ok: true,
      modo: 'MANUAL_IMAGEN',
      items: [],
      aviso: 'Foto adjuntada al egreso. Para lectura automática de fotos de papel activá GEMINI_API_KEY en Railway, o seleccioná los productos abajo para sumarlos al stock.'
    });
  } catch (err) {
    console.error('Error analizando factura:', err);
    res.status(500).json({ error: 'No se pudo analizar el archivo adjunto.' });
  }
});

// Aplicar reposición / alta masiva de stock desde una compra/egreso
app.post('/api/vet/:vetId/stock/aplicar-compra', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
    if (!items.length) return res.status(400).json({ error: 'Agregá al menos un producto para actualizar el stock.' });

    let actualizados = 0;
    let creados = 0;
    await dbRun('BEGIN TRANSACTION');
    try {
      for (const it of items) {
        const cant = parseInt(it.cantidad || 0, 10) || 0;
        if (!(cant > 0)) continue;
        const pCompra = Math.max(0, Number(it.precio_compra || 0) || 0);
        const pVenta = Math.max(0, Number(it.precio_venta || 0) || 0);

        if (it.producto_id) {
          const r = await dbRun(
            `UPDATE productos
             SET cantidad = cantidad + ?,
                 precio_compra = CASE WHEN ? > 0 THEN ? ELSE precio_compra END,
                 precio_venta = CASE WHEN ? > 0 THEN ? ELSE precio_venta END
             WHERE id = ? AND veterinaria_id = ?`,
            [cant, pCompra, pCompra, pVenta, pVenta, Number(it.producto_id), vetId]
          );
          if (r.changes > 0) actualizados++;
        } else if (String(it.nombre_nuevo || '').trim()) {
          await dbRun(
            `INSERT INTO productos
              (veterinaria_id, nombre, presentacion, categoria, marca, precio_compra, precio_venta, cantidad, stock_minimo)
             VALUES (?, ?, '', ?, '', ?, ?, ?, ?)`,
            [
              vetId,
              String(it.nombre_nuevo).trim(),
              String(it.categoria || 'General').trim(),
              pCompra,
              pVenta,
              cant,
              parseInt(it.stock_minimo || 0, 10) || 0
            ]
          );
          creados++;
        }
      }
      await dbRun('COMMIT');
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      throw innerErr;
    }

    res.json({ ok: true, actualizados, creados, mensaje: `Stock actualizado: ${actualizados} producto(s) repuestos, ${creados} nuevo(s).` });
  } catch (err) {
    console.error('Error aplicando compra al stock:', err);
    res.status(500).json({ error: 'Error al aplicar la compra al stock.' });
  }
});

app.get('/api/vet/:vetId/egresos', requerirVetAcceso, listarEgresos);
app.post('/api/vet/:vetId/egresos', requerirVetAcceso, crearEgreso);
app.delete('/api/vet/:vetId/egresos/:egresoId', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const egresoId = Number(req.params.egresoId);
    const r = await dbRun('DELETE FROM pagos_realizados WHERE id = ? AND veterinaria_id = ?', [egresoId, vetId]);
    if (r.changes === 0) return res.status(404).json({ error: 'Egreso no encontrado.' });
    res.json({ ok: true, eliminado: egresoId });
  } catch (err) {
    res.status(500).json({ error: 'Error al eliminar el egreso.' });
  }
});

app.get('/api/vet/:vetId/pagos', requerirVetAcceso, listarEgresos);
app.post('/api/vet/:vetId/pagos', requerirVetAcceso, crearEgreso);

// 3. Clientes
app.get('/api/vet/:vetId/clientes', requerirVetAcceso, async (req, res) => {
  try {
    const rows = await dbAll(
      'SELECT * FROM clientes WHERE veterinaria_id = ? ORDER BY codigo_numero ASC, id ASC',
      [Number(req.params.vetId)]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al cargar clientes.' });
  }
});

app.post('/api/vet/:vetId/clientes', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const { nombre, telefono, email, direccion } = req.body || {};
    if (!String(nombre || '').trim()) {
      return res.status(400).json({ error: 'Ingresá el nombre del cliente.' });
    }
    const cli = await asegurarCliente(vetId, nombre, telefono);
    if (email || direccion) {
      await dbRun(
        "UPDATE clientes SET email = COALESCE(NULLIF(?, ''), email), direccion = COALESCE(NULLIF(?, ''), direccion) WHERE id = ?",
        [String(email || '').trim(), String(direccion || '').trim(), cli.id]
      );
    }
    const actualizado = await dbGet('SELECT * FROM clientes WHERE id = ?', [cli.id]);
    res.status(201).json(actualizado || cli);
  } catch (err) {
    res.status(500).json({ error: 'No se pudo guardar el cliente.' });
  }
});

// 4. Pacientes + Historia Clínica
app.get('/api/vet/:vetId/pacientes', requerirVetAcceso, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = await dbAll(
      `SELECT p.*, c.codigo_cliente
       FROM pacientes p
       LEFT JOIN clientes c ON c.id = p.cliente_id
       WHERE p.veterinaria_id = ?
       ORDER BY p.codigo_numero DESC`,
      [Number(req.params.vetId)]
    );
    if (!q) return res.json(rows);
    const filtrados = rows.filter(
      (p) =>
        String(p.codigo_numero).includes(q) ||
        (p.codigo_cliente || '').toLowerCase().includes(q) ||
        (p.nombre_mascota || '').toLowerCase().includes(q) ||
        (p.dueno_nombre || '').toLowerCase().includes(q) ||
        (p.dueno_telefono || '').toLowerCase().includes(q) ||
        (p.tipo_mascota || '').toLowerCase().includes(q)
    );
    res.json(filtrados);
  } catch (err) {
    res.status(500).json({ error: 'Error al listar pacientes.' });
  }
});

app.post('/api/vet/:vetId/pacientes', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const { nombre_mascota, tipo_mascota, raza, edad, peso, dueno_nombre, dueno_telefono } = req.body || {};
    if (!nombre_mascota || !tipo_mascota || !dueno_nombre || !dueno_telefono) {
      return res.status(400).json({ error: 'Completá mascota, tipo, dueño y teléfono.' });
    }

    const cli = await asegurarCliente(vetId, dueno_nombre, dueno_telefono);
    const row = await dbGet(
      'SELECT COALESCE(MAX(codigo_numero), 0) + 1 AS siguiente FROM pacientes WHERE veterinaria_id = ?',
      [vetId]
    );
    const codigo = row.siguiente;

    const r = await dbRun(
      `INSERT INTO pacientes
        (veterinaria_id, cliente_id, codigo_numero, nombre_mascota, tipo_mascota, raza, edad, peso, dueno_nombre, dueno_telefono)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        vetId,
        cli ? cli.id : null,
        codigo,
        nombre_mascota.trim(),
        tipo_mascota.trim(),
        (raza || '').trim(),
        (edad || '').trim(),
        (peso || '').trim(),
        dueno_nombre.trim(),
        dueno_telefono.trim()
      ]
    );

    res.status(201).json({
      id: r.lastID,
      codigo_numero: codigo,
      codigo_cliente: cli ? cli.codigo_cliente : null
    });
  } catch (err) {
    console.error('Error creando paciente:', err);
    res.status(500).json({ error: 'Error al guardar paciente.' });
  }
});

async function eliminarPaciente(req, res) {
  try {
    const id = Number(req.params.id);
    const check = await obtenerRecursoPropio('pacientes', id, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    await dbRun('BEGIN TRANSACTION');
    try {
      await dbRun('DELETE FROM historia_clinica WHERE paciente_id = ? AND veterinaria_id = ?', [id, check.row.veterinaria_id]);
      await dbRun('DELETE FROM pacientes WHERE id = ? AND veterinaria_id = ?', [id, check.row.veterinaria_id]);
      await dbRun('COMMIT');
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      throw innerErr;
    }

    res.json({ ok: true, eliminado: id });
  } catch (err) {
    res.status(500).json({ error: 'Error al eliminar el paciente.' });
  }
}

app.delete('/api/pacientes/:id', requerirVetAcceso, eliminarPaciente);
app.delete('/api/vet/:vetId/pacientes/:id', requerirVetAcceso, eliminarPaciente);

app.get('/api/pacientes/:pacienteId/historia', requerirVetAcceso, async (req, res) => {
  try {
    const pacId = Number(req.params.pacienteId);
    const check = await obtenerRecursoPropio('pacientes', pacId, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    const rows = await dbAll(
      'SELECT * FROM historia_clinica WHERE paciente_id = ? AND veterinaria_id = ? ORDER BY fecha DESC, id DESC',
      [pacId, check.row.veterinaria_id]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al cargar historia clínica.' });
  }
});

app.post('/api/pacientes/:pacienteId/historia', requerirVetAcceso, async (req, res) => {
  try {
    const pacId = Number(req.params.pacienteId);
    const check = await obtenerRecursoPropio('pacientes', pacId, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    const pac = check.row;
    const { fecha, tipo_registro, detalle, monto_atencion, cobrado_en, peso_actualizado } = req.body || {};
    if (!detalle || !tipo_registro) {
      return res.status(400).json({ error: 'Completá tipo de registro y detalle.' });
    }

    const fechaReg = fecha || hoyISO();
    const monto = Number(monto_atencion || 0);
    const cobro = normalizarMedioPago(cobrado_en, true);

    await dbRun('BEGIN TRANSACTION');
    let insId = null;
    try {
      const ins = await dbRun(
        `INSERT INTO historia_clinica
          (veterinaria_id, paciente_id, fecha, tipo_registro, detalle, monto_atencion, cobrado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [pac.veterinaria_id, pacId, fechaReg, String(tipo_registro).trim(), String(detalle).trim(), monto, cobro]
      );
      insId = ins.lastID;

      if (peso_actualizado && String(peso_actualizado).trim()) {
        await dbRun('UPDATE pacientes SET peso = ? WHERE id = ?', [String(peso_actualizado).trim(), pacId]);
      }

      if (monto > 0 && cobro === 'CUENTA_CORRIENTE') {
        const cli = await asegurarCliente(pac.veterinaria_id, pac.dueno_nombre, pac.dueno_telefono);
        await dbRun(
          `INSERT INTO cuenta_corriente
            (veterinaria_id, cliente_id, fecha, cliente_nombre, cliente_telefono, tipo_movimiento, concepto, monto)
           VALUES (?, ?, ?, ?, ?, 'CARGO_ATENCION', ?, ?)`,
          [
            pac.veterinaria_id,
            cli ? cli.id : (pac.cliente_id || null),
            fechaReg,
            pac.dueno_nombre,
            pac.dueno_telefono,
            `${tipo_registro} - ${pac.nombre_mascota}: ${String(detalle).trim()}`,
            monto
          ]
        );
      }

      await dbRun('COMMIT');
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      throw innerErr;
    }

    res.status(201).json({ id: insId, mensaje: 'Registro agregado a historia clínica.' });
  } catch (err) {
    console.error('Error en historia clínica:', err);
    res.status(500).json({ error: 'Error al guardar en historia clínica.' });
  }
});

async function emitirComprobanteMovimiento({
  tabla,
  registroId,
  vetId,
  esFiscal,
  fecha,
  monto,
  receptorNombre,
  receptorDoc,
  receptorCondIva,
  medioPago,
  conceptoItem,
  comprobanteIdActual
}) {
  if (comprobanteIdActual) {
    const existente = await dbGet('SELECT * FROM comprobantes_emitidos WHERE id = ? AND veterinaria_id = ?', [
      comprobanteIdActual,
      vetId
    ]);
    if (existente && (!esFiscal || existente.es_fiscal)) {
      return { comprobante: existente, ya_existia: true };
    }
  }

  const vetInfo = await dbGet('SELECT * FROM veterinarias WHERE id = ?', [vetId]);
  const cfgVet = await dbGet('SELECT * FROM config_veterinaria WHERE veterinaria_id = ?', [vetId]);

  if (esFiscal) {
    if (vetInfo && vetInfo.pais && vetInfo.pais !== 'AR') {
      const err = new Error('La facturación electrónica ARCA solo está habilitada para Argentina. En tu país se emite Comprobante X.');
      err.statusCode = 400;
      throw err;
    }
    if (!cfgVet || !cfgVet.cuit || !validarCuit(cfgVet.cuit)) {
      const err = new Error('Para emitir Factura Electrónica primero configurá el CUIT y datos fiscales en "Configuración".');
      err.statusCode = 400;
      throw err;
    }
    const tieneCertDirecto = Boolean(String(cfgVet.afip_cert || '').trim() && String(cfgVet.afip_key || '').trim());
    if (
      String(cfgVet.afip_entorno || 'HOMOLOGACION').toUpperCase() === 'PRODUCCION' &&
      !tieneCertDirecto &&
      !String(cfgVet.afip_api_url || '').trim() &&
      String(cfgVet.caea_contingencia || '').replace(/\D+/g, '').length !== 14
    ) {
      const err = new Error('Falta configurar el Certificado (.crt) y Clave (.key) de ARCA en Producción.');
      err.statusCode = 400;
      throw err;
    }
  }

  const comprobante = await emitirComprobante({
    vet: vetInfo,
    config: cfgVet,
    datos: {
      fecha,
      es_fiscal: esFiscal,
      importe_total: monto,
      receptor_nombre: receptorNombre || 'Consumidor final',
      receptor_doc: receptorDoc || '',
      receptor_condicion_iva: receptorCondIva || 'CONSUMIDOR_FINAL',
      medio_pago: medioPago,
      items: [{ nombre: conceptoItem, cantidad: 1, precio_unitario: monto, subtotal: monto }]
    },
    dbGet,
    dbRun
  });

  await dbRun(`UPDATE ${tabla} SET comprobante_id = ? WHERE id = ? AND veterinaria_id = ?`, [
    comprobante.id,
    registroId,
    vetId
  ]);

  return { comprobante, ya_existia: false };
}

app.put('/api/historia/:id', requerirVetAcceso, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const check = await obtenerRecursoPropio('historia_clinica', id, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    const actual = check.row;
    const b = req.body || {};
    const fecha = String(b.fecha || actual.fecha || hoyISO()).trim();
    const tipo = String(b.tipo_registro || actual.tipo_registro || 'Control').trim();
    const detalle = String(b.detalle !== undefined ? b.detalle : actual.detalle || '').trim();
    if (!detalle || !tipo) {
      return res.status(400).json({ error: 'Completá tipo de registro y detalle.' });
    }

    await dbRun(
      'UPDATE historia_clinica SET fecha = ?, tipo_registro = ?, detalle = ? WHERE id = ? AND veterinaria_id = ?',
      [fecha, tipo, detalle, id, actual.veterinaria_id]
    );
    res.json({ ok: true, mensaje: 'Registro clínico actualizado.' });
  } catch (err) {
    res.status(500).json({ error: 'Error al editar el registro de historia clínica.' });
  }
});

app.post('/api/historia/:id/comprobante', requerirVetAcceso, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const check = await obtenerRecursoPropio('historia_clinica', id, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    const hc = check.row;
    const cobro = String(hc.cobrado_en || '').toUpperCase();
    const monto = Number(hc.monto_atencion || 0);
    if (!['EFECTIVO', 'TRANSFERENCIA'].includes(cobro) || !(monto > 0)) {
      return res.status(400).json({ error: 'Solo se pueden emitir comprobantes de atenciones cobradas en Efectivo o Transferencia con monto mayor a $0.' });
    }

    const pac = await dbGet('SELECT * FROM pacientes WHERE id = ?', [hc.paciente_id]);
    const b = req.body || {};
    const esFiscal = String(b.tipo_comprobante || '').toUpperCase() === 'FACTURA';

    const out = await emitirComprobanteMovimiento({
      tabla: 'historia_clinica',
      registroId: hc.id,
      vetId: hc.veterinaria_id,
      esFiscal,
      fecha: hc.fecha || hoyISO(),
      monto,
      receptorNombre: (pac && pac.dueno_nombre) || 'Consumidor final',
      receptorDoc: b.receptor_doc || '',
      receptorCondIva: b.receptor_condicion_iva || 'CONSUMIDOR_FINAL',
      medioPago: cobro,
      conceptoItem: `${hc.tipo_registro || 'Atención'}${pac ? ` - ${pac.nombre_mascota}` : ''}: ${hc.detalle || ''}`,
      comprobanteIdActual: hc.comprobante_id
    });

    res.json({ ok: true, ...out });
  } catch (err) {
    if (err && err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    console.error('Error emitiendo comprobante de atención:', err);
    res.status(500).json({ error: 'No se pudo emitir el comprobante de la atención.' });
  }
});

app.post('/api/cuenta-corriente/:id/comprobante', requerirVetAcceso, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const check = await obtenerRecursoPropio('cuenta_corriente', id, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    const mov = check.row;
    const tipoMov = String(mov.tipo_movimiento || '').toUpperCase();
    const medio = String(mov.medio_pago || '').toUpperCase();
    const monto = Math.abs(Number(mov.monto || 0));

    if (!['ENTREGA', 'PAGO'].includes(tipoMov) || !['EFECTIVO', 'TRANSFERENCIA'].includes(medio) || !(monto > 0)) {
      return res.status(400).json({ error: 'Solo se pueden emitir comprobantes de entregas de saldo cobradas en Efectivo o Transferencia.' });
    }

    const b = req.body || {};
    const esFiscal = String(b.tipo_comprobante || '').toUpperCase() === 'FACTURA';

    const out = await emitirComprobanteMovimiento({
      tabla: 'cuenta_corriente',
      registroId: mov.id,
      vetId: mov.veterinaria_id,
      esFiscal,
      fecha: mov.fecha || hoyISO(),
      monto,
      receptorNombre: mov.cliente_nombre || 'Consumidor final',
      receptorDoc: b.receptor_doc || '',
      receptorCondIva: b.receptor_condicion_iva || 'CONSUMIDOR_FINAL',
      medioPago: medio,
      conceptoItem: `Entrega saldo Cta. Cte. (${mov.concepto || 'A cuenta'})`,
      comprobanteIdActual: mov.comprobante_id
    });

    res.json({ ok: true, ...out });
  } catch (err) {
    if (err && err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    console.error('Error emitiendo comprobante de entrega:', err);
    res.status(500).json({ error: 'No se pudo emitir el comprobante de la entrega.' });
  }
});

// 5. Productos y Stock
app.get('/api/vet/:vetId/productos', requerirVetAcceso, async (req, res) => {
  try {
    const rows = await dbAll(
      'SELECT * FROM productos WHERE veterinaria_id = ? ORDER BY id DESC',
      [Number(req.params.vetId)]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al cargar stock.' });
  }
});

app.post('/api/vet/:vetId/productos', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const b = req.body || {};
    const nombre = String(b.nombre || '').trim();
    if (!nombre) return res.status(400).json({ error: 'Ingresá el nombre del producto.' });

    const suelto = b.se_vende_suelto ? 1 : 0;
    const kgBolsa = suelto ? Math.max(0, Number(b.kg_por_bolsa || 0) || 0) : 0;
    const pVentaKg = suelto ? Math.max(0, Number(b.precio_venta_kg || 0) || 0) : 0;
    const stockSuelto = suelto ? Math.max(0, Number(b.stock_suelto_kg || 0) || 0) : 0;

    const r = await dbRun(
      `INSERT INTO productos
        (veterinaria_id, nombre, presentacion, categoria, marca, precio_compra, precio_venta, cantidad, stock_minimo,
         se_vende_suelto, kg_por_bolsa, precio_venta_kg, stock_suelto_kg)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        vetId,
        nombre,
        String(b.presentacion || '').trim(),
        String(b.categoria || '').trim(),
        String(b.marca || '').trim(),
        Number(b.precio_compra || 0) || 0,
        Number(b.precio_venta || 0) || 0,
        parseInt(b.cantidad || 0, 10) || 0,
        parseInt(b.stock_minimo || 0, 10) || 0,
        suelto,
        kgBolsa,
        pVentaKg,
        stockSuelto
      ]
    );
    res.status(201).json({ id: r.lastID });
  } catch (err) {
    res.status(500).json({ error: 'Error al agregar producto.' });
  }
});

async function importarProductos(req, res) {
  try {
    const vetId = req.params.vetId
      ? Number(req.params.vetId)
      : (req.authUser.rol === 'admin' ? Number(req.body.veterinaria_id || 0) : Number(req.authUser.vetId));

    if (!vetId) return res.status(400).json({ error: 'Veterinaria inválida.' });

    const items = Array.isArray(req.body && req.body.productos) ? req.body.productos : [];
    if (!items.length) return res.status(400).json({ error: 'No hay productos para importar.' });

    const existentes = await dbAll('SELECT nombre FROM productos WHERE veterinaria_id = ?', [vetId]);
    const setNombres = new Set(existentes.map((p) => String(p.nombre || '').trim().toLowerCase()));

    let importados = 0;
    let omitidos = 0;

    await dbRun('BEGIN TRANSACTION');
    try {
      for (const it of items) {
        const nombre = String(it.nombre || '').trim();
        if (!nombre) continue;
        const key = nombre.toLowerCase();
        if (setNombres.has(key)) {
          omitidos++;
          continue;
        }
        await dbRun(
          `INSERT INTO productos
            (veterinaria_id, nombre, presentacion, categoria, marca, precio_compra, precio_venta, cantidad, stock_minimo)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            vetId,
            nombre,
            String(it.presentacion || '').trim(),
            String(it.categoria || '').trim(),
            String(it.marca || '').trim(),
            Number(it.precio_compra ?? it.compra ?? 0) || 0,
            Number(it.precio_venta ?? it.venta ?? 0) || 0,
            parseInt(it.stock ?? it.cantidad ?? it.stock_inicial ?? 0, 10) || 0,
            parseInt(it.stock_minimo ?? it.minimo ?? 0, 10) || 0
          ]
        );
        setNombres.add(key);
        importados++;
      }
      await dbRun('COMMIT');
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      throw innerErr;
    }

    res.json({ ok: true, importados, omitidos });
  } catch (err) {
    console.error('Error importando productos:', err);
    res.status(500).json({ error: 'Error al importar productos.' });
  }
}

app.post('/api/vet/:vetId/productos/importar', requerirVetAcceso, importarProductos);
app.post('/api/productos/importar', requerirVetAcceso, importarProductos);

async function actualizarProducto(req, res) {
  try {
    const prodId = Number(req.params.id || req.params.prodId);
    const check = await obtenerRecursoPropio('productos', prodId, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    const prod = check.row;
    const b = req.body || {};

    const nom = b.nombre !== undefined ? String(b.nombre).trim() : prod.nombre;
    const pres = b.presentacion !== undefined ? String(b.presentacion).trim() : (prod.presentacion || '');
    const cat = b.categoria !== undefined ? String(b.categoria).trim() : (prod.categoria || '');
    const mar = b.marca !== undefined ? String(b.marca).trim() : (prod.marca || '');
    const pCompra = b.precio_compra !== undefined ? Number(b.precio_compra || 0) : Number(prod.precio_compra || 0);
    const pVenta = b.precio_venta !== undefined ? Number(b.precio_venta || 0) : Number(prod.precio_venta || 0);
    const sMin = b.stock_minimo !== undefined ? parseInt(b.stock_minimo || 0, 10) : parseInt(prod.stock_minimo || 0, 10);

    let nuevaCantidad = parseInt(prod.cantidad || 0, 10);
    if (b.sumar_cantidad !== undefined && b.sumar_cantidad !== null && b.sumar_cantidad !== '') {
      nuevaCantidad += parseInt(b.sumar_cantidad || 0, 10);
    } else if (b.cantidad !== undefined && b.cantidad !== null && b.cantidad !== '') {
      nuevaCantidad = parseInt(b.cantidad || 0, 10);
    }

    if (!Number.isFinite(pCompra) || pCompra < 0 || !Number.isFinite(pVenta) || pVenta < 0) {
      return res.status(400).json({ error: 'Precios inválidos.' });
    }

    const suelto = b.se_vende_suelto !== undefined ? (b.se_vende_suelto ? 1 : 0) : Number(prod.se_vende_suelto || 0);
    const kgBolsa = b.kg_por_bolsa !== undefined ? Math.max(0, Number(b.kg_por_bolsa || 0) || 0) : Number(prod.kg_por_bolsa || 0);
    const pVentaKg = b.precio_venta_kg !== undefined ? Math.max(0, Number(b.precio_venta_kg || 0) || 0) : Number(prod.precio_venta_kg || 0);
    const stockSuelto = b.stock_suelto_kg !== undefined ? Math.max(0, Number(b.stock_suelto_kg || 0) || 0) : Number(prod.stock_suelto_kg || 0);

    await dbRun(
      `UPDATE productos
       SET nombre = ?, presentacion = ?, categoria = ?, marca = ?,
           precio_compra = ?, precio_venta = ?, cantidad = ?, stock_minimo = ?,
           se_vende_suelto = ?, kg_por_bolsa = ?, precio_venta_kg = ?, stock_suelto_kg = ?
       WHERE id = ?`,
      [nom, pres, cat, mar, pCompra, pVenta, nuevaCantidad, sMin, suelto, kgBolsa, pVentaKg, stockSuelto, prodId]
    );

    res.json({ ok: true, id: prodId, cantidad: nuevaCantidad, precio_compra: pCompra, precio_venta: pVenta });
  } catch (err) {
    res.status(500).json({ error: 'Error al actualizar producto.' });
  }
}

// Abrir 1 bolsa cerrada para pasar sus kilos a stock suelto (sin tocar la caja)
app.post('/api/vet/:vetId/productos/:id/abrir-bolsa', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const prodId = Number(req.params.id);
    const prod = await dbGet('SELECT * FROM productos WHERE id = ? AND veterinaria_id = ?', [prodId, vetId]);
    if (!prod) return res.status(404).json({ error: 'Producto no encontrado.' });
    if (!prod.se_vende_suelto || !(Number(prod.kg_por_bolsa || 0) > 0)) {
      return res.status(400).json({ error: 'Configurá primero los Kg por bolsa en "Precios" para poder abrir una bolsa.' });
    }

    const kgBolsa = Number(prod.kg_por_bolsa);
    const upd = await dbRun(
      `UPDATE productos
       SET cantidad = cantidad - 1,
           stock_suelto_kg = ROUND(COALESCE(stock_suelto_kg, 0) + ?, 3)
       WHERE id = ? AND veterinaria_id = ? AND cantidad >= 1`,
      [kgBolsa, prodId, vetId]
    );
    if (upd.changes === 0) {
      return res.status(400).json({ error: `No quedan bolsas cerradas de ${prod.nombre} para abrir.` });
    }

    const actualizado = await dbGet('SELECT * FROM productos WHERE id = ?', [prodId]);
    res.json({
      ok: true,
      mensaje: `Se abrió 1 bolsa de ${prod.nombre} (+${kgBolsa} kg sueltos disponibles).`,
      producto: actualizado
    });
  } catch (err) {
    res.status(500).json({ error: 'Error al abrir bolsa.' });
  }
});

app.put('/api/productos/:id', requerirVetAcceso, actualizarProducto);
app.patch('/api/productos/:id', requerirVetAcceso, actualizarProducto);
app.put('/api/vet/:vetId/productos/:id', requerirVetAcceso, actualizarProducto);

app.delete('/api/productos/:id', requerirVetAcceso, async (req, res) => {
  try {
    const prodId = Number(req.params.id);
    const check = await obtenerRecursoPropio('productos', prodId, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    await dbRun('DELETE FROM productos WHERE id = ?', [prodId]);
    res.json({ ok: true, eliminado: prodId });
  } catch (err) {
    res.status(500).json({ error: 'No se pudo eliminar el producto.' });
  }
});

// 6. Ventas (soporta item individual o lote items: [...])
app.get('/api/vet/:vetId/ventas', requerirVetAcceso, async (req, res) => {
  try {
    const rows = await dbAll(
      'SELECT * FROM ventas WHERE veterinaria_id = ? ORDER BY fecha DESC, id DESC',
      [Number(req.params.vetId)]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al cargar ventas.' });
  }
});

app.post('/api/vet/:vetId/ventas', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const b = req.body || {};

    const items = Array.isArray(b.items) && b.items.length
      ? b.items
      : [{ producto_id: b.producto_id, cantidad: b.cantidad }];

    const pago = normalizarMedioPago(b.forma_pago || b.medio_pago || b.cobro);
    const clienteNombre = String(b.cliente_nombre || (pago === 'CUENTA_CORRIENTE' ? '' : 'Consumidor final')).trim();
    const clienteTel = String(b.cliente_telefono || '').trim();
    const fechaVenta = String(b.fecha || hoyISO()).trim();
    const descuentoPct = Math.min(100, Math.max(0, Number(b.descuento_pct || 0) || 0));
    const tipoComp = String(b.tipo_comprobante || '').toUpperCase(); // 'FACTURA' | 'COMP_X' | ''

    if (pago === 'CUENTA_CORRIENTE' && !clienteNombre) {
      return res.status(400).json({ error: 'Indicá el nombre del cliente para cuenta corriente.' });
    }

    for (const it of items) {
      const pid = Number(it.producto_id);
      const esKg = String(it.unidad_venta || 'UNIDAD').toUpperCase() === 'KG';
      const cant = esKg ? parseFloat(it.cantidad || 0) : parseInt(it.cantidad || 0, 10);
      if (!pid || !Number.isFinite(cant) || cant <= 0) {
        return res.status(400).json({ error: 'Seleccioná un producto y una cantidad válida.' });
      }
    }

    const vetInfo = await dbGet('SELECT * FROM veterinarias WHERE id = ?', [vetId]);
    const cfgVet = await dbGet('SELECT * FROM config_veterinaria WHERE veterinaria_id = ?', [vetId]);

    // Pre-validación fiscal antes de descontar stock si pidió Factura Electrónica
    if (tipoComp === 'FACTURA') {
      if (vetInfo && vetInfo.pais && vetInfo.pais !== 'AR') {
        return res.status(400).json({
          error: 'La facturación electrónica ARCA solo está habilitada para Argentina. En tu país se emite Comprobante X.'
        });
      }
      if (!cfgVet || !cfgVet.cuit || !validarCuit(cfgVet.cuit)) {
        return res.status(400).json({
          error: 'Para emitir Factura Electrónica primero configurá el CUIT y datos fiscales de la veterinaria en la pestaña "Configuración".'
        });
      }
      const tipoPrev = determinarTipoComprobante(cfgVet.condicion_iva, b.receptor_condicion_iva);
      const docPrev = determinarDocumentoReceptor(b.receptor_doc);
      if (tipoPrev.letra === 'A' && (docPrev.doc_tipo !== 80 || !docPrev.cuit_valido)) {
        return res.status(400).json({
          error: 'Para emitir Factura A (Responsable Inscripto / Monotributo) ingresá un CUIT válido de 11 dígitos del cliente.'
        });
      }
      const tieneCertDirecto = Boolean(String(cfgVet.afip_cert || '').trim() && String(cfgVet.afip_key || '').trim());
      if (
        String(cfgVet.afip_entorno || 'HOMOLOGACION').toUpperCase() === 'PRODUCCION' &&
        !tieneCertDirecto &&
        !String(cfgVet.afip_api_url || '').trim() &&
        String(cfgVet.caea_contingencia || '').replace(/\D+/g, '').length !== 14
      ) {
        return res.status(400).json({
          error: 'El entorno ARCA/AFIP está en PRODUCCIÓN pero falta cargar el Certificado (.crt) y Clave (.key) de ARCA (o URL conector / CAEA) en Configuración.'
        });
      }
    }

    await dbRun('BEGIN TRANSACTION');
    let totalGeneral = 0;
    const ventasRegistradas = [];
    const itemsComprobante = [];
    let comprobanteEmitido = null;
    try {
      const cliObj = clienteNombre && clienteNombre.toLowerCase() !== 'consumidor final'
        ? await asegurarCliente(vetId, clienteNombre, clienteTel)
        : null;

      for (const it of items) {
        const pid = Number(it.producto_id);
        const esKg = String(it.unidad_venta || 'UNIDAD').toUpperCase() === 'KG';
        const cant = esKg
          ? Math.round((parseFloat(it.cantidad || 0) || 0) * 1000) / 1000
          : parseInt(it.cantidad, 10);

        const prod = await dbGet('SELECT * FROM productos WHERE id = ? AND veterinaria_id = ?', [pid, vetId]);
        if (!prod) {
          await dbRun('ROLLBACK');
          return res.status(404).json({ error: 'Producto no encontrado.' });
        }

        if (esKg) {
          const upd = await dbRun(
            'UPDATE productos SET stock_suelto_kg = ROUND(COALESCE(stock_suelto_kg, 0) - ?, 3) WHERE id = ? AND veterinaria_id = ? AND COALESCE(stock_suelto_kg, 0) >= ?',
            [cant, prod.id, vetId, cant - 0.0001]
          );
          if (upd.changes === 0) {
            await dbRun('ROLLBACK');
            return res.status(400).json({
              error: `No hay suficientes kilos sueltos de ${prod.nombre} (disponible: ${Number(prod.stock_suelto_kg || 0)} kg). Usá "Abrir bolsa" en Stock primero.`
            });
          }
        } else {
          // Descuento atómico para evitar race condition entre ventas simultáneas
          const upd = await dbRun(
            'UPDATE productos SET cantidad = cantidad - ? WHERE id = ? AND veterinaria_id = ? AND cantidad >= ?',
            [cant, prod.id, vetId, cant]
          );
          if (upd.changes === 0) {
            await dbRun('ROLLBACK');
            return res.status(400).json({ error: `Stock insuficiente para ${prod.nombre}. Disponible: ${prod.cantidad}` });
          }
        }

        const precioBase = esKg ? Number(prod.precio_venta_kg || 0) : Number(prod.precio_venta || 0);
        const costoUnit = esKg && Number(prod.kg_por_bolsa || 0) > 0
          ? Math.round((Number(prod.precio_compra || 0) / Number(prod.kg_por_bolsa)) * 100) / 100
          : Number(prod.precio_compra || 0);
        const importeFijo = esKg && Number(it.importe_fijo || 0) > 0 && descuentoPct === 0
          ? Math.round(Number(it.importe_fijo) * 100) / 100
          : 0;
        const subtotal = importeFijo > 0
          ? importeFijo
          : Math.round(Math.round((precioBase * (1 - descuentoPct / 100)) * 100) / 100 * cant * 100) / 100;
        const precioUnit = importeFijo > 0
          ? Math.round((subtotal / cant) * 100) / 100
          : Math.round((precioBase * (1 - descuentoPct / 100)) * 100) / 100;
        totalGeneral += subtotal;

        const nombreVenta = esKg ? `${prod.nombre} (Suelto ${cant} kg)` : prod.nombre;
        const ins = await dbRun(
          `INSERT INTO ventas
            (veterinaria_id, fecha, cliente_nombre, cliente_telefono, producto_id, producto_nombre, cantidad, precio_unitario, costo_unitario, total, forma_pago, unidad_venta)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [vetId, fechaVenta, clienteNombre, clienteTel, prod.id, nombreVenta, cant, precioUnit, costoUnit, subtotal, pago, esKg ? 'KG' : 'UNIDAD']
        );
        ventasRegistradas.push({ id: ins.lastID, producto: nombreVenta, cantidad: cant, total: subtotal });
        itemsComprobante.push({
          producto_id: prod.id,
          nombre: esKg ? `${prod.nombre} (Suelto x kg)` : prod.nombre + (prod.presentacion ? ` (${prod.presentacion})` : ''),
          cantidad: cant,
          precio_unitario: precioUnit,
          subtotal
        });

        if (pago === 'CUENTA_CORRIENTE') {
          await dbRun(
            `INSERT INTO cuenta_corriente
              (veterinaria_id, cliente_id, fecha, cliente_nombre, cliente_telefono, tipo_movimiento, concepto, monto)
             VALUES (?, ?, ?, ?, ?, 'CARGO_PRODUCTO', ?, ?)`,
            [vetId, cliObj ? cliObj.id : null, fechaVenta, clienteNombre, clienteTel, `${cant}${esKg ? 'kg' : 'x'} ${prod.nombre}`, subtotal]
          );
        }
      }

      if (tipoComp === 'FACTURA' || tipoComp === 'COMP_X') {
        comprobanteEmitido = await emitirComprobante({
          vet: vetInfo,
          config: cfgVet,
          datos: {
            fecha: fechaVenta,
            es_fiscal: tipoComp === 'FACTURA',
            importe_total: Math.round(totalGeneral * 100) / 100,
            receptor_nombre: clienteNombre || 'Consumidor final',
            receptor_doc: b.receptor_doc || '',
            receptor_condicion_iva: b.receptor_condicion_iva || 'CONSUMIDOR_FINAL',
            receptor_domicilio: b.receptor_domicilio || '',
            medio_pago: pago,
            observaciones: b.observaciones || '',
            items: itemsComprobante
          },
          dbGet,
          dbRun
        });
      }

      await dbRun('COMMIT');
    } catch (innerErr) {
      await dbRun('ROLLBACK').catch(() => {});
      if (innerErr && innerErr.statusCode) {
        return res.status(innerErr.statusCode).json({ error: innerErr.message });
      }
      throw innerErr;
    }

    res.status(201).json({
      id: ventasRegistradas[0]?.id,
      ventas: ventasRegistradas,
      total: Math.round(totalGeneral * 100) / 100,
      comprobante: comprobanteEmitido,
      mensaje: 'Venta registrada.'
    });
  } catch (err) {
    console.error('Error registrando venta:', err);
    res.status(500).json({ error: 'Error al registrar venta.' });
  }
});

// 7. Cuentas Corrientes
app.get('/api/vet/:vetId/cuentas-corrientes', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const [ccRows, vRows] = await Promise.all([
      dbAll('SELECT * FROM cuenta_corriente WHERE veterinaria_id = ? ORDER BY fecha DESC, id DESC', [vetId]),
      dbAll(
        "SELECT * FROM ventas WHERE veterinaria_id = ? AND UPPER(TRIM(COALESCE(forma_pago, ''))) = 'CUENTA_CORRIENTE' ORDER BY fecha DESC, id DESC",
        [vetId]
      )
    ]);

    const mapa = new Map();
    const norm = (n, t) => String(n || '').trim().toLowerCase() + '|' + String(t || '').trim();
    const ensure = (nom, tel, cliId = null) => {
      const key = norm(nom, tel);
      if (!mapa.has(key)) {
        mapa.set(key, {
          cliente_id: cliId,
          cliente_nombre: String(nom || 'Cliente').trim(),
          cliente_telefono: String(tel || '').trim(),
          saldo: 0,
          total_productos: 0,
          total_atenciones: 0,
          total_entregas: 0,
          movimientos: []
        });
      }
      return mapa.get(key);
    };

    for (const m of ccRows) {
      const entry = ensure(m.cliente_nombre, m.cliente_telefono, m.cliente_id || null);
      const monto = Math.abs(Number(m.monto || 0));
      const tipo = String(m.tipo_movimiento || '').toUpperCase();

      if (tipo === 'ENTREGA' || tipo === 'PAGO') {
        entry.saldo -= monto;
        entry.total_entregas += monto;
      } else if (tipo === 'CARGO_PRODUCTO') {
        entry.saldo += monto;
        entry.total_productos += monto;
      } else {
        entry.saldo += monto;
        entry.total_atenciones += monto;
      }
      entry.movimientos.push(m);
    }

    // Respaldo solo para ventas históricas que no hubieran generado registro en cuenta_corriente
    for (const v of vRows) {
      const monto = Math.abs(Number(v.total || 0));
      if (!(monto > 0)) continue;
      const yaEsta = ccRows.some(
        (c) =>
          String(c.fecha) === String(v.fecha) &&
          String(c.cliente_nombre || '').trim().toLowerCase() === String(v.cliente_nombre || '').trim().toLowerCase() &&
          Math.abs(Number(c.monto || 0) - monto) < 0.01
      );
      if (yaEsta) continue;
      const entry = ensure(v.cliente_nombre, v.cliente_telefono);
      entry.saldo += monto;
      entry.total_productos += monto;
      entry.movimientos.push({
        id: 'v-' + v.id,
        veterinaria_id: vetId,
        fecha: v.fecha,
        cliente_nombre: v.cliente_nombre,
        cliente_telefono: v.cliente_telefono || '',
        tipo_movimiento: 'CARGO_PRODUCTO',
        concepto: `${v.cantidad || 1}x ${v.producto_nombre || 'Producto'}`,
        monto
      });
    }

    const lista = Array.from(mapa.values()).sort((a, b) => b.saldo - a.saldo);
    res.json(lista);
  } catch (err) {
    res.status(500).json({ error: 'Error al cargar cuentas corrientes.' });
  }
});

app.post('/api/vet/:vetId/cuentas-corrientes/entrega', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const b = req.body || {};
    const clienteNombre = String(b.cliente_nombre || '').trim();
    const clienteTel = String(b.cliente_telefono || '').trim();
    const val = Number(b.monto || 0);
    const tipoMov = String(b.tipo_movimiento || '').toUpperCase() === 'CARGO' ? 'CARGO_ATENCION' : 'ENTREGA';
    const medioPago = String(b.medio_pago || 'EFECTIVO').toUpperCase() === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'EFECTIVO';
    const fecha = String(b.fecha || hoyISO()).trim();
    const concepto = String(b.concepto || (tipoMov === 'ENTREGA' ? `Entrega (${medioPago})` : 'Cargo a cuenta')).trim();

    if (!clienteNombre || !Number.isFinite(val) || val <= 0) {
      return res.status(400).json({ error: 'Ingresá cliente y un monto mayor a 0.' });
    }

    const cli = await asegurarCliente(vetId, clienteNombre, clienteTel);
    const r = await dbRun(
      `INSERT INTO cuenta_corriente
        (veterinaria_id, cliente_id, fecha, cliente_nombre, cliente_telefono, tipo_movimiento, concepto, monto, medio_pago)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [vetId, cli ? cli.id : null, fecha, clienteNombre, clienteTel, tipoMov, concepto, val, tipoMov === 'ENTREGA' ? medioPago : '']
    );

    res.status(201).json({ id: r.lastID, mensaje: 'Entrega registrada correctamente.' });
  } catch (err) {
    res.status(500).json({ error: 'Error al registrar entrega.' });
  }
});

// 8. Cierre Diario de Caja
app.get('/api/vet/:vetId/caja', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const fecha = String(req.query.fecha || hoyISO());
    const [movData, egresosDia] = await Promise.all([
      construirMovimientosDia(vetId, fecha),
      dbAll('SELECT * FROM pagos_realizados WHERE veterinaria_id = ? AND fecha = ? ORDER BY id DESC', [vetId, fecha])
    ]);
    res.json({
      fecha,
      efectivo: movData.efectivo,
      banco: movData.transferencia,
      cuenta_corriente: movData.cuenta_corriente,
      total_vendido: movData.total_vendido,
      total_neto: movData.total_neto,
      entregas_cta_cte_hoy: movData.entregas_cta_cte_hoy,
      ingresos_brutos_efectivo: movData.efectivo + movData.egresos_efectivo,
      ingresos_brutos_transferencia: movData.transferencia + movData.egresos_transferencia,
      egresos_efectivo: movData.egresos_efectivo,
      egresos_transferencia: movData.egresos_transferencia,
      total_egresos: movData.total_egresos,
      egresos_lista: egresosDia,
      detalles: movData.detalles
    });
  } catch (err) {
    res.status(500).json({ error: 'Error al consultar cierre de caja.' });
  }
});

app.post('/api/vet/:vetId/caja/cerrar', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const b = req.body || {};
    const r = await dbRun(
      `INSERT INTO cierres_caja
        (veterinaria_id, fecha, efectivo, transferencia, cuenta_corriente, total_vendido, observaciones)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        vetId,
        b.fecha || hoyISO(),
        Number(b.efectivo || 0),
        Number(b.banco || 0),
        Number(b.cuenta_corriente || 0),
        Number(b.total_vendido || 0),
        String(b.observaciones || '').trim()
      ]
    );
    res.status(201).json({ id: r.lastID, mensaje: 'Cierre diario guardado.' });
  } catch (err) {
    res.status(500).json({ error: 'Error al guardar cierre de caja.' });
  }
});

app.get('/api/vet/:vetId/caja/historial', requerirVetAcceso, async (req, res) => {
  try {
    const rows = await dbAll(
      'SELECT * FROM cierres_caja WHERE veterinaria_id = ? ORDER BY fecha DESC, id DESC LIMIT 10',
      [Number(req.params.vetId)]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al consultar historial de caja.' });
  }
});

// 9. Calendario y Turnos
app.get('/api/vet/:vetId/turnos', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const mes = req.query.mes;
    let sql = 'SELECT * FROM turnos WHERE veterinaria_id = ?';
    const params = [vetId];
    if (mes) {
      sql += ' AND fecha LIKE ?';
      params.push(`${mes}%`);
    }
    sql += ' ORDER BY fecha ASC, hora ASC';
    const rows = await dbAll(sql, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al cargar turnos.' });
  }
});

app.post('/api/vet/:vetId/turnos', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const { paciente_id, fecha, hora, mascota_nombre, dueno_nombre, telefono, motivo } = req.body || {};
    if (!fecha || !hora || !mascota_nombre || !dueno_nombre || !telefono) {
      return res.status(400).json({ error: 'Completá fecha, hora, mascota, dueño y teléfono.' });
    }

    const r = await dbRun(
      `INSERT INTO turnos
        (veterinaria_id, paciente_id, fecha, hora, mascota_nombre, dueno_nombre, telefono, motivo, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE')`,
      [
        vetId,
        paciente_id || null,
        fecha,
        hora,
        mascota_nombre.trim(),
        dueno_nombre.trim(),
        telefono.trim(),
        (motivo || 'Control / Turno').trim()
      ]
    );
    res.status(201).json({ id: r.lastID, mensaje: 'Turno agendado.' });
  } catch (err) {
    res.status(500).json({ error: 'Error al agendar turno.' });
  }
});

app.patch('/api/turnos/:id/estado', requerirVetAcceso, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { estado } = req.body || {};
    if (!['PENDIENTE', 'VINO', 'NO_VINO'].includes(estado)) {
      return res.status(400).json({ error: 'Estado inválido.' });
    }
    const check = await obtenerRecursoPropio('turnos', id, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    await dbRun('UPDATE turnos SET estado = ? WHERE id = ?', [estado, id]);
    res.json({ ok: true, estado });
  } catch (err) {
    res.status(500).json({ error: 'Error al actualizar turno.' });
  }
});

app.put('/api/turnos/:id', requerirVetAcceso, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const check = await obtenerRecursoPropio('turnos', id, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    const turno = check.row;
    const { fecha, hora, mascota_nombre, dueno_nombre, telefono, motivo, estado } = req.body || {};
    const f = fecha || turno.fecha;
    const h = hora || turno.hora;
    const masc = mascota_nombre !== undefined ? mascota_nombre.trim() : turno.mascota_nombre;
    const dueno = dueno_nombre !== undefined ? dueno_nombre.trim() : turno.dueno_nombre;
    const tel = telefono !== undefined ? telefono.trim() : turno.telefono;
    const mot = motivo !== undefined ? motivo.trim() : turno.motivo;
    const est = ['PENDIENTE', 'VINO', 'NO_VINO'].includes(estado) ? estado : turno.estado;

    await dbRun(
      `UPDATE turnos
       SET fecha = ?, hora = ?, mascota_nombre = ?, dueno_nombre = ?, telefono = ?, motivo = ?, estado = ?
       WHERE id = ?`,
      [f, h, masc, dueno, tel, mot, est, id]
    );
    res.json({ ok: true, mensaje: 'Turno modificado.' });
  } catch (err) {
    res.status(500).json({ error: 'Error al modificar turno.' });
  }
});

app.delete('/api/turnos/:id', requerirVetAcceso, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const check = await obtenerRecursoPropio('turnos', id, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    await dbRun('DELETE FROM turnos WHERE id = ?', [id]);
    res.json({ ok: true, mensaje: 'Turno eliminado.' });
  } catch (err) {
    res.status(500).json({ error: 'Error al eliminar turno.' });
  }
});

// 10. Métricas Comerciales y de Productos para la Veterinaria
app.get('/api/vet/:vetId/metricas', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const diasParam = req.query.dias !== undefined ? parseInt(req.query.dias, 10) : 30;
    const hasta = String(req.query.hasta || hoyISO());
    const desde = req.query.desde
      ? String(req.query.desde)
      : (diasParam > 0 ? fechaMenosDiasISO(diasParam - 1) : '2000-01-01');

    const [productos, ventas, clinica, egresos] = await Promise.all([
      dbAll('SELECT * FROM productos WHERE veterinaria_id = ? ORDER BY nombre ASC', [vetId]),
      dbAll('SELECT * FROM ventas WHERE veterinaria_id = ? AND fecha >= ? AND fecha <= ? ORDER BY fecha ASC', [vetId, desde, hasta]),
      dbAll('SELECT * FROM historia_clinica WHERE veterinaria_id = ? AND fecha >= ? AND fecha <= ? ORDER BY fecha ASC', [vetId, desde, hasta]),
      dbAll('SELECT * FROM pagos_realizados WHERE veterinaria_id = ? AND fecha >= ? AND fecha <= ? ORDER BY fecha ASC', [vetId, desde, hasta])
    ]);

    const mapaProdById = new Map();
    const mapaProdByName = new Map();
    for (const p of productos) {
      const entry = {
        id: p.id,
        nombre: p.nombre + (p.presentacion ? ` (${p.presentacion})` : ''),
        categoria: p.categoria || '',
        stock_actual: Number(p.cantidad || 0),
        stock_minimo: Number(p.stock_minimo || 0),
        precio_compra: Number(p.precio_compra || 0),
        precio_venta: Number(p.precio_venta || 0),
        unidades_vendidas: 0,
        operaciones: 0,
        total_facturado: 0,
        ganancia_estimada: 0,
        ultima_venta: null
      };
      mapaProdById.set(Number(p.id), entry);
      mapaProdByName.set(String(p.nombre || '').trim().toLowerCase(), entry);
    }

    const mapaDias = new Map();
    const ensureDia = (f) => {
      if (!mapaDias.has(f)) {
        mapaDias.set(f, {
          fecha: f,
          ventas_productos: 0,
          atenciones_clinicas: 0,
          egresos: 0,
          total_facturado: 0,
          operaciones: 0
        });
      }
      return mapaDias.get(f);
    };

    let totalVentasProd = 0;
    let totalGananciaProd = 0;
    let totalUnidadesVendidas = 0;

    for (const v of ventas) {
      const cant = Number(v.cantidad || 0);
      const tot = Number(v.total || 0);
      totalVentasProd += tot;
      totalUnidadesVendidas += cant;

      let pEntry = v.producto_id ? mapaProdById.get(Number(v.producto_id)) : null;
      if (!pEntry && v.producto_nombre) {
        pEntry = mapaProdByName.get(String(v.producto_nombre).trim().toLowerCase());
      }
      const costoRef = Number(v.costo_unitario || 0) > 0
        ? Number(v.costo_unitario)
        : (pEntry ? pEntry.precio_compra : 0);
      const ganancia = tot - costoRef * cant;
      totalGananciaProd += ganancia;

      if (!pEntry) {
        const keyHist = 'hist:' + String(v.producto_nombre || 'Producto').trim().toLowerCase();
        if (!mapaProdByName.has(keyHist)) {
          const histObj = {
            id: v.producto_id || null,
            nombre: v.producto_nombre || 'Producto eliminado',
            categoria: '',
            stock_actual: 0,
            stock_minimo: 0,
            precio_compra: costoRef,
            precio_venta: Number(v.precio_unitario || 0),
            unidades_vendidas: 0,
            operaciones: 0,
            total_facturado: 0,
            ganancia_estimada: 0,
            ultima_venta: null
          };
          mapaProdByName.set(keyHist, histObj);
        }
        pEntry = mapaProdByName.get(keyHist);
      }

      pEntry.unidades_vendidas += cant;
      pEntry.operaciones += 1;
      pEntry.total_facturado += tot;
      pEntry.ganancia_estimada += ganancia;
      if (!pEntry.ultima_venta || v.fecha > pEntry.ultima_venta) pEntry.ultima_venta = v.fecha;

      const d = ensureDia(v.fecha);
      d.ventas_productos += tot;
      d.total_facturado += tot;
      d.operaciones += 1;
    }

    let totalAtencionesMonto = 0;
    const pacientesSet = new Set();
    for (const h of clinica) {
      if (h.paciente_id) pacientesSet.add(h.paciente_id);
      const m = h.cobrado_en && h.cobrado_en !== 'NO_COBRADO' ? Number(h.monto_atencion || 0) : 0;
      if (m > 0) {
        totalAtencionesMonto += m;
        const d = ensureDia(h.fecha);
        d.atenciones_clinicas += m;
        d.total_facturado += m;
        d.operaciones += 1;
      }
    }

    let totalEgresos = 0;
    for (const e of egresos) {
      const imp = Math.abs(Number(e.importe || 0));
      totalEgresos += imp;
      const d = ensureDia(e.fecha);
      d.egresos += imp;
    }

    // Todos los productos únicos para rankings
    const todosProds = Array.from(new Set([...mapaProdById.values(), ...mapaProdByName.values()]));
    const productosMasVendidos = todosProds
      .filter((p) => p.unidades_vendidas > 0)
      .sort((a, b) => (b.unidades_vendidas - a.unidades_vendidas) || (b.total_facturado - a.total_facturado))
      .slice(0, 15);

    // Menos movimiento: productos actualmente en catálogo con menor o nula rotación
    const productosMenosMovimiento = Array.from(mapaProdById.values())
      .map((p) => ({
        ...p,
        valor_inmovilizado: Math.round(p.stock_actual * p.precio_compra * 100) / 100
      }))
      .sort((a, b) => (a.unidades_vendidas - b.unidades_vendidas) || (b.stock_actual - a.stock_actual))
      .slice(0, 15);

    const ventasPorDia = Array.from(mapaDias.values()).sort((a, b) => b.fecha.localeCompare(a.fecha));
    const rankingDias = ventasPorDia
      .filter((d) => d.total_facturado > 0)
      .slice()
      .sort((a, b) => b.total_facturado - a.total_facturado);

    // Agrupación por día de la semana (0=Dom..6=Sáb)
    const nombresSemana = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const semStats = nombresSemana.map((nombre, idx) => ({ dia: nombre, idx, total_facturado: 0, operaciones: 0, dias_con_ventas: 0 }));
    for (const d of ventasPorDia) {
      if (d.total_facturado <= 0) continue;
      const parts = d.fecha.split('-').map(Number);
      if (parts.length === 3) {
        const dow = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay();
        semStats[dow].total_facturado += d.total_facturado;
        semStats[dow].operaciones += d.operaciones;
        semStats[dow].dias_con_ventas += 1;
      }
    }
    // Ordenar Lunes..Domingo
    const ordenLunDom = [1, 2, 3, 4, 5, 6, 0].map((i) => semStats[i]);

    res.json({
      periodo: { desde, hasta, dias: diasParam },
      resumen: {
        total_facturado: Math.round((totalVentasProd + totalAtencionesMonto) * 100) / 100,
        ventas_productos: Math.round(totalVentasProd * 100) / 100,
        atenciones_clinicas: Math.round(totalAtencionesMonto * 100) / 100,
        total_egresos: Math.round(totalEgresos * 100) / 100,
        resultado_neto: Math.round((totalVentasProd + totalAtencionesMonto - totalEgresos) * 100) / 100,
        ganancia_estimada_productos: Math.round(totalGananciaProd * 100) / 100,
        unidades_vendidas: totalUnidadesVendidas,
        operaciones_venta: ventas.length,
        pacientes_atendidos: pacientesSet.size,
        productos_sin_movimiento: Array.from(mapaProdById.values()).filter((p) => p.unidades_vendidas === 0).length
      },
      mejor_dia: rankingDias[0] || null,
      productos_mas_vendidos: productosMasVendidos,
      productos_menos_movimiento: productosMenosMovimiento,
      ranking_dias: rankingDias.slice(0, 15),
      ventas_por_dia: ventasPorDia.slice(0, 31),
      por_dia_semana: ordenLunDom
    });
  } catch (err) {
    console.error('Error en métricas veterinaria:', err);
    res.status(500).json({ error: 'Error al calcular métricas.' });
  }
});

// 11. Configuración Fiscal ARCA/AFIP por Veterinaria y Bot Global de WhatsApp
async function obtenerOCrearConfigGlobal() {
  let g = await dbGet('SELECT * FROM config_global WHERE id = 1');
  if (!g) {
    await dbRun(
      'INSERT INTO config_global (id, wa_plantilla) VALUES (1, ?)',
      [DEFAULT_TEMPLATE]
    );
    g = await dbGet('SELECT * FROM config_global WHERE id = 1');
  }
  return g;
}

async function obtenerOCrearConfigVet(vetId) {
  let cfg = await dbGet('SELECT * FROM config_veterinaria WHERE veterinaria_id = ?', [vetId]);
  if (!cfg) {
    const vet = await dbGet('SELECT * FROM veterinarias WHERE id = ?', [vetId]);
    await dbRun(
      `INSERT INTO config_veterinaria (veterinaria_id, razon_social, domicilio_fiscal, wa_plantilla)
       VALUES (?, ?, ?, ?)`,
      [
        vetId,
        vet ? vet.nombre_veterinaria : '',
        vet ? vet.direccion : '',
        DEFAULT_TEMPLATE
      ]
    );
    cfg = await dbGet('SELECT * FROM config_veterinaria WHERE veterinaria_id = ?', [vetId]);
  }
  return cfg;
}

app.get('/api/vet/:vetId/config', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const [cfg, globalCfg] = await Promise.all([
      obtenerOCrearConfigVet(vetId),
      obtenerOCrearConfigGlobal()
    ]);
    res.json({
      veterinaria_id: vetId,
      razon_social: cfg.razon_social || '',
      cuit: cfg.cuit || '',
      cuit_valido: cfg.cuit ? validarCuit(cfg.cuit) : false,
      condicion_iva: cfg.condicion_iva || 'MONOTRIBUTO',
      punto_venta: Number(cfg.punto_venta || 1),
      ingresos_brutos: cfg.ingresos_brutos || '',
      inicio_actividades: cfg.inicio_actividades || '',
      domicilio_fiscal: cfg.domicilio_fiscal || '',
      afip_activo: Boolean(cfg.afip_activo),
      afip_bloqueado: Boolean(cfg.afip_bloqueado),
      afip_entorno: cfg.afip_entorno || 'HOMOLOGACION',
      afip_modo: cfg.afip_modo || 'API_REST',
      afip_api_url: cfg.afip_api_url || '',
      tiene_afip_api_key: Boolean(cfg.afip_api_key),
      tiene_afip_api_token: Boolean(cfg.afip_api_token),
      tiene_afip_cert: Boolean(cfg.afip_cert),
      tiene_afip_key: Boolean(cfg.afip_key),
      caea_contingencia: cfg.caea_contingencia || '',
      bot_global_activo: Boolean(globalCfg && globalCfg.wa_activo)
    });
  } catch (err) {
    res.status(500).json({ error: 'Error al obtener configuración.' });
  }
});

app.put('/api/vet/:vetId/config', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const vetRow = await dbGet('SELECT COALESCE(pais, \'AR\') AS pais FROM veterinarias WHERE id = ?', [vetId]);
    if (vetRow && vetRow.pais !== 'AR' && req.authUser.rol !== 'admin') {
      return res.status(403).json({
        error: 'La configuración fiscal ARCA solo está disponible para veterinarias de Argentina. En tu país se utiliza Comprobante X.'
      });
    }
    const actual = await obtenerOCrearConfigVet(vetId);
    const b = req.body || {};

    // Si la configuración ARCA ya está bloqueada, solo el Administrador puede modificarla o desbloquearla
    if (actual.afip_bloqueado && req.authUser.rol !== 'admin') {
      return res.status(403).json({
        error: 'La configuración fiscal ARCA se encuentra bloqueada por seguridad. Solicitá permiso al Administrador para realizar cambios.'
      });
    }

    const cuitLimpio = b.cuit !== undefined ? String(b.cuit).replace(/\D+/g, '') : actual.cuit;
    if (cuitLimpio && !validarCuit(cuitLimpio)) {
      return res.status(400).json({ error: 'El CUIT ingresado no es válido (verificá los 11 dígitos).' });
    }

    const razonSocial = b.razon_social !== undefined ? String(b.razon_social).trim() : actual.razon_social;
    const condIva = b.condicion_iva !== undefined ? normalizarCondicionIva(b.condicion_iva) : actual.condicion_iva;
    const ptoVta = b.punto_venta !== undefined ? Math.max(1, parseInt(b.punto_venta, 10) || 1) : actual.punto_venta;
    const iibb = b.ingresos_brutos !== undefined ? String(b.ingresos_brutos).trim() : actual.ingresos_brutos;
    const iniAct = b.inicio_actividades !== undefined ? String(b.inicio_actividades).trim() : actual.inicio_actividades;
    const domFisc = b.domicilio_fiscal !== undefined ? String(b.domicilio_fiscal).trim() : actual.domicilio_fiscal;

    const afipActivo = cuitLimpio ? 1 : (b.afip_activo !== undefined ? (b.afip_activo ? 1 : 0) : actual.afip_activo);
    const afipEntorno = b.afip_entorno === 'PRODUCCION' ? 'PRODUCCION' : (b.afip_entorno === 'HOMOLOGACION' ? 'HOMOLOGACION' : actual.afip_entorno);
    const afipModo = b.afip_modo !== undefined ? String(b.afip_modo).trim().toUpperCase() : actual.afip_modo;
    const afipApiUrl = b.afip_api_url !== undefined ? String(b.afip_api_url).trim() : actual.afip_api_url;
    const afipApiKey = b.afip_api_key ? String(b.afip_api_key).trim() : actual.afip_api_key;
    const afipApiToken = b.afip_api_token ? String(b.afip_api_token).trim() : actual.afip_api_token;
    const afipCert = b.afip_cert ? String(b.afip_cert).trim() : actual.afip_cert;
    const afipKey = b.afip_key ? String(b.afip_key).trim() : actual.afip_key;
    const caea = b.caea_contingencia !== undefined ? String(b.caea_contingencia).replace(/\D+/g, '') : actual.caea_contingencia;

    // Una vez guardado un CUIT válido, la configuración queda bloqueada automáticamente para evitar cambios accidentales
    let afipBloqueado = actual.afip_bloqueado ? 1 : 0;
    if (cuitLimpio && validarCuit(cuitLimpio)) {
      afipBloqueado = 1;
    }
    if (req.authUser.rol === 'admin' && b.afip_bloqueado !== undefined) {
      afipBloqueado = b.afip_bloqueado ? 1 : 0;
    }

    await dbRun(
      `UPDATE config_veterinaria
       SET razon_social = ?, cuit = ?, condicion_iva = ?, punto_venta = ?,
           ingresos_brutos = ?, inicio_actividades = ?, domicilio_fiscal = ?,
           afip_activo = ?, afip_bloqueado = ?, afip_entorno = ?, afip_modo = ?, afip_api_url = ?,
           afip_api_key = ?, afip_api_token = ?, afip_cert = ?, afip_key = ?, caea_contingencia = ?,
           actualizado_en = CURRENT_TIMESTAMP
       WHERE veterinaria_id = ?`,
      [
        razonSocial, cuitLimpio, condIva, ptoVta,
        iibb, iniAct, domFisc,
        afipActivo, afipBloqueado, afipEntorno, afipModo, afipApiUrl,
        afipApiKey, afipApiToken, afipCert, afipKey, caea,
        vetId
      ]
    );

    res.json({
      ok: true,
      afip_bloqueado: Boolean(afipBloqueado),
      mensaje: afipBloqueado
        ? 'Configuración fiscal ARCA guardada y bloqueada por seguridad. Si necesitás modificarla más adelante, solicitá desbloqueo al Administrador.'
        : 'Configuración guardada correctamente.'
    });
  } catch (err) {
    console.error('Error guardando config:', err);
    res.status(500).json({ error: 'Error al guardar la configuración.' });
  }
});

app.get('/api/vet/:vetId/comprobantes', requerirVetAcceso, async (req, res) => {
  try {
    const rows = await dbAll(
      'SELECT * FROM comprobantes_emitidos WHERE veterinaria_id = ? ORDER BY id DESC LIMIT 50',
      [Number(req.params.vetId)]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al listar comprobantes.' });
  }
});

// 12. Bot Global de WhatsApp (administrado por CuidaVet para todas las veterinarias)
app.get('/api/admin/bot-whatsapp', requerirAuth(['admin']), async (req, res) => {
  try {
    const g = await obtenerOCrearConfigGlobal();
    res.json({
      wa_activo: Boolean(g.wa_activo),
      wa_proveedor: g.wa_proveedor || 'META_CLOUD',
      wa_phone_number_id: g.wa_phone_number_id || '',
      tiene_wa_access_token: Boolean(g.wa_access_token),
      wa_webhook_url: g.wa_webhook_url || '',
      tiene_wa_api_key: Boolean(g.wa_api_key),
      wa_horas_antes: Number(g.wa_horas_antes || 24),
      wa_plantilla: g.wa_plantilla || DEFAULT_TEMPLATE
    });
  } catch (err) {
    res.status(500).json({ error: 'Error al consultar la configuración del Bot Global.' });
  }
});

app.put('/api/admin/bot-whatsapp', requerirAuth(['admin']), async (req, res) => {
  try {
    const actual = await obtenerOCrearConfigGlobal();
    const b = req.body || {};
    const waActivo = b.wa_activo !== undefined ? (b.wa_activo ? 1 : 0) : actual.wa_activo;
    const waProveedor = b.wa_proveedor === 'WEBHOOK_BOT' ? 'WEBHOOK_BOT' : (b.wa_proveedor === 'META_CLOUD' ? 'META_CLOUD' : actual.wa_proveedor);
    const waPhoneId = b.wa_phone_number_id !== undefined ? String(b.wa_phone_number_id).trim() : actual.wa_phone_number_id;
    const waToken = b.wa_access_token ? String(b.wa_access_token).trim() : actual.wa_access_token;
    const waWebhook = b.wa_webhook_url !== undefined ? String(b.wa_webhook_url).trim() : actual.wa_webhook_url;
    const waApiKey = b.wa_api_key ? String(b.wa_api_key).trim() : actual.wa_api_key;
    const waHoras = b.wa_horas_antes !== undefined ? Math.max(1, parseInt(b.wa_horas_antes, 10) || 24) : actual.wa_horas_antes;
    const waPlantilla = b.wa_plantilla !== undefined ? (String(b.wa_plantilla).trim() || DEFAULT_TEMPLATE) : actual.wa_plantilla;

    await dbRun(
      `UPDATE config_global
       SET wa_activo = ?, wa_proveedor = ?, wa_phone_number_id = ?, wa_access_token = ?,
           wa_webhook_url = ?, wa_api_key = ?, wa_horas_antes = ?, wa_plantilla = ?,
           actualizado_en = CURRENT_TIMESTAMP
       WHERE id = 1`,
      [waActivo, waProveedor, waPhoneId, waToken, waWebhook, waApiKey, waHoras, waPlantilla]
    );
    res.json({ ok: true, mensaje: 'Bot Global de WhatsApp guardado correctamente.' });
  } catch (err) {
    res.status(500).json({ error: 'Error al guardar el Bot Global de WhatsApp.' });
  }
});

app.post('/api/admin/bot-whatsapp/test', requerirAuth(['admin']), async (req, res) => {
  try {
    const g = await obtenerOCrearConfigGlobal();
    const telDestino = String((req.body && req.body.telefono) || '').trim();
    if (!telDestino) return res.status(400).json({ error: 'Ingresá un número de teléfono para la prueba.' });

    const mensaje = renderizarPlantillaTurno(g.wa_plantilla, {
      dueno_nombre: 'Cliente de Prueba',
      mascota_nombre: 'Firulais',
      fecha: hoyISO(),
      hora: '10:30',
      motivo: 'Control general (prueba Bot Global CuidaVet)',
      nombre_veterinaria: 'Veterinaria Demo CuidaVet',
      direccion_veterinaria: '',
      telefono_veterinaria: ''
    });

    const resultado = await enviarMensajeWhatsApp({
      config: g,
      telefonoRaw: telDestino,
      mensaje
    });

    res.json({ ok: true, mensaje: `Mensaje de prueba enviado a +${resultado.telefono}.`, resultado });
  } catch (err) {
    res.status(400).json({ error: err.message || 'No se pudo enviar el mensaje de prueba.' });
  }
});

app.get('/api/admin/bot-whatsapp/logs', requerirAuth(['admin']), async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT l.*, v.nombre_veterinaria
       FROM whatsapp_logs l
       LEFT JOIN veterinarias v ON v.id = l.veterinaria_id
       ORDER BY l.id DESC LIMIT 300`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al consultar historial global de WhatsApp.' });
  }
});

app.delete('/api/admin/bot-whatsapp/logs/errores', requerirAuth(['admin']), async (req, res) => {
  try {
    const vetId = req.query.veterinaria_id ? Number(req.query.veterinaria_id) : null;
    if (vetId) {
      const r = await dbRun(
        "DELETE FROM whatsapp_logs WHERE veterinaria_id = ? AND estado != 'ENVIADO'",
        [vetId]
      );
      return res.json({ ok: true, eliminados: r.changes || 0 });
    }
    const r = await dbRun("DELETE FROM whatsapp_logs WHERE estado != 'ENVIADO'");
    res.json({ ok: true, eliminados: r.changes || 0 });
  } catch (err) {
    res.status(500).json({ error: 'No se pudieron limpiar los errores de WhatsApp.' });
  }
});

app.post('/api/turnos/:id/recordatorio', requerirVetAcceso, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const check = await obtenerRecursoPropio('turnos', id, req.authUser);
    if (check.error) return res.status(check.status).json({ error: check.error });

    const turno = check.row;
    const vet = await dbGet('SELECT * FROM veterinarias WHERE id = ?', [turno.veterinaria_id]);
    const globalCfg = await obtenerOCrearConfigGlobal();
    const telNorm = normalizarTelefonoWhatsApp(turno.telefono);

    const mensaje = renderizarPlantillaTurno(globalCfg.wa_plantilla, {
      dueno_nombre: turno.dueno_nombre,
      mascota_nombre: turno.mascota_nombre,
      fecha: turno.fecha,
      hora: turno.hora,
      motivo: turno.motivo,
      nombre_veterinaria: vet ? vet.nombre_veterinaria : 'CuidaVet',
      direccion_veterinaria: vet ? vet.direccion : '',
      telefono_veterinaria: vet ? vet.telefono : ''
    });

    const waWebUrl = telNorm ? `https://wa.me/${telNorm}?text=${encodeURIComponent(mensaje)}` : null;

    // Si el Bot Global de CuidaVet está activo, envía directo desde el servidor con los datos de la veterinaria
    if (globalCfg.wa_activo) {
      try {
        const envio = await enviarMensajeWhatsApp({
          config: globalCfg,
          telefonoRaw: turno.telefono,
          mensaje
        });
        const ahora = ahoraFechaHoraLocal();
        await dbRun(
          "UPDATE turnos SET recordatorio_enviado = 1, recordatorio_fecha_hora = ?, recordatorio_error = '' WHERE id = ?",
          [ahora, turno.id]
        );
        await dbRun(
          "INSERT INTO whatsapp_logs (veterinaria_id, turno_id, telefono, mensaje, estado, detalle_respuesta) VALUES (?, ?, ?, ?, 'ENVIADO', ?)",
          [turno.veterinaria_id, turno.id, envio.telefono, mensaje, JSON.stringify(envio)]
        );
        return res.json({
          ok: true,
          modo: 'BOT_AUTOMATICO',
          mensaje: `Recordatorio enviado automáticamente por WhatsApp a +${envio.telefono}.`,
          wa_web_url: waWebUrl
        });
      } catch (botErr) {
        return res.status(200).json({
          ok: false,
          modo: 'FALLBACK_WEB',
          error_bot: botErr.message,
          mensaje: 'El bot devolvió error; podés enviarlo con un clic por WhatsApp Web.',
          wa_web_url: waWebUrl
        });
      }
    }

    // Modo asistido por enlace directo si el bot global aún no fue activado por el administrador
    return res.json({
      ok: true,
      modo: 'WHATSAPP_WEB',
      mensaje: 'Plantilla generada lista para enviar por WhatsApp.',
      wa_web_url: waWebUrl
    });
  } catch (err) {
    res.status(500).json({ error: 'Error al procesar recordatorio del turno.' });
  }
});

// Webhook oficial para Meta WhatsApp Cloud API / Bots externos (verificación + recepción)
app.get('/api/webhook/whatsapp', (req, res) => {
  const verifyToken = process.env.WA_VERIFY_TOKEN || 'cuidavet_wa_verify_2026';
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === verifyToken) {
    return res.status(200).send(challenge);
  }
  res.status(403).send('Forbidden');
});

app.post('/api/webhook/whatsapp', (req, res) => {
  // Preparado para procesar respuestas entrantes de pacientes (confirmación/reprogramación)
  res.status(200).json({ received: true });
});

// 13. Sincronización Offline Idempotente (Versión 1.4 PWA)
app.post('/api/vet/:vetId/sync', requerirVetAcceso, async (req, res) => {
  try {
    const vetId = Number(req.params.vetId);
    const operaciones = Array.isArray(req.body && req.body.operaciones) ? req.body.operaciones : [];
    if (!operaciones.length) {
      return res.json({ ok: true, procesadas: 0, resultados: [] });
    }

    const vetInfo = await dbGet('SELECT * FROM veterinarias WHERE id = ?', [vetId]);
    const cfgVet = await obtenerOCrearConfigVet(vetId);
    const resultados = [];

    for (const op of operaciones) {
      const syncId = String((op && op.sync_id) || '').trim();
      const tipo = String((op && op.tipo) || '').toUpperCase();
      const b = (op && op.payload) || {};

      if (!syncId || !tipo) {
        resultados.push({ sync_id: syncId || null, ok: false, error: 'Operación inválida sin sync_id o tipo.' });
        continue;
      }

      // Idempotencia: si ya fue procesada antes, devolver resultado previo sin duplicar
      const existente = await dbGet(
        'SELECT resultado_json FROM sync_operaciones WHERE veterinaria_id = ? AND sync_id = ?',
        [vetId, syncId]
      );
      if (existente) {
        let prev = {};
        try { prev = JSON.parse(existente.resultado_json || '{}'); } catch (_) {}
        resultados.push({ sync_id: syncId, ok: true, duplicado: true, ...prev });
        continue;
      }

      try {
        let resOp = {};
        await dbRun('BEGIN TRANSACTION');
        try {
          if (tipo === 'VENTA') {
            const items = Array.isArray(b.items) && b.items.length
              ? b.items
              : [{ producto_id: b.producto_id, cantidad: b.cantidad }];
            const pago = normalizarMedioPago(b.forma_pago || b.medio_pago || b.cobro);
            const clienteNombre = String(b.cliente_nombre || (pago === 'CUENTA_CORRIENTE' ? '' : 'Consumidor final')).trim();
            const clienteTel = String(b.cliente_telefono || '').trim();
            const fechaVenta = String(b.fecha || hoyISO()).trim();
            const descuentoPct = Math.min(100, Math.max(0, Number(b.descuento_pct || 0) || 0));
            const tipoComp = String(b.tipo_comprobante || '').toUpperCase() === 'COMP_X' ? 'COMP_X' : '';

            const cliObj = clienteNombre && clienteNombre.toLowerCase() !== 'consumidor final'
              ? await asegurarCliente(vetId, clienteNombre, clienteTel)
              : null;

            let totalGeneral = 0;
            const itemsComprobante = [];
            const advertencias = [];

            for (const it of items) {
              const pid = Number(it.producto_id);
              const cant = Math.max(1, parseInt(it.cantidad || 1, 10));
              const prod = await dbGet('SELECT * FROM productos WHERE id = ? AND veterinaria_id = ?', [pid, vetId]);
              if (!prod) continue;

              const stockActual = parseInt(prod.cantidad || 0, 10);
              const nuevoStock = Math.max(0, stockActual - cant);
              if (stockActual < cant) {
                advertencias.push(`Stock ajustado para ${prod.nombre} (disponible ${stockActual}, vendido offline ${cant})`);
              }
              await dbRun('UPDATE productos SET cantidad = ? WHERE id = ? AND veterinaria_id = ?', [nuevoStock, prod.id, vetId]);

              const precioBase = Number(prod.precio_venta || 0);
              const costoUnit = Number(prod.precio_compra || 0);
              const precioUnit = Math.round((precioBase * (1 - descuentoPct / 100)) * 100) / 100;
              const subtotal = Math.round(precioUnit * cant * 100) / 100;
              totalGeneral += subtotal;

              await dbRun(
                `INSERT INTO ventas
                  (veterinaria_id, fecha, cliente_nombre, cliente_telefono, producto_id, producto_nombre, cantidad, precio_unitario, costo_unitario, total, forma_pago)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [vetId, fechaVenta, clienteNombre, clienteTel, prod.id, prod.nombre, cant, precioUnit, costoUnit, subtotal, pago]
              );
              itemsComprobante.push({
                producto_id: prod.id,
                nombre: prod.nombre + (prod.presentacion ? ` (${prod.presentacion})` : ''),
                cantidad: cant,
                precio_unitario: precioUnit,
                subtotal
              });

              if (pago === 'CUENTA_CORRIENTE') {
                await dbRun(
                  `INSERT INTO cuenta_corriente
                    (veterinaria_id, cliente_id, fecha, cliente_nombre, cliente_telefono, tipo_movimiento, concepto, monto)
                   VALUES (?, ?, ?, ?, ?, 'CARGO_PRODUCTO', ?, ?)`,
                  [vetId, cliObj ? cliObj.id : null, fechaVenta, clienteNombre, clienteTel, `${cant}x ${prod.nombre}`, subtotal]
                );
              }
            }

            let comprobante = null;
            if (tipoComp === 'COMP_X' && itemsComprobante.length) {
              comprobante = await emitirComprobante({
                vet: vetInfo,
                config: cfgVet,
                datos: {
                  fecha: fechaVenta,
                  es_fiscal: false,
                  importe_total: Math.round(totalGeneral * 100) / 100,
                  receptor_nombre: clienteNombre || 'Consumidor final',
                  medio_pago: pago,
                  observaciones: (b.observaciones ? `${b.observaciones} · ` : '') + 'Sincronizado desde modo offline',
                  items: itemsComprobante
                },
                dbGet,
                dbRun
              });
            }
            resOp = { tipo, total: Math.round(totalGeneral * 100) / 100, comprobante, advertencias };
          } else if (tipo === 'EGRESO') {
            const desc = String(b.destinatario || b.concepto || '').trim();
            const comp = String(b.factura || 'Comprobante').trim();
            const val = Math.abs(Number(b.importe ?? b.monto ?? 0));
            const mPago = String(b.forma_pago || 'EFECTIVO').toUpperCase() === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'EFECTIVO';
            const fEgreso = String(b.fecha || hoyISO()).trim();
            if (!desc || !(val > 0)) throw new Error('Egreso inválido.');
            const r = await dbRun(
              'INSERT INTO pagos_realizados (veterinaria_id, fecha, destinatario, factura, importe, forma_pago) VALUES (?, ?, ?, ?, ?, ?)',
              [vetId, fEgreso, desc, comp, val, mPago]
            );
            resOp = { tipo, id: r.lastID };
          } else if (tipo === 'PACIENTE') {
            const cli = await asegurarCliente(vetId, b.dueno_nombre, b.dueno_telefono);
            const row = await dbGet('SELECT COALESCE(MAX(codigo_numero), 0) + 1 AS siguiente FROM pacientes WHERE veterinaria_id = ?', [vetId]);
            const codigo = row.siguiente;
            const r = await dbRun(
              `INSERT INTO pacientes
                (veterinaria_id, cliente_id, codigo_numero, nombre_mascota, tipo_mascota, raza, edad, peso, dueno_nombre, dueno_telefono)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                vetId,
                cli ? cli.id : null,
                codigo,
                String(b.nombre_mascota || '').trim(),
                String(b.tipo_mascota || 'Perro').trim(),
                String(b.raza || '').trim(),
                String(b.edad || '').trim(),
                String(b.peso || '').trim(),
                String(b.dueno_nombre || '').trim(),
                String(b.dueno_telefono || '').trim()
              ]
            );
            resOp = { tipo, id: r.lastID, codigo_numero: codigo };
          } else if (tipo === 'TURNO') {
            const r = await dbRun(
              `INSERT INTO turnos
                (veterinaria_id, paciente_id, fecha, hora, mascota_nombre, dueno_nombre, telefono, motivo, estado)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE')`,
              [
                vetId,
                b.paciente_id || null,
                String(b.fecha || hoyISO()),
                String(b.hora || '09:00'),
                String(b.mascota_nombre || '').trim(),
                String(b.dueno_nombre || '').trim(),
                String(b.telefono || '').trim(),
                String(b.motivo || 'Control / Turno').trim()
              ]
            );
            resOp = { tipo, id: r.lastID };
          } else if (tipo === 'ENTREGA_CTA_CTE') {
            const nom = String(b.cliente_nombre || '').trim();
            const tel = String(b.cliente_telefono || '').trim();
            const monto = Math.abs(Number(b.monto || 0));
            const med = String(b.medio_pago || 'EFECTIVO').toUpperCase() === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'EFECTIVO';
            const f = String(b.fecha || hoyISO()).trim();
            const cli = await asegurarCliente(vetId, nom, tel);
            const r = await dbRun(
              `INSERT INTO cuenta_corriente
                (veterinaria_id, cliente_id, fecha, cliente_nombre, cliente_telefono, tipo_movimiento, concepto, monto, medio_pago)
               VALUES (?, ?, ?, ?, ?, 'ENTREGA', ?, ?, ?)`,
              [vetId, cli ? cli.id : null, f, nom, tel, String(b.concepto || 'Entrega a cuenta'), monto, med]
            );
            resOp = { tipo, id: r.lastID };
          } else {
            throw new Error(`Tipo de operación no soportado: ${tipo}`);
          }

          await dbRun(
            'INSERT INTO sync_operaciones (veterinaria_id, sync_id, tipo, resultado_json) VALUES (?, ?, ?, ?)',
            [vetId, syncId, tipo, JSON.stringify(resOp)]
          );
          await dbRun('COMMIT');
          resultados.push({ sync_id: syncId, ok: true, ...resOp });
        } catch (innerErr) {
          await dbRun('ROLLBACK').catch(() => {});
          throw innerErr;
        }
      } catch (opErr) {
        resultados.push({ sync_id: syncId, ok: false, error: opErr.message || 'Error al sincronizar operación.' });
      }
    }

    res.json({
      ok: true,
      procesadas: resultados.filter((r) => r.ok).length,
      fallidas: resultados.filter((r) => !r.ok).length,
      resultados
    });
  } catch (err) {
    console.error('Error en /api/vet/:vetId/sync:', err);
    res.status(500).json({ error: 'Error al sincronizar operaciones offline.' });
  }
});

function obtenerPartesFechaHoraLocal(tz = APP_TZ) {
  const str = ahoraFechaHoraLocal(tz);
  const [fechaHoy, horaActual] = str.split(' ');
  return { fechaHoy: fechaHoy || hoyISO(), horaActual: horaActual || '09:00' };
}

initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`CuidaVet corriendo en http://localhost:${PORT}`);
    });

    // Scheduler automático en segundo plano para recordatorios de turnos por WhatsApp (cada 10 minutos)
    const ejecutarCicloBot = () => {
      procesarRecordatoriosPendientes({
        dbGet,
        dbAll,
        dbRun,
        ahoraLocalParts: obtenerPartesFechaHoraLocal
      }).catch((e) => console.error('Error en ciclo WhatsApp Bot:', e.message));
    };
    setTimeout(ejecutarCicloBot, 15000);
    setInterval(ejecutarCicloBot, 10 * 60 * 1000);

    // Scheduler automático de cierre diario de caja a las 23:59 (y respaldo de día anterior si quedó sin cerrar)
    let cierreAutoEnCurso = false;
    const ejecutarCierresAutomaticosPendientes = async () => {
      if (cierreAutoEnCurso) return;
      cierreAutoEnCurso = true;
      try {
        const vets = await dbAll("SELECT id, COALESCE(zona_horaria, 'America/Argentina/Buenos_Aires') AS zona_horaria FROM veterinarias WHERE activo = 1");
        for (const v of vets) {
          const { fechaHoy, horaActual } = obtenerPartesFechaHoraLocal(v.zona_horaria);
          const [y, m, d] = fechaHoy.split('-').map(Number);
          const dtAyer = new Date(Date.UTC(y, m - 1, d) - 86400000);
          const fechaAyer = dtAyer.toISOString().slice(0, 10);

          const fechasCheck = [fechaAyer];
          if (horaActual === '23:59') fechasCheck.push(fechaHoy);

          for (const fObj of fechasCheck) {
            const yaCerrado = await dbGet(
              'SELECT id FROM cierres_caja WHERE veterinaria_id = ? AND fecha = ? LIMIT 1',
              [v.id, fObj]
            );
            if (yaCerrado) continue;

            const movData = await construirMovimientosDia(v.id, fObj);
            const huboMov =
              movData.total_vendido !== 0 ||
              movData.efectivo !== 0 ||
              movData.transferencia !== 0 ||
              movData.cuenta_corriente !== 0 ||
              movData.total_egresos !== 0 ||
              (Array.isArray(movData.detalles) && movData.detalles.length > 0);

            if (fObj === fechaHoy || huboMov) {
              await dbRun(
                `INSERT INTO cierres_caja
                  (veterinaria_id, fecha, efectivo, transferencia, cuenta_corriente, total_vendido, observaciones)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [
                  v.id,
                  fObj,
                  Number(movData.efectivo || 0),
                  Number(movData.transferencia || 0),
                  Number(movData.cuenta_corriente || 0),
                  Number(movData.total_vendido || 0),
                  'Cierre automático diario'
                ]
              );
            }
          }
        }
      } catch (e) {
        console.error('Error en cierre automático de caja:', e.message);
      } finally {
        cierreAutoEnCurso = false;
      }
    };
    setTimeout(ejecutarCierresAutomaticosPendientes, 10000);
    setInterval(ejecutarCierresAutomaticosPendientes, 60 * 1000);
  })
  .catch((err) => {
    console.error('Error fatal iniciando base de datos:', err);
    process.exit(1);
  });
