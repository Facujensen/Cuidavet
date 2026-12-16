// Módulo de Facturación Electrónica Digital (Normativa AFIP / ARCA Argentina — RG 4291, RG 4892/2020 y RG 5616)
const forge = require('node-forge');

const taCache = new Map();

function xmlEscape(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnescape(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extraerTagXml(xml, tag) {
  const m = String(xml || '').match(new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tag}>`, 'i'));
  return m ? m[1].trim() : '';
}

function limpiarDigitos(str) {
  return String(str || '').replace(/\D+/g, '');
}

// Validación de CUIT argentino con dígito verificador Módulo 11
function validarCuit(cuitRaw) {
  const cuit = limpiarDigitos(cuitRaw);
  if (cuit.length !== 11) return false;
  const mult = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let suma = 0;
  for (let i = 0; i < 10; i++) {
    suma += Number(cuit[i]) * mult[i];
  }
  let digito = 11 - (suma % 11);
  if (digito === 11) digito = 0;
  if (digito === 10) digito = 9;
  return digito === Number(cuit[10]);
}

function normalizarCondicionIva(raw) {
  const s = String(raw || '').toUpperCase().trim();
  if (s.includes('RESPONSABLE') || s === 'RI' || s === 'IVA RESPONSABLE INSCRIPTO') return 'RESPONSABLE_INSCRIPTO';
  if (s.includes('MONOTRIB')) return 'MONOTRIBUTO';
  if (s.includes('EXENTO')) return 'EXENTO';
  return 'CONSUMIDOR_FINAL';
}

// Códigos oficiales AFIP / ARCA:
// 1 = Factura A, 3 = Nota de Crédito A
// 6 = Factura B, 8 = Nota de Crédito B
// 11 = Factura C, 13 = Nota de Crédito C
function determinarTipoComprobante(condEmisorRaw, condReceptorRaw, esNotaCredito = false) {
  const emisor = normalizarCondicionIva(condEmisorRaw || 'MONOTRIBUTO');
  const receptor = normalizarCondicionIva(condReceptorRaw || 'CONSUMIDOR_FINAL');

  if (emisor === 'RESPONSABLE_INSCRIPTO') {
    if (receptor === 'RESPONSABLE_INSCRIPTO' || receptor === 'MONOTRIBUTO') {
      return {
        letra: 'A',
        tipo_cbte: esNotaCredito ? 3 : 1,
        codigo_str: esNotaCredito ? '003' : '001',
        discrimina_iva: true
      };
    }
    return {
      letra: 'B',
      tipo_cbte: esNotaCredito ? 8 : 6,
      codigo_str: esNotaCredito ? '008' : '006',
      discrimina_iva: false,
      transparencia_iva: true
    };
  }

  // Monotributo o Exento emite Factura C
  return {
    letra: 'C',
    tipo_cbte: esNotaCredito ? 13 : 11,
    codigo_str: esNotaCredito ? '013' : '011',
    discrimina_iva: false,
    transparencia_iva: false
  };
}

// Códigos de documento ARCA: 80 = CUIT, 96 = DNI, 99 = Consumidor Final
function determinarDocumentoReceptor(docRaw) {
  const dig = limpiarDigitos(docRaw);
  if (dig.length === 11) {
    return { doc_tipo: 80, doc_nro: dig, etiqueta: 'CUIT', cuit_valido: validarCuit(dig) };
  }
  if (dig.length >= 7 && dig.length <= 8) {
    return { doc_tipo: 96, doc_nro: dig, etiqueta: 'DNI', cuit_valido: false };
  }
  return { doc_tipo: 99, doc_nro: '0', etiqueta: 'Sin identificar', cuit_valido: false };
}

function sumarDiasISO(fechaISO, dias) {
  const [y, m, d] = String(fechaISO).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10);
}

// Generador de QR Oficial AFIP / ARCA según RG 4892/2020
function generarQrArcaOficial({
  fecha,
  cuitEmisor,
  puntoVenta,
  tipoCbte,
  numeroCbte,
  importeTotal,
  docTipoReceptor,
  docNroReceptor,
  tipoCodAut = 'E',
  codAut
}) {
  const payload = {
    ver: 1,
    fecha: String(fecha).slice(0, 10),
    cuit: Number(limpiarDigitos(cuitEmisor)),
    ptoVta: Number(puntoVenta),
    tipoCmp: Number(tipoCbte),
    nroCmp: Number(numeroCbte),
    importe: Math.round(Number(importeTotal || 0) * 100) / 100,
    moneda: 'PES',
    ctz: 1,
    tipoDocRec: Number(docTipoReceptor || 99),
    nroDocRec: Number(limpiarDigitos(docNroReceptor) || 0),
    tipoCodAut: tipoCodAut === 'A' ? 'A' : 'E',
    codAut: Number(limpiarDigitos(codAut) || 0)
  };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  return {
    payload,
    base64: b64,
    url: `https://www.afip.gob.ar/fe/qr/?p=${b64}`
  };
}

async function obtenerSiguienteNumero(dbGet, vetId, puntoVenta, tipoCbte) {
  const r = await dbGet(
    'SELECT COALESCE(MAX(numero_cbte), 0) + 1 AS prox FROM comprobantes_emitidos WHERE veterinaria_id = ? AND punto_venta = ? AND tipo_cbte = ?',
    [vetId, puntoVenta, tipoCbte]
  );
  return Number((r && r.prox) || 1);
}

function condicionIvaReceptorId(cond) {
  if (cond === 'RESPONSABLE_INSCRIPTO') return 1;
  if (cond === 'EXENTO') return 4;
  if (cond === 'MONOTRIBUTO') return 6;
  return 5; // Consumidor Final
}

async function obtenerTicketAccesoWSAA({ cuitEmisor, certPem, keyPem, entorno }) {
  const cacheKey = `${cuitEmisor}:${entorno}`;
  const cached = taCache.get(cacheKey);
  if (cached && cached.expMs > Date.now() + 5 * 60 * 1000) {
    return cached;
  }

  const now = Date.now();
  const genTime = new Date(now - 10 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const expTime = new Date(now + 10 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const uniqueId = Math.floor(now / 1000);

  const ltrXml = `<?xml version="1.0" encoding="UTF-8"?>
<loginTicketRequest version="1.0">
  <header>
    <uniqueId>${uniqueId}</uniqueId>
    <generationTime>${genTime}</generationTime>
    <expirationTime>${expTime}</expirationTime>
  </header>
  <service>wsfe</service>
</loginTicketRequest>`;

  let certObj;
  let keyObj;
  try {
    certObj = forge.pki.certificateFromPem(certPem);
    keyObj = forge.pki.privateKeyFromPem(keyPem);
  } catch (e) {
    const err = new Error('El Certificado (.crt) o la Clave Privada (.key) de ARCA no tienen un formato PEM válido.');
    err.statusCode = 400;
    throw err;
  }

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(ltrXml, 'utf8');
  p7.addCertificate(certObj);
  p7.addSigner({
    key: keyObj,
    certificate: certObj,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() }
    ]
  });
  p7.sign();
  const cmsBase64 = forge.util.encode64(forge.asn1.toDer(p7.toAsn1()).getBytes());

  const wsaaUrl = entorno === 'PRODUCCION'
    ? 'https://wsaa.afip.gov.ar/ws/services/LoginCms'
    : 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms';

  const soapBody = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsaa="http://wsaa.view.sua.dv.fec.afip.gov">
  <soapenv:Header/>
  <soapenv:Body>
    <wsaa:loginCms>
      <wsaa:in0>${cmsBase64}</wsaa:in0>
    </wsaa:loginCms>
  </soapenv:Body>
</soapenv:Envelope>`;

  const resp = await fetch(wsaaUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""' },
    body: soapBody
  });
  const txt = await resp.text();
  if (!resp.ok) {
    const fault = extraerTagXml(txt, 'faultstring') || `HTTP ${resp.status}`;
    const err = new Error(`ARCA WSAA rechazó la autenticación: ${fault}`);
    err.statusCode = 502;
    throw err;
  }

  const innerXml = xmlUnescape(extraerTagXml(txt, 'loginCmsReturn'));
  const token = extraerTagXml(innerXml, 'token');
  const sign = extraerTagXml(innerXml, 'sign');
  const expirationStr = extraerTagXml(innerXml, 'expirationTime');
  if (!token || !sign) {
    const err = new Error('No se pudo obtener Token/Sign desde ARCA WSAA.');
    err.statusCode = 502;
    throw err;
  }

  const expMs = expirationStr ? Date.parse(expirationStr) || (now + 11 * 3600 * 1000) : (now + 11 * 3600 * 1000);
  const ta = { token, sign, expMs };
  taCache.set(cacheKey, ta);
  return ta;
}

async function llamarWSFE({ entorno, soapAction, bodyInner }) {
  const wsfeUrl = entorno === 'PRODUCCION'
    ? 'https://servicios1.afip.gov.ar/wsfev1/service.asmx'
    : 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx';

  const envelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    ${bodyInner}
  </soap:Body>
</soap:Envelope>`;

  const resp = await fetch(wsfeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      SOAPAction: `"http://ar.gov.afip.dif.FEV1/${soapAction}"`
    },
    body: envelope
  });
  const txt = await resp.text();
  if (!resp.ok) {
    const fault = extraerTagXml(txt, 'faultstring') || `HTTP ${resp.status}`;
    const err = new Error(`ARCA WSFEv1 error: ${fault}`);
    err.statusCode = 502;
    throw err;
  }
  return txt;
}

async function emitirDirectoARCA({
  entorno,
  cuitEmisor,
  certPem,
  keyPem,
  ptoVta,
  tipoCbte,
  docTipo,
  docNro,
  condReceptor,
  fechaISO,
  netoGravado,
  ivaMonto,
  importeTotal
}) {
  const ta = await obtenerTicketAccesoWSAA({ cuitEmisor, certPem, keyPem, entorno });

  // 1. Consultar último comprobante autorizado en ARCA
  const xmlUlt = await llamarWSFE({
    entorno,
    soapAction: 'FECompUltimoAutorizado',
    bodyInner: `<FECompUltimoAutorizado xmlns="http://ar.gov.afip.dif.FEV1/">
      <Auth>
        <Token>${xmlEscape(ta.token)}</Token>
        <Sign>${xmlEscape(ta.sign)}</Sign>
        <Cuit>${cuitEmisor}</Cuit>
      </Auth>
      <PtoVta>${ptoVta}</PtoVta>
      <CbteTipo>${tipoCbte}</CbteTipo>
    </FECompUltimoAutorizado>`
  });
  const ultNro = parseInt(extraerTagXml(xmlUlt, 'CbteNro') || '0', 10) || 0;
  const nroCbte = ultNro + 1;
  const cbteFch = String(fechaISO || '').replace(/-/g, '');

  const bloqueIva = ivaMonto > 0
    ? `<Iva>
         <AlicIva>
           <Id>5</Id>
           <BaseImp>${Number(netoGravado).toFixed(2)}</BaseImp>
           <Importe>${Number(ivaMonto).toFixed(2)}</Importe>
         </AlicIva>
       </Iva>`
    : '';

  // 2. Solicitar CAE oficial en ARCA (FECAESolicitar)
  const xmlCae = await llamarWSFE({
    entorno,
    soapAction: 'FECAESolicitar',
    bodyInner: `<FECAESolicitar xmlns="http://ar.gov.afip.dif.FEV1/">
      <Auth>
        <Token>${xmlEscape(ta.token)}</Token>
        <Sign>${xmlEscape(ta.sign)}</Sign>
        <Cuit>${cuitEmisor}</Cuit>
      </Auth>
      <FeCAEReq>
        <FeCabReq>
          <CantReg>1</CantReg>
          <PtoVta>${ptoVta}</PtoVta>
          <CbteTipo>${tipoCbte}</CbteTipo>
        </FeCabReq>
        <FeDetReq>
          <FECAEDetRequest>
            <Concepto>1</Concepto>
            <DocTipo>${docTipo}</DocTipo>
            <DocNro>${docNro}</DocNro>
            <CbteDesde>${nroCbte}</CbteDesde>
            <CbteHasta>${nroCbte}</CbteHasta>
            <CbteFch>${cbteFch}</CbteFch>
            <ImpTotal>${Number(importeTotal).toFixed(2)}</ImpTotal>
            <ImpTotConc>0.00</ImpTotConc>
            <ImpNeto>${Number(netoGravado).toFixed(2)}</ImpNeto>
            <ImpOpEx>0.00</ImpOpEx>
            <ImpTrib>0.00</ImpTrib>
            <ImpIVA>${Number(ivaMonto).toFixed(2)}</ImpIVA>
            <MonId>PES</MonId>
            <MonCotiz>1</MonCotiz>
            <CondicionIVAReceptorId>${condicionIvaReceptorId(condReceptor)}</CondicionIVAReceptorId>
            ${bloqueIva}
          </FECAEDetRequest>
        </FeDetReq>
      </FeCAEReq>
    </FECAESolicitar>`
  });

  const resultado = extraerTagXml(xmlCae, 'Resultado');
  const cae = limpiarDigitos(extraerTagXml(xmlCae, 'CAE'));
  const vtoRaw = limpiarDigitos(extraerTagXml(xmlCae, 'CAEFchVto'));

  if (resultado !== 'A' || !cae) {
    const errMsg = extraerTagXml(xmlCae, 'Msg') || 'ARCA rechazó el comprobante.';
    const err = new Error(`ARCA: ${errMsg}`);
    err.statusCode = 400;
    throw err;
  }

  const caeVto = vtoRaw.length === 8
    ? `${vtoRaw.slice(0, 4)}-${vtoRaw.slice(4, 6)}-${vtoRaw.slice(6, 8)}`
    : sumarDiasISO(fechaISO, 10);

  return { nroCbte, cae, caeVto };
}

async function emitirComprobante({ vet, config, datos, dbGet, dbRun }) {
  const fecha = String(datos.fecha || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const ptoVta = Math.max(1, parseInt((config && config.punto_venta) || 1, 10) || 1);
  const importeTotal = Math.round(Number(datos.importe_total || 0) * 100) / 100;
  const items = Array.isArray(datos.items) ? datos.items : [];
  const esFiscal = Boolean(datos.es_fiscal);

  // 1. Comprobante X (interno, no fiscal)
  if (!esFiscal) {
    const nro = await obtenerSiguienteNumero(dbGet, vet.id, ptoVta, 0);
    const ins = await dbRun(
      `INSERT INTO comprobantes_emitidos
        (veterinaria_id, fecha, es_fiscal, entorno, tipo_cbte, letra, punto_venta, numero_cbte,
         emisor_razon_social, emisor_cuit, emisor_condicion_iva,
         receptor_nombre, receptor_doc_tipo, receptor_doc_nro, receptor_condicion_iva, receptor_domicilio,
         medio_pago, neto_gravado, iva_monto, importe_total, observaciones, items_json)
       VALUES (?, ?, 0, 'INTERNO', 0, 'X', ?, ?, ?, ?, ?, ?, 99, '0', 'CONSUMIDOR_FINAL', '', ?, ?, 0, ?, ?, ?)`,
      [
        vet.id,
        fecha,
        ptoVta,
        nro,
        (config && config.razon_social) || vet.nombre_veterinaria,
        (config && config.cuit) || '',
        (config && config.condicion_iva) || '',
        datos.receptor_nombre || 'Consumidor final',
        datos.medio_pago || 'EFECTIVO',
        importeTotal,
        importeTotal,
        datos.observaciones || '',
        JSON.stringify(items)
      ]
    );
    return dbGet('SELECT * FROM comprobantes_emitidos WHERE id = ?', [ins.lastID]);
  }

  // 2. Factura Electrónica Digital (ARCA / AFIP)
  const cuitEmisor = limpiarDigitos(config && config.cuit);
  const razonSocial = String((config && config.razon_social) || vet.nombre_veterinaria || '').trim();
  const condEmisor = normalizarCondicionIva((config && config.condicion_iva) || 'MONOTRIBUTO');

  if (!cuitEmisor || !validarCuit(cuitEmisor)) {
    const err = new Error('Para emitir Factura Electrónica primero configurá un CUIT válido (11 dígitos) de la veterinaria en la pestaña Configuración → Facturación ARCA/AFIP.');
    err.statusCode = 400;
    throw err;
  }

  const condReceptor = normalizarCondicionIva(datos.receptor_condicion_iva || 'CONSUMIDOR_FINAL');
  const tipoInfo = determinarTipoComprobante(condEmisor, condReceptor, false);
  const docRec = determinarDocumentoReceptor(datos.receptor_doc);

  if (tipoInfo.letra === 'A' && (docRec.doc_tipo !== 80 || !docRec.cuit_valido)) {
    const err = new Error('Para emitir Factura A es obligatorio ingresar un CUIT válido de 11 dígitos del cliente.');
    err.statusCode = 400;
    throw err;
  }

  let netoGravado = importeTotal;
  let ivaMonto = 0;
  if (tipoInfo.discrimina_iva || tipoInfo.transparencia_iva) {
    netoGravado = Math.round((importeTotal / 1.21) * 100) / 100;
    ivaMonto = Math.round((importeTotal - netoGravado) * 100) / 100;
  }

  const entorno = String((config && config.afip_entorno) || 'HOMOLOGACION').toUpperCase() === 'PRODUCCION'
    ? 'PRODUCCION'
    : 'HOMOLOGACION';
  const modo = String((config && config.afip_modo) || 'API_REST').toUpperCase();

  let nroCbte = await obtenerSiguienteNumero(dbGet, vet.id, ptoVta, tipoInfo.tipo_cbte);
  let cae = '';
  let caeVto = '';
  let tipoCodAut = 'E';

  if (entorno === 'PRODUCCION') {
    const certPem = String((config && config.afip_cert) || '').trim();
    const keyPem = String((config && config.afip_key) || '').trim();
    const apiUrl = String((config && config.afip_api_url) || '').trim();
    const caea = limpiarDigitos(config && config.caea_contingencia);

    if (certPem && keyPem) {
      // Conexión directa nativa con ARCA (WSAA + WSFEv1) usando el certificado propio de la veterinaria
      const resArca = await emitirDirectoARCA({
        entorno: 'PRODUCCION',
        cuitEmisor,
        certPem,
        keyPem,
        ptoVta,
        tipoCbte: tipoInfo.tipo_cbte,
        docTipo: docRec.doc_tipo,
        docNro: docRec.doc_nro,
        condReceptor,
        fechaISO: fecha,
        netoGravado,
        ivaMonto,
        importeTotal
      });
      nroCbte = resArca.nroCbte;
      cae = resArca.cae;
      caeVto = resArca.caeVto;
    } else if (modo === 'API_REST' && apiUrl) {
      // Llamada al conector REST AFIP/ARCA configurado (ej. TusFacturasAPP / AfipSDK / microservicio WSFE)
      const resp = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(config.afip_api_key ? { 'X-Api-Key': config.afip_api_key } : {}),
          ...(config.afip_api_token ? { Authorization: `Bearer ${config.afip_api_token}` } : {})
        },
        body: JSON.stringify({
          ambiente: 'PRODUCCION',
          emisor: { cuit: cuitEmisor, razon_social: razonSocial, condicion_iva: condEmisor, punto_venta: ptoVta },
          comprobante: {
            fecha,
            tipo_cbte: tipoInfo.tipo_cbte,
            letra: tipoInfo.letra,
            punto_venta: ptoVta,
            numero_sugerido: nroCbte,
            neto_gravado: netoGravado,
            iva_21: ivaMonto,
            importe_total: importeTotal,
            moneda: 'PES',
            cotizacion: 1
          },
          receptor: {
            nombre: datos.receptor_nombre || 'Consumidor final',
            doc_tipo: docRec.doc_tipo,
            doc_nro: docRec.doc_nro,
            condicion_iva: condReceptor,
            domicilio: datos.receptor_domicilio || ''
          },
          items
        })
      });

      const rJson = await resp.json().catch(() => ({}));
      if (!resp.ok || (!rJson.cae && !rJson.CAE)) {
        const err = new Error(rJson.error || rJson.mensaje || 'El proveedor ARCA/AFIP rechazó la autorización del comprobante.');
        err.statusCode = 502;
        throw err;
      }
      cae = limpiarDigitos(rJson.cae || rJson.CAE);
      caeVto = String(rJson.cae_vencimiento || rJson.CAEFchVto || sumarDiasISO(fecha, 10)).slice(0, 10);
      if (rJson.numero_cbte || rJson.CbteDesde) {
        nroCbte = Number(rJson.numero_cbte || rJson.CbteDesde);
      }
    } else if (caea.length === 14) {
      // Modo resguardo / contingencia por CAEA (RG 2926 / ARCA)
      tipoCodAut = 'A';
      cae = caea;
      caeVto = sumarDiasISO(fecha, 15);
    } else {
      const err = new Error(
        'Entorno PRODUCCIÓN activo sin credenciales ARCA/AFIP conectadas. Configurá la URL/Token de tu conector ARCA (o CAEA de resguardo) en Configuración, o usá entorno HOMOLOGACIÓN para pruebas.'
      );
      err.statusCode = 400;
      throw err;
    }
  } else {
    // Entorno HOMOLOGACIÓN (Testing ARCA): valida reglas fiscales, genera CAE de prueba de 14 dígitos y QR oficial
    const sufijo = String(Date.now()).slice(-12);
    cae = '74' + sufijo;
    caeVto = sumarDiasISO(fecha, 10);
  }

  const qr = generarQrArcaOficial({
    fecha,
    cuitEmisor,
    puntoVenta: ptoVta,
    tipoCbte: tipoInfo.tipo_cbte,
    numeroCbte: nroCbte,
    importeTotal,
    docTipoReceptor: docRec.doc_tipo,
    docNroReceptor: docRec.doc_nro,
    tipoCodAut,
    codAut: cae
  });

  const ins = await dbRun(
    `INSERT INTO comprobantes_emitidos
      (veterinaria_id, fecha, es_fiscal, entorno, tipo_cbte, letra, punto_venta, numero_cbte,
       cae, cae_vencimiento, qr_url, qr_base64,
       emisor_razon_social, emisor_cuit, emisor_condicion_iva,
       receptor_nombre, receptor_doc_tipo, receptor_doc_nro, receptor_condicion_iva, receptor_domicilio,
       medio_pago, neto_gravado, iva_monto, importe_total, observaciones, items_json)
     VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      vet.id,
      fecha,
      entorno,
      tipoInfo.tipo_cbte,
      tipoInfo.letra,
      ptoVta,
      nroCbte,
      cae,
      caeVto,
      qr.url,
      qr.base64,
      razonSocial,
      cuitEmisor,
      condEmisor,
      datos.receptor_nombre || 'Consumidor final',
      docRec.doc_tipo,
      docRec.doc_nro,
      condReceptor,
      datos.receptor_domicilio || '',
      datos.medio_pago || 'EFECTIVO',
      netoGravado,
      ivaMonto,
      importeTotal,
      datos.observaciones || '',
      JSON.stringify(items)
    ]
  );

  return dbGet('SELECT * FROM comprobantes_emitidos WHERE id = ?', [ins.lastID]);
}

module.exports = {
  validarCuit,
  normalizarCondicionIva,
  determinarTipoComprobante,
  determinarDocumentoReceptor,
  generarQrArcaOficial,
  emitirComprobante
};
