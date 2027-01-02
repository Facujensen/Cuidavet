// Motor de Bot de WhatsApp y Recordatorios Automáticos de Turnos (Meta Cloud API + Webhook Bots como Evolution/BuilderBot/Baileys/n8n)

const DEFAULT_TEMPLATE =
  'Hola {dueno}, te recordamos desde *{veterinaria}* que *{mascota}* tiene turno el día *{fecha}* a las *{hora} hs* ({motivo}). Si necesitás reprogramar, respondé este mensaje.';

function normalizarTelefonoWhatsApp(telRaw, codigoPais = '549') {
  let d = String(telRaw || '').replace(/\D+/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);

  const cp = String(codigoPais || '549').replace(/\D+/g, '') || '549';

  if (cp === '549') {
    // Celular argentino de 10 dígitos (ej: 3775476101 -> 5493775476101)
    if (d.length === 10 && !d.startsWith('54')) {
      return '549' + d;
    }
    // Si empieza con 54 pero le falta el 9 de móvil (12 dígitos: 54 + 10 dígitos)
    if (d.length === 12 && d.startsWith('54') && !d.startsWith('549')) {
      return '549' + d.slice(2);
    }
    // Si pusieron 15 adelante en número local con característica (ej. 377515476101 -> 12 dígitos sin 54)
    if (d.length === 12 && !d.startsWith('54')) {
      const sin15 = d.replace(/^(\d{2,4})15(\d{6,8})$/, '$1$2');
      if (sin15.length === 10) return '549' + sin15;
    }
    return d;
  }

  // Otros países (ej: Colombia '57' + 10 dígitos, México '52' + 10 dígitos, etc.)
  if (d.startsWith(cp) && d.length >= cp.length + 8) return d;
  if (d.length >= 8 && d.length <= 11) return cp + d;
  return d;
}

function formatearFechaLatam(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
}

function renderizarPlantillaTurno(plantilla, datos) {
  const tpl = String(plantilla || '').trim() || DEFAULT_TEMPLATE;
  const mapa = {
    dueno: datos.dueno_nombre || 'cliente',
    mascota: datos.mascota_nombre || 'tu mascota',
    fecha: formatearFechaLatam(datos.fecha),
    hora: datos.hora || '',
    motivo: datos.motivo || 'Consulta veterinaria',
    veterinaria: datos.nombre_veterinaria || 'la veterinaria',
    direccion: datos.direccion_veterinaria || '',
    telefono_vet: datos.telefono_veterinaria || ''
  };
  return tpl.replace(/\{(dueno|mascota|fecha|hora|motivo|veterinaria|direccion|telefono_vet)\}/gi, (_, k) => {
    return mapa[String(k).toLowerCase()] ?? '';
  });
}

async function enviarMensajeWhatsApp({ config, telefonoRaw, mensaje, codigoPais = '549' }) {
  const telefono = normalizarTelefonoWhatsApp(telefonoRaw, codigoPais);
  if (!telefono || telefono.length < 10) {
    throw new Error('Número de teléfono inválido para WhatsApp.');
  }

  const proveedor = String((config && config.wa_proveedor) || 'META_CLOUD').toUpperCase();

  if (proveedor === 'META_CLOUD') {
    const phoneId = String((config && config.wa_phone_number_id) || '').trim();
    const token = String((config && config.wa_access_token) || '').trim();
    if (!phoneId || !token) {
      throw new Error('Falta configurar Phone Number ID y Access Token de WhatsApp Cloud API.');
    }

    const url = `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneId)}/messages`;
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: telefono,
        type: 'text',
        text: { preview_url: false, body: mensaje }
      })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const errMsg = (data.error && data.error.message) || `HTTP ${r.status}`;
      throw new Error(`Meta WhatsApp API: ${errMsg}`);
    }
    return {
      ok: true,
      proveedor: 'META_CLOUD',
      telefono,
      message_id: (data.messages && data.messages[0] && data.messages[0].id) || 'enviado'
    };
  }

  // WEBHOOK_BOT (compatible con Evolution API, BuilderBot, Baileys REST, n8n, Make, UltraMsg)
  const webhookUrl = String((config && config.wa_webhook_url) || '').trim();
  const apiKey = String((config && config.wa_api_key) || '').trim();
  if (!webhookUrl) {
    throw new Error('Falta configurar la URL del Bot / Webhook de WhatsApp.');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers['apikey'] = apiKey;
    headers['x-api-key'] = apiKey;
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const r = await fetch(webhookUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      number: telefono,
      telefono,
      to: telefono,
      text: mensaje,
      message: mensaje
    })
  });
  const txt = await r.text().catch(() => '');
  if (!r.ok) {
    throw new Error(`Webhook Bot HTTP ${r.status}: ${txt.slice(0, 140)}`);
  }
  return { ok: true, proveedor: 'WEBHOOK_BOT', telefono, respuesta: txt.slice(0, 160) || 'OK' };
}

function parseTurnoTimestampUTC(fechaISO, horaHHMM) {
  const mF = String(fechaISO || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!mF) return null;
  const mH = String(horaHHMM || '09:00').match(/^(\d{1,2}):(\d{2})/);
  const hh = mH ? Number(mH[1]) : 9;
  const mm = mH ? Number(mH[2]) : 0;
  return Date.UTC(Number(mF[1]), Number(mF[2]) - 1, Number(mF[3]), hh, mm);
}

// Revisa periódicamente los turnos pendientes dentro de la ventana horaria y envía recordatorios automáticos usando el Bot Global de CuidaVet
async function procesarRecordatoriosPendientes({ dbGet, dbAll, dbRun, ahoraLocalParts }) {
  const globalCfg = await dbGet('SELECT * FROM config_global WHERE id = 1');
  if (!globalCfg || !globalCfg.wa_activo) return { revisados: 0, enviados: 0 };

  const veterinariasActivas = await dbAll(
    `SELECT id AS veterinaria_id, nombre_veterinaria, direccion, telefono AS tel_vet,
            COALESCE(codigo_pais, '549') AS codigo_pais,
            COALESCE(zona_horaria, 'America/Argentina/Buenos_Aires') AS zona_horaria
     FROM veterinarias
     WHERE activo = 1 AND pago_validado = 1`
  );

  if (!veterinariasActivas.length) return { revisados: 0, enviados: 0 };

  const ventanaHoras = Math.max(1, Number(globalCfg.wa_horas_antes || 24));

  let revisados = 0;
  let enviados = 0;

  for (const vet of veterinariasActivas) {
    const { fechaHoy, horaActual } = ahoraLocalParts(vet.zona_horaria);
    // Horario permitido de envío automático en la hora local de cada veterinaria: 08:30 a 21:00
    if (horaActual < '08:30' || horaActual >= '21:00') continue;
    const ahoraTs = parseTurnoTimestampUTC(fechaHoy, horaActual);
    if (!ahoraTs) continue;
    const limiteTs = ahoraTs + ventanaHoras * 3600 * 1000;

    const turnos = await dbAll(
      `SELECT * FROM turnos
       WHERE veterinaria_id = ?
         AND UPPER(estado) = 'PENDIENTE'
         AND COALESCE(recordatorio_enviado, 0) = 0
         AND fecha >= ?`,
      [vet.veterinaria_id, fechaHoy]
    );

    for (const t of turnos) {
      const tTs = parseTurnoTimestampUTC(t.fecha, t.hora);
      if (!tTs || tTs < ahoraTs || tTs > limiteTs) continue;
      revisados++;

      const mensaje = renderizarPlantillaTurno(globalCfg.wa_plantilla, {
        dueno_nombre: t.dueno_nombre,
        mascota_nombre: t.mascota_nombre,
        fecha: t.fecha,
        hora: t.hora,
        motivo: t.motivo,
        nombre_veterinaria: vet.nombre_veterinaria,
        direccion_veterinaria: vet.direccion,
        telefono_veterinaria: vet.tel_vet
      });

      const marcaTiempo = `${fechaHoy} ${horaActual}`;
      try {
        const resEnvio = await enviarMensajeWhatsApp({
          config: globalCfg,
          telefonoRaw: t.telefono,
          mensaje,
          codigoPais: vet.codigo_pais
        });
        await dbRun(
          "UPDATE turnos SET recordatorio_enviado = 1, recordatorio_fecha_hora = ?, recordatorio_error = '' WHERE id = ?",
          [marcaTiempo, t.id]
        );
        await dbRun(
          "INSERT INTO whatsapp_logs (veterinaria_id, turno_id, telefono, mensaje, estado, detalle_respuesta) VALUES (?, ?, ?, ?, 'ENVIADO', ?)",
          [vet.veterinaria_id, t.id, resEnvio.telefono, mensaje, JSON.stringify(resEnvio)]
        );
        enviados++;
      } catch (err) {
        await dbRun(
          'UPDATE turnos SET recordatorio_error = ? WHERE id = ?',
          [String(err.message || err).slice(0, 200), t.id]
        );
        await dbRun(
          "INSERT INTO whatsapp_logs (veterinaria_id, turno_id, telefono, mensaje, estado, detalle_respuesta) VALUES (?, ?, ?, ?, 'ERROR', ?)",
          [vet.veterinaria_id, t.id, normalizarTelefonoWhatsApp(t.telefono, vet.codigo_pais) || t.telefono, mensaje, String(err.message || err).slice(0, 250)]
        );
      }
    }
  }

  return { revisados, enviados };
}

module.exports = {
  DEFAULT_TEMPLATE,
  normalizarTelefonoWhatsApp,
  renderizarPlantillaTurno,
  enviarMensajeWhatsApp,
  procesarRecordatoriosPendientes
};
