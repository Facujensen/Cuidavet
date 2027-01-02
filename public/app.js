(function () {
  'use strict';

  // ---------------- AUTENTICACIÓN Y FETCH ----------------
  const token = sessionStorage.getItem('cuidavet_jwt');
  if (!token) {
    window.location.replace('/');
    return;
  }

  let vet = null;
  try {
    vet = JSON.parse(sessionStorage.getItem('cuidavet_vet') || 'null');
  } catch (_) {
    vet = null;
  }

  let redOnlineReal = navigator.onLine;

  async function apiFetch(url, options = {}) {
    const t = sessionStorage.getItem('cuidavet_jwt');
    if (!t) {
      window.location.replace('/');
      throw new Error('Sin sesión activa');
    }
    const headers = Object.assign(
      { Authorization: 'Bearer ' + t },
      options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {},
      options.headers || {}
    );
    const timeoutMs = Number(options.timeoutMs || 5000);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let res;
    try {
      res = await fetch(url, Object.assign({}, options, { headers, signal: ctrl ? ctrl.signal : options.signal }));
      if (!redOnlineReal) {
        redOnlineReal = true;
        actualizarEstadoRedUI();
      }
    } catch (netErr) {
      if (redOnlineReal) {
        redOnlineReal = false;
        actualizarEstadoRedUI();
      }
      throw netErr;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) {
      const errData = await res.clone().json().catch(() => ({}));
      sessionStorage.removeItem('cuidavet_jwt');
      sessionStorage.removeItem('cuidavet_vet');
      alert(errData.error || 'Tu sesión expiró o tu licencia no está activa.');
      window.location.replace('/');
      throw new Error(errData.error || 'No autorizado');
    }
    return res;
  }

  function getVetId() {
    return (vet && vet.id) ? Number(vet.id) : 0;
  }

  // ---------------- HELPERS ----------------
  function hoyLocal() {
    const d = new Date();
    const off = d.getTimezoneOffset() * 60000;
    return new Date(d.getTime() - off).toISOString().slice(0, 10);
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  const MONEDAS_MAP = {
    ARS: { simbolo: '$', locale: 'es-AR' },
    COP: { simbolo: '$', locale: 'es-CO' },
    MXN: { simbolo: '$', locale: 'es-MX' },
    CLP: { simbolo: '$', locale: 'es-CL' },
    UYU: { simbolo: '$U ', locale: 'es-UY' },
    PYG: { simbolo: 'Gs. ', locale: 'es-PY' },
    PEN: { simbolo: 'S/ ', locale: 'es-PE' },
    USD: { simbolo: 'US$ ', locale: 'en-US' },
    BOB: { simbolo: 'Bs. ', locale: 'es-BO' },
    EUR: { simbolo: '€', locale: 'es-ES' }
  };

  function esPaisArgentina() {
    return !vet || !vet.pais || String(vet.pais).toUpperCase() === 'AR';
  }

  function fmtPesos(n) {
    const v = Number(n || 0);
    const mon = (vet && vet.moneda) || 'ARS';
    const cfg = MONEDAS_MAP[mon] || MONEDAS_MAP.ARS;
    const abs = cfg.simbolo + Math.abs(v).toLocaleString(cfg.locale, { maximumFractionDigits: 2 });
    return v < 0 ? '-' + abs : abs;
  }

  function setMsg(id, text, isErr = false) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('err', Boolean(isErr));
  }

  function pintarHeaderVet() {
    if (!vet) return;
    const infoEl = document.getElementById('vetInfo');
    const locEl = document.getElementById('vetUbicacion');
    if (infoEl) infoEl.textContent = `${vet.nombre_veterinaria || 'Veterinaria'} (#${vet.id})`;
    const monTag = vet.moneda && vet.moneda !== 'ARS' ? ` · ${vet.moneda}` : '';
    if (locEl) locEl.textContent = `${vet.direccion || ''}${monTag}`;

    const esAr = esPaisArgentina();
    const btnFac = document.getElementById('btnFacElec');
    if (btnFac) btnFac.style.display = esAr ? '' : 'none';
    const tabCfg = document.querySelector('.tab[data-tab="secConfig"]');
    if (tabCfg) tabCfg.style.display = esAr ? '' : 'none';
  }

  document.getElementById('btnSalir').addEventListener('click', () => {
    sessionStorage.removeItem('cuidavet_jwt');
    sessionStorage.removeItem('cuidavet_vet');
    window.location.replace('/');
  });

  // Modal SOPORTE
  (function initModalSoporte() {
    const modal = document.getElementById('modalSoporte');
    const abrir = () => {
      if (!modal) return;
      modal.classList.add('open');
      modal.setAttribute('aria-hidden', 'false');
    };
    const cerrar = () => {
      if (!modal) return;
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
    };
    document.getElementById('btnSoporte')?.addEventListener('click', abrir);
    document.getElementById('btnCerrarSoporte')?.addEventListener('click', cerrar);
    document.getElementById('btnOkSoporte')?.addEventListener('click', cerrar);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) cerrar();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal?.classList.contains('open')) cerrar();
    });
  })();

  // ---------------- NAVEGACIÓN DE PESTAÑAS ----------------
  function activarTab(tabId) {
    document.querySelectorAll('.tab[data-tab]').forEach((t) => {
      t.classList.toggle('active', t.getAttribute('data-tab') === tabId);
    });
    document.querySelectorAll('main .sec').forEach((s) => {
      s.classList.toggle('active', s.id === tabId);
    });

    if (tabId === 'secVet') cargarResumenDia();
    if (tabId === 'secPac') cargarPacientes();
    if (tabId === 'secStock') cargarStock();
    if (tabId === 'secCta') cargarCuentasCorrientes();
    if (tabId === 'secCaja') cargarCaja();
    if (tabId === 'secTurnos') cargarTurnos();
    if (tabId === 'secEgresos') cargarEgresos();
    if (tabId === 'secMetricas') cargarMetricasVet();
    if (tabId === 'secConfig') cargarConfiguracionVet();
  }

  document.querySelectorAll('.tab[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => activarTab(btn.getAttribute('data-tab')));
  });

  // ---------------- 1. MI VETERINARIA ----------------
  const movState = {
    resumen: {},
    detallesObj: { EFECTIVO: [], TRANSFERENCIA: [], CUENTA_CORRIENTE: [] },
    detallesPlanos: [],
    turnos: [],
    medio: 'TODOS',
    oculto: false
  };

  function aplanarDetalles(raw) {
    if (Array.isArray(raw)) return raw;
    if (!raw || typeof raw !== 'object') return [];
    const out = [];
    for (const [medioKey, arr] of Object.entries(raw)) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        out.push(Object.assign({}, item, { forma_pago: item.forma_pago || item.medio_pago || medioKey }));
      }
    }
    return out;
  }

  function pintarMovimientoDiario() {
    const r = movState.resumen || {};
    document.getElementById('vTotal').textContent = fmtPesos(r.total_vendido ?? 0);
    document.getElementById('vEfec').textContent = fmtPesos(r.cobrado_efectivo ?? 0);
    document.getElementById('vTrans').textContent = fmtPesos(r.cobrado_transferencia ?? 0);
    document.getElementById('vCta').textContent = fmtPesos(r.en_cuenta_corriente ?? 0);

    document.querySelectorAll('#secVet .kpi.clickable[data-medio]').forEach((k) => {
      k.classList.toggle('selected', k.getAttribute('data-medio') === movState.medio);
    });

    document.getElementById('compResumen').textContent =
      movState.medio === 'TODOS'
        ? 'Composición: Mostrando todos los medios'
        : `Composición: Filtrado por ${movState.medio}`;

    const body = document.getElementById('diaBody');
    const btnTog = document.getElementById('btnToggleDia');
    body.style.display = movState.oculto ? 'none' : '';
    btnTog.textContent = movState.oculto ? 'Mostrar detalle' : 'Ocultar detalle';

    const lista = movState.detallesPlanos.filter((d) => {
      if (movState.medio === 'TODOS') return true;
      return String(d.forma_pago || '').toUpperCase() === movState.medio;
    });

    const tb = document.getElementById('tbDia');
    if (!lista.length) {
      tb.innerHTML = "<tr><td colspan='5'>Sin movimientos para la fecha seleccionada.</td></tr>";
    } else {
      tb.innerHTML = lista
        .map((d, idx) => {
          const badgeCls =
            Number(d.monto || 0) < 0
              ? 'badge-red'
              : d.forma_pago === 'CUENTA_CORRIENTE'
              ? 'badge-amber'
              : 'badge-teal';
          return `<tr class="tbl-row-btn" data-mov-idx="${idx}" data-mov-medio="${esc(movState.medio)}">
            <td>${esc((d.fecha || '').slice(0, 10))}</td>
            <td>${esc(d.cliente || 'Consumidor final')}</td>
            <td><span class="badge ${badgeCls}">${esc(d.forma_pago || '-')}</span></td>
            <td>${esc(d.detalle || d.origen || '-')}</td>
            <td><strong>${fmtPesos(d.monto ?? 0)}</strong></td>
          </tr>`;
        })
        .join('');
    }

    pintarTurnosHoy();
  }

  function pintarTurnosHoy() {
    const tb = document.getElementById('tbTurnosHoy');
    const cnt = document.getElementById('cntTurnosHoy');
    const sub = document.getElementById('subTurnosHoy');
    const fecha = document.getElementById('fechaDia').value || hoyLocal();

    const turnos = (movState.turnos || []).slice().sort((a, b) => String(a.hora || '').localeCompare(String(b.hora || '')));
    const pend = turnos.filter((t) => String(t.estado || 'PENDIENTE').toUpperCase() === 'PENDIENTE');

    cnt.textContent = `${pend.length} ${pend.length === 1 ? 'pendiente' : 'pendientes'}`;
    sub.textContent = `Fecha ${fecha} · ${pend.length} pendiente(s) de ${turnos.length} turno(s).`;

    if (!turnos.length) {
      tb.innerHTML = "<tr><td colspan='6'>No hay turnos programados para esta fecha.</td></tr>";
      return;
    }

    tb.innerHTML = turnos
      .map((t) => {
        const est = String(t.estado || 'PENDIENTE').toUpperCase();
        const estHtml =
          est === 'VINO'
            ? "<span class='est-vino'>Vino</span>"
            : est === 'NO_VINO'
            ? "<span class='est-novino'>No vino</span>"
            : "<span class='est-pend'>Pendiente</span>";

        const waTag = t.recordatorio_enviado
          ? ' <span class="badge badge-teal" title="Recordatorio enviado">✓ WA</span>'
          : '';
        return `<tr>
          <td><strong>${esc(t.hora || '-')}</strong></td>
          <td>${esc(t.mascota_nombre || 'Mascota')}</td>
          <td>${esc(t.dueno_nombre || '-')}${t.telefono ? `<br><small>${esc(t.telefono)}</small>` : ''}${waTag}</td>
          <td>${esc(t.motivo || 'Consulta')}</td>
          <td>${estHtml}</td>
          <td>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm" style="background:#16a34a" data-wa-turno-hoy="${esc(t.id)}">WhatsApp</button>
              <button type="button" class="btn btn-sm btn-vino" data-turno-estado="VINO" data-turno-id="${esc(t.id)}" ${est === 'VINO' ? 'disabled' : ''}>Vino</button>
              <button type="button" class="btn btn-sm btn-novino" data-turno-estado="NO_VINO" data-turno-id="${esc(t.id)}" ${est === 'NO_VINO' ? 'disabled' : ''}>No vino</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  function abrirModalMedio(medio) {
    const titulos = {
      EFECTIVO: 'Composición — Cobrado en efectivo (neto)',
      TRANSFERENCIA: 'Composición — Cobrado por transferencia (neto)',
      CUENTA_CORRIENTE: 'Composición — Cargado en cuenta corriente'
    };
    const lista = movState.detallesObj[medio] || [];
    const total = lista.reduce((acc, x) => acc + Number(x.monto || 0), 0);

    document.getElementById('mMedioTitulo').textContent = titulos[medio] || medio;
    document.getElementById('mMedioResumen').textContent = lista.length
      ? `${lista.length} ${lista.length === 1 ? 'movimiento' : 'movimientos'} · Total: ${fmtPesos(total)}`
      : 'Sin movimientos para este medio en la fecha seleccionada.';

    document.getElementById('tbMedio').innerHTML = lista.length
      ? lista
          .map(
            (d) => `<tr>
            <td>${esc(d.cliente || 'Consumidor final')}</td>
            <td>${esc(d.detalle || '-')}</td>
            <td><span class="badge ${Number(d.monto || 0) < 0 ? 'badge-red' : 'badge-teal'}">${esc(d.origen || 'Venta')}</span></td>
            <td><strong>${fmtPesos(d.monto || 0)}</strong></td>
          </tr>`
          )
          .join('')
      : "<tr><td colspan='4'>Sin movimientos registrados.</td></tr>";

    const modal = document.getElementById('modalMedio');
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
  }

  function cerrarModalMedio() {
    const modal = document.getElementById('modalMedio');
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
  }

  async function cargarResumenDia() {
    const vetId = getVetId();
    if (!vetId) return;
    const inp = document.getElementById('fechaDia');
    if (!inp.value) inp.value = hoyLocal();
    const fecha = inp.value;

    try {
      const r = await apiFetch(`/api/vet/${vetId}/resumen-hoy?fecha=${encodeURIComponent(fecha)}`);
      if (!r.ok) return;
      const data = await r.json();
      movState.resumen = data.resumen || {};
      movState.detallesObj = data.detalles || { EFECTIVO: [], TRANSFERENCIA: [], CUENTA_CORRIENTE: [] };
      movState.detallesPlanos = aplanarDetalles(movState.detallesObj);
      movState.turnos = Array.isArray(data.turnos) ? data.turnos : [];
      pintarMovimientoDiario();
      cargarAuditoriaVet();
    } catch (_) {}
  }

  async function cargarAuditoriaVet() {
    const vetId = getVetId();
    const panel = document.getElementById('panelAuditoriaVet');
    const tb = document.getElementById('tbAuditoriaVet');
    if (!vetId || !panel || !tb) return;
    try {
      const r = await apiFetch(`/api/vet/${vetId}/auditoria`);
      if (!r.ok) return;
      const rows = await r.json();
      if (!Array.isArray(rows) || !rows.length) {
        panel.style.display = 'none';
        return;
      }
      panel.style.display = 'block';
      tb.innerHTML = rows
        .map(
          (a) => `<tr>
          <td><small>${esc(a.creado_en)}</small></td>
          <td><strong>${esc(a.descripcion)}</strong><br><small style="color:#64748b">Fecha mov.: ${esc(a.fecha_movimiento)}</small></td>
          <td><span class="badge badge-amber">${esc(a.cambio_resumen)}</span></td>
          <td>${esc(a.motivo || '-')}</td>
          <td><span class="badge badge-slate">Admin (${esc(a.admin_usuario)})</span></td>
        </tr>`
        )
        .join('');
    } catch (_) {}
  }

  document.getElementById('fechaDia').value = hoyLocal();
  document.getElementById('btnActualizarDia').addEventListener('click', cargarResumenDia);
  document.getElementById('fechaDia').addEventListener('change', cargarResumenDia);
  document.getElementById('btnToggleDia').addEventListener('click', () => {
    movState.oculto = !movState.oculto;
    pintarMovimientoDiario();
  });
  document.getElementById('btnLimpiarMedio').addEventListener('click', () => {
    movState.medio = 'TODOS';
    pintarMovimientoDiario();
  });

  document.querySelectorAll('#secVet .kpi.clickable[data-medio]').forEach((kpi) => {
    kpi.addEventListener('click', () => {
      const medio = kpi.getAttribute('data-medio') || 'TODOS';
      movState.medio = medio;
      pintarMovimientoDiario();
      if (medio !== 'TODOS') abrirModalMedio(medio);
    });
  });

  document.getElementById('tbDia').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-mov-idx]');
    if (!tr) return;
    const lista = movState.detallesPlanos.filter((d) =>
      movState.medio === 'TODOS' ? true : String(d.forma_pago || '').toUpperCase() === movState.medio
    );
    const d = lista[Number(tr.dataset.movIdx)];
    if (!d) return;
    document.getElementById('mMovFecha').textContent = d.fecha || '-';
    document.getElementById('mMovCli').textContent = d.cliente || 'Consumidor final';
    document.getElementById('mMovMedio').textContent = d.forma_pago || '-';
    document.getElementById('mMovDet').textContent = d.detalle || '-';
    document.getElementById('mMovTot').textContent = fmtPesos(d.monto ?? 0);
    document.getElementById('modalMov').classList.add('open');
  });

  document.getElementById('btnCerrarMov').addEventListener('click', () => document.getElementById('modalMov').classList.remove('open'));
  document.getElementById('btnOkMov').addEventListener('click', () => document.getElementById('modalMov').classList.remove('open'));
  document.getElementById('modalMov').addEventListener('click', (e) => {
    if (e.target.id === 'modalMov') e.target.classList.remove('open');
  });
  document.getElementById('btnCerrarMedio').addEventListener('click', cerrarModalMedio);
  document.getElementById('modalMedio').addEventListener('click', (e) => {
    if (e.target.id === 'modalMedio') cerrarModalMedio();
  });

  document.getElementById('tbTurnosHoy').addEventListener('click', async (e) => {
    const btnWa = e.target.closest('[data-wa-turno-hoy]');
    if (btnWa) {
      enviarRecordatorioTurno(btnWa.getAttribute('data-wa-turno-hoy'));
      return;
    }
    const btn = e.target.closest('[data-turno-estado][data-turno-id]');
    if (!btn) return;
    const id = btn.getAttribute('data-turno-id');
    const estado = btn.getAttribute('data-turno-estado');
    const r = await apiFetch(`/api/turnos/${encodeURIComponent(id)}/estado`, {
      method: 'PATCH',
      body: JSON.stringify({ estado })
    });
    if (r.ok) {
      const t = movState.turnos.find((x) => String(x.id) === String(id));
      if (t) t.estado = estado;
      pintarTurnosHoy();
    }
  });

  // ---------------- 2. PACIENTES E HISTORIA ----------------
  let pacSelId = null;
  let pacSelNom = '';
  let pacSelInfo = '';

  function badgeCobro(c) {
    const v = String(c || 'NO_COBRADO');
    if (v === 'EFECTIVO' || v === 'TRANSFERENCIA') return `<span class="badge badge-teal">${esc(v)}</span>`;
    if (v === 'CUENTA_CORRIENTE') return `<span class="badge badge-amber">${esc(v)}</span>`;
    return `<span class="badge badge-slate">${esc(v)}</span>`;
  }

  async function cargarPacientes(queryOverride) {
    const vetId = getVetId();
    if (!vetId) return;
    const q = (queryOverride ?? document.getElementById('qPac').value ?? '').trim();
    const tb = document.getElementById('tbPac');
    tb.innerHTML = "<tr><td colspan='7'>Cargando pacientes...</td></tr>";

    try {
      const url = `/api/vet/${vetId}/pacientes` + (q ? `?q=${encodeURIComponent(q)}` : '');
      const r = await apiFetch(url);
      const rows = await r.json();
      if (!Array.isArray(rows) || !rows.length) {
        tb.innerHTML = "<tr><td colspan='7'>Sin pacientes cargados.</td></tr>";
        return;
      }
      tb.innerHTML = rows
        .map((x) => {
          const info = [
            x.tipo_mascota,
            x.raza,
            x.edad ? `${x.edad}` : '',
            x.peso ? `${x.peso}` : '',
            x.dueno_nombre,
            x.dueno_telefono
          ]
            .filter(Boolean)
            .join(' • ');
          const cliTag = x.codigo_cliente ? ` <span class="badge badge-slate">${esc(x.codigo_cliente)}</span>` : '';
          return `<tr>
            <td><span class="badge badge-slate">#${esc(x.codigo_numero)}</span></td>
            <td><strong>${esc(x.nombre_mascota)}</strong></td>
            <td>${esc(x.tipo_mascota)}${x.raza ? ` / ${esc(x.raza)}` : ''}</td>
            <td>${esc(x.peso || '-')}</td>
            <td>${esc(x.dueno_nombre)}${cliTag}</td>
            <td>${esc(x.dueno_telefono)}</td>
            <td>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <button type="button" class="btn btn-sm" data-hist="${esc(x.id)}" data-nom="${esc(x.nombre_mascota)}" data-info="${esc(info)}">Ver historia</button>
                <button type="button" class="btn btn-del btn-sm" data-del-pac="${esc(x.id)}" data-del-nom="${esc(x.nombre_mascota)}">Eliminar</button>
              </div>
            </td>
          </tr>`;
        })
        .join('');
    } catch (_) {
      tb.innerHTML = "<tr><td colspan='7'>Error al cargar pacientes.</td></tr>";
    }
  }

  async function emitirComprobanteDesdeRegistro({
    url,
    tipoComprobante,
    conceptoItem,
    monto,
    clienteNombre,
    clienteTel,
    medioPago,
    msgElemId
  }) {
    setMsg(msgElemId, 'Generando comprobante...');
    try {
      const r = await apiFetch(url, {
        method: 'POST',
        body: JSON.stringify({ tipo_comprobante: tipoComprobante })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.comprobante) {
        setMsg(msgElemId, d.error || 'No se pudo emitir el comprobante.', true);
        return;
      }
      setMsg(
        msgElemId,
        d.ya_existia
          ? 'Comprobante recuperado listo para imprimir.'
          : `${tipoComprobante === 'FACTURA' ? 'Factura Electrónica' : 'Comprobante X'} emitido correctamente.`
      );
      abrirModalComprobante(
        Boolean(d.comprobante.es_fiscal),
        [{ nombre: conceptoItem, cantidad: 1, precio_unitario: monto }],
        {
          cliente: clienteNombre || 'Consumidor final',
          telefono: clienteTel || '',
          medio: medioPago,
          descuentoPct: 0,
          total: monto,
          comprobante: d.comprobante
        }
      );
    } catch (err) {
      setMsg(msgElemId, 'Error de conexión al emitir comprobante.', true);
    }
  }

  let historiaCache = [];

  async function verHistoria(id, nom, info) {
    pacSelId = id;
    pacSelNom = nom;
    if (typeof info === 'string') pacSelInfo = info;

    document.getElementById('titHist').textContent = `Historia clínica — ${nom}`;
    document.getElementById('boxHist').style.display = 'block';
    const tb = document.getElementById('tbHist');
    tb.innerHTML = "<tr><td colspan='6'>Cargando historia...</td></tr>";

    try {
      const r = await apiFetch(`/api/pacientes/${encodeURIComponent(id)}/historia`);
      const rows = await r.json();
      const lista = Array.isArray(rows) ? rows : [];
      historiaCache = lista;
      const tot = lista.reduce((acc, x) => acc + Number(x.monto_atencion || 0), 0);
      document.getElementById('histMeta').textContent =
        `${pacSelInfo ? pacSelInfo + ' | ' : ''}${lista.length} registro(s) | Total atenciones: ${fmtPesos(tot)}`;
      tb.innerHTML = lista.length
        ? lista
            .map((x) => {
              const cob = String(x.cobrado_en || '').toUpperCase();
              const monto = Number(x.monto_atencion || 0);
              const puedeComp = (cob === 'EFECTIVO' || cob === 'TRANSFERENCIA') && monto > 0;
              const btnsComp = puedeComp
                ? `<button type="button" class="btn btn-sm" style="padding:4px 8px;font-size:11.5px;white-space:nowrap" data-hc-comp="${esc(x.id)}" data-tipo="COMP_X" data-monto="${monto}" data-cobro="${esc(cob)}" data-det="${esc(`${x.tipo_registro || 'Atención'} - ${nom}: ${x.detalle || ''}`)}">Comp. X</button>
                   ${esPaisArgentina() ? `<button type="button" class="btn btn-sm" style="background:#1d4ed8;padding:4px 8px;font-size:11.5px;white-space:nowrap" data-hc-comp="${esc(x.id)}" data-tipo="FACTURA" data-monto="${monto}" data-cobro="${esc(cob)}" data-det="${esc(`${x.tipo_registro || 'Atención'} - ${nom}: ${x.detalle || ''}`)}">Factura</button>` : ''}`
                : '';
              const btns = `<div style="display:flex;gap:4px;align-items:center;flex-wrap:nowrap">
                <button type="button" class="btn btn-sec btn-sm" style="padding:4px 8px;font-size:11.5px;white-space:nowrap" data-hc-edit="${esc(x.id)}">Editar</button>
                ${btnsComp}
              </div>`;
              const fHistCorta = /^\d{4}-\d{2}-\d{2}$/.test(String(x.fecha || ''))
                ? `${x.fecha.slice(8, 10)}/${x.fecha.slice(5, 7)}/${x.fecha.slice(2, 4)}`
                : (x.fecha || '');
              return `<tr>
                <td style="white-space:nowrap">${esc(fHistCorta)}</td>
                <td style="white-space:nowrap"><span class="badge badge-teal">${esc(x.tipo_registro)}</span></td>
                <td>${esc(x.detalle)}</td>
                <td style="white-space:nowrap"><strong>${fmtPesos(monto)}</strong></td>
                <td style="white-space:nowrap">${badgeCobro(x.cobrado_en)}</td>
                <td>${btns}</td>
              </tr>`;
            })
            .join('')
        : "<tr><td colspan='6'>Sin registros en historia clínica.</td></tr>";
    } catch (_) {
      tb.innerHTML = "<tr><td colspan='6'>Error al cargar historia clínica.</td></tr>";
    }
  }

  const modalEditHist = document.getElementById('modalEditHist');
  document.getElementById('btnCerrarEditHist')?.addEventListener('click', () => modalEditHist.classList.remove('open'));
  modalEditHist?.addEventListener('click', (e) => { if (e.target === modalEditHist) modalEditHist.classList.remove('open'); });
  document.getElementById('fEditHist')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('msgEditHist', '');
    const id = document.getElementById('ehId').value;
    const payload = {
      tipo_registro: document.getElementById('ehTipo').value,
      fecha: document.getElementById('ehFecha').value,
      detalle: document.getElementById('ehDetalle').value.trim()
    };
    const r = await apiFetch(`/api/historia/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgEditHist', d.error || 'No se pudo editar el registro.', true);
      return;
    }
    modalEditHist.classList.remove('open');
    await verHistoria(pacSelId, pacSelNom, pacSelInfo);
  });

  document.getElementById('tbHist').addEventListener('click', (e) => {
    const bEdit = e.target.closest('[data-hc-edit]');
    if (bEdit) {
      const reg = historiaCache.find((r) => String(r.id) === String(bEdit.dataset.hcEdit));
      if (!reg) return;
      document.getElementById('ehId').value = reg.id;
      document.getElementById('ehTipo').value = reg.tipo_registro || 'Control';
      document.getElementById('ehFecha').value = reg.fecha || hoyLocal();
      document.getElementById('ehDetalle').value = reg.detalle || '';
      setMsg('msgEditHist', '');
      modalEditHist.classList.add('open');
      return;
    }
    const btn = e.target.closest('[data-hc-comp]');
    if (!btn) return;
    emitirComprobanteDesdeRegistro({
      url: `/api/historia/${encodeURIComponent(btn.dataset.hcComp)}/comprobante`,
      tipoComprobante: btn.dataset.tipo,
      conceptoItem: btn.dataset.det || 'Atención veterinaria',
      monto: Number(btn.dataset.monto || 0),
      clienteNombre: (pacSelInfo.split('•').slice(-2, -1)[0] || '').trim() || 'Consumidor final',
      clienteTel: (pacSelInfo.split('•').slice(-1)[0] || '').trim(),
      medioPago: btn.dataset.cobro || 'EFECTIVO',
      msgElemId: 'msgHist'
    });
  });

  document.getElementById('fHistFecha').value = hoyLocal();
  document.getElementById('btnBuscPac').addEventListener('click', () => cargarPacientes());
  document.getElementById('btnLimpiarPac').addEventListener('click', () => {
    document.getElementById('qPac').value = '';
    cargarPacientes('');
  });
  document.getElementById('qPac').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      cargarPacientes();
    }
  });

  document.getElementById('fPac').addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('msgPac', '');
    const payload = Object.fromEntries(new FormData(e.target).entries());
    const r = await apiFetch(`/api/vet/${getVetId()}/pacientes`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgPac', d.error || 'No se pudo guardar el paciente.', true);
      return;
    }
    setMsg('msgPac', `Paciente guardado (#${d.codigo_numero || ''}).`);
    e.target.reset();
    cargarPacientes();
  });

  document.getElementById('tbPac').addEventListener('click', async (e) => {
    const bHist = e.target.closest('[data-hist]');
    if (bHist) {
      verHistoria(bHist.dataset.hist, bHist.dataset.nom, bHist.dataset.info || '');
      return;
    }

    const bDel = e.target.closest('[data-del-pac]');
    if (bDel) {
      const id = bDel.dataset.delPac;
      const nom = bDel.dataset.delNom || `#${id}`;
      if (!confirm(`¿Eliminar el paciente ${nom} y toda su historia clínica?`)) return;
      const r = await apiFetch(`/api/pacientes/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMsg('msgPac', d.error || 'No se pudo eliminar el paciente.', true);
        return;
      }
      setMsg('msgPac', `Paciente ${nom} eliminado.`);
      if (String(pacSelId) === String(id)) {
        pacSelId = null;
        document.getElementById('boxHist').style.display = 'none';
      }
      cargarPacientes();
    }
  });

  document.getElementById('btnCerrarHist').addEventListener('click', () => {
    pacSelId = null;
    document.getElementById('boxHist').style.display = 'none';
  });

  document.getElementById('fHist').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pacSelId) return;
    setMsg('msgHist', '');
    const body = Object.fromEntries(new FormData(e.target).entries());
    const r = await apiFetch(`/api/pacientes/${encodeURIComponent(pacSelId)}/historia`, {
      method: 'POST',
      body: JSON.stringify(body)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgHist', d.error || 'Error al agregar registro.', true);
      return;
    }
    setMsg('msgHist', 'Registro agregado a historia clínica.');
    e.target.reset();
    document.getElementById('fHistFecha').value = hoyLocal();
    await verHistoria(pacSelId, pacSelNom);
    cargarPacientes();
    cargarResumenDia();
  });

  // ---------------- 3. STOCK Y VENTAS (POS) ----------------
  let prodsCache = [];
  let cart = [];

  function badgeStock(cant, min) {
    const c = Number(cant || 0);
    const m = Number(min || 0);
    if (c <= 0) return `<span class="badge badge-red">${esc(c)}</span>`;
    if (m > 0 && c <= m) return `<span class="badge badge-amber">${esc(c)} (Bajo)</span>`;
    return `<span class="badge badge-teal">${esc(c)}</span>`;
  }

  function redondearPositivo(val, modo) {
    if (!val || val <= 0) return 0;
    const step = modo === '10' ? 10 : modo === '50' ? 50 : modo === '100' ? 100 : 0;
    if (step > 0) {
      return Math.ceil((val - 1e-9) / step) * step;
    }
    return Math.round(val * 100) / 100;
  }

  function pintarSelectVenta(lista) {
    const sel = document.getElementById('vProd');
    const valorPrevio = sel.value;
    if (!lista.length) {
      sel.innerHTML = "<option value=''>Sin productos disponibles</option>";
      actualizarSelectorUnidadPOS();
      return;
    }
    sel.innerHTML =
      "<option value=''>Seleccionar producto...</option>" +
      lista
        .map((p) => {
          const pres = p.presentacion ? ` (${p.presentacion})` : '';
          const sueltoTag = p.se_vende_suelto ? ` | Suelto: ${fmtPesos(p.precio_venta_kg || 0)}/kg (${Number(p.stock_suelto_kg || 0)} kg)` : '';
          return `<option value="${esc(p.id)}" data-precio="${Number(p.precio_venta || 0)}">${esc(p.nombre)}${esc(pres)} — ${fmtPesos(p.precio_venta)} (Stock: ${esc(p.cantidad)})${esc(sueltoTag)}</option>`;
        })
        .join('');
    if (valorPrevio && lista.some((p) => String(p.id) === String(valorPrevio))) {
      sel.value = valorPrevio;
    }
    actualizarSelectorUnidadPOS();
  }

  function actualizarSelectorUnidadPOS() {
    const pid = Number(document.getElementById('vProd')?.value || 0);
    const pObj = prodsCache.find((x) => Number(x.id) === pid);
    const box = document.getElementById('boxModoSueltoPOS');
    const boxMonto = document.getElementById('boxMontoSuelto');
    const selUnidad = document.getElementById('vUnidad');
    const inpCant = document.getElementById('vCant');
    const inpMontoKg = document.getElementById('vMontoKg');
    const lbl = document.getElementById('lblUnidadCant');
    if (!selUnidad || !inpCant || !box) return;

    if (pObj && pObj.se_vende_suelto) {
      box.style.display = 'flex';
      selUnidad.options[0].textContent = `Bolsa cerrada (${fmtPesos(pObj.precio_venta || 0)})`;
      selUnidad.options[1].textContent = `Suelto por Kg (${fmtPesos(pObj.precio_venta_kg || 0)}/kg)`;
      const esKg = selUnidad.value === 'KG';
      inpCant.step = esKg ? 'any' : '1';
      inpCant.min = esKg ? '0.001' : '1';
      if (boxMonto) boxMonto.style.display = esKg ? 'flex' : 'none';
      if (inpMontoKg) {
        if (esKg) {
          const pk = Number(pObj.precio_venta_kg || 0);
          const kg = parseFloat(inpCant.value || '0') || 0;
          if (pk > 0 && kg > 0 && !inpMontoKg.matches(':focus')) {
            inpMontoKg.value = Math.round(kg * pk);
          }
        } else {
          inpMontoKg.value = '';
        }
      }
      if (lbl) lbl.textContent = esKg ? `Disponible suelto: ${Number(pObj.stock_suelto_kg || 0)} kg` : `Disponible: ${Number(pObj.cantidad || 0)} bolsa(s)`;
    } else {
      box.style.display = 'none';
      selUnidad.value = 'UNIDAD';
      if (boxMonto) boxMonto.style.display = 'none';
      if (inpMontoKg) inpMontoKg.value = '';
      inpCant.step = '1';
      inpCant.min = '1';
      if (lbl) lbl.textContent = '';
    }
  }

  function renderAlertaStockMinimo(lista) {
    const box = document.getElementById('cvAlertaStockMin');
    const bajos = lista.filter((p) => Number(p.stock_minimo || 0) > 0 && Number(p.cantidad || 0) <= Number(p.stock_minimo || 0));

    if (!bajos.length) {
      box.style.cssText =
        'margin-bottom:10px;padding:10px 14px;border-radius:10px;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:13px';
      box.innerHTML =
        "<span><b>Stock mínimo OK:</b> no hay productos debajo del mínimo configurado.</span><button type='button' id='cvVerRepMin' class='btn btn-sec btn-sm'>Ver reporte</button>";
    } else {
      const nombres = bajos.slice(0, 4).map((x) => x.nombre).join(', ') + (bajos.length > 4 ? ` y ${bajos.length - 4} más` : '');
      box.style.cssText =
        'margin-bottom:10px;padding:10px 14px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:13px';
      box.innerHTML = `<span><b>Alerta de stock mínimo (${bajos.length}):</b> hay productos debajo del mínimo (${esc(nombres)}).</span><button type='button' id='cvVerRepMin' class='btn btn-sm'>Ver reporte</button>`;
    }

    document.getElementById('cvVerRepMin').onclick = () => abrirModalReporteMinimo(bajos);
  }

  function abrirModalReporteMinimo(items) {
    const old = document.getElementById('cvModalMin');
    if (old) old.remove();

    const filas = items.length
      ? items
          .map((pr) => {
            const cant = Number(pr.cantidad || 0);
            const min = Number(pr.stock_minimo || 0);
            const falt = Math.max(0, min - cant);
            return `<tr>
              <td><b>${esc(pr.nombre)}</b>${pr.presentacion ? ` <small style="color:#64748b">(${esc(pr.presentacion)})</small>` : ''}</td>
              <td style="text-align:center;color:#b91c1c;font-weight:700">${esc(cant)}</td>
              <td style="text-align:center">${esc(min)}</td>
              <td style="text-align:center;font-weight:700;color:#92400e">${esc(falt)}</td>
              <td style="text-align:right">${fmtPesos(pr.precio_compra || 0)}</td>
            </tr>`;
          })
          .join('')
      : "<tr><td colspan='5'>No hay productos por debajo del stock mínimo configurado.</td></tr>";

    const ov = document.createElement('div');
    ov.id = 'cvModalMin';
    ov.className = 'modal-backdrop open';
    ov.innerHTML = `
      <div class="modal-box wide">
        <div class="modal-head">
          <div>
            <h3 style="color:#b91c1c">Reporte de productos debajo del stock mínimo</h3>
            <div style="font-size:13px;color:#64748b">Total en alerta: <b>${items.length}</b></div>
          </div>
          <div style="display:flex;gap:8px">
            <button type="button" id="cvPrintMin" class="btn btn-sm">Imprimir / PDF</button>
            <button type="button" id="cvCerrarMin" class="btn btn-sec btn-sm">Cerrar</button>
          </div>
        </div>
        <div class="tbl-wrap">
          <table>
            <thead><tr><th>Producto</th><th>Stock</th><th>Mínimo</th><th>Faltante</th><th>Compra</th></tr></thead>
            <tbody>${filas}</tbody>
          </table>
        </div>
      </div>`;

    document.body.appendChild(ov);
    document.getElementById('cvCerrarMin').onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    document.getElementById('cvPrintMin').onclick = () => {
      const w = window.open('', '_blank', 'width=760,height=640');
      if (!w) return;
      w.document.write(`<!doctype html><html><head><title>Reporte Stock Mínimo</title><style>@page{size:A4 portrait;margin:12mm}body{font-family:Arial,sans-serif;padding:12px;margin:0}table{width:100%;border-collapse:collapse;margin-top:14px}th,td{border:1px solid #cbd5e1;padding:8px}th{background:#f1f5f9}@media print{.pr{display:none}}</style></head><body><h2>Reporte de productos debajo del stock mínimo</h2><div><b>Fecha:</b> ${esc(hoyLocal())} — <b>Total:</b> ${items.length}</div><table><thead><tr><th>Producto</th><th>Stock</th><th>Mínimo</th><th>Faltante</th><th>Compra</th></tr></thead><tbody>${filas}</tbody></table><br><button class="pr" onclick="window.print()">Imprimir / Guardar PDF</button></body></html>`);
      w.document.close();
    };
  }

  let stockVerTodos = false;

  function renderTablaStock(lista, { sinLimite = false } = {}) {
    const tb = document.getElementById('tbStock');
    const wrap = document.getElementById('wrapTablaStock');
    const bar = document.getElementById('barStockVerTodo');
    const txtMostrando = document.getElementById('txtStockMostrando');
    const btnToggle = document.getElementById('btnToggleStockTodos');

    const ordenada = [...(lista || [])].sort((a, b) =>
      String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es', { sensitivity: 'base' })
    );

    if (!ordenada.length) {
      tb.innerHTML = "<tr><td colspan='6'>Sin productos para mostrar.</td></tr>";
      if (wrap) {
        wrap.style.maxHeight = '';
        wrap.style.overflowY = '';
      }
      if (bar) bar.style.display = 'none';
      return;
    }

    const superaLimite = ordenada.length > 15;
    const mostrarTodos = sinLimite || stockVerTodos || !superaLimite;
    const visibles = mostrarTodos ? ordenada : ordenada.slice(0, 15);

    if (wrap) {
      if (!sinLimite && stockVerTodos && superaLimite) {
        wrap.style.maxHeight = '520px';
        wrap.style.overflowY = 'auto';
      } else {
        wrap.style.maxHeight = '';
        wrap.style.overflowY = '';
      }
    }

    if (bar && txtMostrando && btnToggle) {
      if (!sinLimite && superaLimite) {
        bar.style.display = 'flex';
        txtMostrando.textContent = stockVerTodos
          ? `Mostrando los ${ordenada.length} productos ordenados alfabéticamente (deslizá para ver más).`
          : `Mostrando los primeros 15 de ${ordenada.length} productos (ordenados A-Z).`;
        btnToggle.textContent = stockVerTodos ? 'Mostrar solo 15' : `Ver todos (${ordenada.length})`;
        btnToggle.onclick = () => {
          stockVerTodos = !stockVerTodos;
          filtrarStock();
        };
      } else {
        bar.style.display = 'none';
      }
    }

    tb.innerHTML = visibles
      .map((pr) => {
        const meta = [pr.presentacion, pr.marca, pr.categoria].filter(Boolean).join(' · ');
        const cant = Number(pr.cantidad || 0);
        const min = Number(pr.stock_minimo || 0);
        const alerta = min > 0 && cant <= min ? ' style="background:#fff5f5"' : '';
        const esSuelto = Boolean(pr.se_vende_suelto);
        const sueltoMeta = esSuelto && Number(pr.precio_venta_kg || 0) > 0
          ? `${meta ? ' · ' : ''}Suelto ${fmtPesos(pr.precio_venta_kg)}/kg`
          : '';
        const sueltoStock = esSuelto
          ? ` <span class="badge badge-slate" style="margin-left:3px">${Number(pr.stock_suelto_kg || 0)} kg</span>`
          : '';
        const btnAbrirBolsa = esSuelto && Number(pr.kg_por_bolsa || 0) > 0
          ? `<button type="button" class="btn btn-sm" style="background:#0284c7;padding:5px 9px" data-abrir-bolsa="${esc(pr.id)}" title="Abrir 1 bolsa (+${Number(pr.kg_por_bolsa)} kg sueltos)">Abrir</button>`
          : '';
        return `<tr${alerta}>
          <td><strong>${esc(pr.nombre)}</strong>${(meta || sueltoMeta) ? `<br><small style="color:#64748b">${esc(meta)}<span style="color:#0f766e;font-weight:600">${esc(sueltoMeta)}</span></small>` : ''}</td>
          <td>${fmtPesos(pr.precio_compra || 0)}</td>
          <td>${fmtPesos(pr.precio_venta || 0)}</td>
          <td style="white-space:nowrap">${badgeStock(cant, min)}${sueltoStock}</td>
          <td>${esc(min)}</td>
          <td>
            <div style="display:flex;gap:4px;align-items:center;flex-wrap:nowrap">
              <input type="number" min="1" step="1" placeholder="Cant." data-rep-cant="${esc(pr.id)}" style="width:54px;padding:4px 5px;border:1px solid #cbd5e1;border-radius:6px" />
              <button type="button" class="btn btn-sm" style="padding:5px 9px" data-rep-bulk="${esc(pr.id)}">Reponer</button>
              <button type="button" class="btn btn-sec btn-sm" style="padding:5px 8px" data-rep="${esc(pr.id)}">+1</button>
              ${btnAbrirBolsa}
              <button type="button" class="btn btn-sec btn-sm" style="padding:5px 9px" data-ep="${esc(pr.id)}">Precios</button>
              <button type="button" class="btn btn-del btn-sm" style="padding:5px 9px" data-del-prod="${esc(pr.id)}">Borrar</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  function filtrarStock() {
    const q = (document.getElementById('cvBuscarStock').value || '').trim().toLowerCase();
    const lista = !q
      ? prodsCache
      : prodsCache.filter((p) =>
          `${p.nombre || ''} ${p.presentacion || ''} ${p.categoria || ''} ${p.marca || ''}`.toLowerCase().includes(q)
        );
    renderTablaStock(lista, { sinLimite: Boolean(q) });
  }

  async function cargarStock() {
    const vetId = getVetId();
    if (!vetId) return;
    try {
      const r = await apiFetch(`/api/vet/${vetId}/productos`);
      const data = await r.json();
      prodsCache = Array.isArray(data) ? data : [];
      if (window.CuidaVetOffline) {
        window.CuidaVetOffline.guardarSnapshot(vetId, 'productos', prodsCache);
      }
      document.getElementById('cntProd').textContent = `${prodsCache.length} ${prodsCache.length === 1 ? 'producto' : 'productos'}`;
      pintarSelectVenta(prodsCache);
      renderAlertaStockMinimo(prodsCache);
      filtrarStock();
    } catch (_) {
      if (window.CuidaVetOffline) {
        const cached = await window.CuidaVetOffline.leerSnapshot(vetId, 'productos');
        if (Array.isArray(cached)) {
          prodsCache = cached;
          document.getElementById('cntProd').textContent = `${prodsCache.length} productos (offline)`;
          pintarSelectVenta(prodsCache);
          renderAlertaStockMinimo(prodsCache);
          filtrarStock();
        }
      }
    }
  }

  function actualizarVisorPOS() {
    const sub = cart.reduce((acc, it) => acc + Number(it.cantidad) * Number(it.precio_unitario), 0);
    const pct = Math.min(100, Math.max(0, Number(document.getElementById('cvDescPct').value || 0)));
    const desc = Math.round(sub * (pct / 100) * 100) / 100;
    const tot = Math.max(0, sub - desc);
    document.getElementById('cvVisorSub').textContent = fmtPesos(sub);
    document.getElementById('cvVisorDesc').textContent = '-' + fmtPesos(desc);
    document.getElementById('cvVisorTot').textContent = fmtPesos(tot);
    return { sub, pct, desc, tot };
  }

  function pintarCarrito() {
    const tb = document.getElementById('tbCart');
    if (!cart.length) {
      tb.innerHTML = "<tr><td colspan='5'>Carrito vacío.</td></tr>";
      actualizarVisorPOS();
      return;
    }
    tb.innerHTML = cart
      .map((it, idx) => {
        const sub = Number(it.cantidad) * Number(it.precio_unitario);
        return `<tr>
          <td><strong>${esc(it.nombre)}</strong></td>
          <td>${esc(it.cantidad)}</td>
          <td>${fmtPesos(it.precio_unitario)}</td>
          <td><strong>${fmtPesos(sub)}</strong></td>
          <td><button type="button" class="btn btn-sec btn-sm" data-del-cart="${idx}">Quitar</button></td>
        </tr>`;
      })
      .join('');
    actualizarVisorPOS();
  }

  let ultimoModoSuelto = 'KG'; // 'KG' | 'MONTO'

  function agregarAlCarrito() {
    const pid = Number(document.getElementById('vProd').value);
    const pObj = prodsCache.find((x) => Number(x.id) === pid);
    if (!pObj) return;
    const selUnidad = document.getElementById('vUnidad');
    const unidad = pObj.se_vende_suelto && selUnidad && selUnidad.value === 'KG' ? 'KG' : 'UNIDAD';
    const rawCant = parseFloat(document.getElementById('vCant').value || '1');
    const montoFijo = unidad === 'KG' && ultimoModoSuelto === 'MONTO'
      ? Number(document.getElementById('vMontoKg')?.value || 0)
      : 0;

    const cant = unidad === 'KG'
      ? Math.max(0.001, Math.round((rawCant || 1) * 1000) / 1000)
      : Math.max(1, parseInt(rawCant || 1, 10) || 1);

    const precioKg = Number(pObj.precio_venta_kg || 0);
    const precioUnit = unidad === 'KG'
      ? (montoFijo > 0 ? Math.round((montoFijo / cant) * 100) / 100 : precioKg)
      : Number(pObj.precio_venta || 0);

    const ex = !montoFijo ? cart.find((x) => Number(x.producto_id) === pid && (x.unidad_venta || 'UNIDAD') === unidad && !x.importe_fijo) : null;
    if (ex) {
      ex.cantidad = Math.round((ex.cantidad + cant) * 1000) / 1000;
    } else {
      const pres = pObj.presentacion ? ` (${pObj.presentacion})` : '';
      cart.push({
        producto_id: pObj.id,
        nombre: unidad === 'KG' ? `${pObj.nombre} (Suelto x kg)` : `${pObj.nombre}${pres}`,
        cantidad: cant,
        unidad_venta: unidad,
        precio_unitario: precioUnit,
        importe_fijo: montoFijo > 0 ? montoFijo : 0
      });
    }
    pintarCarrito();
  }

  function abrirModalComprobante(esFactura, snapItems, ventaMeta) {
    const old = document.getElementById('cvCompModalFijo');
    if (old) old.remove();

    const cbte = ventaMeta.comprobante || null;
    const vN = (cbte && cbte.emisor_razon_social) || (vet && vet.nombre_veterinaria) || 'Veterinaria CuidaVet';
    const vD = (vet && vet.direccion) || '';
    const letra = (cbte && cbte.letra) || (esFactura ? 'C' : 'X');
    const codCbte = cbte && cbte.tipo_cbte ? String(cbte.tipo_cbte).padStart(3, '0') : (esFactura ? '011' : '000');
    const ptoVtaStr = String((cbte && cbte.punto_venta) || 1).padStart(5, '0');
    const nroCbteStr = cbte && cbte.numero_cbte
      ? String(cbte.numero_cbte).padStart(8, '0')
      : String(Math.floor(1 + Math.random() * 99999)).padStart(8, '0');
    const nroIngresado = ventaMeta.desdeHistorial ? '' : (document.getElementById('cvNroComp')?.value || '').trim();
    const nroFormateado = nroIngresado || `${ptoVtaStr}-${nroCbteStr}`;
    const fec = (cbte && cbte.fecha) || new Date().toLocaleDateString('es-AR');

    const filas = snapItems
      .map((x) => {
        const sub = Number(x.cantidad) * Number(x.precio_unitario);
        return `<tr>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0">${esc(x.nombre)}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center">${esc(x.cantidad)}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right">${fmtPesos(x.precio_unitario)}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700">${fmtPesos(sub)}</td>
        </tr>`;
      })
      .join('');

    const docFisc = (cbte && cbte.receptor_doc_nro && cbte.receptor_doc_nro !== '0')
      ? cbte.receptor_doc_nro
      : (ventaMeta.desdeHistorial ? 'Sin informar' : ((document.getElementById('vDocFiscal')?.value || '').trim() || 'Sin informar'));
    const condIva = (cbte && cbte.receptor_condicion_iva)
      || (ventaMeta.desdeHistorial ? 'CONSUMIDOR_FINAL' : (document.getElementById('vCondIva')?.value || 'CONSUMIDOR_FINAL'));
    const domFisc = (cbte && cbte.receptor_domicilio)
      || (ventaMeta.desdeHistorial ? 'No informado' : ((document.getElementById('vDomFiscal')?.value || '').trim() || 'No informado'));
    const obs = (cbte && cbte.observaciones)
      || (ventaMeta.desdeHistorial ? '' : (document.getElementById('cvObsComp')?.value || '').trim());

    const datosEmisorExtra = esFactura && cbte
      ? `<div style="font-size:11.5px;margin-top:3px;opacity:0.95">CUIT: <b>${esc(cbte.emisor_cuit || '-')}</b> · IVA: <b>${esc(cbte.emisor_condicion_iva || '-')}</b></div>`
      : '';

    const bannerHomologacion = esFactura && cbte && cbte.entorno === 'HOMOLOGACION'
      ? `<div style="background:#fef3c7;color:#92400e;padding:6px 14px;font-size:11.5px;font-weight:800;text-align:center;border-bottom:1px solid #fde68a">
          ENTORNO DE HOMOLOGACIÓN (TESTING ARCA/AFIP) — COMPROBANTE DE PRUEBA
        </div>`
      : '';

    const datosFisc = esFactura
      ? `<b>CUIT/DNI:</b> ${esc(docFisc)}<br><b>Condición IVA:</b> ${esc(condIva)}<br><b>Domicilio:</b> ${esc(domFisc)}`
      : '<b>Comprobante interno:</b> Documento no válido como factura';

    const datosAfip = esFactura && cbte
      ? `<b>Pto. Venta:</b> ${esc(ptoVtaStr)} · <b>Comp. Nro:</b> ${esc(nroCbteStr)}<br><b>CAE:</b> ${esc(cbte.cae || '-')}<br><b>Vto. CAE:</b> ${esc(cbte.cae_vencimiento || '-')}`
      : '<b>Estado:</b> Emitido en caja';

    let desgloseIvaHtml = '';
    if (esFactura && cbte) {
      if (letra === 'A') {
        desgloseIvaHtml = `<div style="text-align:right;font-size:13px;color:#334155;margin-bottom:6px">
          Neto Gravado: <b>${fmtPesos(cbte.neto_gravado)}</b> &nbsp;|&nbsp; IVA (21%): <b>${fmtPesos(cbte.iva_monto)}</b>
        </div>`;
      } else if (letra === 'B' && Number(cbte.iva_monto || 0) > 0) {
        desgloseIvaHtml = `<div style="text-align:right;font-size:11.5px;color:#64748b;margin-bottom:6px">
          Régimen de Transparencia Fiscal al Consumidor (Ley 27.743) — IVA Contenido: ${fmtPesos(cbte.iva_monto)}
        </div>`;
      }
    }

    const qrImgUrl = esFactura && cbte && cbte.qr_url
      ? `https://api.qrserver.com/v1/create-qr-code/?size=115x115&data=${encodeURIComponent(cbte.qr_url)}`
      : '';

    const pieAfipQrHtml = esFactura && cbte && cbte.qr_url
      ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px;margin-top:12px">
          <div style="display:flex;align-items:center;gap:12px">
            <img src="${qrImgUrl}" alt="QR Oficial ARCA" style="width:92px;height:92px;border:1px solid #cbd5e1;border-radius:6px;background:#fff" />
            <div style="font-size:12px;color:#334155;line-height:1.45">
              <div style="font-weight:800;color:#0f172a">Comprobante Autorizado — ARCA / AFIP</div>
              <div><b>CAE N°:</b> ${esc(cbte.cae)}</div>
              <div><b>Fecha Vto. CAE:</b> ${esc(cbte.cae_vencimiento)}</div>
              <div style="font-size:11px;color:#64748b">Código QR Oficial RG 4892/2020</div>
            </div>
          </div>
          <div style="text-align:right">
            <div style="font-size:12px;color:#64748b;font-weight:700">IMPORTE TOTAL</div>
            <div style="font-size:22px;font-weight:800;color:#0f172a">${fmtPesos(ventaMeta.total)}</div>
          </div>
        </div>`
      : '';

    const cardHtml = `
      <div class="comp-sheet" style="background:#fff;border:1px solid #cbd5e1;border-radius:12px;overflow:hidden;max-width:740px;width:100%;max-height:90vh;overflow-y:auto;font-family:Segoe UI,Arial,sans-serif;color:#0f172a">
        ${bannerHomologacion}
        <div style="background:${esFactura ? '#1d4ed8' : '#0f766e'};color:#fff;padding:16px 20px;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px">
          <div style="display:flex;align-items:center;gap:12px">
            <img src="${window.location.origin}/logo-icon.png" alt="CuidaVet" style="width:44px;height:44px;border-radius:10px;object-fit:cover;border:1px solid rgba(255,255,255,0.25)" />
            <div>
              <div style="font-size:18px;font-weight:800">${esc(vN)}</div>
              <div style="font-size:12px">${esc(vD)}</div>
              ${datosEmisorExtra}
            </div>
          </div>
          <div style="background:#fff;color:#0f172a;border-radius:10px;padding:6px 14px;text-align:center;min-width:64px;box-shadow:0 2px 8px rgba(0,0,0,0.18)">
            <div style="font-size:24px;font-weight:900;line-height:1">${esc(letra)}</div>
            <div style="font-size:10px;font-weight:700;color:#475569">COD. ${esc(codCbte)}</div>
          </div>
          <div style="text-align:right">
            <div style="font-weight:800">${esFactura ? `FACTURA ${esc(letra)}` : 'COMPROBANTE X'}</div>
            <div style="font-weight:700">N° ${esc(nroFormateado)}</div>
            <div style="font-size:12px">Fecha: ${esc(fec)}</div>
          </div>
        </div>
        <div style="padding:18px">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;font-size:13px">
            <div style="background:#f8fafc;padding:10px;border-radius:8px"><b>Cliente:</b> ${esc(ventaMeta.cliente)}<br><b>Tel:</b> ${esc(ventaMeta.telefono || '-')}<br>${datosFisc}</div>
            <div style="background:#f8fafc;padding:10px;border-radius:8px"><b>Condición de pago:</b> ${esc(ventaMeta.medio)}<br>${datosAfip}</div>
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:12px">
            <thead><tr style="background:#f1f5f9"><th style="padding:8px;text-align:left">Producto / Detalle</th><th style="padding:8px">Cant.</th><th style="padding:8px;text-align:right">Unit.</th><th style="padding:8px;text-align:right">Subtotal</th></tr></thead>
            <tbody>${filas}</tbody>
          </table>
          ${ventaMeta.descuentoPct > 0 ? `<div style="text-align:right;font-size:13px;color:#64748b;margin-bottom:6px">Descuento aplicado: ${esc(ventaMeta.descuentoPct)}%</div>` : ''}
          ${desgloseIvaHtml}
          ${obs ? `<div style="font-size:12px;color:#475569;margin-bottom:10px"><b>Observaciones:</b> ${esc(obs)}</div>` : ''}
          ${pieAfipQrHtml}
          <div style="display:flex;justify-content:space-between;align-items:center;border-top:2px solid #e2e8f0;padding-top:12px;margin-top:12px">
            <div style="display:flex;gap:8px" class="no-print">
              <button type="button" id="cvBtnPrintComp" style="padding:9px 16px;background:#0f766e;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer">Imprimir / PDF (Vertical)</button>
              <button type="button" id="cvBtnCloseComp" style="padding:9px 14px;background:#e2e8f0;color:#0f172a;border:none;border-radius:8px;font-weight:700;cursor:pointer">Cerrar</button>
            </div>
            ${!pieAfipQrHtml ? `<div style="font-size:20px;font-weight:800">Total: ${fmtPesos(ventaMeta.total)}</div>` : '<div></div>'}
          </div>
        </div>
      </div>`;

    const ov = document.createElement('div');
    ov.id = 'cvCompModalFijo';
    ov.className = 'modal-backdrop open';
    ov.innerHTML = cardHtml;
    document.body.appendChild(ov);

    document.getElementById('cvBtnCloseComp').onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    document.getElementById('cvBtnPrintComp').onclick = () => {
      const w = window.open('', '_blank', 'width=760,height=920');
      if (w) {
        w.document.write(`<!doctype html><html lang="es"><head><meta charset="UTF-8"><title>${esFactura ? 'Factura Electrónica' : 'Comprobante X'}</title><style>
          @page { size: A4 portrait; margin: 12mm; }
          * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          html, body { margin: 0; padding: 0; width: 100%; background: #fff; }
          body { padding: 8px; display: flex; justify-content: center; }
          .comp-sheet { max-width: 100% !important; max-height: none !important; overflow: visible !important; box-shadow: none !important; }
          @media print {
            body { padding: 0; }
            .no-print { display: none !important; }
          }
        </style></head><body>${cardHtml}<script>
          window.addEventListener('load', function() { setTimeout(function(){ window.print(); }, 180); });
        <\/script></body></html>`);
        w.document.close();
      }
    };
  }

  async function confirmarVenta(modoComprobante = null) {
    setMsg('msgVenta', '');
    if (!cart.length) {
      setMsg('msgVenta', 'Agregá al menos un producto al carrito.', true);
      return;
    }

    const medio = document.getElementById('vMedio').value || 'EFECTIVO';
    const cli = (document.getElementById('vCli').value || '').trim() || (medio === 'CUENTA_CORRIENTE' ? '' : 'Consumidor final');
    const tel = (document.getElementById('vTel').value || '').trim();
    const fecha = document.getElementById('fechaDia').value || hoyLocal();
    const { pct } = actualizarVisorPOS();

    if (medio === 'CUENTA_CORRIENTE' && !cli) {
      setMsg('msgVenta', 'Indicá el nombre del cliente para vender en cuenta corriente.', true);
      return;
    }

    const snap = cart.map((x) => Object.assign({}, x));
    const payloadVenta = {
      items: snap.map((x) => ({
        producto_id: x.producto_id,
        cantidad: x.cantidad,
        unidad_venta: x.unidad_venta || 'UNIDAD',
        importe_fijo: x.importe_fijo || 0
      })),
      forma_pago: medio,
      cliente_nombre: cli,
      cliente_telefono: tel,
      fecha,
      descuento_pct: pct,
      tipo_comprobante: modoComprobante || '',
      receptor_doc: (document.getElementById('vDocFiscal').value || '').trim(),
      receptor_condicion_iva: document.getElementById('vCondIva').value || 'CONSUMIDOR_FINAL',
      receptor_domicilio: (document.getElementById('vDomFiscal').value || '').trim(),
      observaciones: (document.getElementById('cvObsComp').value || '').trim()
    };

    async function guardarVentaOffline() {
      if (modoComprobante === 'FACTURA') {
        setMsg('msgVenta', 'Sin internet no es posible solicitar el CAE a ARCA/AFIP. Emití un Comprobante X para trabajar offline.', true);
        return;
      }
      if (!window.CuidaVetOffline) {
        setMsg('msgVenta', 'Sin conexión a internet.', true);
        return;
      }
      const { tot } = actualizarVisorPOS();
      const vetId = getVetId();
      await window.CuidaVetOffline.encolarOperacion({
        vetId,
        tipo: 'VENTA',
        payload: payloadVenta,
        resumenUi: `Venta ${medio} (${snap.length} ítem/s) por ${fmtPesos(tot)} — ${cli}`
      });
      // Descontar stock localmente en caché para que la pantalla quede actualizada
      for (const it of snap) {
        const pLocal = prodsCache.find((p) => Number(p.id) === Number(it.producto_id));
        if (pLocal) pLocal.cantidad = Math.max(0, Number(pLocal.cantidad || 0) - Number(it.cantidad || 0));
      }
      await window.CuidaVetOffline.guardarSnapshot(vetId, 'productos', prodsCache);
      pintarSelectVenta(prodsCache);
      filtrarStock();

      cart = [];
      pintarCarrito();
      setMsg('msgVenta', `🟡 Sin internet: venta guardada en modo offline (${fmtPesos(tot)}). Se sincronizará automáticamente al volver la conexión.`);
      actualizarEstadoRedUI();

      if (modoComprobante === 'COMP_X') {
        abrirModalComprobante(false, snap, {
          cliente: cli,
          telefono: tel,
          medio,
          descuentoPct: pct,
          total: tot,
          comprobante: null
        });
      }
    }

    if (!navigator.onLine || !redOnlineReal) {
      await guardarVentaOffline();
      return;
    }

    let r;
    try {
      r = await apiFetch(`/api/vet/${getVetId()}/ventas`, {
        method: 'POST',
        body: JSON.stringify(payloadVenta)
      });
    } catch (_) {
      await guardarVentaOffline();
      return;
    }

    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgVenta', d.error || 'Error al registrar la venta.', true);
      return;
    }

    cart = [];
    pintarCarrito();
    setMsg('msgVenta', `Venta registrada (${medio}) por ${fmtPesos(d.total)}.`);
    await cargarStock();
    cargarResumenDia();

    if (modoComprobante === 'COMP_X' || modoComprobante === 'FACTURA') {
      abrirModalComprobante(modoComprobante === 'FACTURA', snap, {
        cliente: cli,
        telefono: tel,
        medio,
        descuentoPct: pct,
        total: d.total,
        comprobante: d.comprobante || null
      });
    }
  }

  // Calculadora de ganancia y redondeo en #fProd
  (function initGananciaProducto() {
    const f = document.getElementById('fProd');
    const inpCompra = f.querySelector('input[name="precio_compra"]');
    const inpVenta = f.querySelector('input[name="precio_venta"]');
    const inpPorc = document.getElementById('cvPorcGan');
    const selRed = document.getElementById('cvModoRed');

    function recalcularVenta() {
      const compra = parseFloat(inpCompra.value) || 0;
      const porc = parseFloat(inpPorc.value) || 0;
      if (compra <= 0) return;
      inpVenta.value = redondearPositivo(compra * (1 + porc / 100), selRed.value);
    }

    function recalcularPorc() {
      const compra = parseFloat(inpCompra.value) || 0;
      const venta = parseFloat(inpVenta.value) || 0;
      if (compra > 0 && venta >= 0) {
        inpPorc.value = Math.round(((venta / compra) - 1) * 1000) / 10;
      }
    }

    inpCompra.addEventListener('input', recalcularVenta);
    inpPorc.addEventListener('input', recalcularVenta);
    selRed.addEventListener('change', recalcularVenta);
    inpVenta.addEventListener('input', recalcularPorc);
  })();

  // Eventos POS y Stock
  document.getElementById('vProd').addEventListener('change', actualizarSelectorUnidadPOS);
  document.getElementById('vUnidad')?.addEventListener('change', actualizarSelectorUnidadPOS);
  document.getElementById('vCant')?.addEventListener('input', () => {
    ultimoModoSuelto = 'KG';
    const pid = Number(document.getElementById('vProd')?.value || 0);
    const pObj = prodsCache.find((x) => Number(x.id) === pid);
    const inpMonto = document.getElementById('vMontoKg');
    if (pObj && pObj.se_vende_suelto && document.getElementById('vUnidad')?.value === 'KG' && inpMonto) {
      const kg = parseFloat(document.getElementById('vCant').value || '0') || 0;
      const pk = Number(pObj.precio_venta_kg || 0);
      inpMonto.value = kg > 0 && pk > 0 ? Math.round(kg * pk) : '';
    }
  });
  document.getElementById('vMontoKg')?.addEventListener('input', () => {
    ultimoModoSuelto = 'MONTO';
    const pid = Number(document.getElementById('vProd')?.value || 0);
    const pObj = prodsCache.find((x) => Number(x.id) === pid);
    if (!pObj) return;
    const pk = Number(pObj.precio_venta_kg || 0);
    const monto = parseFloat(document.getElementById('vMontoKg').value || '0') || 0;
    if (pk > 0 && monto > 0) {
      document.getElementById('vCant').value = (Math.round((monto / pk) * 1000) / 1000).toString();
    }
  });
  document.getElementById('chkSueltoNuevo')?.addEventListener('change', (e) => {
    const box = document.getElementById('boxSueltoNuevo');
    if (box) box.style.display = e.target.checked ? 'grid' : 'none';
  });

  document.getElementById('cvBuscadorVentaProd').addEventListener('input', (e) => {
    const q = (e.target.value || '').trim().toLowerCase();
    const filtrados = !q
      ? prodsCache
      : prodsCache.filter((p) =>
          `${p.nombre || ''} ${p.presentacion || ''} ${p.categoria || ''} ${p.marca || ''}`.toLowerCase().includes(q)
        );
    pintarSelectVenta(filtrados);
    if (q && filtrados.length) {
      document.getElementById('vProd').value = String(filtrados[0].id);
      actualizarSelectorUnidadPOS();
    }
  });

  ['cvBuscadorVentaProd', 'vProd', 'vCant'].forEach((id) => {
    document.getElementById(id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        agregarAlCarrito();
      }
    });
  });

  document.getElementById('btnAddCart').addEventListener('click', agregarAlCarrito);
  document.getElementById('cvDescPct').addEventListener('input', actualizarVisorPOS);
  document.getElementById('btnVaciarCart').addEventListener('click', () => {
    cart = [];
    pintarCarrito();
  });
  document.getElementById('tbCart').addEventListener('click', (e) => {
    const b = e.target.closest('[data-del-cart]');
    if (!b) return;
    cart.splice(Number(b.dataset.delCart), 1);
    pintarCarrito();
  });
  document.getElementById('btnCompX').addEventListener('click', () => confirmarVenta('COMP_X'));
  document.getElementById('btnFacElec').addEventListener('click', () => confirmarVenta('FACTURA'));

  document.getElementById('fProd').addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('msgProd', '');
    const fd = new FormData(e.target);
    const esSuelto = Boolean(document.getElementById('chkSueltoNuevo')?.checked);
    const payload = {
      nombre: String(fd.get('nombre') || '').trim(),
      presentacion: String(fd.get('presentacion') || '').trim(),
      categoria: String(fd.get('categoria') || '').trim(),
      marca: String(fd.get('marca') || '').trim(),
      precio_compra: Number(fd.get('precio_compra') || 0),
      precio_venta: Number(fd.get('precio_venta') || 0),
      cantidad: parseInt(fd.get('cantidad') || '0', 10) || 0,
      stock_minimo: parseInt(fd.get('stock_minimo') || '0', 10) || 0,
      se_vende_suelto: esSuelto ? 1 : 0,
      kg_por_bolsa: esSuelto ? Number(document.getElementById('nKgBolsa')?.value || 0) : 0,
      precio_venta_kg: esSuelto ? Number(document.getElementById('nPrecioKg')?.value || 0) : 0
    };

    const r = await apiFetch(`/api/vet/${getVetId()}/productos`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgProd', d.error || 'No se pudo guardar el producto.', true);
      return;
    }
    setMsg('msgProd', 'Producto guardado en el catálogo.');
    e.target.reset();
    document.getElementById('cvPorcGan').value = '0';
    const boxS = document.getElementById('boxSueltoNuevo');
    if (boxS) boxS.style.display = 'none';
    await cargarStock();
  });

  document.getElementById('cvBuscarStock').addEventListener('input', filtrarStock);
  document.getElementById('cvLimpiarBuscarStock').addEventListener('click', () => {
    document.getElementById('cvBuscarStock').value = '';
    filtrarStock();
  });

  document.getElementById('cvBtnPlantillaStock').addEventListener('click', () => {
    const csv =
      '\uFEFFnombre;presentacion;categoria;marca;precio_compra;precio_venta;cantidad;stock_minimo\n' +
      'Amoxicilina 500mg;Caja x 20 comp;Farmacia y Vacunas;;8500;13500;15;5\n' +
      'Alimento Perro Adulto 15kg;Bolsa 15kg;Alimentos Balanceados;;32000;46000;8;4\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla_stock_cuidavet.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  document.getElementById('cvBtnImportarExcel').addEventListener('click', () => {
    document.getElementById('cvInputExcelFile').click();
  });

  document.getElementById('cvInputExcelFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (typeof XLSX === 'undefined') {
      alert('No se pudo cargar la librería XLSX. Revisá tu conexión a internet.');
      return;
    }

    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const sheetName = wb.SheetNames.includes('Inventario') ? 'Inventario' : wb.SheetNames[0];
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });

      const productos = rows
        .map((r) => ({
          nombre: String(r.Producto || r.Nombre || r.nombre || r.producto || '').trim(),
          presentacion: String(r['Presentación'] || r.Presentacion || r.presentacion || '').trim(),
          categoria: String(r['Categoría'] || r.Categoria || r.categoria || '').trim(),
          marca: String(r['Marca / Laboratorio'] || r.Marca || r.marca || '').trim(),
          precio_compra: Number(r['Precio Costo '] ?? r['Precio Costo'] ?? r.Compra ?? r.precio_compra ?? 0) || 0,
          precio_venta: Number(r['Precio Venta '] ?? r['Precio Venta'] ?? r.Venta ?? r.precio_venta ?? 0) || 0,
          cantidad: parseInt(r['Stock Actual'] ?? r['Stock inicial'] ?? r.Stock ?? r.cantidad ?? r.stock ?? 0, 10) || 0,
          stock_minimo: parseInt(r['Stock mínimo'] ?? r.Minimo ?? r.stock_minimo ?? 0, 10) || 0
        }))
        .filter((x) => x.nombre);

      if (!productos.length) {
        alert('No se encontraron filas válidas en el archivo.');
        return;
      }

      const r = await apiFetch(`/api/vet/${getVetId()}/productos/importar`, {
        method: 'POST',
        body: JSON.stringify({ productos })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        alert(d.error || 'Error al importar productos.');
        return;
      }
      await cargarStock();
      alert(`Importación lista: ${d.importados || 0} nuevo(s), ${d.omitidos || 0} duplicado(s) omitido(s).`);
    } catch (err) {
      alert('Error leyendo el archivo: ' + err.message);
    }
  });

  function abrirModalEditarPrecios(prod) {
    const old = document.getElementById('cvModP');
    if (old) old.remove();
    const pC = Number(prod.precio_compra || 0);
    const pV = Number(prod.precio_venta || 0);
    const ganIni = pC > 0 ? Math.round(((pV / pC) - 1) * 1000) / 10 : 0;
    const esSuelto = Boolean(prod.se_vende_suelto);

    const ov = document.createElement('div');
    ov.id = 'cvModP';
    ov.className = 'modal-backdrop open';
    ov.innerHTML = `
      <div class="modal-box" style="max-width:460px">
        <div class="modal-head">
          <h3>Modificar precios</h3>
          <button type="button" id="cvCP" class="btn btn-sec btn-sm">Cancelar</button>
        </div>
        <div style="margin-bottom:12px"><b>${esc(prod.nombre)}</b></div>
        <div class="form-grid" style="margin-bottom:10px">
          <div class="field">
            <label>Precio de compra ($)</label>
            <input id="cvPC" type="number" step="0.01" min="0" value="${pC}" />
          </div>
          <div class="field">
            <label>Ganancia (%)</label>
            <input id="cvPGan" type="number" step="0.1" value="${ganIni}" />
          </div>
          <div class="field">
            <label>Redondeo (siempre hacia arriba)</label>
            <select id="cvPRed">
              <option value="none">Sin redondeo</option>
              <option value="10">A $10 (+)</option>
              <option value="50">A $50 (+)</option>
              <option value="100" selected>A $100 (+)</option>
            </select>
          </div>
          <div class="field">
            <label>Precio de venta ($)</label>
            <input id="cvPV" type="number" step="0.01" min="0" value="${pV}" />
          </div>
          <div class="field">
            <label>Stock mínimo</label>
            <input id="cvPM" type="number" min="0" value="${Number(prod.stock_minimo || 0)}" />
          </div>
        </div>

        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;color:#0f766e;margin-bottom:8px;font-size:0.9rem">
          <input type="checkbox" id="cvPSuelto" ${esSuelto ? 'checked' : ''} style="width:auto" />
          También se vende suelto (por Kg)
        </label>
        <div id="cvBoxPSuelto" class="form-grid" style="display:${esSuelto ? 'grid' : 'none'};background:#f0fdfa;border:1px solid #99f6e4;border-radius:8px;padding:10px;margin-bottom:10px">
          <div class="field"><label>Kg por bolsa</label><input id="cvPKg" type="number" step="0.1" min="0" value="${Number(prod.kg_por_bolsa || 0)}" /></div>
          <div class="field"><label>Precio / Kg ($)</label><input id="cvPVKg" type="number" step="0.01" min="0" value="${Number(prod.precio_venta_kg || 0)}" /></div>
          <div class="field"><label>Stock suelto actual (Kg)</label><input id="cvPSKg" type="number" step="0.05" min="0" value="${Number(prod.stock_suelto_kg || 0)}" /></div>
        </div>

        <div id="cvMP" class="msg-line err"></div>
        <div style="text-align:right">
          <button type="button" id="cvSP" class="btn">Guardar cambios</button>
        </div>
      </div>`;
    document.body.appendChild(ov);

    const inpC = document.getElementById('cvPC');
    const inpG = document.getElementById('cvPGan');
    const selR = document.getElementById('cvPRed');
    const inpV = document.getElementById('cvPV');

    function recalcDesdeGanancia() {
      const cVal = parseFloat(inpC.value) || 0;
      const gVal = parseFloat(inpG.value) || 0;
      if (cVal <= 0) return;
      inpV.value = redondearPositivo(cVal * (1 + gVal / 100), selR.value);
    }
    function recalcDesdeVenta() {
      const cVal = parseFloat(inpC.value) || 0;
      const vVal = parseFloat(inpV.value) || 0;
      if (cVal > 0 && vVal >= 0) inpG.value = Math.round(((vVal / cVal) - 1) * 1000) / 10;
    }

    inpC.addEventListener('input', recalcDesdeGanancia);
    inpG.addEventListener('input', recalcDesdeGanancia);
    selR.addEventListener('change', recalcDesdeGanancia);
    inpV.addEventListener('input', recalcDesdeVenta);
    document.getElementById('cvPSuelto').addEventListener('change', (e) => {
      document.getElementById('cvBoxPSuelto').style.display = e.target.checked ? 'grid' : 'none';
    });

    document.getElementById('cvCP').onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    document.getElementById('cvSP').onclick = async () => {
      const c = Number(inpC.value);
      const v = Number(inpV.value);
      const m = parseInt(document.getElementById('cvPM').value || '0', 10) || 0;
      const sOn = document.getElementById('cvPSuelto').checked;
      if (!Number.isFinite(c) || c < 0 || !Number.isFinite(v) || v < 0) {
        document.getElementById('cvMP').textContent = 'Montos inválidos.';
        return;
      }
      const r = await apiFetch(`/api/productos/${encodeURIComponent(prod.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          precio_compra: c,
          precio_venta: v,
          stock_minimo: m,
          se_vende_suelto: sOn ? 1 : 0,
          kg_por_bolsa: sOn ? Number(document.getElementById('cvPKg').value || 0) : 0,
          precio_venta_kg: sOn ? Number(document.getElementById('cvPVKg').value || 0) : 0,
          stock_suelto_kg: sOn ? Number(document.getElementById('cvPSKg').value || 0) : 0
        })
      });
      if (!r.ok) {
        document.getElementById('cvMP').textContent = 'Error al guardar.';
        return;
      }
      ov.remove();
      await cargarStock();
    };
  }

  document.getElementById('tbStock').addEventListener('click', async (e) => {
    const abrirB = e.target.closest('[data-abrir-bolsa]');
    if (abrirB) {
      const prod = prodsCache.find((p) => String(p.id) === String(abrirB.dataset.abrirBolsa));
      const kg = prod ? Number(prod.kg_por_bolsa || 0) : 0;
      if (!confirm(`¿Abrir 1 bolsa cerrada de "${prod ? prod.nombre : 'este producto'}" para pasar +${kg} kg a venta suelta?`)) return;
      const r = await apiFetch(`/api/vet/${getVetId()}/productos/${encodeURIComponent(abrirB.dataset.abrirBolsa)}/abrir-bolsa`, {
        method: 'POST'
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        alert(d.error || 'No se pudo abrir la bolsa.');
        return;
      }
      await cargarStock();
      return;
    }
    const repOne = e.target.closest('[data-rep]');
    if (repOne) {
      await apiFetch(`/api/productos/${encodeURIComponent(repOne.dataset.rep)}`, {
        method: 'PUT',
        body: JSON.stringify({ sumar_cantidad: 1 })
      });
      await cargarStock();
      return;
    }

    const repBulk = e.target.closest('[data-rep-bulk]');
    if (repBulk) {
      const id = repBulk.dataset.repBulk;
      const inp = document.querySelector(`input[data-rep-cant="${id}"]`);
      const cant = parseInt((inp && inp.value) || '0', 10);
      if (!cant || cant <= 0) {
        if (inp) inp.focus();
        return;
      }
      await apiFetch(`/api/productos/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ sumar_cantidad: cant })
      });
      await cargarStock();
      return;
    }

    const ep = e.target.closest('[data-ep]');
    if (ep) {
      const prod = prodsCache.find((p) => String(p.id) === String(ep.dataset.ep));
      if (prod) abrirModalEditarPrecios(prod);
      return;
    }

    const del = e.target.closest('[data-del-prod]');
    if (del) {
      const prod = prodsCache.find((p) => String(p.id) === String(del.dataset.delProd));
      if (!confirm(`¿Eliminar el producto "${prod ? prod.nombre : del.dataset.delProd}"?`)) return;
      const r = await apiFetch(`/api/productos/${encodeURIComponent(del.dataset.delProd)}`, { method: 'DELETE' });
      if (r.ok) await cargarStock();
    }
  });

  // ---------------- 4. CUENTAS CORRIENTES ----------------
  let ctaCache = [];
  let ctaSelectedKey = null;

  function ctaKey(c) {
    return `${(c.cliente_nombre || '').trim().toLowerCase()}|${(c.cliente_telefono || '').trim()}`;
  }

  function pintarFichaCta(cli) {
    if (!cli) {
      document.getElementById('boxFichaCta').style.display = 'none';
      return;
    }
    ctaSelectedKey = ctaKey(cli);
    document.getElementById('boxFichaCta').style.display = 'block';
    document.getElementById('titFichaCta').textContent = `Ficha de cuenta corriente — ${cli.cliente_nombre}`;
    document.getElementById('metaFichaCta').innerHTML =
      `<span><b>Tel:</b> ${esc(cli.cliente_telefono || 'Sin teléfono')}</span>` +
      `<span><b>Productos:</b> ${fmtPesos(cli.total_productos || 0)}</span>` +
      `<span><b>Atenciones:</b> ${fmtPesos(cli.total_atenciones || 0)}</span>` +
      `<span><b>Entregas:</b> ${fmtPesos(cli.total_entregas || 0)}</span>` +
      `<span style="color:${Number(cli.saldo || 0) > 0 ? '#b91c1c' : '#0f766e'};font-weight:800">Saldo: ${fmtPesos(cli.saldo || 0)}</span>`;

    const movs = Array.isArray(cli.movimientos) ? cli.movimientos : [];
    const tb = document.getElementById('tbFichaMovs');
    if (!movs.length) {
      tb.innerHTML = "<tr><td colspan='5'>Sin movimientos registrados.</td></tr>";
      return;
    }
    tb.innerHTML = movs
      .map((m) => {
        const tipo = String(m.tipo_movimiento || '').toUpperCase();
        const esEntrega = tipo === 'ENTREGA' || tipo === 'PAGO';
        const medioPago = String(m.medio_pago || 'EFECTIVO').toUpperCase();
        const montoAbs = Math.abs(Number(m.monto || 0));
        const badge = esEntrega
          ? `<span class="badge badge-teal">Entrega (${esc(medioPago)})</span>`
          : tipo === 'CARGO_PRODUCTO'
          ? '<span class="badge badge-amber">Producto</span>'
          : '<span class="badge badge-slate">Atención</span>';
        const color = esEntrega ? '#047857' : '#b91c1c';
        const signo = esEntrega ? '-' : '+';
        const puedeComp = esEntrega && m.id && (medioPago === 'EFECTIVO' || medioPago === 'TRANSFERENCIA') && montoAbs > 0;
        const btns = puedeComp
          ? `<div style="display:flex;gap:5px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm" data-cta-comp="${esc(m.id)}" data-tipo="COMP_X" data-monto="${montoAbs}" data-medio="${esc(medioPago)}" data-det="${esc(`Entrega saldo Cta. Cte. (${m.concepto || 'A cuenta'})`)}" data-cli="${esc(cli.cliente_nombre || '')}" data-tel="${esc(cli.cliente_telefono || '')}">Comp. X</button>
              ${esPaisArgentina() ? `<button type="button" class="btn btn-sm" style="background:#1d4ed8" data-cta-comp="${esc(m.id)}" data-tipo="FACTURA" data-monto="${montoAbs}" data-medio="${esc(medioPago)}" data-det="${esc(`Entrega saldo Cta. Cte. (${m.concepto || 'A cuenta'})`)}" data-cli="${esc(cli.cliente_nombre || '')}" data-tel="${esc(cli.cliente_telefono || '')}">Factura</button>` : ''}
            </div>`
          : '<small style="color:#94a3b8">-</small>';
        return `<tr>
          <td>${esc((m.fecha || '').slice(0, 10))}</td>
          <td>${badge}</td>
          <td>${esc(m.concepto || '-')}</td>
          <td style="font-weight:700;color:${color}">${signo}${fmtPesos(montoAbs)}</td>
          <td>${btns}</td>
        </tr>`;
      })
      .join('');
  }

  document.getElementById('tbFichaMovs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cta-comp]');
    if (!btn) return;
    emitirComprobanteDesdeRegistro({
      url: `/api/cuenta-corriente/${encodeURIComponent(btn.dataset.ctaComp)}/comprobante`,
      tipoComprobante: btn.dataset.tipo,
      conceptoItem: btn.dataset.det || 'Entrega de saldo',
      monto: Number(btn.dataset.monto || 0),
      clienteNombre: btn.dataset.cli || 'Consumidor final',
      clienteTel: btn.dataset.tel || '',
      medioPago: btn.dataset.medio || 'EFECTIVO',
      msgElemId: 'msgFichaCta'
    });
  });

  function normTextoCta(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  function pintarListaCuentasCorrientes() {
    const tb = document.getElementById('tbCtaLista');
    const q = normTextoCta(document.getElementById('qCta')?.value || '');
    const filtrados = q
      ? ctaCache.filter(
          (c) =>
            normTextoCta(c.cliente_nombre).includes(q) ||
            normTextoCta(c.cliente_telefono).includes(q)
        )
      : ctaCache;

    if (!filtrados.length) {
      tb.innerHTML = ctaCache.length
        ? "<tr><td colspan='3'>No hay clientes que coincidan con la búsqueda.</td></tr>"
        : "<tr><td colspan='3'>Sin cuentas corrientes registradas.</td></tr>";
      return;
    }

    tb.innerHTML = filtrados
      .map((c) => {
        const idxReal = ctaCache.indexOf(c);
        return `<tr>
          <td><strong>${esc(c.cliente_nombre)}</strong>${c.cliente_telefono ? ` <small style="color:#64748b">(${esc(c.cliente_telefono)})</small>` : ''}</td>
          <td style="font-weight:700;color:${Number(c.saldo || 0) > 0 ? '#b91c1c' : '#0f766e'}">${fmtPesos(c.saldo || 0)}</td>
          <td><button type="button" class="btn btn-sm" data-open-cta="${idxReal}">Ver ficha</button></td>
        </tr>`;
      })
      .join('');
  }

  async function cargarCuentasCorrientes() {
    const vetId = getVetId();
    if (!vetId) return;
    const tb = document.getElementById('tbCtaLista');
    try {
      const r = await apiFetch(`/api/vet/${vetId}/cuentas-corrientes`);
      const data = await r.json();
      ctaCache = Array.isArray(data) ? data : [];
      const totalDeuda = ctaCache.reduce((acc, x) => acc + Math.max(0, Number(x.saldo || 0)), 0);
      document.getElementById('ctaResumen').textContent = ctaCache.length
        ? `${ctaCache.length} cliente(s) con cuenta corriente · Total adeudado: ${fmtPesos(totalDeuda)}`
        : 'Sin movimientos en cuenta corriente.';

      pintarListaCuentasCorrientes();

      if (ctaSelectedKey) {
        const hit = ctaCache.find((x) => ctaKey(x) === ctaSelectedKey);
        if (hit) pintarFichaCta(hit);
      }
    } catch (_) {
      tb.innerHTML = "<tr><td colspan='3'>No se pudieron cargar las cuentas corrientes.</td></tr>";
    }
  }

  document.getElementById('qCta')?.addEventListener('input', pintarListaCuentasCorrientes);
  document.getElementById('btnLimpiarCta')?.addEventListener('click', () => {
    const inp = document.getElementById('qCta');
    if (inp) inp.value = '';
    pintarListaCuentasCorrientes();
  });

  document.getElementById('entFecha').value = hoyLocal();
  document.getElementById('tbCtaLista').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-cta]');
    if (!btn) return;
    const cli = ctaCache[Number(btn.dataset.openCta)];
    if (cli) pintarFichaCta(cli);
  });
  document.getElementById('btnCerrarFichaCta').addEventListener('click', () => {
    ctaSelectedKey = null;
    document.getElementById('boxFichaCta').style.display = 'none';
  });
  document.getElementById('fEntregaFicha').addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('msgFichaCta', '');
    const cli = ctaCache.find((x) => ctaKey(x) === ctaSelectedKey);
    if (!cli) return;

    const fecha = document.getElementById('entFecha').value || hoyLocal();
    const monto = Number(document.getElementById('entMonto').value || 0);
    const medio_pago = document.getElementById('entMedio').value || 'EFECTIVO';
    const concepto = (document.getElementById('entDetalle').value || '').trim() || `Entrega (${medio_pago})`;

    const r = await apiFetch(`/api/vet/${getVetId()}/cuentas-corrientes/entrega`, {
      method: 'POST',
      body: JSON.stringify({
        cliente_nombre: cli.cliente_nombre,
        cliente_telefono: cli.cliente_telefono || '',
        monto,
        medio_pago,
        concepto,
        fecha
      })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgFichaCta', d.error || 'Error al registrar entrega.', true);
      return;
    }
    setMsg('msgFichaCta', 'Entrega registrada correctamente.');
    document.getElementById('entMonto').value = '';
    await cargarCuentasCorrientes();
    cargarResumenDia();
  });

  // ---------------- 5. CIERRE DE CAJA (CON EGRESOS E IMPRESIÓN VERTICAL) ----------------
  let ultCaja = {
    fecha: hoyLocal(),
    efectivo: 0,
    banco: 0,
    cuenta_corriente: 0,
    total_vendido: 0,
    egresos_efectivo: 0,
    egresos_transferencia: 0,
    total_egresos: 0,
    egresos_lista: [],
    detalles: {}
  };

  async function cargarCaja() {
    const vetId = getVetId();
    if (!vetId) return;
    const inp = document.getElementById('fCaja');
    if (!inp.value) inp.value = hoyLocal();
    const fecha = inp.value;

    try {
      const [rCaja, rHist] = await Promise.all([
        apiFetch(`/api/vet/${vetId}/caja?fecha=${encodeURIComponent(fecha)}`),
        apiFetch(`/api/vet/${vetId}/caja/historial`)
      ]);
      if (rCaja.ok) {
        const d = await rCaja.json();
        ultCaja = {
          fecha,
          efectivo: Number(d.efectivo || 0),
          banco: Number(d.banco || 0),
          cuenta_corriente: Number(d.cuenta_corriente || 0),
          total_vendido: Number(d.total_vendido || 0),
          ingresos_brutos_efectivo: Number(d.ingresos_brutos_efectivo ?? d.efectivo ?? 0),
          ingresos_brutos_transferencia: Number(d.ingresos_brutos_transferencia ?? d.banco ?? 0),
          egresos_efectivo: Number(d.egresos_efectivo || 0),
          egresos_transferencia: Number(d.egresos_transferencia || 0),
          total_egresos: Number(d.total_egresos || 0),
          egresos_lista: Array.isArray(d.egresos_lista) ? d.egresos_lista : [],
          detalles: d.detalles || {}
        };
        document.getElementById('cEfec').textContent = fmtPesos(ultCaja.efectivo);
        document.getElementById('cBanco').textContent = fmtPesos(ultCaja.banco);
        document.getElementById('cCta').textContent = fmtPesos(ultCaja.cuenta_corriente);
        document.getElementById('cTotal').textContent = fmtPesos(ultCaja.total_vendido);
        document.getElementById('cEgrInfo').textContent =
          `Egresos del día: Efectivo ${fmtPesos(ultCaja.egresos_efectivo)} · Transferencia ${fmtPesos(ultCaja.egresos_transferencia)} · Total egresos ${fmtPesos(ultCaja.total_egresos)}`;

        const tbEgr = document.getElementById('tbCajaEgresosDia');
        tbEgr.innerHTML = ultCaja.egresos_lista.length
          ? ultCaja.egresos_lista
              .map(
                (eg) => `<tr>
              <td>${esc(eg.destinatario)}</td>
              <td>${esc(eg.factura || '-')}</td>
              <td><span class="badge badge-slate">${esc(eg.forma_pago || 'EFECTIVO')}</span></td>
              <td style="color:#b91c1c;font-weight:700">-${fmtPesos(Math.abs(Number(eg.importe || 0)))}</td>
            </tr>`
              )
              .join('')
          : "<tr><td colspan='4'>Sin egresos registrados en la fecha seleccionada.</td></tr>";
      }
      if (rHist.ok) {
        const hist = await rHist.json();
        const tb = document.getElementById('tbCajaHist');
        tb.innerHTML = Array.isArray(hist) && hist.length
          ? hist
              .slice(0, 10)
              .map(
                (c) => `<tr>
              <td>${esc(c.fecha)}</td>
              <td>${fmtPesos(c.efectivo)}</td>
              <td>${fmtPesos(c.transferencia)}</td>
              <td>${fmtPesos(c.cuenta_corriente)}</td>
              <td><strong>${fmtPesos(c.total_vendido)}</strong></td>
              <td>${esc(c.observaciones || '-')}</td>
              <td><button type="button" class="btn btn-sec btn-sm" data-print-caja="${esc(c.fecha)}" data-obs-caja="${esc(c.observaciones || '')}">Imprimir</button></td>
            </tr>`
              )
              .join('')
          : "<tr><td colspan='7'>Sin cierres guardados.</td></tr>";
      }
    } catch (_) {
      setMsg('msgCaja', 'Error al consultar caja.', true);
    }
  }

  async function imprimirPlanillaCaja(fechaObjetivo, obsOverride) {
    const vetId = getVetId();
    if (!vetId) return;
    const r = await apiFetch(`/api/vet/${vetId}/caja?fecha=${encodeURIComponent(fechaObjetivo)}`);
    if (!r.ok) return alert('No se pudo obtener el detalle de caja para imprimir.');
    const d = await r.json();
    const obs = obsOverride !== undefined ? obsOverride : (document.getElementById('cObs').value || '').trim();

    const egresos = Array.isArray(d.egresos_lista) ? d.egresos_lista : [];
    const ingresosPlanos = aplanarDetalles(d.detalles || {}).filter((m) => Number(m.monto || 0) >= 0);

    const filasEgr = egresos.length
      ? egresos
          .map(
            (eg) => `<tr>
          <td>${esc(eg.destinatario)}</td>
          <td>${esc(eg.factura || '-')}</td>
          <td>${esc(eg.forma_pago || 'EFECTIVO')}</td>
          <td style="text-align:right;color:#b91c1c;font-weight:700">-${fmtPesos(Math.abs(Number(eg.importe || 0)))}</td>
        </tr>`
          )
          .join('')
      : "<tr><td colspan='4' style='text-align:center;color:#64748b'>Sin movimientos de egresos en esta fecha.</td></tr>";

    const filasIng = ingresosPlanos.length
      ? ingresosPlanos
          .map(
            (m) => `<tr>
          <td>${esc(m.cliente || 'Consumidor final')}</td>
          <td>${esc(m.origen || 'Ingreso')} — ${esc(m.detalle || '')}</td>
          <td>${esc(m.forma_pago || '-')}</td>
          <td style="text-align:right;font-weight:700">${fmtPesos(m.monto || 0)}</td>
        </tr>`
          )
          .join('')
      : "<tr><td colspan='4' style='text-align:center;color:#64748b'>Sin ingresos registrados en esta fecha.</td></tr>";

    const vN = (vet && vet.nombre_veterinaria) || 'Veterinaria CuidaVet';
    const vD = (vet && vet.direccion) || '';

    const w = window.open('', '_blank', 'width=780,height=920');
    if (!w) return alert('Permití ventanas emergentes para imprimir el cierre de caja.');
    w.document.write(`<!doctype html><html lang="es"><head><meta charset="UTF-8"><title>Cierre de Caja — ${esc(fechaObjetivo)}</title><style>
      @page { size: A4 portrait; margin: 12mm; }
      * { box-sizing: border-box; font-family: Segoe UI, Arial, sans-serif; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { margin: 0; padding: 12px; color: #0f172a; background: #fff; }
      .head { background: #0f766e; color: #fff; padding: 14px 18px; border-radius: 10px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
      .kpis-print { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
      .kp { border: 1px solid #cbd5e1; background: #f8fafc; border-radius: 8px; padding: 9px 10px; }
      .kp span { display: block; font-size: 11px; color: #64748b; font-weight: 700; text-transform: uppercase; }
      .kp strong { font-size: 15px; color: #0f172a; }
      h3 { margin: 14px 0 6px; font-size: 13.5px; color: #0f172a; text-transform: uppercase; letter-spacing: 0.3px; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 12px; }
      th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
      th { background: #f1f5f9; font-weight: 700; }
      .firma { margin-top: 28px; display: flex; justify-content: space-between; font-size: 12px; color: #475569; }
      @media print { body { padding: 0; } .no-print { display: none !important; } }
    </style></head><body>
      <div class="head">
        <div style="display:flex;align-items:center;gap:12px">
          <img src="${window.location.origin}/logo-icon.png" alt="CuidaVet" style="width:42px;height:42px;border-radius:9px" />
          <div>
            <div style="font-size:18px;font-weight:800">${esc(vN)}</div>
            <div style="font-size:12px">${esc(vD)}</div>
          </div>
        </div>
        <div style="text-align:right">
          <div style="font-size:15px;font-weight:800">PLANILLA DE CIERRE DIARIO DE CAJA</div>
          <div style="font-size:12.5px">Fecha: <b>${esc(fechaObjetivo)}</b></div>
        </div>
      </div>

      <div class="kpis-print">
        <div class="kp"><span>Efectivo Neto en Caja</span><strong>${fmtPesos(d.efectivo)}</strong></div>
        <div class="kp"><span>Transferencia / Banco Neto</span><strong>${fmtPesos(d.banco)}</strong></div>
        <div class="kp"><span>En Cuenta Corriente</span><strong>${fmtPesos(d.cuenta_corriente)}</strong></div>
        <div class="kp"><span>Total Vendido Bruto</span><strong>${fmtPesos(d.total_vendido)}</strong></div>
      </div>

      <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:8px 12px;font-size:12.5px;margin-bottom:10px;color:#991b1b">
        <b>Resumen de Egresos del Día:</b> Efectivo: <b>-${fmtPesos(d.egresos_efectivo || 0)}</b> · Transferencia: <b>-${fmtPesos(d.egresos_transferencia || 0)}</b> · <b>Total Egresos: -${fmtPesos(d.total_egresos || 0)}</b>
      </div>

      ${obs ? `<div style="font-size:12.5px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 12px;margin-bottom:10px"><b>Observaciones del cierre:</b> ${esc(obs)}</div>` : ''}

      <h3>Movimientos de Egresos / Pagos del Día (${egresos.length})</h3>
      <table>
        <thead><tr><th>Concepto / Destinatario</th><th>Comprobante</th><th>Medio</th><th style="text-align:right">Importe</th></tr></thead>
        <tbody>${filasEgr}</tbody>
      </table>

      <h3>Movimientos de Ingresos y Ventas del Día (${ingresosPlanos.length})</h3>
      <table>
        <thead><tr><th>Cliente</th><th>Origen / Detalle</th><th>Medio</th><th style="text-align:right">Importe</th></tr></thead>
        <tbody>${filasIng}</tbody>
      </table>

      <div class="firma">
        <div>Impreso el ${esc(new Date().toLocaleString('es-AR'))} — CuidaVet</div>
        <div style="border-top:1px solid #64748b;padding-top:4px;min-width:210px;text-align:center">Firma y Aclaración Responsable</div>
      </div>

      <div class="no-print" style="margin-top:16px;text-align:right">
        <button onclick="window.print()" style="padding:8px 16px;background:#0f766e;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer">Imprimir / Guardar PDF</button>
      </div>
      <script>window.addEventListener('load', function(){ setTimeout(function(){ window.print(); }, 180); });<\/script>
    </body></html>`);
    w.document.close();
  }

  document.getElementById('fCaja').value = hoyLocal();
  document.getElementById('btnConsCaja').addEventListener('click', cargarCaja);
  document.getElementById('fCaja').addEventListener('change', cargarCaja);
  document.getElementById('btnImprimirCaja').addEventListener('click', () => {
    const fecha = document.getElementById('fCaja').value || hoyLocal();
    imprimirPlanillaCaja(fecha);
  });
  document.getElementById('tbCajaHist').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-print-caja]');
    if (!btn) return;
    imprimirPlanillaCaja(btn.dataset.printCaja, btn.dataset.obsCaja || '');
  });
  document.getElementById('btnCerrarCaja').addEventListener('click', async () => {
    setMsg('msgCaja', '');
    const fecha = document.getElementById('fCaja').value || hoyLocal();
    const obs = (document.getElementById('cObs').value || '').trim();
    const r = await apiFetch(`/api/vet/${getVetId()}/caja/cerrar`, {
      method: 'POST',
      body: JSON.stringify({
        fecha,
        efectivo: ultCaja.efectivo,
        banco: ultCaja.banco,
        cuenta_corriente: ultCaja.cuenta_corriente,
        total_vendido: ultCaja.total_vendido,
        observaciones: obs
      })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgCaja', d.error || 'Error al guardar cierre.', true);
      return;
    }
    document.getElementById('cObs').value = '';
    setMsg('msgCaja', d.mensaje || 'Cierre diario guardado.');
    cargarCaja();
  });

  // ---------------- 6. CALENDARIO Y TURNOS (+ AVISO WHATSAPP) ----------------
  async function enviarRecordatorioTurno(turnoId) {
    const r = await apiFetch(`/api/turnos/${encodeURIComponent(turnoId)}/recordatorio`, { method: 'POST' });
    const d = await r.json().catch(() => ({}));
    if (d.modo === 'BOT_AUTOMATICO' && d.ok) {
      alert(d.mensaje);
      cargarTurnos();
      cargarResumenDia();
      return;
    }
    if (d.wa_web_url) {
      window.open(d.wa_web_url, '_blank', 'noopener');
    } else {
      alert(d.error || d.mensaje || 'No se pudo generar el aviso de WhatsApp.');
    }
  }

  let turnosMesCache = [];
  let fechaTurnoSel = null;

  function renderCalendarioTurnos() {
    const grid = document.getElementById('calTurnosGrid');
    if (!grid) return;
    const mesVal = document.getElementById('mTurnos').value || hoyLocal().slice(0, 7);
    const [anio, mes] = mesVal.split('-').map(Number);
    if (!anio || !mes) return;

    const conteoPorDia = {};
    for (const t of turnosMesCache) {
      if (!t.fecha) continue;
      conteoPorDia[t.fecha] = (conteoPorDia[t.fecha] || 0) + 1;
    }

    const dows = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
    const primerDia = new Date(anio, mes - 1, 1);
    const offset = (primerDia.getDay() + 6) % 7; // Lunes = 0
    const diasMes = new Date(anio, mes, 0).getDate();
    const hoy = hoyLocal();

    const celdas = dows.map((d) => `<div class="cal-dow">${d}</div>`);
    for (let i = 0; i < offset; i++) {
      celdas.push('<div class="cal-empty"></div>');
    }
    for (let d = 1; d <= diasMes; d++) {
      const fIso = `${anio}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const cant = conteoPorDia[fIso] || 0;
      const clsEstado = cant > 0 ? 'ocupado' : 'libre';
      const clsSel = fechaTurnoSel === fIso ? ' sel' : '';
      const clsHoy = hoy === fIso ? ' hoy' : '';
      celdas.push(`
        <button type="button" class="cal-day ${clsEstado}${clsSel}${clsHoy}" data-cal-dia="${fIso}" title="${cant > 0 ? `${cant} turno(s)` : 'Día libre'}">
          <span class="cal-num">${d}</span>
          ${cant > 0 ? `<span class="cal-cnt">${cant}</span>` : ''}
        </button>
      `);
    }
    grid.innerHTML = celdas.join('');
  }

  function renderTablaTurnos() {
    const tb = document.getElementById('tbTurnos');
    const txtSel = document.getElementById('txtDiaTurnosSel');
    const btnVerTodos = document.getElementById('btnVerTodosTurnosMes');

    const lista = fechaTurnoSel
      ? turnosMesCache.filter((t) => t.fecha === fechaTurnoSel)
      : turnosMesCache;

    if (txtSel) {
      if (fechaTurnoSel) {
        const [y, m, d] = fechaTurnoSel.split('-');
        txtSel.textContent = `Mostrando turnos del ${d}/${m}/${y} (${lista.length})`;
      } else {
        txtSel.textContent = `Mostrando todos los turnos del mes (${lista.length})`;
      }
    }
    if (btnVerTodos) {
      btnVerTodos.style.display = fechaTurnoSel ? 'inline-block' : 'none';
    }

    tb.innerHTML = Array.isArray(lista) && lista.length
      ? lista
          .map((t) => {
            const waTag = t.recordatorio_enviado
              ? '<br><span class="badge badge-teal" style="font-size:10px;padding:1px 6px;margin-top:2px" title="Aviso enviado por Bot">✓ Avisado WA</span>'
              : '';
            const fCorta = /^\d{4}-\d{2}-\d{2}$/.test(String(t.fecha || ''))
              ? `${t.fecha.slice(8, 10)}/${t.fecha.slice(5, 7)}/${t.fecha.slice(2, 4)}`
              : (t.fecha || '');
            return `<tr>
          <td style="white-space:nowrap">${esc(fCorta)}</td>
          <td style="white-space:nowrap"><strong>${esc(t.hora)}</strong></td>
          <td><strong>${esc(t.mascota_nombre)}</strong><br><small style="color:#64748b">${esc(t.dueno_nombre)}</small></td>
          <td style="white-space:nowrap">${esc(t.telefono)}${waTag}</td>
          <td>${esc(t.motivo || '-')}</td>
          <td><strong>${esc(t.estado)}</strong></td>
          <td>
            <div class="turnos-actions">
              <button type="button" class="btn btn-sm" style="background:#16a34a" data-wa-turno="${esc(t.id)}">WhatsApp</button>
              <button type="button" class="btn btn-sec btn-sm" data-edit-turno="${esc(t.id)}" title="Editar o reprogramar turno">Editar</button>
              <button type="button" class="btn btn-sm btn-vino" data-te="${esc(t.id)}" data-est="VINO">Vino</button>
              <button type="button" class="btn btn-sm btn-novino" data-te="${esc(t.id)}" data-est="NO_VINO">No vino</button>
              <button type="button" class="btn btn-del btn-sm" data-td="${esc(t.id)}">Borrar</button>
            </div>
          </td>
        </tr>`;
          })
          .join('')
      : `<tr><td colspan='7'>${fechaTurnoSel ? 'Sin turnos para el día seleccionado.' : 'Sin turnos en el mes seleccionado.'}</td></tr>`;
  }

  async function cargarTurnos() {
    const vetId = getVetId();
    if (!vetId) return;
    const mes = document.getElementById('mTurnos').value;
    if (fechaTurnoSel && mes && !fechaTurnoSel.startsWith(mes)) {
      fechaTurnoSel = null;
    }
    const tb = document.getElementById('tbTurnos');
    try {
      const r = await apiFetch(`/api/vet/${vetId}/turnos` + (mes ? `?mes=${encodeURIComponent(mes)}` : ''));
      const rows = await r.json();
      turnosMesCache = Array.isArray(rows) ? rows : [];
      renderCalendarioTurnos();
      renderTablaTurnos();
    } catch (_) {
      tb.innerHTML = "<tr><td colspan='8'>Error al cargar turnos.</td></tr>";
    }
  }

  document.getElementById('tFecha').value = hoyLocal();
  document.getElementById('mTurnos').value = hoyLocal().slice(0, 7);
  document.getElementById('btnFiltTurno').addEventListener('click', cargarTurnos);
  document.getElementById('mTurnos').addEventListener('change', () => {
    fechaTurnoSel = null;
    cargarTurnos();
  });
  document.getElementById('btnMesPrev')?.addEventListener('click', () => {
    const [y, m] = (document.getElementById('mTurnos').value || hoyLocal().slice(0, 7)).split('-').map(Number);
    const dt = new Date(y, m - 2, 1);
    document.getElementById('mTurnos').value = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    fechaTurnoSel = null;
    cargarTurnos();
  });
  document.getElementById('btnMesNext')?.addEventListener('click', () => {
    const [y, m] = (document.getElementById('mTurnos').value || hoyLocal().slice(0, 7)).split('-').map(Number);
    const dt = new Date(y, m, 1);
    document.getElementById('mTurnos').value = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    fechaTurnoSel = null;
    cargarTurnos();
  });
  document.getElementById('btnVerTodosTurnosMes')?.addEventListener('click', () => {
    fechaTurnoSel = null;
    renderCalendarioTurnos();
    renderTablaTurnos();
  });
  document.getElementById('calTurnosGrid')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cal-dia]');
    if (!btn) return;
    const dia = btn.getAttribute('data-cal-dia');
    fechaTurnoSel = fechaTurnoSel === dia ? null : dia;
    if (fechaTurnoSel) {
      document.getElementById('tFecha').value = fechaTurnoSel;
    }
    renderCalendarioTurnos();
    renderTablaTurnos();
  });

  document.getElementById('fTurno').addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('msgTurno', '');
    const body = Object.fromEntries(new FormData(e.target).entries());
    const r = await apiFetch(`/api/vet/${getVetId()}/turnos`, {
      method: 'POST',
      body: JSON.stringify(body)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgTurno', d.error || 'Error al agendar turno.', true);
      return;
    }
    setMsg('msgTurno', d.mensaje || 'Turno agendado.');
    e.target.reset();
    document.getElementById('tFecha').value = fechaTurnoSel || hoyLocal();
    cargarTurnos();
    cargarResumenDia();
  });

  const modalEditTurno = document.getElementById('modalEditTurno');
  document.getElementById('btnCerrarEditTurno')?.addEventListener('click', () => modalEditTurno.classList.remove('open'));
  modalEditTurno?.addEventListener('click', (e) => { if (e.target === modalEditTurno) modalEditTurno.classList.remove('open'); });
  document.getElementById('fEditTurno')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('msgEditTurno', '');
    const id = document.getElementById('etId').value;
    const payload = {
      fecha: document.getElementById('etFecha').value,
      hora: document.getElementById('etHora').value,
      mascota_nombre: document.getElementById('etMascota').value.trim(),
      dueno_nombre: document.getElementById('etDueno').value.trim(),
      telefono: document.getElementById('etTelefono').value.trim(),
      estado: document.getElementById('etEstado').value,
      motivo: document.getElementById('etMotivo').value.trim()
    };
    const r = await apiFetch(`/api/turnos/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgEditTurno', d.error || 'No se pudo actualizar el turno.', true);
      return;
    }
    modalEditTurno.classList.remove('open');
    cargarTurnos();
    cargarResumenDia();
  });

  document.getElementById('tbTurnos').addEventListener('click', async (e) => {
    const bWa = e.target.closest('[data-wa-turno]');
    if (bWa) {
      enviarRecordatorioTurno(bWa.dataset.waTurno);
      return;
    }
    const bEdit = e.target.closest('[data-edit-turno]');
    if (bEdit) {
      const t = turnosMesCache.find((x) => String(x.id) === String(bEdit.dataset.editTurno));
      if (!t) return;
      document.getElementById('etId').value = t.id;
      document.getElementById('etFecha').value = t.fecha || '';
      document.getElementById('etHora').value = t.hora || '';
      document.getElementById('etMascota').value = t.mascota_nombre || '';
      document.getElementById('etDueno').value = t.dueno_nombre || '';
      document.getElementById('etTelefono').value = t.telefono || '';
      document.getElementById('etEstado').value = t.estado || 'PENDIENTE';
      document.getElementById('etMotivo').value = t.motivo || '';
      setMsg('msgEditTurno', '');
      modalEditTurno.classList.add('open');
      return;
    }
    const bEst = e.target.closest('[data-te]');
    if (bEst) {
      await apiFetch(`/api/turnos/${encodeURIComponent(bEst.dataset.te)}/estado`, {
        method: 'PATCH',
        body: JSON.stringify({ estado: bEst.dataset.est })
      });
      cargarTurnos();
      cargarResumenDia();
      return;
    }
    const bDel = e.target.closest('[data-td]');
    if (bDel) {
      if (!confirm('¿Eliminar este turno?')) return;
      await apiFetch(`/api/turnos/${encodeURIComponent(bDel.dataset.td)}`, { method: 'DELETE' });
      cargarTurnos();
      cargarResumenDia();
    }
  });

  // ---------------- 7. EGRESOS ----------------
  async function cargarEgresos() {
    const vetId = getVetId();
    if (!vetId) return;
    const inpFecha = document.getElementById('egrFecha');
    if (!inpFecha.value) inpFecha.value = hoyLocal();
    const fecha = inpFecha.value;
    const medio = document.getElementById('egrFiltroMedio').value || 'TODOS';
    const tb = document.getElementById('tbEgresosModulo');

    try {
      const r = await apiFetch(`/api/vet/${vetId}/egresos?fecha=${encodeURIComponent(fecha)}&medio=${encodeURIComponent(medio)}`);
      const d = await r.json();
      const lista = Array.isArray(d.egresos) ? d.egresos : [];
      const tot = d.totales || { efectivo: 0, transferencia: 0, total: 0 };

      document.getElementById('egrTotEf').textContent = fmtPesos(tot.efectivo);
      document.getElementById('egrTotTr').textContent = fmtPesos(tot.transferencia);
      document.getElementById('egrTotGral').textContent = fmtPesos(tot.total);

      tb.innerHTML = lista.length
        ? lista
            .map(
              (it) => `<tr>
            <td>${esc(it.fecha)}</td>
            <td>${esc(it.destinatario)}</td>
            <td>${esc(it.factura || '-')}</td>
            <td>${esc(it.forma_pago || 'EFECTIVO')}</td>
            <td><strong>-${fmtPesos(Math.abs(Number(it.importe || 0)))}</strong></td>
            <td><button type="button" class="btn btn-del btn-sm" data-del-egr="${esc(it.id)}">Eliminar</button></td>
          </tr>`
            )
            .join('')
        : "<tr><td colspan='6'>Sin egresos registrados para esta fecha.</td></tr>";
    } catch (_) {
      tb.innerHTML = "<tr><td colspan='6'>Error al cargar egresos.</td></tr>";
    }
  }

  document.getElementById('egrFecha').value = hoyLocal();
  document.getElementById('btnEgrRefrescar').addEventListener('click', cargarEgresos);
  document.getElementById('egrFecha').addEventListener('change', cargarEgresos);
  document.getElementById('egrFiltroMedio').addEventListener('change', cargarEgresos);

  let egrArchivoActual = { nombre: '', data: '' };
  document.getElementById('egrArchivo')?.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) {
      egrArchivoActual = { nombre: '', data: '' };
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      egrArchivoActual = { nombre: file.name, data: String(reader.result || '') };
    };
    reader.readAsDataURL(file);
  });

  document.getElementById('fEgresoModulo').addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('msgEgresoModulo', '');
    const concepto = (document.getElementById('egrConcepto').value || '').trim();
    const tipoComp = (document.getElementById('egrComp').value || 'Factura').trim();
    const nroComp = (document.getElementById('egrNroComp').value || '').trim();
    const factura = nroComp ? `${tipoComp} #${nroComp}` : tipoComp;
    const importe = Number(document.getElementById('egrMonto').value || 0);
    const forma_pago = (document.getElementById('egrMedio').value || 'EFECTIVO').toUpperCase();
    const fecha = document.getElementById('egrFecha').value || hoyLocal();

    const r = await apiFetch(`/api/vet/${getVetId()}/egresos`, {
      method: 'POST',
      body: JSON.stringify({
        destinatario: concepto,
        factura,
        importe,
        forma_pago,
        fecha,
        archivo_nombre: egrArchivoActual.nombre,
        archivo_data: egrArchivoActual.data
      })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgEgresoModulo', d.error || 'No se pudo guardar el egreso.', true);
      return;
    }
    setMsg('msgEgresoModulo', `Egreso guardado: -${fmtPesos(importe)} (${forma_pago}).`);
    e.target.reset();
    egrArchivoActual = { nombre: '', data: '' };
    document.getElementById('egrFecha').value = fecha;
    await cargarEgresos();
    cargarResumenDia();
  });

  // Lector de factura de compra (PDF o Foto) + Carga rápida al Stock
  let compraItemsTemp = [];
  function renderTablaCompraStock() {
    const tb = document.getElementById('tbCompraItems');
    if (!tb) return;
    if (!compraItemsTemp.length) {
      compraItemsTemp.push({ producto_id: '', nombre_nuevo: '', cantidad: 1, precio_compra: 0, precio_venta: 0 });
    }
    const optsProd = `<option value="">+ Crear producto nuevo...</option>` +
      prodsCache.map((p) => `<option value="${esc(p.id)}">${esc(p.nombre)} (Stock: ${esc(p.cantidad)})</option>`).join('');

    tb.innerHTML = compraItemsTemp.map((it, idx) => `
      <tr>
        <td>
          <select class="cmp-sel-prod" data-idx="${idx}" style="width:100%;margin-bottom:4px;padding:5px;border:1px solid #cbd5e1;border-radius:6px">${optsProd}</select>
          <input class="cmp-nom-nuevo" data-idx="${idx}" value="${esc(it.nombre_nuevo || '')}" placeholder="Nombre si es producto nuevo..." style="width:100%;padding:5px;border:1px solid #cbd5e1;border-radius:6px;display:${it.producto_id ? 'none' : 'block'}" />
        </td>
        <td><input type="number" min="1" class="cmp-cant" data-idx="${idx}" value="${Number(it.cantidad || 1)}" style="width:70px;padding:5px" /></td>
        <td><input type="number" step="0.01" min="0" class="cmp-pc" data-idx="${idx}" value="${Number(it.precio_compra || 0)}" style="width:95px;padding:5px" /></td>
        <td><input type="number" step="0.01" min="0" class="cmp-pv" data-idx="${idx}" value="${Number(it.precio_venta || 0)}" style="width:95px;padding:5px" /></td>
        <td><button type="button" class="btn btn-del btn-sm" data-del-cmp="${idx}">X</button></td>
      </tr>
    `).join('');

    tb.querySelectorAll('.cmp-sel-prod').forEach((sel) => {
      const idx = Number(sel.dataset.idx);
      sel.value = compraItemsTemp[idx].producto_id ? String(compraItemsTemp[idx].producto_id) : '';
    });
  }

  document.getElementById('tbCompraItems')?.addEventListener('change', (e) => {
    const sel = e.target.closest('.cmp-sel-prod');
    if (sel) {
      const idx = Number(sel.dataset.idx);
      compraItemsTemp[idx].producto_id = sel.value ? Number(sel.value) : '';
      const pObj = prodsCache.find((p) => Number(p.id) === Number(sel.value));
      if (pObj && !compraItemsTemp[idx].precio_compra) {
        compraItemsTemp[idx].precio_compra = Number(pObj.precio_compra || 0);
        compraItemsTemp[idx].precio_venta = Number(pObj.precio_venta || 0);
      }
      renderTablaCompraStock();
    }
  });

  document.getElementById('tbCompraItems')?.addEventListener('input', (e) => {
    const idx = Number(e.target.dataset.idx);
    if (!Number.isFinite(idx) || !compraItemsTemp[idx]) return;
    if (e.target.classList.contains('cmp-nom-nuevo')) compraItemsTemp[idx].nombre_nuevo = e.target.value;
    if (e.target.classList.contains('cmp-cant')) compraItemsTemp[idx].cantidad = Number(e.target.value || 1);
    if (e.target.classList.contains('cmp-pc')) compraItemsTemp[idx].precio_compra = Number(e.target.value || 0);
    if (e.target.classList.contains('cmp-pv')) compraItemsTemp[idx].precio_venta = Number(e.target.value || 0);
  });

  document.getElementById('tbCompraItems')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-del-cmp]');
    if (!b) return;
    compraItemsTemp.splice(Number(b.dataset.delCmp), 1);
    renderTablaCompraStock();
  });

  document.getElementById('btnAddFilaCompra')?.addEventListener('click', () => {
    compraItemsTemp.push({ producto_id: '', nombre_nuevo: '', cantidad: 1, precio_compra: 0, precio_venta: 0 });
    renderTablaCompraStock();
  });

  document.getElementById('btnAplicarGanCompra')?.addEventListener('click', () => {
    const g = parseFloat(document.getElementById('cmpGanPct').value || '0') || 0;
    const red = document.getElementById('cmpRed').value || '100';
    for (const it of compraItemsTemp) {
      if (Number(it.precio_compra || 0) > 0) {
        it.precio_venta = redondearPositivo(Number(it.precio_compra) * (1 + g / 100), red);
      }
    }
    renderTablaCompraStock();
  });

  document.getElementById('btnCerrarCompraStock')?.addEventListener('click', () => {
    document.getElementById('modalCompraStock').classList.remove('open');
  });

  document.getElementById('btnAnalizarFactura')?.addEventListener('click', async () => {
    setMsg('msgCompraStock', '');
    compraItemsTemp = [];
    document.getElementById('msgCompraInfo').textContent = 'Analizando archivo adjunto...';
    document.getElementById('modalCompraStock').classList.add('open');

    if (egrArchivoActual.data) {
      try {
        const r = await apiFetch(`/api/vet/${getVetId()}/facturas-compra/analizar`, {
          method: 'POST',
          timeoutMs: 25000,
          body: JSON.stringify({
            archivo_nombre: egrArchivoActual.nombre,
            archivo_data: egrArchivoActual.data
          })
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.ok) {
          if (d.proveedor && !document.getElementById('egrConcepto').value.trim()) {
            document.getElementById('egrConcepto').value = d.proveedor;
          }
          if (d.factura_nro && !document.getElementById('egrNroComp').value.trim()) {
            document.getElementById('egrNroComp').value = d.factura_nro;
          }
          if (Number(d.total || 0) > 0 && !document.getElementById('egrMonto').value) {
            document.getElementById('egrMonto').value = d.total;
          }
          document.getElementById('msgCompraInfo').textContent = d.aviso || 'Revisá los ítems detectados y confirmá para sumar al stock.';
          const itemsDet = Array.isArray(d.items) ? d.items : [];
          compraItemsTemp = itemsDet.map((x) => {
            const nomLower = String(x.nombre || '').trim().toLowerCase();
            const match = prodsCache.find((p) => String(p.nombre || '').trim().toLowerCase() === nomLower || String(p.nombre || '').trim().toLowerCase().includes(nomLower));
            const pC = Number(x.precio_unitario || 0);
            const g = parseFloat(document.getElementById('cmpGanPct').value || '35') || 35;
            const red = document.getElementById('cmpRed').value || '100';
            return {
              producto_id: match ? match.id : '',
              nombre_nuevo: match ? '' : String(x.nombre || '').trim(),
              cantidad: Number(x.cantidad || 1),
              precio_compra: pC,
              precio_venta: pC > 0 ? redondearPositivo(pC * (1 + g / 100), red) : (match ? Number(match.precio_venta || 0) : 0)
            };
          });
        }
      } catch (_) {
        document.getElementById('msgCompraInfo').textContent = 'Cargá manualmente los ítems de la compra abajo para sumarlos al stock.';
      }
    } else {
      document.getElementById('msgCompraInfo').textContent = 'Agregá los productos de tu compra para reponer el stock y actualizar precios.';
    }
    renderTablaCompraStock();
  });

  document.getElementById('btnConfirmarCompraStock')?.addEventListener('click', async () => {
    setMsg('msgCompraStock', '');
    const itemsValidos = compraItemsTemp.filter((x) => Number(x.cantidad || 0) > 0 && (x.producto_id || String(x.nombre_nuevo || '').trim()));
    if (!itemsValidos.length) {
      setMsg('msgCompraStock', 'Seleccioná al menos un producto o escribí un nombre nuevo.', true);
      return;
    }
    const r = await apiFetch(`/api/vet/${getVetId()}/stock/aplicar-compra`, {
      method: 'POST',
      body: JSON.stringify({ items: itemsValidos })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgCompraStock', d.error || 'Error al actualizar stock.', true);
      return;
    }
    setMsg('msgCompraStock', d.mensaje || 'Stock actualizado correctamente.');
    await cargarStock();
    setTimeout(() => document.getElementById('modalCompraStock').classList.remove('open'), 900);
  });

  document.getElementById('tbEgresosModulo').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-egr]');
    if (!btn) return;
    if (!confirm('¿Eliminar este egreso?')) return;
    const r = await apiFetch(`/api/vet/${getVetId()}/egresos/${encodeURIComponent(btn.dataset.delEgr)}`, {
      method: 'DELETE'
    });
    if (r.ok) {
      await cargarEgresos();
      cargarResumenDia();
    }
  });

  // ---------------- 8. MÉTRICAS PARA LA VETERINARIA ----------------
  async function cargarMetricasVet() {
    const vetId = getVetId();
    if (!vetId) return;
    const dias = document.getElementById('metPeriodo').value || '30';

    try {
      const r = await apiFetch(`/api/vet/${vetId}/metricas?dias=${encodeURIComponent(dias)}`);
      if (!r.ok) return;
      const m = await r.json();
      const res = m.resumen || {};

      document.getElementById('metTotFact').textContent = fmtPesos(res.total_facturado || 0);
      document.getElementById('metGanProd').textContent = fmtPesos(res.ganancia_estimada_productos || 0);
      document.getElementById('metUnidVend').textContent = String(res.unidades_vendidas || 0);
      document.getElementById('metMejorDia').textContent = m.mejor_dia
        ? `${m.mejor_dia.fecha} (${fmtPesos(m.mejor_dia.total_facturado)})`
        : 'Sin ventas';

      document.getElementById('metSubResumen').innerHTML =
        `<span><b>Ventas productos:</b> ${fmtPesos(res.ventas_productos || 0)}</span>` +
        `<span><b>Atenciones clínicas:</b> ${fmtPesos(res.atenciones_clinicas || 0)}</span>` +
        `<span><b>Egresos:</b> -${fmtPesos(res.total_egresos || 0)}</span>` +
        `<span><b>Resultado neto:</b> <strong>${fmtPesos(res.resultado_neto || 0)}</strong></span>` +
        `<span><b>Sin movimiento:</b> ${esc(res.productos_sin_movimiento || 0)} prod.</span>`;

      const mas = Array.isArray(m.productos_mas_vendidos) ? m.productos_mas_vendidos : [];
      document.getElementById('tbMetMasVendidos').innerHTML = mas.length
        ? mas
            .map(
              (p) => `<tr>
            <td><strong>${esc(p.nombre)}</strong></td>
            <td><span class="badge badge-teal">${esc(p.unidades_vendidas)} u.</span></td>
            <td><strong>${fmtPesos(p.total_facturado)}</strong></td>
            <td>${esc(p.stock_actual)}</td>
          </tr>`
            )
            .join('')
        : "<tr><td colspan='4'>Todavía no hay productos vendidos en este período.</td></tr>";

      const menos = Array.isArray(m.productos_menos_movimiento) ? m.productos_menos_movimiento : [];
      document.getElementById('tbMetMenosMov').innerHTML = menos.length
        ? menos
            .map(
              (p) => `<tr>
            <td><strong>${esc(p.nombre)}</strong></td>
            <td><span class="badge ${p.unidades_vendidas === 0 ? 'badge-amber' : 'badge-slate'}">${esc(p.unidades_vendidas)} u.</span></td>
            <td>${esc(p.stock_actual)} u.</td>
            <td>${fmtPesos(p.valor_inmovilizado || 0)}</td>
          </tr>`
            )
            .join('')
        : "<tr><td colspan='4'>Sin productos en catálogo.</td></tr>";

      // Gráfico de barras comparativo por día de la semana
      const sem = Array.isArray(m.por_dia_semana) ? m.por_dia_semana : [];
      const maxSem = Math.max(1, ...sem.map((s) => Number(s.total_facturado || 0)));
      document.getElementById('boxMetDiaSemana').innerHTML = sem
        .map((s) => {
          const pct = Math.round((Number(s.total_facturado || 0) / maxSem) * 100);
          return `<div style="margin-bottom:9px">
            <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:3px">
              <strong>${esc(s.dia)}</strong>
              <span><b>${fmtPesos(s.total_facturado)}</b> <small style="color:#64748b">(${esc(s.operaciones)} op.)</small></span>
            </div>
            <div style="height:10px;background:#e2e8f0;border-radius:999px;overflow:hidden">
              <div style="height:100%;width:${pct}%;background:#0f766e;border-radius:999px"></div>
            </div>
          </div>`;
        })
        .join('');

      const rankDias = Array.isArray(m.ranking_dias) ? m.ranking_dias : [];
      document.getElementById('tbMetRankingDias').innerHTML = rankDias.length
        ? rankDias
            .map(
              (d, i) => `<tr>
            <td><strong>${i === 0 ? '🏆 ' : ''}${esc(d.fecha)}</strong></td>
            <td>${fmtPesos(d.ventas_productos)}</td>
            <td>${fmtPesos(d.atenciones_clinicas)}</td>
            <td style="color:#b91c1c">${d.egresos > 0 ? '-' + fmtPesos(d.egresos) : '$0'}</td>
            <td><strong>${fmtPesos(d.total_facturado)}</strong></td>
          </tr>`
            )
            .join('')
        : "<tr><td colspan='5'>Sin días con ventas en el período seleccionado.</td></tr>";
    } catch (_) {}
  }

  document.getElementById('metPeriodo').addEventListener('change', cargarMetricasVet);
  document.getElementById('btnRefrescarMetricas').addEventListener('click', cargarMetricasVet);

  // ---------------- 9. CONFIGURACIÓN FISCAL ARCA ----------------
  function aplicarEstadoBloqueoArca(bloqueado) {
    const banner = document.getElementById('bannerArcaBloqueada');
    const btnGuardar = document.getElementById('btnGuardarConfigIntegral');
    const form = document.getElementById('fConfigIntegral');
    if (banner) banner.style.display = bloqueado ? 'flex' : 'none';
    if (btnGuardar) btnGuardar.style.display = bloqueado ? 'none' : 'inline-flex';
    if (form) {
      form.querySelectorAll('input, select, textarea').forEach((el) => {
        el.disabled = Boolean(bloqueado);
      });
    }
  }

  async function cargarConfiguracionVet() {
    const vetId = getVetId();
    if (!vetId) return;
    try {
      const [rCfg, rCbtes] = await Promise.all([
        apiFetch(`/api/vet/${vetId}/config`),
        apiFetch(`/api/vet/${vetId}/comprobantes`)
      ]);

      if (rCfg.ok) {
        const c = await rCfg.json();
        document.getElementById('cfgRazonSocial').value = c.razon_social || '';
        document.getElementById('cfgCuit').value = c.cuit || '';
        document.getElementById('cfgCondIva').value = c.condicion_iva || 'MONOTRIBUTO';
        document.getElementById('cfgPtoVta').value = c.punto_venta || 1;
        document.getElementById('cfgIibb').value = c.ingresos_brutos || '';
        document.getElementById('cfgInicioAct').value = c.inicio_actividades || '';
        document.getElementById('cfgDomicilio').value = c.domicilio_fiscal || '';
        document.getElementById('cfgAfipEntorno').value = c.afip_entorno || 'HOMOLOGACION';
        document.getElementById('cfgAfipApiUrl').value = c.afip_api_url || '';
        document.getElementById('cfgCaea').value = c.caea_contingencia || '';
        document.getElementById('cfgAfipApiKey').value = '';
        document.getElementById('cfgAfipApiToken').value = '';
        document.getElementById('cfgAfipCert').value = '';
        document.getElementById('cfgAfipKey').value = '';
        document.getElementById('lblTieneAfipKey').textContent = c.tiene_afip_api_key ? '(Cargada ✓)' : '';
        document.getElementById('lblTieneAfipToken').textContent = c.tiene_afip_api_token ? '(Cargado ✓)' : '';
        document.getElementById('lblTieneAfipCert').textContent = c.tiene_afip_cert ? '(Certificado .crt cargado ✓)' : '';
        document.getElementById('lblTieneAfipKeyPem').textContent = c.tiene_afip_key ? '(Clave privada .key cargada ✓)' : '';

        const bAfip = document.getElementById('badgeEstadoAfip');
        if (c.afip_bloqueado) {
          bAfip.className = 'badge badge-teal';
          bAfip.textContent = c.afip_entorno === 'PRODUCCION' ? '🔒 ARCA Producción (Bloqueada)' : '🔒 ARCA Homologación (Bloqueada)';
        } else if (c.cuit_valido) {
          bAfip.className = 'badge badge-amber';
          bAfip.textContent = 'ARCA Editable (Habilitada por Admin)';
        } else {
          bAfip.className = 'badge badge-slate';
          bAfip.textContent = 'Pendiente CUIT Emisor';
        }

        aplicarEstadoBloqueoArca(Boolean(c.afip_bloqueado));
      }

      if (rCbtes.ok) {
        const cbtes = await rCbtes.json();
        window._cvCbtesCache = Array.isArray(cbtes) ? cbtes : [];
        const tbCbtes = document.getElementById('tbConfigComprobantes');
        tbCbtes.innerHTML = window._cvCbtesCache.length
          ? window._cvCbtesCache
              .slice(0, 30)
              .map((cb) => {
                const nro = `${String(cb.punto_venta || 1).padStart(5, '0')}-${String(cb.numero_cbte || 1).padStart(8, '0')}`;
                const tipoTxt = cb.es_fiscal ? `Factura ${cb.letra} (${nro})` : `Comp. X (${nro})`;
                return `<tr>
                  <td>${esc(cb.fecha)}</td>
                  <td><strong>${esc(tipoTxt)}</strong></td>
                  <td>${esc(cb.receptor_nombre)}</td>
                  <td><small>${esc(cb.cae ? 'CAE ' + cb.cae : cb.entorno)}</small></td>
                  <td><strong>${fmtPesos(cb.importe_total)}</strong></td>
                  <td><button type="button" class="btn btn-sec btn-sm" data-ver-cbte="${esc(cb.id)}">Ver / Imprimir</button></td>
                </tr>`;
              })
              .join('')
          : "<tr><td colspan='6'>Sin comprobantes emitidos aún.</td></tr>";
      }
    } catch (_) {}
  }

  document.getElementById('tbConfigComprobantes')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ver-cbte]');
    if (!btn) return;
    const id = Number(btn.getAttribute('data-ver-cbte'));
    const cb = (window._cvCbtesCache || []).find((x) => Number(x.id) === id);
    if (!cb) return;
    let rawItems = [];
    try {
      const parsed = JSON.parse(cb.items_json || '[]');
      if (Array.isArray(parsed)) rawItems = parsed;
    } catch (_) {}
    const items = rawItems.length
      ? rawItems.map((it) => ({
          nombre: it.nombre || it.descripcion || 'Detalle de comprobante',
          cantidad: Number(it.cantidad || 1),
          precio_unitario: Number(it.precio_unitario ?? it.precio ?? cb.importe_total ?? 0)
        }))
      : [{
          nombre: cb.es_fiscal ? `Factura ${cb.letra || ''}` : 'Comprobante X',
          cantidad: 1,
          precio_unitario: Number(cb.importe_total || 0)
        }];
    abrirModalComprobante(Boolean(cb.es_fiscal), items, {
      cliente: cb.receptor_nombre || 'Consumidor final',
      telefono: '',
      medio: cb.medio_pago || 'EFECTIVO',
      descuentoPct: 0,
      total: Number(cb.importe_total || 0),
      desdeHistorial: true,
      comprobante: cb
    });
  });

  function conectarLectorArchivoPem(inputId, targetTextareaId) {
    document.getElementById(inputId)?.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const ta = document.getElementById(targetTextareaId);
        if (ta) ta.value = String(reader.result || '').trim();
      };
      reader.readAsText(file);
    });
  }
  conectarLectorArchivoPem('cfgAfipCertFile', 'cfgAfipCert');
  conectarLectorArchivoPem('cfgAfipKeyFile', 'cfgAfipKey');

  document.getElementById('fConfigIntegral').addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('msgConfigIntegral', '');
    const payload = {
      razon_social: document.getElementById('cfgRazonSocial').value.trim(),
      cuit: document.getElementById('cfgCuit').value.trim(),
      condicion_iva: document.getElementById('cfgCondIva').value,
      punto_venta: Number(document.getElementById('cfgPtoVta').value || 1),
      ingresos_brutos: document.getElementById('cfgIibb').value.trim(),
      inicio_actividades: document.getElementById('cfgInicioAct').value,
      domicilio_fiscal: document.getElementById('cfgDomicilio').value.trim(),
      afip_activo: Boolean(document.getElementById('cfgCuit').value.trim()),
      afip_entorno: document.getElementById('cfgAfipEntorno').value,
      afip_cert: document.getElementById('cfgAfipCert').value.trim(),
      afip_key: document.getElementById('cfgAfipKey').value.trim(),
      afip_api_url: document.getElementById('cfgAfipApiUrl').value.trim(),
      afip_api_key: document.getElementById('cfgAfipApiKey').value.trim(),
      afip_api_token: document.getElementById('cfgAfipApiToken').value.trim(),
      caea_contingencia: document.getElementById('cfgCaea').value.trim()
    };

    const r = await apiFetch(`/api/vet/${getVetId()}/config`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg('msgConfigIntegral', d.error || 'No se pudo guardar la configuración.', true);
      return;
    }
    setMsg('msgConfigIntegral', d.mensaje || 'Configuración guardada correctamente.');
    cargarConfiguracionVet();
  });

  function mostrarAlertaVencimiento(alerta) {
    const banner = document.getElementById('bannerVencimiento');
    if (!alerta || !alerta.mensaje) {
      if (banner) banner.style.display = 'none';
      return;
    }

    const waUrl = `https://wa.me/5493775476101?text=${encodeURIComponent(
      `Hola Facundo, te escribo desde ${vet ? vet.nombre_veterinaria : 'mi veterinaria'} para renovar la licencia mensual de CuidaVet (vence ${alerta.fecha_vencimiento}).`
    )}`;

    if (banner) {
      banner.style.display = 'flex';
      banner.innerHTML = `
        <span>⚠️ ${esc(alerta.mensaje)}</span>
        <a href="${waUrl}" target="_blank" rel="noopener" class="btn btn-sm" style="background:#b45309;text-decoration:none">Informar pago / Renovar</a>
      `;
    }

    // Mostrar ventana emergente al iniciar sesión o 1 vez por día mientras falten <= 10 días
    const hoy = hoyLocal();
    const keyDia = `cv_aviso_venc_${getVetId()}`;
    const recienLogueado = Boolean(sessionStorage.getItem('cuidavet_alerta_login'));
    sessionStorage.removeItem('cuidavet_alerta_login');

    let yaMostradoHoy = false;
    try {
      yaMostradoHoy = localStorage.getItem(keyDia) === hoy;
    } catch (_) {}

    if (!recienLogueado && yaMostradoHoy) return;
    try {
      localStorage.setItem(keyDia, hoy);
    } catch (_) {}

    document.getElementById('cvModalAvisoVenc')?.remove();
    const ov = document.createElement('div');
    ov.id = 'cvModalAvisoVenc';
    ov.className = 'modal-backdrop open';
    ov.innerHTML = `
      <div class="modal-box" style="max-width:460px;border-top:5px solid #d97706">
        <div class="modal-head">
          <h3 style="color:#b45309">⚠️ Aviso de vencimiento de licencia</h3>
        </div>
        <p style="margin:0 0 12px;font-size:0.95rem;line-height:1.45;color:#1e293b">
          <strong>${esc(alerta.mensaje)}</strong>
        </p>
        <p style="margin:0 0 16px;font-size:0.86rem;color:#64748b">
          Recordá gestionar la renovación antes del vencimiento para evitar que el acceso quede suspendido automáticamente.
        </p>
        <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">
          <a href="${waUrl}" target="_blank" rel="noopener" class="btn btn-sm" style="background:#16a34a;text-decoration:none">Contactar por WhatsApp</a>
          <button type="button" id="cvBtnEntendidoVenc" class="btn btn-sec btn-sm">Entendido</button>
        </div>
      </div>
    `;
    document.body.appendChild(ov);
    document.getElementById('cvBtnEntendidoVenc').onclick = () => ov.remove();
  }

  // ---------------- MODO OFFLINE & SINCRONIZACIÓN PWA (v1.4) ----------------
  async function actualizarEstadoRedUI() {
    const btn = document.getElementById('btnEstadoRed');
    if (!btn) return;
    const vetId = getVetId();
    const cola = window.CuidaVetOffline && vetId ? await window.CuidaVetOffline.listarCola(vetId) : [];
    const n = cola.length;

    const estaOnline = navigator.onLine && redOnlineReal;
    if (!estaOnline) {
      btn.style.background = 'rgba(217, 119, 6, 0.92)';
      btn.textContent = n > 0 ? `🟡 Sin internet (${n} pend.)` : '🟡 Sin internet (Offline)';
    } else if (n > 0) {
      btn.style.background = 'rgba(2, 132, 199, 0.92)';
      btn.textContent = `🔄 Pendientes (${n})`;
    } else {
      btn.style.background = 'rgba(255,255,255,0.18)';
      btn.textContent = '🟢 En línea';
    }

    const resModal = document.getElementById('syncEstadoResumen');
    const tb = document.getElementById('tbColaSync');
    if (resModal) {
      resModal.textContent = estaOnline
        ? `Conexión activa · ${n} operación(es) pendiente(s) de sincronizar.`
        : `Sin conexión a internet · ${n} operación(es) guardada(s) localmente.`;
    }
    if (tb) {
      tb.innerHTML = n
        ? cola
            .map(
              (c) => `<tr>
              <td><small>${esc((c.creado_en || '').slice(11, 19))}</small></td>
              <td><strong>${esc(c.tipo)}</strong></td>
              <td>${esc(c.resumen_ui || '')}</td>
            </tr>`
            )
            .join('')
        : '<tr><td colspan="3">No hay operaciones pendientes de sincronizar.</td></tr>';
    }
  }

  async function verificarConexionReal() {
    if (!navigator.onLine) {
      if (redOnlineReal) {
        redOnlineReal = false;
        await actualizarEstadoRedUI();
      }
      return false;
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 3000) : null;
    try {
      const r = await fetch(`/health?t=${Date.now()}`, {
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined
      });
      const ok = Boolean(r && r.ok);
      const volvio = !redOnlineReal && ok;
      redOnlineReal = ok;
      await actualizarEstadoRedUI();
      if (volvio) ejecutarSincronizacionAuto(false);
      return ok;
    } catch (_) {
      redOnlineReal = false;
      await actualizarEstadoRedUI();
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function ejecutarSincronizacionAuto(desdeBoton = false) {
    const vetId = getVetId();
    if (!window.CuidaVetOffline || !vetId) return;
    if (!navigator.onLine || !redOnlineReal) {
      if (desdeBoton) setMsg('msgSyncModal', 'Seguís sin conexión a internet.', true);
      actualizarEstadoRedUI();
      return;
    }
    const res = await window.CuidaVetOffline.sincronizarCola(vetId, apiFetch);
    await actualizarEstadoRedUI();
    if (res && res.procesadas > 0) {
      if (desdeBoton) setMsg('msgSyncModal', `✓ Se sincronizaron ${res.procesadas} operación(es) correctamente.`);
      cargarStock();
      cargarResumenDia();
    } else if (desdeBoton) {
      setMsg('msgSyncModal', res && res.pendientes === 0 ? 'Todo está sincronizado al día.' : 'No se pudieron sincronizar algunas operaciones.', Boolean(res && res.pendientes > 0));
    }
  }

  document.getElementById('btnEstadoRed')?.addEventListener('click', async () => {
    setMsg('msgSyncModal', '');
    await verificarConexionReal();
    document.getElementById('modalSyncOffline').classList.add('open');
  });
  document.getElementById('btnCerrarSync')?.addEventListener('click', () => {
    document.getElementById('modalSyncOffline').classList.remove('open');
  });
  document.getElementById('btnSincronizarAhora')?.addEventListener('click', async () => {
    await verificarConexionReal();
    await ejecutarSincronizacionAuto(true);
  });
  window.addEventListener('online', () => verificarConexionReal());
  window.addEventListener('offline', () => {
    redOnlineReal = false;
    actualizarEstadoRedUI();
  });
  setInterval(verificarConexionReal, 10000);

  // ---------------- INICIO DE SESIÓN VERIFICADO ----------------
  (async function init() {
    if (window.CuidaVetOffline) window.CuidaVetOffline.registrarServiceWorker();
    pintarHeaderVet();
    actualizarEstadoRedUI();
    try {
      const r = await apiFetch('/api/me');
      const data = await r.json();
      if (data.rol !== 'veterinaria' || !data.veterinaria) {
        window.location.replace('/');
        return;
      }
      vet = data.veterinaria;
      sessionStorage.setItem('cuidavet_vet', JSON.stringify(vet));
      pintarHeaderVet();
      mostrarAlertaVencimiento(data.alerta_vencimiento || null);
      await ejecutarSincronizacionAuto(false);
      await cargarResumenDia();
      await cargarStock();
      const primerIngreso = sessionStorage.getItem('cuidavet_primer_ingreso');
      if (primerIngreso) {
        sessionStorage.removeItem('cuidavet_primer_ingreso');
        activarTab('secStock');
        if (primerIngreso === 'vacio') {
          setMsg('msgProd', '¡Bienvenido! Cargá tu primer producto acá para empezar a vender.');
          document.getElementById('nNombre')?.focus();
        } else {
          setMsg('msgProd', '¡Bienvenido! Ya tenés 4 productos de ejemplo listos para probar ventas y stock.');
        }
      }
    } catch (_) {
      // Si se abrió la app sin internet pero ya había sesión iniciada en este navegador
      if (!navigator.onLine && vet && vet.id) {
        await cargarStock();
      }
    }
  })();
})();
