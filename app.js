'use strict';

/* Burbujas Autolavado - app instalable (PWA).
 * Los datos viven en la hoja de Google; esta app guarda una copia local para
 * abrir al instante y se sincroniza con la API de Apps Script en segundo plano. */

const APP_VERSION = '1.16.4';

const K = {
  url: 'bur_api',
  token: 'bur_token',
  cache: 'bur_cache',
  draft: 'bur_borrador',
  recents: 'bur_recientes',
  fin: 'bur_fin',
  cola: 'bur_cola',
  apiVersion: 'bur_api_version',
};

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sin almacenamiento */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* sin almacenamiento */ } },
  json(k, fallback) {
    try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  },
};

const S = {
  view: 'hoy',
  data: null,
  loadError: '',
  syncing: false,
  lastSync: 0,
  lastFull: 0,
  draft: null,
  qClientes: '',
  pin: '',
  loginError: '',
  cobro: null,
  finalizado: null,
  fin: null,
  finMes: '',
  form: null,
  cobFiltro: '',
  cobroMulti: null,
  edit: null,
  crecer: null,
  crecerError: '',
  crecerTab: 'inactivos',
  inactDias: 0,
  inactFiltro: '',
  inactSeg: 'todos',
  inactMsgFrec: null,
  inactMsgUna: null,
  promoAud: '',
  promoMsg: null,
  cfgEdit: null,
  cola: [],
  enviando: false,
  tiempos: [],
  cierre: null,
  cierreFecha: '',
  cierreReal: null,
  movFiltro: 'todos',
  movQ: '',
};

// -----------------------------------------------------------------------------
// Utilidades
// -----------------------------------------------------------------------------

const nf2 = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const usd = (n) => '$' + nf2.format(Number(n) || 0);
const bs = (n) => 'Bs ' + nf2.format(Number(n) || 0);
const fmtIn = (n) => r2(n).toFixed(2).replace('.', ',');

function parseNum(value) {
  let s = String(value || '').trim().replace(/\s/g, '');
  if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  // "52.000" o "1.250.000" sin coma: los puntos separan miles (formato venezolano).
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return isFinite(n) ? n : NaN;
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function norm(value) {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function hoyISO() {
  return (S.data && S.data.hoy) || new Date().toLocaleDateString('en-CA');
}

function fechaCorta(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString('es-VE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function hace(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const min = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (min < 1) return 'recién';
  if (min < 60) return 'hace ' + min + ' min';
  const h = Math.round(min / 60);
  if (h < 24) return 'hace ' + h + ' h';
  const dias = Math.round(h / 24);
  return 'hace ' + dias + (dias === 1 ? ' día' : ' días');
}

function diasDesde(iso) {
  const d = new Date(iso);
  return isNaN(d) ? 0 : Math.floor((Date.now() - d.getTime()) / 86400000);
}

function telWa(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('58')) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  return d.length >= 10 ? '58' + d : '';
}

/** Teléfono para mostrar: 0414-1234567 (acepta 4141234567, +58 414…, 0414-…). */
function telLocal(raw) {
  const wa = telWa(raw);
  if (!wa) return String(raw || '');
  const d = '0' + wa.slice(2);
  return d.slice(0, 4) + '-' + d.slice(4);
}

function waLink(tel, text) {
  return 'https://wa.me/' + (tel || '') + '?text=' + encodeURIComponent(text);
}

function tasaHoy() {
  return S.data && S.data.tasa && S.data.tasa.tasa ? Number(S.data.tasa.tasa) : null;
}

function esGerencia() {
  const rol = S.data && S.data.usuario && S.data.usuario.rol;
  return rol === 'Dueño' || rol === 'Socio';
}

function esDueno() {
  return S.data && S.data.usuario && S.data.usuario.rol === 'Dueño';
}

function clientePorId(id) {
  return ((S.data && S.data.clientes) || []).find((c) => String(c.ID) === String(id));
}

function nombreDispositivo() {
  const ua = navigator.userAgent;
  const android = ua.match(/Android [\d.]+;\s*([^;)]+)/);
  if (android) return 'Android · ' + android[1].replace(/Build.*/, '').trim();
  if (/iPhone|iPad/.test(ua)) return 'iPhone';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac/.test(ua)) return 'Mac';
  return 'Navegador';
}

// -----------------------------------------------------------------------------
// API
// -----------------------------------------------------------------------------

/** Código único de un envío: si se reintenta, el servidor no lo guarda dos veces. */
function nuevoCodigo() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function errorDeRed(mensaje) {
  const e = new Error(mensaje);
  e.red = true;
  return e;
}

async function api(accion, datos, idem) {
  const t0 = performance.now();
  try {
    const r = await apiSinMedir(accion, datos, idem);
    registrarTiempo(accion, performance.now() - t0, true);
    return r;
  } catch (e) {
    registrarTiempo(accion, performance.now() - t0, false);
    throw e;
  }
}

async function apiSinMedir(accion, datos, idem) {
  const url = ls.get(K.url);
  let res;

  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ accion, token: ls.get(K.token), datos: datos || {}, idem: idem || '' }),
    });
  } catch (e) {
    throw errorDeRed('Sin conexión. Revise su internet e intente de nuevo.');
  }

  const texto = await res.text().catch(() => '');
  let json;
  try {
    json = JSON.parse(texto);
  } catch (e) {
    // Apps Script devolvió una página de error: mostrar el motivo si se puede leer.
    const motivo = texto.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    throw errorDeRed('El servidor no respondió correctamente (' + res.status + '). ' +
      (motivo ? 'Detalle: ' + motivo + '. ' : '') + 'Revise si se guardó antes de repetir.');
  }

  if (json.version) {
    S.apiVersion = json.version;
    ls.set(K.apiVersion, json.version);
  }

  if (!json.ok) {
    const err = new Error(json.error || 'Ocurrió un error.');
    if (json.codigo === 'AUTH') {
      err.auth = true;
      cerrarSesionLocal();
      render();
    }
    throw err;
  }

  return json.data;
}

function guardarCache() {
  if (S.data) ls.set(K.cache, JSON.stringify(S.data));
}

/** Saldo de cada cotización pendiente: total menos lo ya abonado. */
function normalizarPendientes(d) {
  ((d && d.pendientes) || []).forEach((o) => {
    o.AbonadoUSD = o.AbonadoUSD || 0;
    o.SaldoUSD = r2((o.TotalUSD || 0) - o.AbonadoUSD);
  });
}

function aplicarEstado(estado) {
  if (!estado || !S.data) return;
  S.data.enProceso = estado.enProceso;
  S.data.pendientes = estado.pendientes;
  normalizarPendientes(S.data);
  S.data.hoy = estado.hoy;
  if (estado.caja) S.data.caja = estado.caja;
  guardarCache();
}

async function sync(full, fresco) {
  if (S.syncing || !ls.get(K.token)) return;
  S.syncing = true;
  pintarSync();
  const habiaDatos = Boolean(S.data);

  try {
    if (full || !S.data) {
      S.data = await api('bootstrap', fresco ? { fresco: true } : {});
      normalizarPendientes(S.data);
      reaplicarOptimistas();
      S.lastFull = Date.now();
      guardarCache();
    } else {
      aplicarEstado(await api('estado', fresco ? { fresco: true } : {}));
      reaplicarOptimistas();
    }
    S.lastSync = Date.now();
    S.loadError = '';
  } catch (e) {
    if (!habiaDatos) S.loadError = e.message;
    else if (full) toast(e.message, true);
  } finally {
    S.syncing = false;
    // No redibujar mientras escribe en otra pantalla (perdería el foco).
    if (!habiaDatos || S.view === 'hoy') render();
    else pintarSync();
  }
}

function cerrarSesionLocal() {
  ls.del(K.token);
  ls.del(K.cache);
  ls.del(K.fin);
  ls.del(K.cola);
  ls.del(K.draft);
  S.fin = null;
  S.data = null;
  S.cola = [];
  S.draft = borradorVacio();
  S.movFiltro = 'todos';
  S.movQ = '';
  S.pin = '';
  cerrarHoja();
}

// -----------------------------------------------------------------------------
// Interfaz común
// -----------------------------------------------------------------------------

const ICONOS = {
  hoy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  nueva: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  clientes: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c1.8.8 3 2.6 3.5 5.2"/></svg>',
  dinero: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="13" rx="2.5"/><path d="M2.5 10h19"/><circle cx="16.5" cy="14.5" r="1.3" fill="currentColor"/></svg>',
  mas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
};

function viewNav() {
  const items = esGerencia()
    ? [['hoy', 'Hoy'], ['clientes', 'Clientes'], ['nueva', 'Nueva'], ['dinero', 'Dinero'], ['mas', 'Más']]
    : [['hoy', 'Hoy'], ['nueva', 'Nueva'], ['clientes', 'Clientes'], ['mas', 'Más']];
  return `<nav class="nav" style="grid-template-columns:repeat(${items.length},1fr)">` + items.map(([v, label]) => {
    const ico = v === 'nueva' ? '<span class="ico">' + ICONOS[v] + '</span>' : ICONOS[v];
    return `<button type="button" class="${S.view === v ? 'on' : ''} ${v === 'nueva' ? 'new' : ''}" data-act="nav" data-v="${v}">${ico}<span>${label}</span></button>`;
  }).join('') + '</nav>';
}

function syncChipHTML() {
  if (S.cola && S.cola.length) {
    return (S.enviando ? '<span class="spinner" style="width:12px;height:12px;border-width:2px"></span> ' : '⏳ ') +
      S.cola.length + ' por enviar';
  }
  if (S.syncing) return '<span class="spinner" style="width:12px;height:12px;border-width:2px"></span> Actualizando';
  const t = tasaHoy();
  return t ? 'BCV ' + nf2.format(t) : 'Sin tasa';
}

function pintarSync() {
  const el = document.getElementById('sync-chip');
  if (el) el.innerHTML = syncChipHTML();
}

function topbar(title, sub) {
  return `<header class="topbar"><div><h1>${esc(title)}</h1>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>
    <button type="button" class="chip sync" id="sync-chip" data-act="refrescar" aria-label="Actualizar datos">${syncChipHTML()}</button></header>`;
}

let toastTimer = null;
function toast(msg, error) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (error ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, error ? 4500 : 2500);
}

function abrirHoja(html) {
  const sheet = document.getElementById('sheet');
  sheet.innerHTML = '<div class="grab"></div>' + html;
  sheet.hidden = false;
  document.getElementById('sheet-backdrop').hidden = false;
  sheet.scrollTop = 0;
}

function cerrarHoja() {
  document.getElementById('sheet').hidden = true;
  document.getElementById('sheet-backdrop').hidden = true;
  S.cobro = null;
  S.form = null;
  S.cobroMulti = null;
  S.edit = null;
}

async function conEspera(el, fn) {
  if (el && el.disabled) return;
  const original = el ? el.innerHTML : '';
  if (el) { el.disabled = true; el.innerHTML = '<span class="spinner"></span>'; }
  try {
    return await fn();
  } catch (e) {
    toast(e.message, true);
  } finally {
    if (el && el.isConnected) { el.disabled = false; el.innerHTML = original; }
  }
}

// -----------------------------------------------------------------------------
// Render principal
// -----------------------------------------------------------------------------

function render() {
  const app = document.getElementById('app');

  if (!ls.get(K.url)) { app.innerHTML = viewSetup(); return; }
  if (!ls.get(K.token)) { app.innerHTML = viewLogin(); return; }

  if (!S.data) {
    app.innerHTML = S.loadError
      ? `<div class="login"><div class="logo">⚠️</div><p>${esc(S.loadError)}</p>
         <button type="button" class="btn primary" data-act="reintentar">Reintentar</button>
         <button type="button" class="btn ghost mt" data-act="logout">Cerrar sesión</button></div>`
      : '<div class="login"><span class="spinner"></span><p class="mt">Cargando sus datos…</p></div>';
    return;
  }

  const views = { hoy: viewHoy, nueva: viewNueva, clientes: viewClientes, dinero: viewDinero, cobranza: viewCobranza, crecer: viewCrecer, mas: viewMas };
  app.innerHTML = (views[S.view] || viewHoy)() + viewNav();
}

// -----------------------------------------------------------------------------
// Configuración inicial y PIN
// -----------------------------------------------------------------------------

function viewSetup() {
  return `<div class="login"><div class="logo">🫧</div><h1>Burbujas</h1>
    <p>Pegue la dirección del servidor (la URL que termina en <b>/exec</b> de su Apps Script).</p>
    <input class="input" id="setup-url" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off">
    <button type="button" class="btn primary block mt" data-act="guardarUrl">Continuar</button></div>`;
}

function viewLogin() {
  const dots = Array.from({ length: 6 }, (_, i) => `<span class="${i < S.pin.length ? 'on' : ''}"></span>`).join('');
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => `<button type="button" data-act="tecla" data-k="${k}">${k}</button>`).join('');
  return `<div class="login"><div class="logo">🫧</div><h1>Burbujas</h1><p>Ingrese su PIN</p>
    <div class="pin-dots">${dots}</div>
    <div class="keypad">${keys}
      <button type="button" class="fn" data-act="borrarTecla">Borrar</button>
      <button type="button" data-act="tecla" data-k="0">0</button>
      <button type="button" class="fn" data-act="entrar" ${S.pin.length < 4 ? 'disabled' : ''}>Entrar</button>
    </div>
    <p class="note warn" style="min-height:20px;margin-top:16px">${esc(S.loginError)}</p></div>`;
}

// -----------------------------------------------------------------------------
// HOY
// -----------------------------------------------------------------------------

function totalBsTexto(totalUsd) {
  const t = tasaHoy();
  return t ? bs(totalUsd * t) : '';
}

function serviciosTexto(o) {
  return (o.Servicios || []).map((s) => esc(s.Nombre) + (s.Cortesia ? ' <span class="badge ok">cortesía</span>' : '')).join(' · ');
}

function vehiculoTexto(o) {
  return [o.Vehiculo, o.Placa].filter(Boolean).map(esc).join(' · ');
}

function viewHoy() {
  const d = S.data;
  const fecha = new Date().toLocaleDateString('es-VE', { weekday: 'long', day: 'numeric', month: 'long' });
  const enProceso = (d.enProceso || []).slice().sort((a, b) => new Date(a.FechaCreacion) - new Date(b.FechaCreacion));
  const pendientes = (d.pendientes || []).slice().sort((a, b) => new Date(b.FechaCierre) - new Date(a.FechaCierre));
  const porCobrar = pendientes.reduce((s, o) => s + (o.SaldoUSD || 0), 0);

  let html = topbar('Hoy', fecha.charAt(0).toUpperCase() + fecha.slice(1)) + '<main class="screen">';

  if (d.caja) {
    const c = d.caja;
    html += `<div class="kpis">
      <div class="kpi wide"><div class="label">Cobrado hoy</div><div class="value">${usd(c.cobradoUsd)}</div>
        <div class="hint">${bs(c.pagoMovilBs)} pago móvil · ${usd(c.efectivoUsd)} efectivo · ${c.cobros} cobro(s)${c.otrosIngresosUsd ? ' · otros ingresos ' + usd(c.otrosIngresosUsd) : ''}${c.egresosUsd ? ' · gastos ' + usd(c.egresosUsd) : ''}</div></div>
      <div class="kpi"><div class="label">Órdenes hoy</div><div class="value">${c.ordenesHoy}</div></div>
      <div class="kpi" data-act="nav" data-v="cobranza" role="button" style="cursor:pointer"><div class="label">Por cobrar ›</div><div class="value">${usd(porCobrar)}</div><div class="hint">${pendientes.length} cotización(es)</div></div>
    </div>`;
  }

  html += `<h2 class="section">En proceso <span class="count">${enProceso.length}</span></h2>`;
  html += barrasVariosHTML(enProceso);
  html += enProceso.length ? enProceso.map((o) => `
    <article class="card">
      <div class="card-row">
        <div><div class="name">${esc(o.ClienteNombre)}</div><div class="meta">${vehiculoTexto(o)}${o.Placa || o.Vehiculo ? ' · ' : ''}${hace(o.FechaCreacion)}</div></div>
        <div class="amount">${usd(o.TotalUSD)}<small>${totalBsTexto(o.TotalUSD)}</small></div>
      </div>
      <div class="services">${serviciosTexto(o)}</div>
      ${o.Notas ? `<div class="meta">📝 ${esc(o.Notas)}</div>` : ''}
      ${o.Pendiente ? '<div class="actions"><span class="badge">⏳ Guardando… podrás finalizarla en un momento</span></div>' : `<div class="actions">
        <button type="button" class="btn primary" data-act="finalizar" data-id="${o.ID}">Finalizar y avisar</button>
        <button type="button" class="btn" style="flex:0 0 52px" data-act="menuOrden" data-id="${o.ID}" aria-label="Más opciones">⋯</button>
      </div>`}
    </article>`).join('') : '<div class="empty">No hay vehículos en proceso.<br>Toque <b>Nueva</b> para registrar uno.</div>';

  const paraRecordar = gruposCobranza().filter((g) => g.porRecordar).length;
  html += `<h2 class="section">Por cobrar <span class="count">${pendientes.length}</span>
    <button type="button" class="btn small ghost" style="margin-left:auto" data-act="nav" data-v="cobranza">Cobranza${paraRecordar ? ' · ' + paraRecordar + ' para recordar' : ''} ›</button></h2>`;
  html += pendientes.length ? pendientes.map((o) => {
    const dias = diasDesde(o.FechaCierre);
    const vieja = dias >= 3;
    return `
    <article class="card ${vieja ? 'alert' : ''}">
      <div class="card-row">
        <div><div class="name">${esc(o.ClienteNombre)}</div>
          <div class="meta"><span class="badge">${esc(o.Numero)}</span> <span class="badge ${vieja ? 'warn' : ''}">${dias === 0 ? 'hoy' : hace(o.FechaCierre)}</span>
            ${o.AbonadoUSD ? `<span class="badge ok">abonó ${usd(o.AbonadoUSD)}</span>` : ''}</div></div>
        <div class="amount">${usd(o.SaldoUSD)}<small>${totalBsTexto(o.SaldoUSD)}</small></div>
      </div>
      <div class="services">${serviciosTexto(o)}</div>
      <div class="actions">
        <button type="button" class="btn ok" data-act="cobrar" data-id="${o.ID}">Cobrar</button>
        <button type="button" class="btn" style="flex:0 0 52px" data-act="menuPendiente" data-id="${o.ID}" aria-label="Más opciones">⋯</button>
      </div>
    </article>`;
  }).join('') : '<div class="empty">No hay cotizaciones pendientes de pago. 🎉</div>';

  return html + '</main>';
}

function buscarOrden(id) {
  const d = S.data;
  return (d.enProceso || []).concat(d.pendientes || []).find((o) => String(o.ID) === String(id));
}

function textoRecordatorio(o) {
  const c = clientePorId(o.ClienteID);
  const cfg = S.data.config || {};
  const t = tasaHoy();
  return '¡Hola, Sr(a). ' + (c ? c.Nombre : o.ClienteNombre).trim() + '! Le saludamos de Autolavado Burbujas.\n' +
    'Le recordamos que tiene pendiente la cotización ' + o.Numero + ' del ' + fechaCorta(o.FechaCierre) +
    (o.AbonadoUSD ? ' por $' + r2(o.TotalUSD).toFixed(2) + ', de la cual ya abonó $' + r2(o.AbonadoUSD).toFixed(2) + '. Saldo pendiente: $' : ' por $') +
    r2(o.SaldoUSD).toFixed(2) +
    (t ? ' (' + r2(o.SaldoUSD * t).toFixed(2) + ' Bs a la tasa BCV de hoy: ' + t.toFixed(2) + ')' : '') + '.\n\n' +
    '💳 Datos para Pago Móvil:\n* Banco: ' + cfg.Banco + '\n* Teléfono: ' + cfg.Telefono_Pago_Movil +
    '\n* RIF/Cédula: ' + cfg.Cedula_RIF + '\n\n¡Muchas gracias por su preferencia!';
}

// -----------------------------------------------------------------------------
// COBRO
// -----------------------------------------------------------------------------

function abrirCobro(id) {
  const o = buscarOrden(id);
  if (!o) return;
  const tasa = tasaHoy();
  S.cobro = {
    id: o.ID, numero: o.Numero, cliente: o.ClienteNombre, total: o.SaldoUSD, totalOrig: o.TotalUSD, abonado: o.AbonadoUSD || 0, parcial: false,
    fecha: hoyISO(), tasa: tasa ? String(tasa).replace('.', ',') : '', modo: 'pm', bs: '', usd: '', ref: '',
    codigo: nuevoCodigo(),
  };
  prellenarCobro();
  pintarCobro();
}

function tasaCobro() {
  const t = parseNum(S.cobro.tasa);
  return t > 0 ? t : null;
}

function prellenarCobro() {
  const c = S.cobro;
  const t = tasaCobro();
  if (c.modo === 'pm') { c.bs = t ? fmtIn(c.total * t) : ''; c.usd = ''; }
  else if (c.modo === 'ef') { c.usd = fmtIn(c.total); c.bs = ''; }
  else { c.usd = ''; c.bs = ''; }
}

function equivalenteCobro() {
  const c = S.cobro;
  const t = tasaCobro();
  const u = c.modo === 'pm' ? 0 : parseNum(c.usd) || 0;
  const b = c.modo === 'ef' ? 0 : parseNum(c.bs) || 0;
  return { u, b, eq: u + (b && t ? b / t : 0), t };
}

function chequeoCobroHTML() {
  const c = S.cobro;
  const { b, eq, t } = equivalenteCobro();
  if (c.modo !== 'ef' && !t) return '<p class="note warn">Escriba la tasa BCV del día del pago para calcular los bolívares.</p>';
  const diff = r2(eq - c.total);
  if (Math.abs(diff) <= 0.10 && eq > 0) return `<p class="note check">✓ Equivale a ${usd(eq)}${c.parcial ? ' · paga todo lo que debe' : ''}</p>`;
  if (c.parcial && eq > 0 && diff < 0) return `<p class="note check">Abona ${usd(eq)} · quedará debiendo ${usd(-diff)}</p>`;
  return `<p class="note warn">Equivale a ${usd(eq)} · ${diff < 0 ? 'faltan' : 'sobran'} ${usd(Math.abs(diff))}</p>`;
}

function pintarCobro() {
  const c = S.cobro;
  const t = tasaCobro();
  const campoBs = `<label class="field">Pago móvil (Bs)<input class="input" inputmode="decimal" data-in="cobroBs" value="${esc(c.bs)}" placeholder="0,00"></label>`;
  const campoUsd = `<label class="field">Efectivo ($)<input class="input" inputmode="decimal" data-in="cobroUsd" value="${esc(c.usd)}" placeholder="0,00"></label>`;
  const campos = c.modo === 'pm' ? campoBs : c.modo === 'ef' ? campoUsd : `<div class="row2">${campoUsd}${campoBs}</div>`;

  abrirHoja(`
    <h3>Cobrar ${esc(c.numero)}</h3><div class="sub">${esc(c.cliente)}</div>
    <div class="big-amount">${usd(c.total)}<small>${t ? bs(c.total * t) : ''}</small></div>
    ${c.abonado ? `<p class="note">Total ${usd(c.totalOrig)} · ya abonó ${usd(c.abonado)} · debe ${usd(c.total)}</p>` : ''}
    <div class="segmented">
      <button type="button" class="${c.modo === 'pm' ? 'on' : ''}" data-act="cobroModo" data-m="pm">Pago móvil</button>
      <button type="button" class="${c.modo === 'ef' ? 'on' : ''}" data-act="cobroModo" data-m="ef">Efectivo $</button>
      <button type="button" class="${c.modo === 'mx' ? 'on' : ''}" data-act="cobroModo" data-m="mx">Mixto</button>
    </div>
    ${campos}
    <label class="field" style="display:flex;align-items:center;gap:10px;font-size:15px;color:var(--text)">
      <input type="checkbox" data-act="cobroParcial" ${c.parcial ? 'checked' : ''} style="width:22px;height:22px"> Es un abono (paga solo una parte)</label>
    <div id="cobro-check">${chequeoCobroHTML()}</div>
    <div class="row2">
      <label class="field">Fecha del pago<input class="input" type="date" data-ch="cobroFecha" value="${esc(c.fecha)}" max="${esc(hoyISO())}"></label>
      <label class="field">Tasa BCV<input class="input" inputmode="decimal" data-in="cobroTasa" value="${esc(c.tasa)}" placeholder="0,00"></label>
    </div>
    <label class="field">Referencia (opcional)<input class="input" inputmode="numeric" data-in="cobroRef" value="${esc(c.ref)}" placeholder="Últimos dígitos"></label>
    <div class="actions">
      <button type="button" class="btn ok block" data-act="confirmarCobro">Confirmar cobro</button>
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button>
    </div>`);
}

function refrescarChequeoCobro() {
  const el = document.getElementById('cobro-check');
  if (el) el.innerHTML = chequeoCobroHTML();
}

function setInput(name, value) {
  const el = document.querySelector(`[data-in="${name}"]`);
  if (el) el.value = value;
}

// -----------------------------------------------------------------------------
// NUEVA ORDEN
// -----------------------------------------------------------------------------

function borradorVacio() {
  return { clienteId: null, vehiculoId: null, sel: {}, notas: '', q: '', verNota: false, codigo: nuevoCodigo(), premio: false, premioId: null, promo: false, lotes: [] };
}

function guardarBorrador() {
  ls.set(K.draft, JSON.stringify(S.draft));
}

function totalBorrador() {
  return Object.values(S.draft.sel).reduce((s, x) => s + (x.cortesia ? 0 : Number(x.precio) || 0), 0);
}

function buscarClientes(q) {
  const tokens = norm(q).split(/\s+/).filter(Boolean);
  const lista = (S.data && S.data.clientes) || [];
  if (!tokens.length) return null;
  return lista.filter((c) => {
    const hay = norm([c.Nombre, c.Telefono, telLocal(c.Telefono), telLocal(c.Telefono).replace('-', '')]
      .concat((c.Vehiculos || []).map((v) => v.Placa + ' ' + v.Vehiculo)).join(' '));
    return tokens.every((t) => hay.includes(t));
  }).slice(0, 40);
}

function vehiculosResumen(c) {
  const v = c.Vehiculos || [];
  if (!v.length) return 'Sin vehículo';
  const primero = [v[0].Vehiculo, v[0].Placa].filter(Boolean).join(' · ');
  return primero + (v.length > 1 ? ' (+' + (v.length - 1) + ')' : '');
}

function itemsClientes(lista, act) {
  if (!lista.length) return '<div class="empty">Sin resultados.</div>';
  return lista.map((c) => `<button type="button" class="list-item" data-act="${act}" data-id="${c.ID}">
      <div><div style="font-weight:600">${esc(c.Nombre)}</div><div class="meta">${esc(vehiculosResumen(c))}</div></div>
      <span class="meta">›</span></button>`).join('');
}

function resultadosNuevaHTML() {
  const res = buscarClientes(S.draft.q);
  if (res) return itemsClientes(res, 'elegirCliente');
  const recientes = ls.json(K.recents, []).map(clientePorId).filter(Boolean);
  const lista = recientes.length ? recientes : (S.data.clientes || []).slice().sort((a, b) => b.ID - a.ID).slice(0, 8);
  return `<h2 class="section">${recientes.length ? 'Recientes' : 'Últimos registrados'}</h2>` + itemsClientes(lista, 'elegirCliente');
}

function esLavadoPrincipal(s) {
  const n = String((s && s.Nombre) || '').trim();
  return s && s.Tipo !== 'Producto' && /^lavado\b/i.test(n) && !/alfombra/i.test(n);
}

function ultimoServicioPara(clienteId, vehiculoId) {
  const mapa = S.data && S.data.ultimos;
  if (!mapa) return null;
  const entry = (vehiculoId && mapa['v' + vehiculoId]) || mapa[String(clienteId)];
  if (!entry || !Array.isArray(entry.s) || !entry.s.length) return null;
  const cat = (S.data && S.data.catalogo) || [];
  const servicios = entry.s
    .map((id) => cat.find((x) => String(x.ID) === String(id)))
    .filter(Boolean);
  if (!servicios.length) return null;
  return { vehiculoId: entry.v || null, servicios };
}

function bloqueRepetirHTML(c, libres) {
  const d = S.draft;
  if (Object.keys(d.sel).length > 0) return '';
  const ult = ultimoServicioPara(c.ID, d.vehiculoId);
  if (!ult) return '';
  const vehSugerido = !d.vehiculoId && ult.vehiculoId
    ? libres.find((v) => String(v.ID) === String(ult.vehiculoId))
    : null;
  const totalEst = r2(ult.servicios.reduce((s, x) => s + precioConPromo(x), 0));
  const nombres = ult.servicios.map((s) => s.Nombre).join(' + ');
  const vehTxt = vehSugerido ? [vehSugerido.Vehiculo, vehSugerido.Placa].filter(Boolean).join(' · ') : '';
  return `<div class="card mt" style="border-color:var(--brand)"><div class="card-row"><div>
      <div class="name">↻ Última visita</div>
      <div class="meta">${esc(nombres)} · ${usd(totalEst)}${vehTxt ? '<br>' + esc(vehTxt) : ''}</div></div>
      <button type="button" class="btn primary small" data-act="repetirUltimo">Repetir</button></div></div>`;
}

function tarjetaServicioHTML(s, d) {
  const sel = d.sel[s.ID];
  const precio = sel ? (sel.cortesia ? 'Cortesía' : usd(sel.precio)) : usd(s.Precio_USD);
  return `<div class="svc ${sel ? 'on' : ''}" data-act="toggleSvc" data-id="${s.ID}" role="button" tabindex="0">
    <div class="n">${esc(s.Nombre)}</div><div class="p">${precio}</div>
    ${sel ? `<button type="button" class="edit" data-act="editarSvc" data-id="${s.ID}">editar</button>` : ''}</div>`;
}

function viewNueva() {
  const d = S.draft;
  const c = d.clienteId ? clientePorId(d.clienteId) : null;
  let html = topbar('Nueva orden') + '<main class="screen">';

  if (!c) {
    html += `<div class="search"><input class="input" type="search" data-in="qNueva" value="${esc(d.q)}"
        placeholder="Nombre, placa o teléfono…" autocomplete="off" enterkeyhint="search"></div>
      <button type="button" class="btn block" data-act="nuevoCliente" data-ctx="nueva">+ Cliente nuevo</button>
      <div id="res-nueva" class="mt">${resultadosNuevaHTML()}</div></main>`;
    return html;
  }

  const vehiculos = c.Vehiculos || [];
  const usados = lotesBorrador().map((l) => String(l.vehiculoId));
  const libres = vehiculos.filter((v) => !usados.includes(String(v.ID)));
  if (!d.vehiculoId && libres.length === 1 && !usados.length) d.vehiculoId = libres[0].ID;

  html += `<div class="selected-client"><div><div style="font-weight:700">${esc(c.Nombre)}</div>
      <div class="meta">${esc(c.Telefono ? telLocal(c.Telefono) : 'Sin teléfono')}</div></div>
      <button type="button" class="btn small" data-act="cambiarCliente">Cambiar</button></div>` + bloqueCrecerNueva(c);

  html += lotesHTML(c);
  html += '<h2 class="section">Vehículo</h2><div class="pills">' +
    libres.map((v) => `<button type="button" class="pill ${String(d.vehiculoId) === String(v.ID) ? 'on' : ''}" data-act="elegirVehiculo" data-id="${v.ID}">
      ${esc([v.Vehiculo, v.Placa].filter(Boolean).join(' · ') || 'Vehículo ' + v.ID)}</button>`).join('') +
    `<button type="button" class="pill" data-act="nuevoVehiculo" data-id="${c.ID}">+ Vehículo</button></div>` +
    (d.vehiculoId ? '' : `<p class="note ${usados.length ? '' : 'warn'}">${usados.length
      ? (libres.length ? 'Toque el siguiente vehículo, o registre la orden si ya están todos.' : 'Ya agregó todos sus vehículos. Puede registrar, o tocar "+ Vehículo" si trajo otro.')
      : (vehiculos.length ? 'Toque el vehículo que trajo.' : 'Este cliente no tiene vehículos: agregue uno.')}</p>`);

  html += bloqueRepetirHTML(c, libres);

  const cat = S.data.catalogo || [];
  const lavados = cat.filter(esLavadoPrincipal);
  const extras = cat.filter((s) => !esLavadoPrincipal(s));
  const tieneLavado = lavados.some((s) => Boolean(d.sel[s.ID]));
  const tieneExtra = extras.some((s) => Boolean(d.sel[s.ID]));

  if (lavados.length) {
    html += '<h2 class="section">Lavados</h2><div class="svc-grid">' +
      lavados.map((s) => tarjetaServicioHTML(s, d)).join('') + '</div>';
  }
  if (extras.length) {
    html += '<h2 class="section">Extras y adicionales</h2>' +
      (tieneLavado && !tieneExtra ? '<p class="note" style="margin:0 0 8px">💡 ¿Ofreciste algún extra? (motor, pulitura, plásticos…)</p>' : '') +
      '<div class="svc-grid">' + extras.map((s) => tarjetaServicioHTML(s, d)).join('') + '</div>';
  }

  html += d.verNota || d.notas
    ? `<label class="field">Nota de la orden<textarea class="input" data-in="notaOrden" placeholder="Opcional">${esc(d.notas)}</textarea></label>`
    : '<button type="button" class="btn ghost mt" data-act="verNota">+ Agregar nota</button>';

  if (d.vehiculoId && Object.keys(d.sel).length > 0) {
    html += '<button type="button" class="btn block mt" data-act="otroVehiculo">+ Otro vehículo de este cliente</button>';
  }

  const nLotes = lotesParaRegistrar().length;
  const total = totalBorrador() + lotesBorrador().reduce((s2, l) => s2 + totalLote(l.sel), 0);
  const actualIncompleto = (d.vehiculoId && !Object.keys(d.sel).length) || (!d.vehiculoId && Object.keys(d.sel).length);
  const listo = nLotes > 0 && !actualIncompleto;
  html += `</main><div class="footer-bar"><div class="inner">
      <div class="total"><b id="total-usd">${usd(total)}</b><span id="total-bs">${totalBsTexto(total)}${nLotes > 1 ? ' · ' + nLotes + ' vehículos' : ''}</span></div>
      <button type="button" class="btn primary" data-act="registrarOrden" ${listo ? '' : 'disabled'}>${nLotes > 1 ? 'Registrar ' + nLotes + ' órdenes' : 'Registrar orden'}</button>
    </div></div>`;
  return html;
}

function hojaCliente(ctx, query) {
  S.codigoHoja = nuevoCodigo();
  const pareceP = /^[a-z0-9]{5,8}$/i.test(query || '') && /\d/.test(query || '');
  abrirHoja(`<h3>Cliente nuevo</h3>
    <label class="field">Nombre *<input class="input" id="nc-nombre" autocomplete="off" value="${pareceP ? '' : esc(query || '')}"></label>
    <label class="field">Teléfono<input class="input" id="nc-tel" type="tel" inputmode="tel" placeholder="0414 1234567"></label>
    <div class="row2">
      <label class="field">Placa<input class="input" id="nc-placa" autocapitalize="characters" autocomplete="off" value="${pareceP ? esc(query.toUpperCase()) : ''}"></label>
      <label class="field">Vehículo<input class="input" id="nc-veh" placeholder="Marca modelo color" autocomplete="off"></label>
    </div>
    <div class="actions"><button type="button" class="btn primary block" data-act="guardarCliente" data-ctx="${ctx}">Guardar cliente</button>
    <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
  setTimeout(() => { const el = document.getElementById(pareceP ? 'nc-nombre' : (query ? 'nc-tel' : 'nc-nombre')); if (el) el.focus(); }, 50);
}

function actualizarCliente(cliente) {
  const lista = S.data.clientes || (S.data.clientes = []);
  const i = lista.findIndex((c) => String(c.ID) === String(cliente.ID));
  if (i >= 0) lista[i] = cliente; else lista.push(cliente);
  guardarCache();
}

// -----------------------------------------------------------------------------
// CLIENTES
// -----------------------------------------------------------------------------

function listaClientesHTML() {
  const res = buscarClientes(S.qClientes);
  const lista = res || (S.data.clientes || []).slice().sort((a, b) => String(a.Nombre).localeCompare(String(b.Nombre), 'es'));
  return itemsClientes(lista, 'verCliente');
}

function viewClientes() {
  return topbar('Clientes', (S.data.clientes || []).length + ' registrados') + `<main class="screen">
    <div class="search"><input class="input" type="search" data-in="qClientes" value="${esc(S.qClientes)}" placeholder="Buscar nombre, placa o teléfono…" autocomplete="off"></div>
    <button type="button" class="btn block" data-act="nuevoCliente" data-ctx="clientes">+ Cliente nuevo</button>
    <div id="res-clientes" class="mt">${listaClientesHTML()}</div></main>`;
}

function hojaDetalleCliente(id) {
  const c = clientePorId(id);
  if (!c) return;
  const tel = telWa(c.Telefono);
  abrirHoja(`<div class="card-row"><div><h3>${esc(c.Nombre)}</h3><div class="sub">${esc(c.Telefono ? telLocal(c.Telefono) : 'Sin teléfono')}</div></div>
      <button type="button" class="btn small" data-act="editarCliente" data-id="${c.ID}">Editar</button></div>
    <div class="row2 mt">
      ${c.Telefono ? `<a class="btn" href="tel:${esc(telLocal(c.Telefono).replace('-', ''))}">📞 Llamar</a>` : '<span></span>'}
      ${tel ? `<a class="btn wa" href="${waLink(tel, '¡Hola, Sr(a). ' + c.Nombre.trim() + '! Le saludamos de Autolavado Burbujas.')}" target="_blank" rel="noopener">WhatsApp</a>` : '<span></span>'}
    </div>
    <button type="button" class="btn primary block mt" data-act="ordenParaCliente" data-id="${c.ID}">Nueva orden para este cliente</button>
    ${cfgCrecer() && cfgCrecer().fidelidadCada ? `<p class="note">${tienePremio(c.ID) ? '🎁 Tiene un lavado gratis' : '⭐ Fidelidad: ' + progresoCliente(c.ID) + ' de ' + cfgCrecer().fidelidadCada + ' visitas'}</p>` : ''}
    <h2 class="section">Vehículos</h2>
    ${(c.Vehiculos || []).map((v) => `<div class="list-item" style="cursor:default"><div><div>${esc(v.Vehiculo || 'Vehículo')}</div><span class="meta">${esc(v.Placa)}</span></div>
      <button type="button" class="btn small ghost" data-act="editarVehiculo" data-id="${v.ID}" data-cliente="${c.ID}">Editar</button></div>`).join('') || '<div class="empty">Sin vehículos.</div>'}
    <button type="button" class="btn small" data-act="nuevoVehiculo" data-id="${c.ID}">+ Agregar vehículo</button>
    ${c.Notas ? `<p class="note">📝 ${esc(c.Notas)}</p>` : ''}
    <h2 class="section">Historial</h2><div id="historial" class="history"><div class="empty"><span class="spinner"></span></div></div>`);

  api('clienteDetalle', { id: c.ID }).then((h) => {
    const el = document.getElementById('historial');
    if (!el) return;
    el.innerHTML = `<div class="kpis"><div class="kpi"><div class="label">Visitas</div><div class="value">${h.visitas}</div></div>
      <div class="kpi"><div class="label">Total pagado</div><div class="value">${usd(h.totalPagadoUsd)}</div>
      <div class="hint">${h.ultimaVisita ? 'Última: ' + hace(h.ultimaVisita) : ''}</div></div></div><div class="mt">` +
      (h.ordenes.map((o) => `<div class="list-item"><div><div>${esc(o.Servicios.map((s) => s.Nombre).join(', '))}</div>
        <div class="meta">${fechaCorta(o.FechaCreacion)} · ${esc(o.Numero || 'sin número')} · ${esc(o.Estado)}</div></div><b>${usd(o.TotalUSD)}</b></div>`).join('') ||
        '<div class="empty">Sin órdenes todavía.</div>') + '</div>';
  }).catch((e) => {
    const el = document.getElementById('historial');
    if (el) el.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  });
}

function hojaVehiculo(clienteId) {
  S.codigoHoja = nuevoCodigo();
  abrirHoja(`<h3>Agregar vehículo</h3>
    <label class="field">Placa<input class="input" id="nv-placa" autocapitalize="characters" autocomplete="off"></label>
    <label class="field">Vehículo<input class="input" id="nv-veh" placeholder="Marca modelo color" autocomplete="off"></label>
    <div class="actions"><button type="button" class="btn primary block" data-act="guardarVehiculo" data-id="${clienteId}">Guardar vehículo</button>
    <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
  setTimeout(() => document.getElementById('nv-placa').focus(), 50);
}

// -----------------------------------------------------------------------------
// MÁS
// -----------------------------------------------------------------------------

function viewMas() {
  const u = S.data.usuario || {};
  const t = S.data.tasa || {};
  const cfg = S.data.config || {};
  return topbar('Más') + `<main class="screen">
    <div class="card"><div class="name">${esc(u.nombre)}</div><div class="meta">${esc(u.rol)} · ${esc(nombreDispositivo())}</div></div>

    <h2 class="section">Tasa BCV</h2>
    <div class="card"><div class="card-row"><div><div class="amount" style="text-align:left">${t.tasa ? bs(t.tasa) : '—'}${t.manual ? ' <span class="badge warn">Manual hoy</span>' : ''}</div>
      <div class="meta">${esc(t.fuente || t.error || '')}${t.consultado ? ' · ' + hace(t.consultado) : ''}</div></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
        <button type="button" class="btn small" data-act="actualizarTasa">Actualizar</button>
        ${esDueno() ? '<button type="button" class="btn small" data-act="hojaTasaManual">Manual</button>' : ''}
      </div></div></div>

    <h2 class="section">Velocidad de la conexión</h2>
    <div class="card">${velocidadHTML()}</div>

    <h2 class="section">Datos de pago móvil</h2>
    <div class="card"><div class="card-row"><div class="meta">${esc(cfg.Banco)} · ${esc(cfg.Telefono_Pago_Movil)} · ${esc(cfg.Cedula_RIF)}</div>
      ${esDueno() ? '<button type="button" class="btn small" data-act="editarConfigPago">Editar</button>' : ''}</div></div>

    <h2 class="section">Opciones</h2>
    <button type="button" class="list-item" data-act="nav" data-v="cobranza"><span>Cobranza</span><span class="meta">›</span></button>
    ${esGerencia() ? '<button type="button" class="list-item" data-act="resumenDiario"><span>Resumen diario</span><span class="meta">›</span></button>' : ''}
    ${esGerencia() ? '<button type="button" class="list-item" data-act="resumenMensual"><span>Resumen mensual</span><span class="meta">›</span></button>' : ''}
    ${esGerencia() ? '<button type="button" class="list-item" data-act="servicios"><span>Servicios y precios</span><span class="meta">›</span></button>' : ''}
    ${esDueno() ? '<button type="button" class="list-item" data-act="hojaRespaldo"><span>Respaldo de los datos</span><span class="meta">›</span></button>' : ''}
    ${esDueno() ? '<button type="button" class="list-item" data-act="usuarios"><span>Usuarios y teléfonos</span><span class="meta">›</span></button>' : ''}
    <button type="button" class="list-item" data-act="cambiarPin"><span>Cambiar mi PIN</span><span class="meta">›</span></button>
    ${esDueno() ? '<button type="button" class="list-item" data-act="completarTasas"><span>Calcular tasas del historial</span><span class="meta">›</span></button>' : ''}
    ${esGerencia() ? '<button type="button" class="list-item" data-act="nav" data-v="crecer"><span>Crecer: clientes, fidelidad y promociones</span><span class="meta">›</span></button>' : ''}
    <button type="button" class="list-item" data-act="refrescarTodo"><span>Recargar todos los datos</span><span class="meta">↻</span></button>
    <button type="button" class="list-item" data-act="logout"><span style="color:var(--danger)">Cerrar sesión en este teléfono</span><span></span></button>
    <p class="note" style="text-align:center">Burbujas app ${APP_VERSION} · servidor ${esc(S.apiVersion || ls.get(K.apiVersion) || '—')}</p></main>`;
}

async function hojaUsuarios(data) {
  if (!data) {
    abrirHoja('<h3>Usuarios y teléfonos</h3><div class="empty"><span class="spinner"></span></div>');
    try { data = await api('usuarios'); } catch (e) { toast(e.message, true); cerrarHoja(); return; }
  }
  abrirHoja(`<h3>Usuarios y teléfonos</h3>
    <h2 class="section">Usuarios</h2>
    ${data.usuarios.map((u) => `<div class="list-item" style="cursor:default"><div><div style="font-weight:600">${esc(u.nombre)}</div>
      <div class="meta">${esc(u.rol)} · ${u.activo ? 'activo' : 'inactivo'}</div></div>
      ${String(u.id) === String(S.data.usuario.id) ? '<span class="meta">usted</span>' :
        `<button type="button" class="btn small ${u.activo ? 'danger' : ''}" data-act="usuarioActivo" data-id="${u.id}" data-activo="${u.activo ? '0' : '1'}">${u.activo ? 'Desactivar' : 'Reactivar'}</button>`}</div>`).join('')}
    <h2 class="section">Teléfonos con sesión abierta</h2>
    ${data.dispositivos.map((d) => `<div class="list-item" style="cursor:default"><div><div>${esc(d.usuario)}</div>
      <div class="meta">${esc(d.dispositivo)} · usado ${hace(d.ultimoUso)}</div></div>
      <button type="button" class="btn small danger" data-act="revocar" data-id="${d.id}">Cerrar</button></div>`).join('') || '<div class="empty">Ninguno.</div>'}
    <h2 class="section">Agregar usuario</h2>
    <label class="field">Nombre<input class="input" id="nu-nombre" autocomplete="off"></label>
    <div class="row2">
      <label class="field">PIN (4 a 6 dígitos)<input class="input" id="nu-pin" inputmode="numeric" maxlength="6" autocomplete="off"></label>
      <label class="field">Rol<select class="input" id="nu-rol">
        <option value="Empleado">Empleado</option><option value="Socio">Socio</option><option value="Dueño">Dueño</option></select></label>
    </div>
    <p class="note">Empleado: registra órdenes y cobros, no ve la caja. Socio: ve todo menos usuarios.</p>
    <div class="actions"><button type="button" class="btn primary block" data-act="crearUsuario">Agregar usuario</button>
    <button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

// -----------------------------------------------------------------------------
// Acciones (clics)
// -----------------------------------------------------------------------------

const ACT = {
  nav(el) {
    S.view = el.dataset.v;
    render();
    window.scrollTo(0, 0);
    if (S.view === 'dinero') cargarFinanzas();
    if (S.view === 'crecer') cargarCrecer();
    if (S.view === 'hoy' && Date.now() - S.lastSync > 30000) sync(false);
  },
  cerrarHoja() { cerrarHoja(); },
  refrescar() { procesarCola(); sync(true, true); if (S.view === 'dinero') cargarFinanzas(); },
  refrescarTodo() { sync(true, true).then(() => toast('Datos actualizados')); },
  reintentar() { S.loadError = ''; render(); sync(true); },

  async guardarUrl(el) {
    const url = document.getElementById('setup-url').value.trim();
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
      toast('La dirección debe empezar con https://script.google.com y terminar en /exec', true);
      return;
    }
    await conEspera(el, async () => {
      const res = await fetch(url).then((r) => r.json()).catch(() => null);
      if (!res || res.app !== 'Burbujas API') throw new Error('No se pudo conectar con esa dirección.');
      ls.set(K.url, url);
      render();
    });
  },

  tecla(el) { if (S.pin.length < 6) { S.pin += el.dataset.k; S.loginError = ''; render(); } },
  borrarTecla() { S.pin = S.pin.slice(0, -1); render(); },
  async entrar(el) {
    await conEspera(el, async () => {
      try {
        const r = await api('login', { pin: S.pin, dispositivo: nombreDispositivo() });
        ls.set(K.token, r.token);
        S.pin = ''; S.loginError = ''; S.data = null; S.view = 'hoy';
        render();
        await sync(true);
        procesarCola();
      } catch (e) {
        S.pin = ''; S.loginError = e.message; render();
      }
    });
  },
  async logout() {
    if (!confirm('¿Cerrar sesión en este teléfono?')) return;
    try { await api('cerrarSesion'); } catch (e) { /* se cierra igual */ }
    cerrarSesionLocal();
    render();
  },

  // Hoy
  async finalizar(el) {
    await conEspera(el, async () => {
      const r = await api('finalizarOrden', { id: el.dataset.id }, 'fin' + el.dataset.id);
      aplicarEstado(r.estado);
      render();
      S.finalizado = r;
      hojaFinalizado(r);
    });
  },
  menuOrden(el) {
    const o = buscarOrden(el.dataset.id);
    abrirHoja(`<h3>${esc(o.ClienteNombre)}</h3><div class="sub">${vehiculoTexto(o)}</div>
      <div class="actions"><button type="button" class="btn block" data-act="editarOrden" data-id="${o.ID}">Editar servicios y precios</button>
      <button type="button" class="btn block" data-act="cambiarVehiculoOrden" data-id="${o.ID}">Cambiar vehículo</button>
      <button type="button" class="btn danger block" data-act="cancelarOrden" data-id="${o.ID}">Cancelar esta orden</button>
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Volver</button></div>`);
  },
  async cancelarOrden(el) {
    if (!confirm('¿Cancelar la orden? Se elimina de la lista.')) return;
    await conEspera(el, async () => {
      const r = await api('cancelarOrden', { id: el.dataset.id });
      aplicarEstado(r.estado); cerrarHoja(); render(); toast('Orden cancelada');
    });
  },
  cobrar(el) { abrirCobro(el.dataset.id); },
  menuPendiente(el) {
    const o = buscarOrden(el.dataset.id);
    const c = clientePorId(o.ClienteID);
    const tel = c ? telWa(c.Telefono) : '';
    abrirHoja(`<h3>${esc(o.Numero)} · ${esc(o.ClienteNombre)}</h3><div class="sub">${usd(o.SaldoUSD)} · ${hace(o.FechaCierre)}</div>
      <div class="actions">
        <button type="button" class="btn wa block" data-act="reenviarCotizacion" data-id="${o.ID}">Reenviar cotización por WhatsApp</button>
        <button type="button" class="btn block" data-act="editarOrden" data-id="${o.ID}">Editar precios o cortesía</button>
        <button type="button" class="btn block" data-act="cambiarVehiculoOrden" data-id="${o.ID}">Cambiar vehículo</button>
        <a class="btn wa-outline block" href="${waLink(tel, textoRecordatorio(o))}" target="_blank" rel="noopener" data-act="recordado" data-ids="${o.ID}">Recordar pago (mensaje corto)</a>
        ${esGerencia() ? `<button type="button" class="btn danger block" data-act="eliminarCotizacion" data-id="${o.ID}">Eliminar cotización</button>` : ''}
        <button type="button" class="btn ghost block" data-act="cerrarHoja">Volver</button></div>`);
  },
  async eliminarCotizacion(el) {
    if (!confirm('¿Eliminar esta cotización pendiente? No se puede deshacer.')) return;
    await conEspera(el, async () => {
      const r = await api('eliminarCotizacion', { id: el.dataset.id });
      aplicarEstado(r.estado); cerrarHoja(); render(); toast('Cotización eliminada');
    });
  },
  compartirTexto() {
    navigator.share({ text: S.finalizado.texto }).catch(() => { /* el usuario canceló */ });
  },
  async reenviarCotizacion(el) {
    await conEspera(el, async () => {
      const r = await api('textoCotizacion', { id: el.dataset.id });
      hojaFinalizado(r, 'Reenviar cotización ' + r.numero);
    });
  },
  copiarTexto() {
    const r = S.finalizado;
    navigator.clipboard.writeText(r.texto).then(() => toast('Mensaje copiado'), () => toast('No se pudo copiar', true));
  },
  cobrarFinalizado() {
    if (S.finalizado.varios) {
      const g = gruposCobranza().find((x) => String(x.clienteId) === String(S.finalizado.clienteId));
      if (g) { if (g.ordenes.length === 1) abrirCobro(g.ordenes[0].ID); else abrirCobroMultiple(g); } else cerrarHoja();
      return;
    }
    const o = (S.data.pendientes || []).find((p) => p.Numero === S.finalizado.numero && p.SaldoUSD > 0);
    if (o) abrirCobro(o.ID); else cerrarHoja();
  },

  // Cobro
  cobroModo(el) { S.cobro.modo = el.dataset.m; prellenarCobro(); pintarCobro(); },
  async confirmarCobro(el) {
    const c = S.cobro;
    const { u, b, eq, t } = equivalenteCobro();
    if (isNaN(u) || isNaN(b)) { toast('Revise los montos.', true); return; }
    if (b > 0 && !t) { toast('Indique la tasa BCV.', true); return; }
    const diff = r2(eq - c.total);
    if (!c.parcial && Math.abs(diff) > 0.10) { toast('El monto no coincide con lo que debe. Si paga solo una parte, marque "Es un abono".', true); return; }
    if (c.parcial && (!(eq > 0) || diff > 0.10)) { toast('El abono debe ser mayor que cero y no superar lo que debe.', true); return; }
    encolar({
      accion: 'cobrar',
      etiqueta: 'el cobro de ' + c.numero,
      datos: { id: c.id, PagoMovilBs: b, EfectivoUsd: u, Fecha: c.fecha, Tasa: b > 0 ? t : '', Referencia: c.ref, parcial: c.parcial },
      idem: c.codigo,
      efecto: { id: c.id, eq: r2(eq), b: r2(b), u: r2(u), completa: Math.abs(diff) <= 0.10 },
    });
    cerrarHoja(); render();
    toast(Math.abs(diff) <= 0.10 ? 'Cobro registrado ✓' : 'Abono registrado ✓ Queda debiendo ' + usd(-diff));
  },

  // Nueva orden
  nuevoCliente(el) { hojaCliente(el.dataset.ctx, el.dataset.ctx === 'nueva' ? S.draft.q.trim() : S.qClientes.trim()); },
  async guardarCliente(el) {
    const datos = {
      Nombre: document.getElementById('nc-nombre').value,
      Telefono: document.getElementById('nc-tel').value,
      Placa: document.getElementById('nc-placa').value,
      Vehiculo: document.getElementById('nc-veh').value,
    };
    if (!datos.Nombre.trim()) { toast('Escriba el nombre del cliente.', true); return; }
    await conEspera(el, async () => {
      const r = await api('crearCliente', datos, S.codigoHoja);
      actualizarCliente(r.cliente);
      cerrarHoja();
      if (el.dataset.ctx === 'nueva') {
        Object.assign(S.draft, { clienteId: r.cliente.ID, vehiculoId: r.vehiculoId || null, q: '', promo: promoHoy() });
        guardarBorrador();
      }
      render(); toast('Cliente guardado');
    });
  },
  elegirCliente(el) {
    Object.assign(S.draft, { clienteId: Number(el.dataset.id), vehiculoId: null, q: '', premio: false, premioId: null, promo: promoHoy(), lotes: [], sel: {} });
    guardarBorrador(); render(); window.scrollTo(0, 0);
  },
  cambiarCliente() { Object.assign(S.draft, { clienteId: null, vehiculoId: null, premio: false, premioId: null, promo: false, lotes: [], sel: {} }); guardarBorrador(); render(); },
  elegirVehiculo(el) { S.draft.vehiculoId = Number(el.dataset.id); guardarBorrador(); render(); },
  repetirUltimo() {
    const d = S.draft;
    const c = clientePorId(d.clienteId);
    if (!c) return;
    const ult = ultimoServicioPara(c.ID, d.vehiculoId);
    if (!ult) return;
    if (!d.vehiculoId && ult.vehiculoId) {
      const usados = lotesBorrador().map((l) => String(l.vehiculoId));
      const libre = (c.Vehiculos || []).find((v) => String(v.ID) === String(ult.vehiculoId) && !usados.includes(String(v.ID)));
      if (libre) d.vehiculoId = libre.ID;
    }
    ult.servicios.forEach((s) => {
      d.sel[s.ID] = { precio: precioConPromo(s), cortesia: false };
    });
    aplicarPremioBorrador();
    guardarBorrador();
    render();
    toast('Última visita cargada ✓');
  },
  nuevoVehiculo(el) { hojaVehiculo(el.dataset.id); },
  async guardarVehiculo(el) {
    const datos = {
      clienteId: el.dataset.id,
      Placa: document.getElementById('nv-placa').value,
      Vehiculo: document.getElementById('nv-veh').value,
    };
    if (!datos.Placa.trim() && !datos.Vehiculo.trim()) { toast('Indique la placa o el vehículo.', true); return; }
    await conEspera(el, async () => {
      const r = await api('agregarVehiculo', datos, S.codigoHoja);
      actualizarCliente(r.cliente);
      if (String(S.draft.clienteId) === String(datos.clienteId)) { S.draft.vehiculoId = r.vehiculoId; guardarBorrador(); }
      cerrarHoja(); render(); toast('Vehículo agregado');
    });
  },
  toggleSvc(el, ev) {
    if (ev.target.closest('.edit')) return;
    const id = el.dataset.id;
    if (S.draft.sel[id]) {
      delete S.draft.sel[id];
      if (String(S.draft.premioId) === String(id)) S.draft.premioId = null;
    } else {
      const s = S.data.catalogo.find((x) => String(x.ID) === String(id));
      S.draft.sel[id] = { precio: precioConPromo(s), cortesia: false };
      aplicarPremioBorrador();
    }
    guardarBorrador(); render();
  },
  editarSvc(el) {
    const id = el.dataset.id;
    const s = S.data.catalogo.find((x) => String(x.ID) === String(id));
    const sel = S.draft.sel[id];
    abrirHoja(`<h3>${esc(s.Nombre)}</h3><div class="sub">Precio de catálogo: ${usd(s.Precio_USD)}</div>
      <label class="field">Precio para esta orden ($)<input class="input" id="es-precio" inputmode="decimal" value="${fmtIn(sel.precio)}"></label>
      <label class="field" style="display:flex;align-items:center;gap:10px;font-size:16px;color:var(--text)">
        <input type="checkbox" id="es-cortesia" ${sel.cortesia ? 'checked' : ''} style="width:22px;height:22px"> Es cortesía (no se cobra)</label>
      <div class="actions"><button type="button" class="btn primary block" data-act="guardarSvc" data-id="${id}">Listo</button>
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
  },
  guardarSvc(el) {
    const precio = parseNum(document.getElementById('es-precio').value);
    if (isNaN(precio) || precio < 0) { toast('Precio no válido.', true); return; }
    S.draft.sel[el.dataset.id] = { precio: r2(precio), cortesia: document.getElementById('es-cortesia').checked };
    guardarBorrador(); cerrarHoja(); render();
  },
  verNota() { S.draft.verNota = true; render(); const t = document.querySelector('[data-in="notaOrden"]'); if (t) t.focus(); },
  async registrarOrden(el) {
    const d = S.draft;
    const lotes = lotesParaRegistrar();
    const conPremio = lotes.some((l) => l.premioId);
    if (d.premio && !conPremio) { toast('Elija el lavado para usar el premio, o toque "Usando ✓" para quitarlo.', true); return; }
    const cfg = cfgCrecer();
    if (!d.codigo) d.codigo = nuevoCodigo();
    const c = clientePorId(d.clienteId);
    lotes.forEach((l, i) => {
      const premio = Boolean(l.premioId && l.sel[l.premioId]);
      const servicios = Object.entries(l.sel).map(([id, x]) => ({ ID: Number(id), Precio_USD: x.precio, Cortesia: x.cortesia }));
      const notas = [d.notas, d.promo && cfg ? 'Promoción −' + cfg.promoPct + '%' : '', premio ? 'Lavado gratis por fidelidad' : '']
        .filter(Boolean).join(' · ');
      const v = c && (c.Vehiculos || []).find((x) => String(x.ID) === String(l.vehiculoId));
      const idsSel = Object.keys(l.sel).map(Number).filter((n) => n > 0);
      if (idsSel.length) {
        const u = S.data.ultimos || (S.data.ultimos = {});
        u[String(d.clienteId)] = { v: Number(l.vehiculoId) || null, s: idsSel };
        if (l.vehiculoId) u['v' + l.vehiculoId] = { v: Number(l.vehiculoId), s: idsSel };
      }
      const codigo = i ? d.codigo + 'v' + i : d.codigo;
      encolar({
        accion: 'crearOrden',
        etiqueta: 'la orden de ' + (c ? c.Nombre : 'cliente'),
        datos: { clienteId: d.clienteId, vehiculoId: l.vehiculoId, servicios, notas, premio },
        idem: codigo,
        efecto: {
          orden: {
            ID: 'tmp-' + codigo, ClienteID: d.clienteId, ClienteNombre: c ? c.Nombre : '',
            Placa: v ? v.Placa : '', Vehiculo: v ? v.Vehiculo : '', Notas: notas, Estado: 'En proceso',
            FechaCreacion: new Date().toISOString(), TotalUSD: totalLote(l.sel), Pendiente: true,
            Servicios: Object.entries(l.sel).map(([id, x]) => {
              const sv = S.data.catalogo.find((k) => String(k.ID) === String(id));
              return { ID: Number(id), Nombre: sv ? sv.Nombre : 'Servicio', Precio_USD: x.cortesia ? 0 : x.precio, Cortesia: x.cortesia };
            }),
          },
        },
      });
    });
    if (conPremio && S.data.crecer && S.data.crecer.progreso) S.data.crecer.progreso[String(d.clienteId)] = 0;
    guardarCache();
    const rec = [d.clienteId].concat(ls.json(K.recents, []).filter((x) => String(x) !== String(d.clienteId))).slice(0, 8);
    ls.set(K.recents, JSON.stringify(rec));
    S.draft = borradorVacio(); guardarBorrador();
    S.view = 'hoy'; render(); window.scrollTo(0, 0); toast(lotes.length > 1 ? lotes.length + ' órdenes registradas ✓' : 'Orden registrada ✓');
  },

  // Clientes
  verCliente(el) { hojaDetalleCliente(el.dataset.id); },
  ordenParaCliente(el) {
    S.draft = Object.assign(borradorVacio(), { clienteId: Number(el.dataset.id), promo: promoHoy() });
    guardarBorrador(); cerrarHoja(); S.view = 'nueva'; render(); window.scrollTo(0, 0);
  },

  // Más
  async actualizarTasa(el) {
    await conEspera(el, async () => {
      S.data.tasa = await api('tasa', { forzar: true });
      guardarCache(); render();
      if (S.data.tasa.error) toast(S.data.tasa.error, true); else toast('Tasa actualizada');
    });
  },
  hojaTasaManual() {
    const t = (S.data && S.data.tasa) || {};
    const actual = t.tasa ? String(Math.round(Number(t.tasa) * 10000) / 10000).replace('.', ',') : '';
    abrirHoja(`<h3>Tasa BCV manual</h3>
      <div class="sub">Úsela si la consulta automática falla o tiene retraso respecto al BCV oficial.</div>
      <label class="field">Tasa BCV (Bs por dólar)<input class="input" id="tm-valor" inputmode="decimal" value="${esc(actual)}" placeholder="Ej. 812,35"></label>
      <label class="field" style="display:flex;align-items:center;gap:10px;font-size:15px;color:var(--text)">
        <input type="checkbox" id="tm-hoy" checked style="width:22px;height:22px"> Usar esta tasa hoy (mañana vuelve sola a automática)</label>
      <p class="note">Si desmarca la casilla, se guarda solo como respaldo por si fallan las dos APIs.</p>
      <div class="actions">
        <button type="button" class="btn primary block" data-act="guardarTasaManual">Guardar tasa</button>
        ${t.manual ? '<button type="button" class="btn block" data-act="tasaAutomatica">Volver a tasa automática ahora</button>' : ''}
        <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button>
      </div>`);
    setTimeout(() => { const el = document.getElementById('tm-valor'); if (el) el.focus(); }, 50);
  },
  async guardarTasaManual(el) {
    const val = parseNum(document.getElementById('tm-valor').value);
    if (!(val > 0)) { toast('Escriba una tasa válida mayor que cero.', true); return; }
    const usarHoy = document.getElementById('tm-hoy').checked;
    await conEspera(el, async () => {
      S.data.tasa = await api('guardarTasaManual', { tasa: val, soloRespaldo: !usarHoy });
      guardarCache();
      cerrarHoja();
      render();
      toast(usarHoy ? 'Tasa manual fijada para hoy ✓' : 'Tasa de respaldo guardada ✓');
    });
  },
  async tasaAutomatica(el) {
    await conEspera(el, async () => {
      S.data.tasa = await api('guardarTasaManual', { automatica: true });
      guardarCache();
      cerrarHoja();
      render();
      if (S.data.tasa.error) toast(S.data.tasa.error, true); else toast('Tasa automática reactivada ✓');
    });
  },
  usuarios() { hojaUsuarios(); },
  async crearUsuario(el) {
    const datos = {
      nombre: document.getElementById('nu-nombre').value,
      pin: document.getElementById('nu-pin').value,
      rol: document.getElementById('nu-rol').value,
    };
    await conEspera(el, async () => { hojaUsuarios(await api('usuarioCrear', datos)); toast('Usuario agregado'); });
  },
  async usuarioActivo(el) {
    const activo = el.dataset.activo === '1';
    let pin = '';
    if (activo) {
      pin = prompt('PIN nuevo para este usuario (4 a 6 dígitos):') || '';
      if (!pin) return;
    } else if (!confirm('¿Desactivar este usuario? Se cerrarán sus sesiones.')) return;
    await conEspera(el, async () => { hojaUsuarios(await api('usuarioActivo', { id: el.dataset.id, activo, pin })); });
  },
  async revocar(el) {
    if (!confirm('¿Cerrar la sesión de ese teléfono?')) return;
    await conEspera(el, async () => { hojaUsuarios(await api('dispositivoRevocar', { id: el.dataset.id })); });
  },
  cambiarPin() {
    abrirHoja(`<h3>Cambiar mi PIN</h3>
      <label class="field">PIN actual<input class="input" id="cp-actual" inputmode="numeric" type="password" maxlength="6"></label>
      <label class="field">PIN nuevo (4 a 6 dígitos)<input class="input" id="cp-nuevo" inputmode="numeric" type="password" maxlength="6"></label>
      <div class="actions"><button type="button" class="btn primary block" data-act="guardarPin">Guardar</button>
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
  },
  async guardarPin(el) {
    await conEspera(el, async () => {
      await api('cambiarPin', { pinActual: document.getElementById('cp-actual').value, pinNuevo: document.getElementById('cp-nuevo').value });
      cerrarHoja(); toast('PIN actualizado');
    });
  },
};

/** Enlace directo a la app de WhatsApp (alternativa cuando wa.me no la abre). */
function waApp(tel, text) {
  return 'whatsapp://send?' + (tel ? 'phone=' + tel + '&' : '') + 'text=' + encodeURIComponent(text);
}

function hojaFinalizado(r, titulo) {
  S.finalizado = r;
  abrirHoja(`<h3>${esc(titulo || 'Cotización ' + r.numero + ' lista')}</h3>
    <div class="big-amount">${usd(r.totalUsd)}<small>${r.esCortesia ? 'Cortesía' : bs(r.totalBs)}</small></div>
    <div class="actions">
      <a class="btn wa block" href="${waLink(r.telefonoWa, r.texto)}" target="_blank" rel="noopener">Enviar por WhatsApp</a>
      <div class="row2">
        <a class="btn" href="${waApp(r.telefonoWa, r.texto)}">Abrir WhatsApp directo</a>
        ${navigator.share ? '<button type="button" class="btn" data-act="compartirTexto">Compartir…</button>' : '<button type="button" class="btn" data-act="copiarTexto">Copiar mensaje</button>'}
      </div>
      ${navigator.share ? '<button type="button" class="btn block" data-act="copiarTexto">Copiar mensaje</button>' : ''}
      ${r.esCortesia ? '' : '<button type="button" class="btn ok block" data-act="cobrarFinalizado">Cobrar ahora</button>'}
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button>
    </div>
    <p class="note">¿No se abrió WhatsApp? Prueba "Abrir WhatsApp directo"${navigator.share ? ' o "Compartir"' : ' o "Copiar mensaje"'}. Si cierras esta ventana, puedes reenviarla cuando quieras desde Por cobrar → ⋯ → Reenviar cotización.</p>
    ${r.telefonoWa ? '' : '<p class="note warn">El cliente no tiene teléfono: WhatsApp le pedirá elegir el contacto.</p>'}`);
}

// -----------------------------------------------------------------------------
// Entradas de texto
// -----------------------------------------------------------------------------

const INP = {
  qNueva(el) {
    S.draft.q = el.value;
    const res = document.getElementById('res-nueva');
    if (res) res.innerHTML = resultadosNuevaHTML();
  },
  qClientes(el) {
    S.qClientes = el.value;
    const res = document.getElementById('res-clientes');
    if (res) res.innerHTML = listaClientesHTML();
  },
  notaOrden(el) { S.draft.notas = el.value; guardarBorrador(); },
  cobroBs(el) {
    const c = S.cobro; c.bs = el.value;
    if (c.modo === 'mx') {
      const t = tasaCobro(); const b = parseNum(c.bs) || 0;
      c.usd = t ? fmtIn(Math.max(0, c.total - b / t)) : c.usd; setInput('cobroUsd', c.usd);
    }
    refrescarChequeoCobro();
  },
  cobroUsd(el) {
    const c = S.cobro; c.usd = el.value;
    if (c.modo === 'mx') {
      const t = tasaCobro(); const u = parseNum(c.usd) || 0;
      c.bs = t ? fmtIn(Math.max(0, c.total - u) * t) : c.bs; setInput('cobroBs', c.bs);
    }
    refrescarChequeoCobro();
  },
  cobroTasa(el) {
    const c = S.cobro; c.tasa = el.value;
    const t = tasaCobro();
    if (t && c.modo !== 'ef') {
      const u = c.modo === 'mx' ? parseNum(c.usd) || 0 : 0;
      c.bs = fmtIn(Math.max(0, c.total - u) * t); setInput('cobroBs', c.bs);
    }
    refrescarChequeoCobro();
  },
  cobroRef(el) { S.cobro.ref = el.value; },
};

const CH = {
  async cobroFecha(el) {
    const c = S.cobro;
    c.fecha = el.value || hoyISO();
    try {
      const r = await api('tasaFecha', { fecha: c.fecha });
      c.tasa = r && r.tasa ? String(r.tasa).replace('.', ',') : '';
      if (!c.tasa) toast('No hay tasa guardada para ese día. Escríbala.', true);
    } catch (e) {
      toast(e.message, true);
    }
    if (S.cobro !== c) return;
    if (c.modo !== 'ef') {
      const t = tasaCobro();
      const u = c.modo === 'mx' ? parseNum(c.usd) || 0 : 0;
      c.bs = t ? fmtIn(Math.max(0, c.total - u) * t) : '';
    }
    pintarCobro();
  },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const fn = ACT[el.dataset.act];
  if (fn) fn(el, ev);
});

document.addEventListener('input', (ev) => {
  const el = ev.target.closest('[data-in]');
  if (el && INP[el.dataset.in]) INP[el.dataset.in](el, ev);
});

document.addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-ch]');
  if (el && CH[el.dataset.ch]) CH[el.dataset.ch](el, ev);
});

document.getElementById('sheet-backdrop').addEventListener('click', cerrarHoja);

// Al volver a la app, actualizar en segundo plano.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') procesarCola();
  if (document.visibilityState === 'visible' && S.data && Date.now() - S.lastSync > 60000) {
    sync(Date.now() - S.lastFull > 30 * 60000);
  }
});

// -----------------------------------------------------------------------------
// DINERO (etapa 2): corte, saldos, gastos, empleados y resumen del mes
// -----------------------------------------------------------------------------

async function cargarFinanzas(mes) {
  try {
    const r = await api('finanzas', { mes: mes || S.finMes });
    S.fin = r;
    S.finMes = r.mes.clave;
    reaplicarOptimistas();
    ls.set(K.fin, JSON.stringify(r));
    S.finError = '';
    if (S.view === 'dinero') render();
  } catch (e) {
    S.finError = e.message;
    if (S.view === 'dinero') render();
    toast(e.message, true);
  }
}

function aplicarFinanzas(r) {
  S.fin = r;
  S.finMes = r.mes.clave;
  reaplicarOptimistas();
  ls.set(K.fin, JSON.stringify(r));
  if (S.view === 'dinero') render();
  S.lastSync = 0; // la caja de Hoy se actualiza al volver a esa pantalla
}

function empleadoFin(id) {
  return ((S.fin && S.fin.empleados) || []).find((e) => String(e.ID) === String(id));
}

function fechaDia(clave) {
  return fechaCorta(clave + 'T12:00:00');
}

function movimientosFiltrados(f) {
  const lista = (f && f.movimientos) || [];
  const nombresEmp = ((f && f.empleados) || []).map((e) => norm(e.Nombre));
  const tokens = norm(S.movQ).split(/\s+/).filter(Boolean);
  return lista.filter((x) => {
    const tipo = String(x.Tipo || '').toUpperCase();
    if (S.movFiltro === 'cobros' && tipo !== 'INGRESO' && tipo !== 'COBRO_CXC') return false;
    if (S.movFiltro === 'gastos' && tipo !== 'EGRESO' && tipo !== 'RETIRO_SOCIO') return false;
    if (S.movFiltro === 'empleados') {
      const esEmp = x.Categoria === 'Pago empleado' ||
        (x.Persona && nombresEmp.includes(norm(x.Persona))) ||
        String(x.Referencia || '').indexOf('DESC-') === 0 ||
        String(x.Referencia || '').indexOf('SEMANA-') === 0 ||
        String(x.Referencia || '').indexOf('ADELANTO') === 0;
      if (!esEmp) return false;
    }
    if (tokens.length) {
      const hay = norm([x.Categoria, x.Persona, x.Medio, x.Referencia, x.Notas, x.Fecha, x.Moneda].join(' '));
      if (!tokens.every((t) => hay.includes(t))) return false;
    }
    return true;
  });
}

function listaMovimientosHTML(f) {
  const filtrados = movimientosFiltrados(f);
  if (!filtrados.length) {
    return `<div class="empty">${(f.movimientos || []).length ? 'Ningún movimiento coincide con el filtro.' : 'Sin movimientos en este mes.'}</div>`;
  }
  return filtrados.map((x) => {
    const entra = x.EquivalenteUSD > 0 || (x.Tipo === 'AJUSTE_SALDO' && x.EquivalenteUSD >= 0);
    const signo = x.Tipo === 'AJUSTE_PRESTAMO' ? '±' : (entra ? '+' : '−');
    const principal = x.Moneda === 'VES' ? bs(x.Monto) : usd(x.Monto);
    return `<button type="button" class="list-item" data-act="hojaMovimiento" data-id="${x.ID}">
      <div><div style="font-weight:600">${esc(x.Categoria)}${x.Persona ? ' · ' + esc(x.Persona) : ''}</div>
      <div class="meta">${fechaDia(x.Fecha)} · ${esc(x.Medio)}</div></div>
      <div class="amount" style="font-size:15px;color:var(${signo === '+' ? '--ok' : '--text'})">${signo} ${principal}
      ${x.Moneda === 'VES' && x.EquivalenteUSD ? `<small>≈ ${usd(Math.abs(x.EquivalenteUSD))}</small>` : ''}</div></button>`;
  }).join('');
}

function viewDinero() {
  const f = S.fin;
  let html = topbar('Dinero') + '<main class="screen">';

  if (!f) {
    return html + (S.finError
      ? `<div class="empty"><p>No se pudieron cargar las finanzas:<br><b>${esc(S.finError)}</b></p>
         ${S.finError.indexOf('no reconocida') !== -1 ? '<p>El servidor (Apps Script) aún tiene la versión anterior. Publique una <b>Nueva versión</b> en Gestionar implementaciones.</p>' : ''}
         <button type="button" class="btn primary" data-act="reintentarFin">Reintentar</button></div>`
      : '<div class="empty"><span class="spinner"></span><p>Cargando finanzas…</p></div>') + '</main>';
  }

  if (!f.corte) {
    html += `<div class="card alert"><div class="name">Empiece con un corte</div>
      <div class="meta">Anote lo que tiene hoy en el banco y en efectivo. Desde esa fecha la app calcula sus saldos.</div>
      <div class="actions">${esDueno() ? '<button type="button" class="btn primary" data-act="hojaCorte">Hacer el corte</button>' : '<span class="meta">Solo el dueño puede hacer el corte.</span>'}</div></div>`;
  } else {
    const s = f.saldos;
    html += `<div class="kpis">
      <div class="kpi"><div class="label">Banco</div><div class="value" style="font-size:19px">${bs(s.bancoBs)}</div>
        <div class="hint">${f.tasaHoy ? '≈ ' + usd(s.bancoBs / f.tasaHoy) : ''}</div></div>
      <div class="kpi"><div class="label">Efectivo</div><div class="value">${usd(s.efectivoUsd)}</div></div>
      <div class="kpi wide"><div class="card-row"><div><div class="label">Total disponible</div><div class="value">≈ ${usd(s.totalUsd)}</div>
        <div class="hint">Desde el corte del ${fechaDia(f.corte.fecha)}</div></div>
        ${esDueno() ? '<button type="button" class="btn small ghost" data-act="hojaCorte">Rehacer corte</button>' : ''}</div></div>
    </div>`;
  }

  html += `<div class="acciones-dinero mt">
    <button type="button" class="btn primary" data-act="hojaGasto">+ Gasto</button>
    <button type="button" class="btn" data-act="hojaIngreso">+ Ingreso</button>
    <button type="button" class="btn" data-act="hojaCambio">Cambio $ ⇄ Bs</button>
    <button type="button" class="btn" data-act="hojaEmpleados">Empleados</button>
    <button type="button" class="btn" data-act="hojaSocios">Socios</button>
    <button type="button" class="btn" data-act="hojaCierre">Cierre del día</button></div>
  <div class="row2 mt">
    <button type="button" class="btn" data-act="resumenDiario">Resumen diario</button>
    <button type="button" class="btn" data-act="resumenMensual">Resumen mensual</button></div>`;

  const m = f.mes;
  const esMesActual = m.clave >= f.hoy.slice(0, 7);
  html += `<div class="month-nav"><button type="button" class="btn small" data-act="mesCambio" data-d="-1" aria-label="Mes anterior">‹</button>
    <b>${esc(m.texto.charAt(0).toUpperCase() + m.texto.slice(1))}</b>
    <button type="button" class="btn small" data-act="mesCambio" data-d="1" ${esMesActual ? 'disabled' : ''} aria-label="Mes siguiente">›</button></div>`;

  html += `<div class="kpis">
    <div class="kpi"><div class="label">Ventas</div><div class="value">${usd(m.ventasUsd)}</div><div class="hint">${m.cobros} cobro(s)${m.otrosIngresosUsd ? ' · otros ingresos ' + usd(m.otrosIngresosUsd) : ''}</div></div>
    <div class="kpi"><div class="label">Gastos</div><div class="value">${usd(m.gastosUsd)}</div></div>
    <div class="kpi wide"><div class="label">Ganancia (ventas${m.otrosIngresosUsd ? ' + otros ingresos' : ''} − gastos)</div>
      <div class="value" style="color:var(${m.gananciaUsd >= 0 ? '--ok' : '--danger'})">${usd(m.gananciaUsd)}</div>
      ${m.retirosUsd ? `<div class="hint">Retiros de socio: ${usd(m.retirosUsd)} (no se restan de la ganancia)</div>` : ''}</div>
  </div>`;

  if (m.gastos === 'parcial') html += `<p class="note warn">Gastos registrados desde el corte (${fechaDia(f.corte.fecha)}). Los de días anteriores de este mes pueden faltar.</p>`;
  if (m.gastos === 'incompleto') html += '<p class="note warn">' + (f.corte ? 'Mes anterior al corte' : 'Todavía no hay corte') + ': los gastos pueden estar incompletos, así que la ganancia no es exacta. Las ventas sí son completas.</p>';

  if (m.porCategoria.length) {
    const max = Math.max(...m.porCategoria.map((c) => c.usd)) || 1;
    html += '<h2 class="section">Gastos por categoría</h2>' + m.porCategoria.map((c) => `
      <div class="cat-row"><div class="card-row"><span>${esc(c.categoria)}</span><b>${usd(c.usd)}</b></div>
      <div class="bar"><span style="width:${Math.round((c.usd / max) * 100)}%"></span></div></div>`).join('');
  }

  if (f.historial.length > 1) {
    html += '<h2 class="section">Últimos meses</h2><div class="card" style="padding:6px 12px">' + f.historial.map((h) => `
      <div class="hist-row"><span>${esc(h.texto)}</span><span>${usd(h.ventasUsd)}</span><span>${usd(h.gastosUsd)}${h.gastos === 'completo' ? '' : '*'}</span>
      <b style="color:var(${h.gananciaUsd >= 0 ? '--ok' : '--danger'})">${usd(h.gananciaUsd)}</b></div>`).join('') +
      '<div class="hist-row meta"><span></span><span>ventas</span><span>gastos</span><span>ganancia</span></div></div>' +
      (f.historial.some((h) => h.gastos !== 'completo') ? '<p class="note">* gastos incompletos (antes del corte)</p>' : '');
  }

  const filtradosN = movimientosFiltrados(f).length;
  const filtrosMov = [['todos', 'Todos'], ['cobros', 'Cobros'], ['gastos', 'Gastos'], ['empleados', 'Empleados']];
  html += `<h2 class="section">Movimientos de ${esc(m.texto)} <span class="count" id="mov-count">${filtradosN}</span></h2>
    <div class="pills">${filtrosMov.map(([k, lbl]) => `<button type="button" class="pill ${S.movFiltro === k ? 'on' : ''}" data-act="movFiltro" data-v="${k}">${lbl}</button>`).join('')}</div>
    <input class="input" type="search" data-in="movQ" value="${esc(S.movQ)}" placeholder="Buscar persona, categoría, nota o ref…" autocomplete="off" style="margin-bottom:10px">
    <div id="lista-movs">${listaMovimientosHTML(f)}</div>`;

  return html + '</main>';
}

// Formularios de dinero: el estado vive en S.form y se redibuja con pintarForm().

function nuevoForm(hoja, extra) {
  const t = (S.fin && S.fin.tasaHoy) || tasaHoy();
  S.form = Object.assign({
    hoja,
    codigo: nuevoCodigo(),
    fecha: hoyISO(),
    tasa: t ? String(Math.round(t * 10000) / 10000).replace('.', ',') : '',
    moneda: 'VES',
    comision: true,
  }, extra);
  pintarForm();
}

function campo(label, k, extra) {
  const v = S.form[k] == null ? '' : S.form[k];
  return `<label class="field">${label}<input class="input" data-in="f" data-k="${k}" value="${esc(v)}" ${extra || 'inputmode="decimal"'}></label>`;
}

function monedaHTML() {
  return `<div class="segmented two">
    <button type="button" class="${S.form.moneda === 'VES' ? 'on' : ''}" data-act="fMoneda" data-m="VES">Bs (banco)</button>
    <button type="button" class="${S.form.moneda === 'USD' ? 'on' : ''}" data-act="fMoneda" data-m="USD">$ efectivo</button></div>`;
}

function fechaTasaHTML() {
  return `<div class="row2">
    <label class="field">Fecha<input class="input" type="date" data-ch="fFecha" value="${esc(S.form.fecha)}" max="${esc(hoyISO())}"></label>
    ${S.form.moneda === 'VES' ? campo('Tasa BCV', 'tasa') : '<span></span>'}</div>`;
}

function botonesForm(label) {
  return `<div id="form-eq">${eqFormHTML()}</div>
    <div class="actions"><button type="button" class="btn primary block" data-act="fGuardar">${label}</button>
    <button type="button" class="btn ghost block" data-act="${S.form.volver ? 'hojaEmpleados' : 'cerrarHoja'}">${S.form.volver ? 'Volver' : 'Cancelar'}</button></div>`;
}

/** ¿Este formulario es una salida por pago móvil que paga comisión? */
function comisionAplica() {
  const f = S.form;
  if (f.hoja === 'cambio') return f.direccion === 'compra';
  if (f.moneda !== 'VES') return false;
  if (f.hoja === 'movimiento') {
    return f.moneda !== f.monedaOriginal &&
      ['EGRESO', 'RETIRO_SOCIO', 'PRESTAMO_ENTREGADO'].includes(f.tipo) &&
      f.categoria !== 'Comisión bancaria';
  }
  if (f.hoja === 'socio') return f.modo === 'prestar';
  if (f.hoja === 'gasto') return f.categoria !== 'Comisión bancaria';
  return f.hoja === 'adelanto' || f.hoja === 'pagar' || (f.hoja === 'deuda' && f.modo === 'prestar');
}

function pctComision() {
  return S.fin && S.fin.comisionPct != null ? Number(S.fin.comisionPct) : 0.3;
}

/** Bs que salen por pago móvil en el formulario actual (para calcular la comisión). */
function bsSalientes() {
  const f = S.form;
  const t = fNum('tasa');
  if (f.hoja === 'gasto' || f.hoja === 'socio' || f.hoja === 'movimiento') return fNum('monto') || 0;
  if (fNum('montoBs') > 0) return fNum('montoBs');
  if (!(t > 0)) return 0;
  if (f.hoja === 'pagar') return Math.max(0, netoSemana()) * t;
  return (fNum('montoUsd') || 0) * t;
}

function comisionHTML() {
  if (!comisionAplica()) return '';
  const pct = String(pctComision()).replace('.', ',');
  return `<label class="field" style="display:flex;align-items:center;gap:10px;font-size:15px;color:var(--text)">
    <input type="checkbox" data-act="fComision" ${S.form.comision !== false ? 'checked' : ''} style="width:22px;height:22px"> Sumar comisión del banco (${pct}%)</label>`;
}

function campoBsRedondeo() {
  if (S.form.moneda !== 'VES') return '';
  return campo('Bs que entrega (opcional, para redondear)', 'montoBs', 'inputmode="decimal" placeholder="Ej. 52000"') +
    '<p class="note">Si lo deja vacío se usa el monto exacto calculado.</p>';
}

function fNum(k) {
  return parseNum(S.form[k]);
}

function netoSemana() {
  const e = empleadoFin(S.form.empleadoId);
  return r2((fNum('sueldo') || 0) - (e ? e.adelantosUsd : 0) - (fNum('descuento') || 0));
}

function eqFormHTML() {
  const base = eqFormBaseHTML();
  if (!comisionAplica() || S.form.comision === false) return base;
  const com = r2(bsSalientes() * pctComision() / 100);
  return com > 0 ? base + `<p class="note">+ comisión del banco: ${bs(com)}</p>` : base;
}

function eqFormBaseHTML() {
  const f = S.form;
  const t = fNum('tasa');
  const enBs = (monto) => (f.moneda === 'VES' && t > 0 ? bs(monto * t) : '');

  if (f.hoja === 'gasto') {
    return f.moneda === 'VES' && t > 0 && fNum('monto') > 0 ? `<p class="note">≈ ${usd(fNum('monto') / t)}</p>` : '';
  }
  const redondeo = f.moneda === 'VES' && t > 0 && fNum('montoBs') > 0
    ? `<p class="note check">Entrega ${bs(fNum('montoBs'))} (≈ ${usd(fNum('montoBs') / t)})</p>` : '';
  if (f.hoja === 'movimiento' || f.hoja === 'ingreso' || f.hoja === 'socio') {
    return f.moneda === 'VES' && t > 0 && fNum('monto') > 0 ? `<p class="note">≈ ${usd(fNum('monto') / t)}</p>` : '';
  }
  if (f.hoja === 'cambio') {
    const u = fNum('montoUsd');
    const b = fNum('montoBs');
    const bcv = (S.fin && S.fin.tasaHoy) || tasaHoy();
    return u > 0 && b > 0
      ? `<p class="note check">Tasa del cambio: ${nf2.format(b / u)} Bs por dólar${bcv ? ' · BCV hoy: ' + nf2.format(bcv) : ''}</p>` : '';
  }
  if (f.hoja === 'adelanto' && redondeo) return redondeo;
  if (f.hoja === 'pagar' && redondeo && netoSemana() >= 0) {
    return `<div class="big-amount" style="font-size:24px">A pagar: ${usd(netoSemana())}</div>` + redondeo;
  }
  if (f.hoja === 'adelanto' || (f.hoja === 'deuda' && f.modo === 'prestar')) {
    const u = fNum('montoUsd');
    return u > 0 ? `<p class="note check">${usd(u)}${enBs(u) ? ' = ' + enBs(u) : ''}</p>` : '';
  }
  if (f.hoja === 'pagar') {
    const n = netoSemana();
    return n < 0
      ? '<p class="note warn">Los adelantos y el descuento superan el sueldo.</p>'
      : `<div class="big-amount" style="font-size:24px">A pagar: ${usd(n)}<small>${enBs(n)}</small></div>`;
  }
  return '';
}

function pintarForm() {
  const fn = HOJAS_FORM[S.form.hoja];
  if (fn) abrirHoja(fn(S.form));
}

const HOJAS_FORM = {
  movimiento(f) {
    const cats = f.tipo === 'EGRESO' ? ['Pago empleado', 'Compra de insumos', 'Comisión bancaria', 'Otro egreso']
      : f.tipo === 'INGRESO' && !f.ordenId ? ['Venta de producto', 'Otro ingreso'] : [];
    const puedeMoneda = ['EGRESO', 'INGRESO', 'RETIRO_SOCIO', 'PRESTAMO_ENTREGADO', 'ABONO_PRESTAMO'].includes(f.tipo);
    return `<h3>Editar movimiento</h3><div class="sub">${esc(f.titulo)}</div>
      ${cats.length ? `<div class="pills">${cats.map((c) => `<button type="button" class="pill ${f.categoria === c ? 'on' : ''}" data-act="fSet" data-k="categoria" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
      ${puedeMoneda ? monedaHTML() : ''}
      ${f.moneda !== f.monedaOriginal ? '<p class="note warn">Cambias la moneda: revisa que el monto esté en ' + (f.moneda === 'VES' ? 'bolívares' : 'dólares') + '.</p>' : ''}
      ${campo(f.moneda === 'VES' ? 'Monto (Bs)' : 'Monto ($)', 'monto')}
      ${f.persona !== '' || f.categoria === 'Pago empleado' ? campo('Persona', 'persona', 'autocomplete="off"') : ''}
      ${fechaTasaHTML()}
      ${campo('Nota', 'notas', 'autocomplete="off"')}
      ${comisionHTML()}
      ${botonesForm('Guardar cambios')}`;
  },
  corte(f) {
    const empleados = (S.fin && S.fin.empleados) || [];
    const rehacer = S.fin && S.fin.corte;
    return `<h3>${rehacer ? 'Rehacer corte' : 'Hacer el corte'}</h3>
      <div class="sub">Lo que tiene hoy. Desde esta fecha la app calcula los saldos; lo anterior queda como historial.</div>
      <label class="field">Fecha del corte<input class="input" type="date" data-ch="fFecha" value="${esc(f.fecha)}"></label>
      ${campo('Saldo en banco (Bs)', 'bancoBs')}
      ${campo('Efectivo en caja ($)', 'efectivoUsd')}
      <h2 class="section">Deudas de empleados ($)</h2>
      ${empleados.map((e) => campo(esc(e.Nombre), 'deuda_' + e.ID)).join('')}
      <p class="note">Si alguien no debe nada, déjelo vacío.${rehacer ? ' Al rehacer, se reemplazan los saldos del corte anterior.' : ''}</p>
      ${botonesForm('Guardar corte')}`;
  },
  gasto(f) {
    const empleados = (S.fin && S.fin.empleados) || [];
    const pill = (k, v) => `<button type="button" class="pill ${f[k] === v ? 'on' : ''}" data-act="fSet" data-k="${k}" data-v="${esc(v)}">${esc(v)}</button>`;
    return `<h3>Registrar gasto</h3>
      <div class="pills">${S.fin.categorias.map((c) => pill('categoria', c)).join('')}</div>
      ${f.categoria === 'Pago empleado' ? `<p class="note">Para sueldos y adelantos es mejor usar <b>Empleados</b>: así se descuentan solos.</p>
        <div class="pills">${empleados.map((e) => pill('persona', e.Nombre)).join('')}</div>` : ''}
      ${monedaHTML()}
      ${campo(f.moneda === 'VES' ? 'Monto (Bs)' : 'Monto ($)', 'monto')}
      ${fechaTasaHTML()}
      ${campo('Nota (opcional)', 'notas', 'autocomplete="off"')}
      ${comisionHTML()}
      ${botonesForm('Guardar gasto')}`;
  },
  adelanto(f) {
    const e = empleadoFin(f.empleadoId);
    const dia = e.SueldoSemanalUSD / e.DiasSemana;
    return `<h3>Adelanto a ${esc(e.Nombre)}</h3><div class="sub">1 día = ${usd(dia)} (${usd(e.SueldoSemanalUSD)} ÷ ${e.DiasSemana} días)</div>
      <div class="pills">${[1, 2].map((n) => `<button type="button" class="pill ${fNum('montoUsd') === r2(dia * n) ? 'on' : ''}" data-act="fSet" data-k="montoUsd" data-v="${fmtIn(dia * n)}">${n} día${n > 1 ? 's' : ''}</button>`).join('')}</div>
      ${campo('Monto ($)', 'montoUsd')}
      ${monedaHTML()}
      ${fechaTasaHTML()}
      ${campoBsRedondeo()}
      ${comisionHTML()}
      ${botonesForm('Registrar adelanto')}`;
  },
  pagar(f) {
    const e = empleadoFin(f.empleadoId);
    return `<h3>Pagar semana · ${esc(e.Nombre)}</h3>
      ${campo('Sueldo de la semana ($)', 'sueldo')}
      <div class="list-item" style="cursor:default"><span>− Adelantos ya entregados</span><b>${usd(e.adelantosUsd)}</b></div>
      ${e.deudaUsd > 0 ? campo(`− Descuento de deuda ($) · debe ${usd(e.deudaUsd)}`, 'descuento') : ''}
      ${monedaHTML()}
      ${fechaTasaHTML()}
      ${campoBsRedondeo()}
      ${comisionHTML()}
      ${botonesForm('Confirmar pago')}`;
  },
  deuda(f) {
    const e = empleadoFin(f.empleadoId);
    return `<h3>Deuda de ${esc(e.Nombre)}</h3><div class="sub">Debe ahora: <b>${usd(e.deudaUsd)}</b></div>
      <div class="segmented two">
        <button type="button" class="${f.modo === 'ajustar' ? 'on' : ''}" data-act="fSet" data-k="modo" data-v="ajustar">Corregir monto</button>
        <button type="button" class="${f.modo === 'prestar' ? 'on' : ''}" data-act="fSet" data-k="modo" data-v="prestar">Prestar dinero</button></div>
      ${f.modo === 'ajustar'
        ? campo('Deuda correcta ($)', 'nueva') + '<p class="note">No mueve dinero: solo corrige lo que debe.</p>'
        : campo('Monto prestado ($)', 'montoUsd') + monedaHTML() + fechaTasaHTML() + '<p class="note">Sale de la caja y se suma a la deuda.</p>'}
      ${campo('Motivo (opcional)', 'motivo', 'autocomplete="off"')}
      ${comisionHTML()}
      ${botonesForm('Guardar')}`;
  },
  empleado(f) {
    return `<h3>${f.ID ? 'Editar empleado' : 'Agregar empleado'}</h3>
      ${campo('Nombre', 'Nombre', 'autocomplete="off"')}
      <div class="row2">${campo('Sueldo semanal ($)', 'SueldoSemanalUSD')}${campo('Días por semana', 'DiasSemana', 'inputmode="numeric"')}</div>
      ${campo('Descuento semanal de deuda ($)', 'DescuentoSemanalUSD')}
      <p class="note">El descuento se propone al pagar la semana; puede cambiarlo cada vez.</p>
      ${f.ID ? `<label class="field" style="display:flex;align-items:center;gap:10px;font-size:16px;color:var(--text)">
        <input type="checkbox" data-act="fToggleActivo" ${f.Activo !== false ? 'checked' : ''} style="width:22px;height:22px"> Activo</label>` : ''}
      ${botonesForm('Guardar')}`;
  },
};

function hojaEmpleados() {
  S.form = null;
  const lista = (S.fin && S.fin.empleados) || [];
  abrirHoja(`<h3>Empleados</h3>
    ${lista.map((e) => `<div class="card">
      <div class="card-row"><div><div class="name">${esc(e.Nombre)}</div>
        <div class="meta">${usd(e.SueldoSemanalUSD)}/semana${e.ultimoPago ? ' · último pago ' + fechaDia(e.ultimoPago) : ''}</div></div>
        ${esDueno() ? `<button type="button" class="btn small ghost" data-act="hojaEmpleado" data-id="${e.ID}">Editar</button>` : ''}</div>
      <div class="pills">${e.deudaUsd > 0 ? `<span class="badge warn">Debe ${usd(e.deudaUsd)}</span>` : '<span class="badge ok">Sin deuda</span>'}
        ${e.adelantosUsd > 0 ? `<span class="badge">Adelantos ${usd(e.adelantosUsd)}</span>` : ''}</div>
      <div class="actions">
        <button type="button" class="btn" data-act="hojaAdelanto" data-id="${e.ID}">Adelanto</button>
        <button type="button" class="btn ok" data-act="hojaPagar" data-id="${e.ID}">Pagar semana</button></div>
      <button type="button" class="btn small block mt" data-act="hojaDeuda" data-id="${e.ID}">Deuda</button>
    </div>`).join('') || '<div class="empty">Sin empleados.</div>'}
    ${esDueno() ? '<button type="button" class="btn block" data-act="hojaEmpleado">+ Agregar empleado</button>' : ''}
    <div class="actions"><button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

function movimientoEditable(x) {
  return !x.Pendiente && x.Referencia !== 'CORTE' && x.Referencia.indexOf('DESC-') !== 0 && x.Tipo !== 'CAMBIO_MONEDA' && !x.OrdenID && !x.CuentaCobrarID;
}

function hojaMovimiento(id) {
  const x = S.fin.movimientos.find((m) => String(m.ID) === String(id));
  if (!x) return;
  const filas = [
    ['Fecha', fechaDia(x.Fecha)],
    ['Monto', x.Moneda === 'VES' ? bs(x.Monto) : usd(x.Monto)],
    ['Tasa BCV', x.Moneda === 'VES' && x.Tasa ? bs(x.Tasa) : ''],
    ['En dólares', usd(x.EquivalenteUSD)],
    ['Medio', x.Medio],
    ['Persona', x.Persona],
    ['Referencia', x.Referencia],
    ['Registrado por', x.Usuario],
  ].filter((r) => r[1]);
  abrirHoja(`<h3>${esc(x.Categoria)}</h3><div class="sub">${esc(x.Tipo)}</div>
    <div class="card mt">${filas.map((r) => `<div class="card-row" style="padding:4px 0"><span class="muted">${r[0]}</span><span>${esc(r[1])}</span></div>`).join('')}</div>
    ${x.Notas ? `<p class="note">📝 ${esc(x.Notas)}</p>` : ''}
    <div class="actions">
      ${esDueno() && movimientoEditable(x) ? `<button type="button" class="btn block" data-act="editarMov" data-id="${x.ID}">Editar monto, fecha o nota</button>` : ''}
      ${x.Pendiente ? '<p class="note">⏳ Se está enviando. Podrás editarlo en un momento.</p>' : ''}
      ${esDueno() && !x.Pendiente && x.Referencia !== 'CORTE' ? `<button type="button" class="btn danger block" data-act="eliminarMov" data-id="${x.ID}" data-orden="${esc(x.OrdenID)}">Eliminar movimiento</button>` : ''}
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

const MENSAJES_FIN = {
  corte: 'Corte guardado ✓',
  gasto: 'Gasto registrado ✓',
  adelanto: 'Adelanto registrado ✓',
  pagarSemana: 'Pago registrado ✓',
  deuda: 'Deuda actualizada ✓',
  empleadoGuardar: 'Empleado guardado ✓',
  editarMovimiento: 'Movimiento actualizado ✓',
  ingreso: 'Ingreso registrado ✓',
  cambio: 'Cambio registrado ✓',
  prestamoSocio: 'Registrado ✓',
};

function datosForm() {
  const f = S.form;
  const tasa = f.moneda === 'VES' ? fNum('tasa') : '';
  const base = { fecha: f.fecha, moneda: f.moneda, tasa, mes: S.finMes, comision: comisionAplica() && f.comision !== false };
  const usaTasa = f.moneda === 'VES' && (['gasto', 'adelanto', 'pagar', 'movimiento', 'ingreso', 'socio'].includes(f.hoja) || (f.hoja === 'deuda' && f.modo === 'prestar'));
  if (usaTasa && !(tasa > 0)) throw new Error('Indique la tasa BCV.');

  if (f.hoja === 'ingreso') {
    if (!(fNum('monto') > 0)) throw new Error('Indique el monto.');
    return ['ingreso', Object.assign(base, { categoria: f.categoria, monto: fNum('monto'), persona: f.persona, notas: f.notas })];
  }
  if (f.hoja === 'cambio') {
    if (!(fNum('montoUsd') > 0) || !(fNum('montoBs') > 0)) throw new Error('Indique los dólares y los bolívares del cambio.');
    return ['cambio', Object.assign(base, { direccion: f.direccion, montoUsd: fNum('montoUsd'), montoBs: fNum('montoBs'), persona: f.persona, notas: f.notas })];
  }
  if (f.hoja === 'socio') {
    if (!String(f.persona || '').trim()) throw new Error('Indique el nombre del socio.');
    if (!(fNum('monto') > 0)) throw new Error('Indique el monto.');
    return ['prestamoSocio', Object.assign(base, { modo: f.modo, persona: f.persona, monto: fNum('monto'), notas: f.notas })];
  }
  if (f.hoja === 'movimiento') {
    if (!(fNum('monto') > 0)) throw new Error('Indique el monto.');
    return ['editarMovimiento', {
      id: f.movId, monto: fNum('monto'), fecha: f.fecha, tasa, notas: f.notas, mes: S.finMes,
      moneda: f.moneda, categoria: f.categoria, persona: f.persona,
      comision: comisionAplica() && f.comision !== false,
    }];
  }
  if (f.hoja === 'corte') {
    const deudas = {};
    (S.fin.empleados || []).forEach((e) => { deudas[e.ID] = fNum('deuda_' + e.ID) || 0; });
    return ['corte', { fecha: f.fecha, bancoBs: fNum('bancoBs') || 0, efectivoUsd: fNum('efectivoUsd') || 0, deudas }];
  }
  if (f.hoja === 'gasto') {
    if (!(fNum('monto') > 0)) throw new Error('Indique el monto.');
    if (f.categoria === 'Pago empleado' && !f.persona) throw new Error('Elija a qué empleado.');
    return ['gasto', Object.assign(base, { categoria: f.categoria, monto: fNum('monto'), persona: f.persona, notas: f.notas })];
  }
  if (f.hoja === 'adelanto') {
    if (!(fNum('montoUsd') > 0)) throw new Error('Indique el monto.');
    return ['adelanto', Object.assign(base, { empleadoId: f.empleadoId, montoUsd: fNum('montoUsd'), montoBs: f.moneda === 'VES' ? fNum('montoBs') || 0 : 0 })];
  }
  if (f.hoja === 'pagar') {
    if (netoSemana() < 0) throw new Error('Los adelantos y el descuento superan el sueldo.');
    return ['pagarSemana', Object.assign(base, { empleadoId: f.empleadoId, sueldoUsd: fNum('sueldo'), descuentoUsd: fNum('descuento') || 0, montoBs: f.moneda === 'VES' ? fNum('montoBs') || 0 : 0 })];
  }
  if (f.hoja === 'deuda') {
    return ['deuda', Object.assign(base, { empleadoId: f.empleadoId, modo: f.modo, nuevaDeudaUsd: fNum('nueva'), montoUsd: fNum('montoUsd'), motivo: f.motivo })];
  }
  return ['empleadoGuardar', {
    ID: f.ID, Nombre: f.Nombre, SueldoSemanalUSD: fNum('SueldoSemanalUSD'), DiasSemana: fNum('DiasSemana'),
    DescuentoSemanalUSD: fNum('DescuentoSemanalUSD') || 0, Activo: f.Activo !== false, mes: S.finMes,
  }];
}

Object.assign(ACT, {
  reintentarFin() { S.finError = ''; render(); cargarFinanzas(); },
  movFiltro(el) { S.movFiltro = el.dataset.v; render(); },
  mesCambio(el) {
    const [y, m] = S.finMes.split('-').map(Number);
    const d = new Date(y, m - 1 + Number(el.dataset.d), 1);
    S.finMes = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    cargarFinanzas(S.finMes);
  },
  hojaCorte() {
    const c = S.fin.corte;
    const extra = {};
    if (c) Object.assign(extra, { fecha: c.fecha, bancoBs: c.bancoBs ? fmtIn(c.bancoBs) : '', efectivoUsd: c.efectivoUsd ? fmtIn(c.efectivoUsd) : '' });
    // Prellenar solo las deudas del corte original (nunca las actuales, que incluyen préstamos posteriores).
    (S.fin.empleados || []).forEach((e) => {
      const dc = c && c.deudas && Number(c.deudas[String(e.ID)]);
      if (dc > 0) extra['deuda_' + e.ID] = fmtIn(dc);
    });
    nuevoForm('corte', extra);
  },
  hojaGasto() { nuevoForm('gasto', { categoria: 'Compra de insumos', monto: '', notas: '', persona: '' }); },
  hojaEmpleados() { hojaEmpleados(); },
  hojaAdelanto(el) {
    const e = empleadoFin(el.dataset.id);
    nuevoForm('adelanto', { empleadoId: e.ID, montoUsd: fmtIn(e.SueldoSemanalUSD / e.DiasSemana), volver: true });
  },
  hojaPagar(el) {
    const e = empleadoFin(el.dataset.id);
    nuevoForm('pagar', {
      empleadoId: e.ID, sueldo: fmtIn(e.SueldoSemanalUSD),
      descuento: fmtIn(Math.min(e.DescuentoSemanalUSD, e.deudaUsd)), volver: true,
    });
  },
  hojaDeuda(el) {
    const e = empleadoFin(el.dataset.id);
    nuevoForm('deuda', { empleadoId: e.ID, modo: 'ajustar', nueva: fmtIn(e.deudaUsd), montoUsd: '', motivo: '', volver: true });
  },
  hojaEmpleado(el) {
    const e = el.dataset.id ? empleadoFin(el.dataset.id) : null;
    nuevoForm('empleado', e
      ? { ID: e.ID, Nombre: e.Nombre, SueldoSemanalUSD: fmtIn(e.SueldoSemanalUSD), DiasSemana: String(e.DiasSemana), DescuentoSemanalUSD: fmtIn(e.DescuentoSemanalUSD), Activo: true, volver: true }
      : { Nombre: '', SueldoSemanalUSD: '60,00', DiasSemana: '6', DescuentoSemanalUSD: '0,00', volver: true });
  },
  hojaMovimiento(el) { hojaMovimiento(el.dataset.id); },
  editarMov(el) {
    const x = S.fin.movimientos.find((m) => String(m.ID) === String(el.dataset.id));
    const extra = {
      movId: x.ID, moneda: x.Moneda, monedaOriginal: x.Moneda, monto: fmtIn(x.Monto), fecha: x.Fecha, notas: x.Notas || '',
      tipo: x.Tipo, categoria: x.Categoria, persona: x.Persona || '', ordenId: x.OrdenID || '',
      titulo: x.Categoria + (x.Persona ? ' · ' + x.Persona : ''),
    };
    if (x.Moneda === 'VES' && x.Tasa) extra.tasa = String(x.Tasa).replace('.', ',');
    nuevoForm('movimiento', extra);
  },
  fSet(el) { S.form[el.dataset.k] = el.dataset.v; pintarForm(); },
  fMoneda(el) { S.form.moneda = el.dataset.m; pintarForm(); },
  fToggleActivo(el) { S.form.Activo = el.checked; },
  fComision(el) {
    S.form.comision = el.checked;
    const eq = document.getElementById('form-eq');
    if (eq) eq.innerHTML = eqFormHTML();
  },
  async fGuardar(el) {
    let accion;
    let datos;
    try {
      [accion, datos] = datosForm();
    } catch (e) {
      toast(e.message, true);
      return;
    }
    if (accion === 'corte' && !confirm('¿Guardar el corte al ' + fechaDia(datos.fecha) + '?')) return;
    if (accion === 'gasto') {
      const t = datos.moneda === 'VES' ? datos.tasa : 1;
      const com = datos.moneda === 'VES' && datos.comision ? r2(datos.monto * pctComision() / 100) : 0;
      const eqPago = datos.moneda === 'VES' ? datos.monto / t : datos.monto;
      encolar({
        accion: 'gasto',
        etiqueta: 'el gasto de ' + datos.categoria,
        datos,
        idem: S.form.codigo,
        efecto: {
          bsTotal: datos.moneda === 'VES' ? r2(datos.monto + com) : 0,
          eqTotal: r2(eqPago + (com ? com / t : 0)),
          mov: {
            ID: 'tmp-' + S.form.codigo, Fecha: datos.fecha, Tipo: datos.categoria === 'Retiro de socio' ? 'RETIRO_SOCIO' : 'EGRESO',
            Categoria: datos.categoria, Persona: datos.persona || '', Moneda: datos.moneda, Monto: datos.monto,
            EquivalenteUSD: -r2(eqPago), Medio: datos.moneda === 'VES' ? 'Pago móvil' : 'Efectivo', Referencia: '',
            Notas: datos.notas || '', Usuario: '', OrdenID: '', CuentaCobrarID: '', Pendiente: true,
          },
        },
      });
      cerrarHoja();
      if (S.view === 'dinero') render();
      toast('Gasto registrado ✓');
      return;
    }
    const volver = S.form.volver;
    const volverSocios = S.form.volverSocios;
    await conEspera(el, async () => {
      aplicarFinanzas(await api(accion, datos, S.form && S.form.codigo));
      if (volver) hojaEmpleados(); else if (volverSocios) hojaSocios(); else cerrarHoja();
      toast(MENSAJES_FIN[accion]);
    });
  },
  async eliminarMov(el) {
    const msg = el.dataset.orden
      ? '¿Eliminar este cobro? Se eliminan todos los pagos y abonos de esa cotización y volverá a "Por cobrar".'
      : '¿Eliminar este movimiento? No se puede deshacer.';
    if (!confirm(msg)) return;
    await conEspera(el, async () => {
      aplicarFinanzas(await api('eliminarMovimiento', { id: el.dataset.id, mes: S.finMes }, 'del' + el.dataset.id + 'x' + S.finMes.replace('-', '')));
      cerrarHoja();
      toast('Movimiento eliminado');
    });
  },
  async completarTasas(el) {
    if (!confirm('¿Calcular la tasa BCV de los cobros y gastos anteriores? Solo completa lo que falta.')) return;
    await conEspera(el, async () => {
      const r = await api('completarTasas', { mes: S.finMes });
      aplicarFinanzas(r.finanzas);
      toast('Listo: ' + r.resultado.movimientosCompletados + ' movimientos completados');
    });
  },
});

INP.f = function (el) {
  S.form[el.dataset.k] = el.value;
  const eq = document.getElementById('form-eq');
  if (eq) eq.innerHTML = eqFormHTML();
};
INP.movQ = function (el) {
  S.movQ = el.value;
  const list = document.getElementById('lista-movs');
  const cnt = document.getElementById('mov-count');
  if (list && S.fin) list.innerHTML = listaMovimientosHTML(S.fin);
  if (cnt && S.fin) cnt.textContent = String(movimientosFiltrados(S.fin).length);
};

CH.fFecha = async function (el) {
  const f = S.form;
  f.fecha = el.value || hoyISO();
  if (f.hoja !== 'corte' && f.moneda === 'VES') {
    try {
      const r = await api('tasaFecha', { fecha: f.fecha });
      f.tasa = r && r.tasa ? String(r.tasa).replace('.', ',') : '';
      if (!f.tasa) toast('No hay tasa guardada para ese día. Escríbala.', true);
    } catch (e) {
      toast(e.message, true);
    }
  }
  if (S.form === f) pintarForm();
};

// -----------------------------------------------------------------------------
// COBRANZA (etapa 3): cotizaciones por cobrar agrupadas por cliente
// -----------------------------------------------------------------------------

const COB_DIAS_MIN = 2; // se sugiere recordar deudas de 2 días o más
const COB_DIAS_ENTRE = 3; // y no más de una vez cada 3 días

function gruposCobranza() {
  const map = {};
  ((S.data && S.data.pendientes) || []).forEach((o) => {
    const k = String(o.ClienteID);
    const g = map[k] || (map[k] = { clienteId: o.ClienteID, nombre: o.ClienteNombre, ordenes: [], total: 0, dias: 0, ultimo: '', veces: 0 });
    g.ordenes.push(o);
    g.total += o.SaldoUSD || 0;
    g.dias = Math.max(g.dias, diasDesde(o.FechaCierre));
    if (o.UltimoRecordatorio && (!g.ultimo || new Date(o.UltimoRecordatorio) > new Date(g.ultimo))) g.ultimo = o.UltimoRecordatorio;
    g.veces = Math.max(g.veces, o.Recordatorios || 0);
  });
  return Object.values(map).map((g) => {
    g.ordenes.sort((a, b) => new Date(a.FechaCierre) - new Date(b.FechaCierre));
    g.total = r2(g.total);
    g.porRecordar = g.dias >= COB_DIAS_MIN && (!g.ultimo || diasDesde(g.ultimo) >= COB_DIAS_ENTRE);
    return g;
  }).sort((a, b) => (b.porRecordar - a.porRecordar) || (b.dias - a.dias));
}

function datosPagoTexto() {
  const cfg = S.data.config || {};
  return '💳 Datos para Pago Móvil:\n* Banco: ' + cfg.Banco + '\n* Teléfono: ' + cfg.Telefono_Pago_Movil +
    '\n* RIF/Cédula: ' + cfg.Cedula_RIF;
}

/** Mensaje de recordatorio (en usted) con una o varias cotizaciones. */
function textoRecordatorioGrupo(g) {
  if (g.ordenes.length === 1) return textoRecordatorio(g.ordenes[0]);
  const c = clientePorId(g.clienteId);
  const t = tasaHoy();
  return '¡Hola, Sr(a). ' + (c ? c.Nombre : g.nombre).trim() + '! Le saludamos de Autolavado Burbujas.\n' +
    'Le recordamos que tiene pendientes las siguientes cotizaciones:\n' +
    g.ordenes.map((o) => '• ' + o.Numero + ' del ' + fechaCorta(o.FechaCierre) + ': $' + r2(o.SaldoUSD).toFixed(2) +
      (o.AbonadoUSD ? ' (ya abonó $' + r2(o.AbonadoUSD).toFixed(2) + ')' : '')).join('\n') +
    '\n\nTotal: $' + g.total.toFixed(2) +
    (t ? ' (' + r2(g.total * t).toFixed(2) + ' Bs a la tasa BCV de hoy: ' + t.toFixed(2) + ')' : '') + '.\n\n' +
    datosPagoTexto() + '\n\n¡Muchas gracias por su preferencia!';
}

function textoRecordado(g) {
  if (!g.ultimo) return '<span class="badge">Sin recordar</span>';
  const d = diasDesde(g.ultimo);
  return `<span class="badge ${d >= COB_DIAS_ENTRE ? '' : 'ok'}">Recordado ${d === 0 ? 'hoy' : hace(g.ultimo)}${g.veces > 1 ? ' · ' + g.veces + ' veces' : ''}</span>`;
}

function botonRecordar(g, clase) {
  const c = clientePorId(g.clienteId);
  const tel = c ? telWa(c.Telefono) : '';
  const ids = g.ordenes.map((o) => o.ID).join(',');
  return `<a class="btn wa-outline ${clase || ''}" href="${waLink(tel, textoRecordatorioGrupo(g))}" target="_blank" rel="noopener" data-act="recordado" data-ids="${ids}">Recordar</a>`;
}

function viewCobranza() {
  const grupos = gruposCobranza();
  const porRecordar = grupos.filter((g) => g.porRecordar);
  const total = grupos.reduce((s, g) => s + g.total, 0);
  if (!S.cobFiltro) S.cobFiltro = porRecordar.length ? 'recordar' : 'todos';
  const lista = S.cobFiltro === 'recordar' ? porRecordar : grupos;

  let html = topbar('Cobranza', 'Cotizaciones por cobrar') + `<main class="screen">
    <button type="button" class="btn small ghost" data-act="nav" data-v="hoy">‹ Volver a Hoy</button>
    <div class="kpis mt">
      <div class="kpi wide"><div class="label">Total por cobrar</div><div class="value">${usd(total)}</div>
        <div class="hint">${totalBsTexto(total)} a la tasa de hoy · ${grupos.length} cliente(s)</div></div>
    </div>
    <div class="pills mt">
      <button type="button" class="pill ${S.cobFiltro === 'recordar' ? 'on' : ''}" data-act="cobFiltro" data-v="recordar">Para recordar hoy (${porRecordar.length})</button>
      <button type="button" class="pill ${S.cobFiltro === 'todos' ? 'on' : ''}" data-act="cobFiltro" data-v="todos">Todos (${grupos.length})</button>
    </div>
    <p class="note">Se sugiere recordar a quien debe hace ${COB_DIAS_MIN} días o más y no recibió recordatorio en los últimos ${COB_DIAS_ENTRE} días.</p>`;

  if (!lista.length) {
    html += S.cobFiltro === 'recordar' && grupos.length
      ? '<div class="empty">Nadie para recordar hoy. ✓<br>Toque <b>Todos</b> para ver todas las deudas.</div>'
      : '<div class="empty">No hay cotizaciones por cobrar. 🎉</div>';
    return html + '</main>';
  }

  html += lista.map((g) => {
    const c = clientePorId(g.clienteId);
    return `<article class="card ${g.dias >= 7 ? 'alert' : ''}">
      <div class="card-row">
        <div><div class="name">${esc(g.nombre)}</div>
          <div class="meta">${g.ordenes.length} cotización(es) · la más vieja ${g.dias === 0 ? 'de hoy' : hace(g.ordenes[0].FechaCierre)}</div>
          <div class="pills" style="margin-top:6px">${textoRecordado(g)}${c && c.Telefono ? '' : '<span class="badge warn">Sin teléfono</span>'}</div></div>
        <div class="amount">${usd(g.total)}<small>${totalBsTexto(g.total)}</small></div>
      </div>
      <div class="services">${g.ordenes.map((o) => `<div class="meta">${esc(o.Numero)} · ${fechaCorta(o.FechaCierre)} · ${usd(o.SaldoUSD)}${o.AbonadoUSD ? ' (abonó ' + usd(o.AbonadoUSD) + ')' : ''}</div>`).join('')}</div>
      <div class="actions">
        ${botonRecordar(g)}
        <button type="button" class="btn ok" data-act="cobrarGrupo" data-cliente="${g.clienteId}">Cobrar</button>
      </div>
    </article>`;
  }).join('');

  return html + '</main>';
}

// Cobrar varias cotizaciones de un mismo cliente en un solo paso.

function abrirCobroMultiple(g) {
  const t = tasaHoy();
  S.cobroMulti = {
    clienteId: g.clienteId, nombre: g.nombre, ordenes: g.ordenes.map((o) => ({ ID: o.ID, Numero: o.Numero, TotalUSD: o.SaldoUSD, FechaCierre: o.FechaCierre })),
    total: g.total, fecha: hoyISO(), tasa: t ? String(t).replace('.', ',') : '', modo: 'pm', codigo: nuevoCodigo(),
  };
  pintarCobroMultiple();
}

function pintarCobroMultiple() {
  const m = S.cobroMulti;
  const t = parseNum(m.tasa) > 0 ? parseNum(m.tasa) : null;
  const totalBs = t ? m.ordenes.reduce((s, o) => s + r2(o.TotalUSD * t), 0) : 0;
  abrirHoja(`<h3>Cobrar todo · ${esc(m.nombre)}</h3><div class="sub">${m.ordenes.length} cotizaciones</div>
    ${m.ordenes.map((o) => `<div class="list-item" style="cursor:default"><div><div>${esc(o.Numero)}</div><div class="meta">${fechaCorta(o.FechaCierre)}</div></div>
      <div style="display:flex;align-items:center;gap:8px"><b>${usd(o.TotalUSD)}</b>
      <button type="button" class="btn small" data-act="cobrarUna" data-id="${o.ID}">Solo esta</button></div></div>`).join('')}
    <div class="big-amount">${usd(m.total)}<small>${t && m.modo === 'pm' ? bs(totalBs) : ''}</small></div>
    <div class="segmented two">
      <button type="button" class="${m.modo === 'pm' ? 'on' : ''}" data-act="cmModo" data-m="pm">Pago móvil</button>
      <button type="button" class="${m.modo === 'ef' ? 'on' : ''}" data-act="cmModo" data-m="ef">Efectivo $</button></div>
    <div class="row2">
      <label class="field">Fecha del pago<input class="input" type="date" data-ch="cmFecha" value="${esc(m.fecha)}" max="${esc(hoyISO())}"></label>
      ${m.modo === 'pm' ? `<label class="field">Tasa BCV<input class="input" inputmode="decimal" data-in="cmTasa" value="${esc(m.tasa)}"></label>` : '<span></span>'}
    </div>
    ${m.modo === 'pm' ? (t ? `<p class="note">Verifique que recibió <b>${bs(totalBs)}</b> en el banco.</p>` : '<p class="note warn">Escriba la tasa BCV del día del pago.</p>') : ''}
    <p class="note">Para un pago mixto o un monto distinto, use "Solo esta" en cada cotización.</p>
    <div class="actions">
      <button type="button" class="btn ok block" data-act="confirmarCobroMultiple">Cobrar ${m.ordenes.length} cotizaciones</button>
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
}

Object.assign(ACT, {
  cobFiltro(el) { S.cobFiltro = el.dataset.v; render(); },
  recordado(el) {
    // El enlace abre WhatsApp; aquí solo se anota el recordatorio.
    const ids = el.dataset.ids.split(',');
    const ahora = new Date().toISOString();
    (S.data.pendientes || []).forEach((o) => {
      if (ids.includes(String(o.ID))) { o.UltimoRecordatorio = ahora; o.Recordatorios = (o.Recordatorios || 0) + 1; }
    });
    guardarCache();
    setTimeout(() => { if (S.view === 'cobranza' || S.view === 'hoy') render(); }, 400);
    api('recordatorio', { ids }, 'rec' + ids.join('') + 'x' + Math.floor(Date.now() / 600000))
      .then((r) => aplicarEstado(r.estado))
      .catch((e) => toast('No se pudo anotar el recordatorio: ' + e.message, true));
  },
  cobrarGrupo(el) {
    const g = gruposCobranza().find((x) => String(x.clienteId) === String(el.dataset.cliente));
    if (!g) return;
    if (g.ordenes.length === 1) abrirCobro(g.ordenes[0].ID); else abrirCobroMultiple(g);
  },
  cobrarUna(el) { S.cobroMulti = null; abrirCobro(el.dataset.id); },
  cmModo(el) { S.cobroMulti.modo = el.dataset.m; pintarCobroMultiple(); },
  confirmarCobroMultiple() {
    const m = S.cobroMulti;
    const t = parseNum(m.tasa) > 0 ? parseNum(m.tasa) : null;
    if (m.modo === 'pm' && !t) { toast('Indique la tasa BCV.', true); return; }
    if (!confirm('¿Registrar el cobro de ' + m.ordenes.length + ' cotizaciones de ' + m.nombre + '?')) return;
    // Cada cotización se envía por detrás, con su propio código para no duplicar.
    m.ordenes.forEach((o) => {
      const bsO = m.modo === 'pm' ? r2(o.TotalUSD * t) : 0;
      const usO = m.modo === 'ef' ? o.TotalUSD : 0;
      encolar({
        accion: 'cobrar',
        etiqueta: 'el cobro de ' + o.Numero,
        datos: { id: o.ID, PagoMovilBs: bsO, EfectivoUsd: usO, Fecha: m.fecha, Tasa: m.modo === 'pm' ? t : '', Referencia: '' },
        idem: m.codigo + 'o' + o.ID,
        efecto: { id: o.ID, eq: o.TotalUSD, b: bsO, u: usO, completa: true },
      });
    });
    cerrarHoja();
    render();
    toast(m.ordenes.length + ' cotizaciones cobradas ✓');
  },
});

INP.cmTasa = function (el) { S.cobroMulti.tasa = el.value; };

CH.cmFecha = async function (el) {
  const m = S.cobroMulti;
  m.fecha = el.value || hoyISO();
  try {
    const r = await api('tasaFecha', { fecha: m.fecha });
    m.tasa = r && r.tasa ? String(r.tasa).replace('.', ',') : '';
    if (!m.tasa) toast('No hay tasa guardada para ese día. Escríbala.', true);
  } catch (e) {
    toast(e.message, true);
  }
  if (S.cobroMulti === m) pintarCobroMultiple();
};

// -----------------------------------------------------------------------------
// AJUSTES: editar órdenes y cotizaciones (precios, cortesías, servicios)
// -----------------------------------------------------------------------------

function totalEdicion() {
  return r2(Object.values(S.edit.sel).reduce((s, x) => s + (x.cortesia ? 0 : Number(x.precio) || 0), 0));
}

function abrirEdicion(id) {
  const o = buscarOrden(id);
  if (!o) return;
  if ((o.Servicios || []).some((s) => s.ID === undefined || s.ID === null || s.ID === '')) {
    toast('Esta orden es antigua y no se puede editar aquí. Use la app anterior.', true);
    return;
  }
  const sel = {};
  const nombres = {};
  o.Servicios.forEach((s) => {
    sel[s.ID] = { precio: s.Cortesia ? 0 : s.Precio_USD, cortesia: s.Cortesia };
    nombres[s.ID] = s.Nombre;
  });
  S.edit = {
    id: o.ID, numero: o.Numero, cliente: o.ClienteNombre, pendiente: o.Estado === 'Enviada',
    abonado: o.AbonadoUSD || 0, sel, nombres, notas: o.Notas || '', codigo: nuevoCodigo(),
  };
  pintarEdicion();
}

function nombreServicio(id) {
  const s = (S.data.catalogo || []).find((x) => String(x.ID) === String(id));
  return s ? s.Nombre : (S.edit.nombres[id] || 'Servicio ' + id);
}

function pintarEdicion() {
  const e = S.edit;
  const ids = Object.keys(e.sel);
  const disponibles = (S.data.catalogo || []).filter((s) => !e.sel[s.ID]);
  abrirHoja(`<h3>${e.pendiente ? 'Editar cotización ' + esc(e.numero) : 'Editar orden'}</h3><div class="sub">${esc(e.cliente)}</div>
    ${ids.map((id) => {
      const x = e.sel[id];
      return `<div class="card" style="padding:10px 12px">
        <div class="card-row"><b>${esc(nombreServicio(id))}</b>
          <button type="button" class="btn small ghost danger" data-act="edQuitar" data-id="${id}" aria-label="Quitar">✕</button></div>
        <div class="row2" style="align-items:center">
          <input class="input" style="margin-top:4px" inputmode="decimal" data-in="edPrecio" data-id="${id}" value="${x.cortesia ? '' : fmtIn(x.precio)}" ${x.cortesia ? 'disabled placeholder="Cortesía"' : ''} aria-label="Precio en dólares">
          <label style="display:flex;align-items:center;gap:8px;font-size:15px"><input type="checkbox" data-act="edCortesia" data-id="${id}" ${x.cortesia ? 'checked' : ''} style="width:22px;height:22px"> Cortesía</label>
        </div></div>`;
    }).join('')}
    ${disponibles.length ? `<h2 class="section">Agregar servicio</h2><div class="pills">${disponibles.map((s) =>
      `<button type="button" class="pill" data-act="edAgregar" data-id="${s.ID}">+ ${esc(s.Nombre)} · ${usd(s.Precio_USD)}</button>`).join('')}</div>` : ''}
    <button type="button" class="btn small mt" data-act="edTodoCortesia">Toda la orden como cortesía</button>
    <label class="field">Nota<textarea class="input" data-in="edNotas" placeholder="Opcional">${esc(e.notas)}</textarea></label>
    <div class="big-amount" id="ed-total">${usd(totalEdicion())}</div>
    ${e.abonado ? `<p class="note">Ya abonó ${usd(e.abonado)}: el total no puede quedar por debajo de eso.</p>` : ''}
    ${e.pendiente ? '<p class="note">Al guardar se prepara el mensaje actualizado para enviarle al cliente. Si todo queda en cortesía, la cotización se cierra.</p>' : ''}
    <div class="actions"><button type="button" class="btn primary block" data-act="edGuardar">Guardar cambios</button>
    <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
}

function pintarTotalEdicion() {
  const el = document.getElementById('ed-total');
  if (el) el.textContent = usd(totalEdicion());
}

Object.assign(ACT, {
  editarOrden(el) { abrirEdicion(el.dataset.id); },
  edQuitar(el) { delete S.edit.sel[el.dataset.id]; pintarEdicion(); },
  edAgregar(el) {
    const s = S.data.catalogo.find((x) => String(x.ID) === String(el.dataset.id));
    S.edit.sel[s.ID] = { precio: s.Precio_USD, cortesia: false };
    pintarEdicion();
  },
  edCortesia(el) {
    const x = S.edit.sel[el.dataset.id];
    x.cortesia = el.checked;
    if (!x.cortesia && !x.precio) {
      const s = (S.data.catalogo || []).find((c) => String(c.ID) === String(el.dataset.id));
      x.precio = s ? s.Precio_USD : 0;
    }
    pintarEdicion();
  },
  edTodoCortesia() {
    if (!confirm('¿Marcar todos los servicios como cortesía? El total quedará en $0.')) return;
    Object.values(S.edit.sel).forEach((x) => { x.cortesia = true; });
    pintarEdicion();
  },
  async edGuardar(el) {
    const e = S.edit;
    const servicios = Object.entries(e.sel).map(([id, x]) => ({ ID: Number(id), Precio_USD: x.cortesia ? 0 : r2(x.precio), Cortesia: x.cortesia }));
    if (!servicios.length) { toast('Deje al menos un servicio.', true); return; }
    if (servicios.some((s) => !s.Cortesia && !(s.Precio_USD >= 0))) { toast('Revise los precios.', true); return; }
    await conEspera(el, async () => {
      const r = await api('editarOrden', { id: e.id, servicios, notas: e.notas }, e.codigo);
      aplicarEstado(r.estado);
      render();
      if (r.modo === 'cotizacion-pendiente' && r.texto) {
        S.finalizado = r;
        hojaFinalizado(r, r.esCortesia ? 'Cotización cerrada como cortesía' : 'Cotización ' + r.numero + ' actualizada');
      } else {
        cerrarHoja();
        toast(r.mensaje || 'Orden actualizada ✓');
      }
    });
  },
  cobroParcial(el) { S.cobro.parcial = el.checked; refrescarChequeoCobro(); },
});

INP.edPrecio = function (el) {
  const n = parseNum(el.value);
  S.edit.sel[el.dataset.id].precio = isNaN(n) ? 0 : n;
  pintarTotalEdicion();
};
INP.edNotas = function (el) { S.edit.notas = el.value; };

// -----------------------------------------------------------------------------
// CRECER (etapa 4): clientes inactivos, fidelidad y promociones
// -----------------------------------------------------------------------------

const DIAS_CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const DIAS_PLURAL = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];

function cfgCrecer() {
  return (S.crecer && S.crecer.config) || (S.data && S.data.crecer && S.data.crecer.config) || null;
}

function progresoCliente(id) {
  const p = S.data && S.data.crecer && S.data.crecer.progreso;
  return (p && p[String(id)]) || 0;
}

function tienePremio(id) {
  const cfg = cfgCrecer();
  return Boolean(cfg && cfg.fidelidadCada > 0 && progresoCliente(id) >= cfg.fidelidadCada);
}

function promoHoy() {
  const cfg = cfgCrecer();
  return Boolean(cfg && cfg.promoPct > 0 && cfg.promoDias.includes(new Date().getDay()));
}

function listaDias(dias) {
  const n = dias.map((d) => DIAS_PLURAL[d]);
  return n.length > 1 ? n.slice(0, -1).join(', ') + ' y ' + n[n.length - 1] : (n[0] || '');
}

function textoPromoCorta() {
  const cfg = cfgCrecer();
  return cfg && cfg.promoDias.length && cfg.promoPct > 0
    ? 'los ' + listaDias(cfg.promoDias) + ' tienen ' + cfg.promoPct + ' % de descuento en todos nuestros servicios'
    : '';
}

function mensajeInvitacionFrecPorDefecto() {
  const promo = textoPromoCorta();
  return 'Hola, Sr(a). {nombre}. Le saludamos de Autolavado Burbujas. Hace unos días no lo vemos por aquí y queremos invitarlo de nuevo.' +
    (promo ? ' Ahora ' + promo + '.' : '') +
    ' Cuando guste, lo esperamos.';
}

function mensajeInvitacionUnaPorDefecto() {
  const promo = textoPromoCorta();
  return 'Hola, Sr(a). {nombre}. Le saludamos de Autolavado Burbujas. Gracias por habernos visitado. Queremos invitarlo a volver' +
    (promo ? ': ' + promo + '.' : '.') +
    ' Lo esperamos cuando guste.';
}

function mensajeInvitacion(c) {
  const cfg = cfgCrecer();
  const base = c.visitas === 1
    ? (S.inactMsgUna != null ? S.inactMsgUna : mensajeInvitacionUnaPorDefecto())
    : (S.inactMsgFrec != null ? S.inactMsgFrec : mensajeInvitacionFrecPorDefecto());
  let txt = base.replace(/\{nombre\}/g, String(c.Nombre).trim());
  if (cfg && cfg.fidelidadCada && c.fidelidad > 0) {
    txt += ' Ya lleva ' + c.fidelidad + ' de ' + cfg.fidelidadCada + ' visitas en nuestro programa de fidelidad.';
  }
  return txt;
}

function mensajePremio(c) {
  const cfg = cfgCrecer();
  return '¡Hola, Sr(a). ' + String(c.Nombre).trim() + '! 🎁 Gracias por su fidelidad: completó ' + cfg.fidelidadCada +
    ' lavados con nosotros y su próximo lavado es GRATIS. Lo esperamos en Autolavado Burbujas. 🫧';
}

function mensajePromoPorDefecto() {
  const promo = textoPromoCorta();
  return '¡Hola, Sr(a). {nombre}! 🫧 En Autolavado Burbujas ' + (promo || 'tenemos una promoción especial para usted') +
    '. ¡Lo esperamos!';
}

function contactadoHace(c) {
  if (!c.ultimoContacto) return '';
  const d = diasDesde(c.ultimoContacto);
  const que = { inactivo: 'Invitado', premio: 'Avisado del premio', promo: 'Promoción enviada' }[c.motivoContacto] || 'Contactado';
  return `<span class="badge ${d < 7 ? 'ok' : ''}">${que} ${d === 0 ? 'hoy' : hace(c.ultimoContacto)}</span>`;
}

function botonWa(c, texto, motivo, label) {
  const tel = telWa(c.Telefono);
  if (!tel) return '<span class="badge warn">Sin teléfono</span>';
  return `<a class="btn wa-outline small" href="${waLink(tel, texto)}" target="_blank" rel="noopener" data-act="contactar" data-id="${c.ID}" data-motivo="${motivo}">${label}</a>`;
}

async function cargarCrecer() {
  try {
    S.crecer = await api('crecer');
    if (S.data && S.data.crecer) S.data.crecer.config = S.crecer.config;
    S.crecerError = '';
  } catch (e) {
    S.crecerError = e.message;
  }
  if (S.view === 'crecer') render();
}

function viewCrecer() {
  let html = topbar('Crecer', 'Clientes, fidelidad y promociones') + `<main class="screen">
    <button type="button" class="btn small ghost" data-act="nav" data-v="mas">‹ Volver</button>
    <div class="segmented mt">
      <button type="button" class="${S.crecerTab === 'inactivos' ? 'on' : ''}" data-act="crecerTab" data-v="inactivos">No vienen</button>
      <button type="button" class="${S.crecerTab === 'fidelidad' ? 'on' : ''}" data-act="crecerTab" data-v="fidelidad">Fidelidad</button>
      <button type="button" class="${S.crecerTab === 'promo' ? 'on' : ''}" data-act="crecerTab" data-v="promo">Promoción</button>
    </div>`;

  if (!S.crecer) {
    return html + (S.crecerError
      ? `<div class="empty"><p>${esc(S.crecerError)}</p><button type="button" class="btn primary" data-act="recargarCrecer">Reintentar</button></div>`
      : '<div class="empty"><span class="spinner"></span><p>Cargando clientes…</p></div>') + '</main>';
  }

  const tabs = { inactivos: tabInactivos, fidelidad: tabFidelidad, promo: tabPromo };
  return html + (tabs[S.crecerTab] || tabInactivos)() + '</main>';
}

const LOTE_DIARIO_WA = 15;

function datosInactivos() {
  const cfg = S.crecer.config;
  const dias = S.inactDias || cfg.inactivoDias;
  const sinContactoReciente = (c) => !c.ultimoContacto || diasDesde(c.ultimoContacto) >= 15;
  const filtrarContacto = (arr) => (S.inactFiltro === 'todos' ? arr : arr.filter(sinContactoReciente));

  const baseInact = S.crecer.clientes
    .filter((c) => c.diasSinVenir !== null && c.diasSinVenir >= dias)
    .sort((a, b) => (b.visitas - a.visitas) || (b.totalUsd - a.totalUsd));
  const baseRec1 = S.crecer.clientes
    .filter((c) => c.visitas === 1 && c.diasSinVenir !== null && c.diasSinVenir < dias)
    .sort((a, b) => b.diasSinVenir - a.diasSinVenir);

  const inact = filtrarContacto(baseInact);
  const frec = inact.filter((c) => c.visitas >= 2);
  const una = inact.filter((c) => c.visitas === 1);
  const rec1 = filtrarContacto(baseRec1);

  const lista = S.inactSeg === 'frecuentes' ? frec
    : S.inactSeg === 'una' ? una
    : S.inactSeg === 'reciente1' ? rec1
    : inact;

  const enviadosHoy = S.crecer.clientes.filter((c) =>
    c.motivoContacto === 'inactivo' && c.ultimoContacto && diasDesde(c.ultimoContacto) === 0
  ).length;

  return { cfg, dias, baseInact, inact, frec, una, rec1, lista, enviadosHoy };
}

function listaInactivosHTML() {
  const { dias, lista } = datosInactivos();
  if (!lista.length) {
    return `<div class="empty">${S.inactSeg === 'reciente1'
      ? 'No hay clientes recientes de 1 sola visita por invitar.'
      : 'Nadie por invitar en este grupo (+' + dias + ' días). 🎉'}</div>`;
  }
  return lista.map((c) => `<article class="card">
    <div class="card-row"><div><div class="name">${esc(c.Nombre)}</div>
      <div class="meta">Última visita ${hace(c.ultimaVisita)} · ${c.visitas} visita(s) · ${usd(c.totalUsd)}</div>
      <div class="pills" style="margin-top:6px"><span class="badge">${c.visitas === 1 ? '1 visita' : 'Frecuente'}</span>${contactadoHace(c)}</div></div></div>
    <div class="actions">${botonWa(c, mensajeInvitacion(c), 'inactivo', 'Invitar por WhatsApp')}</div>
  </article>`).join('');
}

function tabInactivos() {
  const { cfg, dias, baseInact, inact, frec, una, rec1, enviadosHoy } = datosInactivos();
  const sinPromo = !(cfg.promoDias.length && cfg.promoPct > 0);
  const editaUna = S.inactSeg === 'una' || S.inactSeg === 'reciente1';
  const msgActual = editaUna
    ? (S.inactMsgUna != null ? S.inactMsgUna : mensajeInvitacionUnaPorDefecto())
    : (S.inactMsgFrec != null ? S.inactMsgFrec : mensajeInvitacionFrecPorDefecto());

  let html = '';
  if (sinPromo && esDueno()) {
    html += `<div class="card mt" style="border-color:var(--brand)"><div class="card-row"><div>
      <div class="name">Promoción apagada</div>
      <div class="meta">Active miércoles y jueves (10 %) para incluirla en las invitaciones.</div></div>
      <button type="button" class="btn primary small" data-act="configCrecerPromo">Activar Mié y Jue</button></div></div>`;
  }

  html += `<div class="card mt"><div class="card-row"><div>
      <div class="name">Tanda de hoy: ${enviadosHoy} de ${LOTE_DIARIO_WA}</div>
      <div class="meta">${enviadosHoy >= LOTE_DIARIO_WA ? 'Ya completó la tanda sugerida de hoy. Continúe mañana.' : 'Envíe hasta 15 por día para cuidar su WhatsApp.'}</div></div>
      <span class="badge ${enviadosHoy >= LOTE_DIARIO_WA ? 'ok' : ''}">${Math.min(100, Math.round((enviadosHoy / LOTE_DIARIO_WA) * 100))} %</span></div></div>`;

  if (S.inactSeg !== 'reciente1') {
    html += `<div class="pills">${[30, 45, 60, 90].map((d) => `<button type="button" class="pill ${dias === d ? 'on' : ''}" data-act="inactDias" data-v="${d}">+${d} días</button>`).join('')}</div>`;
  }

  html += `<div class="pills">
      <button type="button" class="pill ${S.inactSeg === 'todos' ? 'on' : ''}" data-act="inactSeg" data-v="todos">Todos (${inact.length})</button>
      <button type="button" class="pill ${S.inactSeg === 'frecuentes' ? 'on' : ''}" data-act="inactSeg" data-v="frecuentes">Frecuentes (${frec.length})</button>
      <button type="button" class="pill ${S.inactSeg === 'una' ? 'on' : ''}" data-act="inactSeg" data-v="una">1 visita (${una.length})</button>
      <button type="button" class="pill ${S.inactSeg === 'reciente1' ? 'on' : ''}" data-act="inactSeg" data-v="reciente1">1 visita reciente (${rec1.length})</button>
    </div>
    <div class="pills">
      <button type="button" class="pill ${S.inactFiltro !== 'todos' ? 'on' : ''}" data-act="inactFiltro" data-v="invitar">Por invitar</button>
      <button type="button" class="pill ${S.inactFiltro === 'todos' ? 'on' : ''}" data-act="inactFiltro" data-v="todos">Incluir recientes (${baseInact.length})</button>
    </div>
    <p class="note">"Por invitar" oculta a quienes contactaste en los últimos 15 días. Se recomienda empezar por <b>Frecuentes</b>.</p>`;

  if (S.inactSeg !== 'todos') {
    html += `<label class="field">Mensaje para ${editaUna ? 'clientes de 1 visita' : 'clientes frecuentes'} ({nombre} se cambia solo)
      <textarea class="input" data-in="inactMsg" data-tipo="${editaUna ? 'una' : 'frec'}" rows="3">${esc(msgActual)}</textarea></label>
      <button type="button" class="btn small ghost" data-act="inactMsgDefecto" data-tipo="${editaUna ? 'una' : 'frec'}">Restaurar mensaje sugerido</button>`;
  } else {
    html += '<p class="note">En "Todos", la app usa automáticamente un texto para frecuentes y otro para clientes de 1 visita. Elija un grupo arriba si desea editar el texto.</p>';
  }

  return html + '<div id="lista-inactivos" class="mt">' + listaInactivosHTML() + '</div>';
}

function tabFidelidad() {
  const cfg = S.crecer.config;
  let html = `<div class="card"><div class="card-row"><div>
      <div class="name">${cfg.fidelidadCada ? '1 lavado gratis cada ' + cfg.fidelidadCada + ' visitas' : 'Programa apagado'}</div>
      <div class="meta">${cfg.fidelidadCada ? 'Cuentan las visitas pagadas desde el ' + fechaCorta(cfg.fidelidadDesde + 'T12:00:00') : 'Actívalo para premiar a tus clientes frecuentes.'}</div></div>
      ${esDueno() ? '<button type="button" class="btn small" data-act="configCrecer">Configurar</button>' : ''}</div></div>`;
  if (!cfg.fidelidadCada) return html;

  const conPremio = S.crecer.clientes.filter((c) => c.premio);
  const cerca = S.crecer.clientes
    .filter((c) => !c.premio && c.fidelidad > 0)
    .sort((a, b) => b.fidelidad - a.fidelidad).slice(0, 25);

  html += `<h2 class="section">Tienen lavado gratis <span class="count">${conPremio.length}</span></h2>`;
  html += conPremio.length ? conPremio.map((c) => `<article class="card">
      <div class="name">🎁 ${esc(c.Nombre)}</div>
      <div class="pills" style="margin-top:6px">${contactadoHace(c)}</div>
      <div class="actions">${botonWa(c, mensajePremio(c), 'premio', 'Avisarle por WhatsApp')}</div></article>`).join('')
    : '<div class="empty">Nadie ha completado el premio todavía.</div>';

  html += '<h2 class="section">Avance de los clientes</h2>';
  html += cerca.length ? cerca.map((c) => `<div class="cat-row"><div class="card-row"><span>${esc(c.Nombre)}</span>
      <b>${c.fidelidad} de ${cfg.fidelidadCada}</b></div>
      <div class="bar"><span style="width:${Math.round((c.fidelidad / cfg.fidelidadCada) * 100)}%"></span></div></div>`).join('')
    : '<div class="empty">Las visitas pagadas desde el inicio del programa aparecerán aquí.</div>';
  return html;
}

function tabPromo() {
  const cfg = S.crecer.config;
  const activa = cfg.promoDias.length && cfg.promoPct > 0;
  let html = `<div class="card"><div class="card-row"><div>
      <div class="name">${activa ? '−' + cfg.promoPct + '% los ' + esc(listaDias(cfg.promoDias)) : 'Sin promoción configurada'}</div>
      <div class="meta">${activa ? 'Ese día, Nueva orden te ofrece aplicarla con un toque.' : 'Elige los días flojos y el descuento.'}</div></div>
      ${esDueno() ? '<button type="button" class="btn small" data-act="configCrecer">Configurar</button>' : ''}</div></div>`;

  if (S.promoMsg == null) S.promoMsg = mensajePromoPorDefecto();
  const conTel = S.crecer.clientes.filter((c) => telWa(c.Telefono));
  const recientes = conTel.filter((c) => c.diasSinVenir !== null && c.diasSinVenir <= 90);
  const lista = (S.promoAud === 'todos' ? conTel : recientes)
    .slice().sort((a, b) => (a.diasSinVenir == null ? 9999 : a.diasSinVenir) - (b.diasSinVenir == null ? 9999 : b.diasSinVenir));

  html += `<h2 class="section">Enviar promoción</h2>
    <label class="field">Mensaje ({nombre} se cambia por el nombre de cada cliente)
      <textarea class="input" data-in="promoMsg" rows="4">${esc(S.promoMsg)}</textarea></label>
    <button type="button" class="btn small ghost" data-act="promoMsgDefecto">Restaurar mensaje sugerido</button>
    <div class="pills">
      <button type="button" class="pill ${S.promoAud !== 'todos' ? 'on' : ''}" data-act="promoAud" data-v="recientes">Vinieron en 90 días (${recientes.length})</button>
      <button type="button" class="pill ${S.promoAud === 'todos' ? 'on' : ''}" data-act="promoAud" data-v="todos">Todos con teléfono (${conTel.length})</button>
    </div>
    <p class="note">Se envía uno por uno desde tu WhatsApp, sin costo. Los ya enviados hoy quedan marcados.</p>`;

  return html + lista.map((c) => {
    const enviadaHoy = c.motivoContacto === 'promo' && c.ultimoContacto && diasDesde(c.ultimoContacto) === 0;
    return `<div class="list-item" style="cursor:default;${enviadaHoy ? 'opacity:.55' : ''}"><div><div style="font-weight:600">${esc(c.Nombre)}</div>
      <div class="meta">${c.ultimaVisita ? 'Última visita ' + hace(c.ultimaVisita) : 'Sin visitas'}${enviadaHoy ? ' · enviada hoy ✓' : ''}</div></div>
      ${botonWa(c, S.promoMsg.replace(/\{nombre\}/g, String(c.Nombre).trim()), 'promo', 'Enviar')}</div>`;
  }).join('');
}

function hojaConfigCrecer(diasSugeridos) {
  const cfg = S.crecer.config;
  const dias = (diasSugeridos && !cfg.promoDias.length) ? diasSugeridos.slice() : cfg.promoDias.slice();
  S.cfgEdit = { dias };
  abrirHoja(`<h3>Configurar</h3>
    <h2 class="section">Fidelidad</h2>
    <label class="field">Lavado gratis cada (visitas pagadas, 0 = apagado)<input class="input" id="cc-cada" inputmode="numeric" value="${cfg.fidelidadCada}"></label>
    <label class="field">Contar visitas desde<input class="input" id="cc-desde" type="date" value="${esc(cfg.fidelidadDesde)}"></label>
    <p class="note">Si eliges una fecha anterior, los clientes acumulan también sus visitas pasadas.</p>
    <h2 class="section">Promoción</h2>
    <div class="pills" id="cc-dias">${DIAS_CORTOS.map((d, i) => `<button type="button" class="pill ${dias.includes(i) ? 'on' : ''}" data-act="ccDia" data-v="${i}">${d}</button>`).join('')}</div>
    <label class="field">Descuento (%)<input class="input" id="cc-pct" inputmode="decimal" value="${cfg.promoPct}"></label>
    <h2 class="section">Clientes inactivos</h2>
    <label class="field">Días sin venir para considerarlo inactivo<input class="input" id="cc-inact" inputmode="numeric" value="${cfg.inactivoDias}"></label>
    <div class="actions"><button type="button" class="btn primary block" data-act="guardarConfigCrecer">Guardar</button>
    <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
}

Object.assign(ACT, {
  crecerTab(el) { S.crecerTab = el.dataset.v; render(); },
  recargarCrecer() { S.crecerError = ''; render(); cargarCrecer(); },
  inactDias(el) { S.inactDias = Number(el.dataset.v); render(); },
  inactFiltro(el) { S.inactFiltro = el.dataset.v; render(); },
  inactSeg(el) { S.inactSeg = el.dataset.v; render(); },
  inactMsgDefecto(el) {
    if (el.dataset.tipo === 'una') S.inactMsgUna = null; else S.inactMsgFrec = null;
    render();
  },
  promoAud(el) { S.promoAud = el.dataset.v; render(); },
  promoMsgDefecto() { S.promoMsg = mensajePromoPorDefecto(); render(); },
  contactar(el) {
    // El enlace abre WhatsApp; aquí solo se anota el contacto.
    const c = S.crecer && S.crecer.clientes.find((x) => String(x.ID) === String(el.dataset.id));
    if (c) { c.ultimoContacto = new Date().toISOString(); c.motivoContacto = el.dataset.motivo; }
    setTimeout(() => { if (S.view === 'crecer') render(); }, 400);
    api('contacto', { ids: [el.dataset.id], motivo: el.dataset.motivo })
      .catch((e) => toast('No se pudo anotar el contacto: ' + e.message, true));
  },
  configCrecer() { hojaConfigCrecer(); },
  configCrecerPromo() { hojaConfigCrecer([3, 4]); },
  ccDia(el) {
    const d = Number(el.dataset.v);
    const i = S.cfgEdit.dias.indexOf(d);
    if (i >= 0) S.cfgEdit.dias.splice(i, 1); else S.cfgEdit.dias.push(d);
    el.classList.toggle('on');
  },
  async guardarConfigCrecer(el) {
    const datos = {
      fidelidadCada: parseNum(document.getElementById('cc-cada').value),
      fidelidadDesde: document.getElementById('cc-desde').value,
      promoDias: S.cfgEdit.dias.sort(),
      promoPct: parseNum(document.getElementById('cc-pct').value),
      inactivoDias: parseNum(document.getElementById('cc-inact').value),
    };
    await conEspera(el, async () => {
      S.crecer = await api('configCrecer', datos);
      S.promoMsg = null;
      S.inactMsgFrec = null;
      S.inactMsgUna = null;
      cerrarHoja();
      render();
      toast('Configuración guardada ✓');
      sync(true); // actualizar el avance de fidelidad en Nueva orden
    });
  },

  // Nueva orden: premio y promoción
  usarPremio() {
    const d = S.draft;
    d.premio = !d.premio;
    if (d.premio) aplicarPremioBorrador();
    else if (d.premioId && d.sel[d.premioId]) {
      const s = S.data.catalogo.find((x) => String(x.ID) === String(d.premioId));
      d.sel[d.premioId] = { precio: precioConPromo(s), cortesia: false };
      d.premioId = null;
    }
    guardarBorrador(); render();
  },
  aplicarPromo() {
    const d = S.draft;
    d.promo = !d.promo;
    Object.keys(d.sel).forEach((id) => {
      if (d.sel[id].cortesia) return;
      const s = S.data.catalogo.find((x) => String(x.ID) === String(id));
      if (s) d.sel[id].precio = precioConPromo(s);
    });
    guardarBorrador(); render();
  },
});

INP.promoMsg = function (el) { S.promoMsg = el.value; };
INP.inactMsg = function (el) {
  if (el.dataset.tipo === 'una') S.inactMsgUna = el.value;
  else S.inactMsgFrec = el.value;
  const cont = document.getElementById('lista-inactivos');
  if (cont && S.crecer) cont.innerHTML = listaInactivosHTML();
};

function precioConPromo(s) {
  const cfg = cfgCrecer();
  return S.draft.promo && cfg ? r2(s.Precio_USD * (1 - cfg.promoPct / 100)) : s.Precio_USD;
}

/** El premio se aplica al primer lavado elegido (o al servicio más caro). */
function aplicarPremioBorrador() {
  const d = S.draft;
  if (!d.premio || (d.premioId && d.sel[d.premioId])) return;
  const elegidos = Object.keys(d.sel).map((id) => S.data.catalogo.find((x) => String(x.ID) === String(id))).filter(Boolean);
  const lavado = elegidos.find((s) => /lavado/i.test(s.Nombre)) ||
    elegidos.sort((a, b) => b.Precio_USD - a.Precio_USD)[0];
  if (lavado) {
    d.sel[lavado.ID] = { precio: 0, cortesia: true };
    d.premioId = lavado.ID;
  }
}

function bloqueCrecerNueva(c) {
  const cfg = cfgCrecer();
  if (!cfg) return '';
  let html = '';
  if (cfg.fidelidadCada > 0) {
    if (tienePremio(c.ID)) {
      html += `<div class="card mt" style="border-color:var(--ok)"><div class="card-row"><div><div class="name">🎁 Tiene un lavado gratis</div>
        <div class="meta">${S.draft.premio ? (S.draft.premioId ? 'Se aplicará como cortesía en esta orden.' : 'Elija el lavado y se marcará como cortesía.') : 'Completó ' + cfg.fidelidadCada + ' visitas.'}</div></div>
        <button type="button" class="btn small ${S.draft.premio ? 'ok' : ''}" data-act="usarPremio">${S.draft.premio ? 'Usando ✓' : 'Usar ahora'}</button></div></div>`;
    } else if (progresoCliente(c.ID) > 0) {
      html += `<p class="note">⭐ Fidelidad: ${progresoCliente(c.ID)} de ${cfg.fidelidadCada} visitas</p>`;
    }
  }
  if (promoHoy()) {
    html += `<div class="card mt"><div class="card-row"><div><div class="name">🏷️ Hoy hay promoción: −${cfg.promoPct}%</div>
      <div class="meta">${S.draft.promo ? 'Aplicada a los servicios elegidos.' : 'Toque para aplicar el descuento.'}</div></div>
      <button type="button" class="btn small ${S.draft.promo ? 'ok' : ''}" data-act="aplicarPromo">${S.draft.promo ? 'Aplicada ✓' : 'Aplicar'}</button></div></div>`;
  }
  return html;
}

// -----------------------------------------------------------------------------
// COLA DE ENVÍOS: órdenes, cobros y gastos se muestran al instante y se envían
// por detrás. Si la señal falla, se reintentan solos (el código único evita
// duplicados). Si el servidor rechaza uno, se avisa y se recargan los datos.
// -----------------------------------------------------------------------------

function guardarCola() {
  ls.set(K.cola, JSON.stringify(S.cola));
}

function encolar(item) {
  item.idem = item.idem || nuevoCodigo();
  item.creado = Date.now();
  S.cola.push(item);
  guardarCola();
  aplicarOptimista(item);
  pintarSync();
  procesarCola();
}

/** Efecto local de un envío pendiente (se vuelve a aplicar tras cada recarga). */
function aplicarOptimista(it) {
  const e = it.efecto || {};
  if (it.accion === 'crearOrden' && S.data) {
    const lista = S.data.enProceso || (S.data.enProceso = []);
    if (!lista.some((o) => o.ID === e.orden.ID)) lista.push(Object.assign({}, e.orden));
  }
  if (it.accion === 'cobrar' && S.data) {
    const o = (S.data.pendientes || []).find((p) => String(p.ID) === String(e.id));
    if (!o) return; // el servidor ya lo procesó
    if (e.completa) S.data.pendientes = S.data.pendientes.filter((p) => p !== o);
    else {
      o.AbonadoUSD = r2((o.AbonadoUSD || 0) + e.eq);
      o.SaldoUSD = r2(o.TotalUSD - o.AbonadoUSD);
    }
    if (S.data.caja && (!it.datos || !it.datos.Fecha || it.datos.Fecha === hoyISO())) {
      const c = S.data.caja;
      c.cobros++;
      c.cobradoUsd = r2(c.cobradoUsd + e.eq);
      c.pagoMovilBs = r2(c.pagoMovilBs + e.b);
      c.efectivoUsd = r2(c.efectivoUsd + e.u);
    }
  }
  if (it.accion === 'gasto' && S.fin) {
    if (S.fin.movimientos.some((m) => m.ID === e.mov.ID)) return;
    if (S.fin.mes.clave === e.mov.Fecha.slice(0, 7)) {
      S.fin.movimientos.unshift(Object.assign({}, e.mov));
    }
    const afectaSaldo = !S.fin.corte || !e.mov.Fecha || e.mov.Fecha >= S.fin.corte.fecha;
    if (afectaSaldo) {
      const s = S.fin.saldos;
      if (e.mov.Moneda === 'VES') s.bancoBs = r2(s.bancoBs - e.bsTotal);
      else s.efectivoUsd = r2(s.efectivoUsd - e.mov.Monto);
      s.totalUsd = r2(s.totalUsd - e.eqTotal);
    }
    if (S.fin.mes.clave === e.mov.Fecha.slice(0, 7) && e.mov.Tipo === 'EGRESO') {
      S.fin.mes.gastosUsd = r2(S.fin.mes.gastosUsd + e.eqTotal);
      S.fin.mes.gananciaUsd = r2(S.fin.mes.gananciaUsd - e.eqTotal);
    }
  }
}

function reaplicarOptimistas() {
  S.cola.forEach(aplicarOptimista);
}

/** Qué hacer con la respuesta del servidor de cada tipo de envío. */
const AL_CONFIRMAR = {
  crearOrden(r) { aplicarEstado(r.estado); },
  cobrar(r) { aplicarEstado(r.estado); S.lastFull = 0; },
  gasto(r) { aplicarFinanzas(r); },
};

let reintentoCola = null;

async function procesarCola() {
  if (S.enviando || !S.cola.length || !ls.get(K.token)) return;
  S.enviando = true;
  pintarSync();

  try {
    while (S.cola.length) {
      const it = S.cola[0];
      try {
        const r = await api(it.accion, it.datos, it.idem);
        S.cola.shift();
        guardarCola();
        if (AL_CONFIRMAR[it.accion]) AL_CONFIRMAR[it.accion](r);
        reaplicarOptimistas();
        if (S.view === 'hoy' || S.view === 'dinero' || S.view === 'cobranza') render();
      } catch (e) {
        if (e.red || e.auth) {
          // Sin señal (o sesión vencida): se queda en la cola y se reintenta.
          if (!reintentoCola) reintentoCola = setTimeout(() => { reintentoCola = null; procesarCola(); }, 15000);
          break;
        }
        // El servidor lo rechazó: se descarta, se avisa y se recarga la verdad.
        S.cola.shift();
        guardarCola();
        toast('No se pudo guardar ' + it.etiqueta + ': ' + e.message, true);
        S.enviando = false;
        await sync(true, true);
        if (S.view === 'dinero') cargarFinanzas();
        S.enviando = true;
      }
    }
  } finally {
    S.enviando = false;
    pintarSync();
  }
}

window.addEventListener('online', () => procesarCola());

// Tiempos de respuesta (Más → Velocidad).
function registrarTiempo(accion, ms, ok) {
  S.tiempos.unshift({ accion, ms: Math.round(ms), ok, hora: Date.now() });
  S.tiempos = S.tiempos.slice(0, 25);
}

function velocidadHTML() {
  if (!S.tiempos.length) return '<div class="meta">Todavía no hay mediciones. Usa la app un momento y vuelve aquí.</div>';
  const oks = S.tiempos.filter((t) => t.ok);
  const prom = oks.length ? oks.reduce((s, t) => s + t.ms, 0) / oks.length : 0;
  const nombres = {
    bootstrap: 'Cargar todo', estado: 'Actualizar Hoy', finanzas: 'Dinero', crearOrden: 'Registrar orden',
    finalizarOrden: 'Finalizar', cobrar: 'Cobrar', gasto: 'Gasto', crecer: 'Crecer', clienteDetalle: 'Ficha cliente',
  };
  return `<div class="card-row"><span>Promedio</span><b>${(prom / 1000).toFixed(1)} s</b></div>` +
    S.tiempos.slice(0, 8).map((t) => `<div class="card-row meta" style="padding:2px 0"><span>${esc(nombres[t.accion] || t.accion)}</span>
      <span>${t.ok ? (t.ms / 1000).toFixed(1) + ' s' : 'falló'}</span></div>`).join('') +
    `<p class="note">Menos de 2 s es bueno. Si casi todo pasa de 4 s, el problema suele ser la señal.</p>`;
}

// -----------------------------------------------------------------------------
// CUENTAS: otros ingresos, cambio de moneda, préstamos a socios y cierre del día
// -----------------------------------------------------------------------------

Object.assign(HOJAS_FORM, {
  ingreso(f) {
    const pill = (c) => `<button type="button" class="pill ${f.categoria === c ? 'on' : ''}" data-act="fSet" data-k="categoria" data-v="${esc(c)}">${esc(c)}</button>`;
    return `<h3>Registrar ingreso</h3><div class="sub">Dinero que entra y no es un servicio de lavado.</div>
      <div class="pills">${['Venta de producto', 'Otro ingreso'].map(pill).join('')}</div>
      ${monedaHTML()}
      ${campo(f.moneda === 'VES' ? 'Monto (Bs)' : 'Monto ($)', 'monto')}
      ${fechaTasaHTML()}
      ${campo('De quién (opcional)', 'persona', 'autocomplete="off"')}
      ${campo('Nota (opcional)', 'notas', 'autocomplete="off"')}
      ${botonesForm('Guardar ingreso')}`;
  },
  cambio(f) {
    return `<h3>Cambio de moneda</h3>
      <div class="segmented two">
        <button type="button" class="${f.direccion === 'vende' ? 'on' : ''}" data-act="fSet" data-k="direccion" data-v="vende">Vendí dólares</button>
        <button type="button" class="${f.direccion === 'compra' ? 'on' : ''}" data-act="fSet" data-k="direccion" data-v="compra">Compré dólares</button></div>
      <p class="note">${f.direccion === 'vende'
        ? 'Entregaste dólares en efectivo y recibiste bolívares en el banco.'
        : 'Pagaste bolívares desde el banco y recibiste dólares en efectivo.'}</p>
      <div class="row2">${campo(f.direccion === 'vende' ? 'Dólares que entregaste' : 'Dólares que recibiste', 'montoUsd')}
        ${campo(f.direccion === 'vende' ? 'Bs que recibiste' : 'Bs que pagaste', 'montoBs')}</div>
      <label class="field">Fecha<input class="input" type="date" data-ch="fFecha" value="${esc(f.fecha)}" max="${esc(hoyISO())}"></label>
      ${campo('Con quién (opcional)', 'persona', 'autocomplete="off"')}
      ${campo('Nota (opcional)', 'notas', 'autocomplete="off"')}
      ${comisionHTML()}
      ${botonesForm('Guardar cambio')}`;
  },
  socio(f) {
    return `<h3>${f.modo === 'devolver' ? 'Devolución de socio' : 'Préstamo a socio'}</h3>
      <div class="segmented two">
        <button type="button" class="${f.modo === 'prestar' ? 'on' : ''}" data-act="fSet" data-k="modo" data-v="prestar">Le presto</button>
        <button type="button" class="${f.modo === 'devolver' ? 'on' : ''}" data-act="fSet" data-k="modo" data-v="devolver">Me devuelve</button></div>
      ${campo('Socio', 'persona', 'autocomplete="off"')}
      ${monedaHTML()}
      ${campo(f.moneda === 'VES' ? 'Monto (Bs)' : 'Monto ($)', 'monto')}
      ${fechaTasaHTML()}
      ${campo('Nota (opcional)', 'notas', 'autocomplete="off"')}
      ${comisionHTML()}
      ${botonesForm('Guardar')}`;
  },
});

function hojaSocios() {
  S.form = null;
  const lista = (S.fin && S.fin.socios) || [];
  abrirHoja(`<h3>Préstamos a socios</h3>
    <div class="sub">Lo que el negocio le prestó a cada socio y todavía no ha devuelto.</div>
    ${lista.length ? lista.map((s) => `<div class="card">
      <div class="card-row"><div class="name">${esc(s.persona)}</div>
        <span class="badge ${s.deudaUsd > 0 ? 'warn' : 'ok'}">${s.deudaUsd > 0 ? 'Debe ' + usd(s.deudaUsd) : 'A favor ' + usd(-s.deudaUsd)}</span></div>
      <div class="actions">
        <button type="button" class="btn" data-act="hojaSocio" data-modo="prestar" data-p="${esc(s.persona)}">Prestar más</button>
        <button type="button" class="btn ok" data-act="hojaSocio" data-modo="devolver" data-p="${esc(s.persona)}">Devolución</button></div>
    </div>`).join('') : '<div class="empty">No hay préstamos pendientes.</div>'}
    <p class="note">Incluye préstamos anteriores al corte. Si uno ya se devolvió fuera de la app, regístralo como devolución.</p>
    <div class="actions"><button type="button" class="btn primary block" data-act="hojaSocio" data-modo="prestar" data-p="">+ Nuevo préstamo</button>
    <button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

// --- Cierre del día ---

async function abrirCierre(fecha) {
  S.cierreFecha = fecha || hoyISO();
  S.cierreReal = { banco: '', efectivo: '', motivo: '' };
  abrirHoja('<h3>Cierre del día</h3><div class="empty"><span class="spinner"></span></div>');
  try {
    S.cierre = await api('cierre', { fecha: S.cierreFecha });
    pintarCierre();
  } catch (e) {
    abrirHoja(`<h3>Cierre del día</h3><div class="empty">${esc(e.message)}</div>
      <div class="actions"><button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
  }
}

function signo(n, fmt) {
  if (Math.abs(n) < 0.005) return '<span class="muted">—</span>';
  return `<span style="color:var(${n > 0 ? '--ok' : '--text'})">${n > 0 ? '+' : '−'} ${fmt(Math.abs(n))}</span>`;
}

function diferenciaCierreHTML() {
  const c = S.cierre;
  const r = S.cierreReal;
  const fila = (real, calc, fmt, cuenta) => {
    if (r[real] === '') return '';
    const d = r2(parseNum(r[real]) - calc);
    if (isNaN(d)) return '';
    if (Math.abs(d) < 0.01) return `<p class="note check">✓ ${cuenta} cuadra exacto.</p>`;
    return `<p class="note warn">${cuenta}: ${d > 0 ? 'hay ' + fmt(d) + ' de más' : 'faltan ' + fmt(-d)}.</p>`;
  };
  return fila('banco', c.final.bancoBs, bs, 'El banco') + fila('efectivo', c.final.efectivoUsd, usd, 'La caja');
}

function pintarCierre() {
  const c = S.cierre;
  const r = S.cierreReal;
  const esHoy = c.fecha === hoyISO();
  abrirHoja(`<h3>Cierre del día</h3>
    <label class="field">Día<input class="input" type="date" data-ch="cierreFecha" value="${esc(c.fecha)}" min="${esc(c.corte)}" max="${esc(hoyISO())}"></label>
    <div class="card mt" style="padding:6px 12px">
      <div class="hist-row cierre" style="grid-template-columns:1.6fr 1fr 1fr"><span></span><span>Banco</span><span>Efectivo</span></div>
      <div class="hist-row cierre" style="grid-template-columns:1.6fr 1fr 1fr"><span>Al empezar el día</span><span>${bs(c.inicial.bancoBs)}</span><span>${usd(c.inicial.efectivoUsd)}</span></div>
      ${c.grupos.map((g) => `<div class="hist-row cierre" style="grid-template-columns:1.6fr 1fr 1fr"><span>${esc(g.nombre)}</span>
        <span>${signo(g.bancoBs, bs)}</span><span>${signo(g.efectivoUsd, usd)}</span></div>`).join('') ||
        '<div class="hist-row" style="grid-template-columns:1fr"><span class="muted">Sin movimientos este día.</span></div>'}
      <div class="hist-row cierre" style="grid-template-columns:1.6fr 1fr 1fr;font-weight:700"><span>${esHoy ? 'Debería haber ahora' : 'Al cerrar el día'}</span>
        <span>${bs(c.final.bancoBs)}</span><span>${usd(c.final.efectivoUsd)}</span></div>
    </div>
    <h2 class="section">¿Cuánto hay en realidad?</h2>
    <div class="row2">
      <label class="field">Banco (Bs)<input class="input" inputmode="decimal" data-in="cierreReal" data-k="banco" value="${esc(r.banco)}" placeholder="${fmtIn(c.final.bancoBs)}"></label>
      <label class="field">Efectivo ($)<input class="input" inputmode="decimal" data-in="cierreReal" data-k="efectivo" value="${esc(r.efectivo)}" placeholder="${fmtIn(c.final.efectivoUsd)}"></label>
    </div>
    <div id="cierre-dif">${diferenciaCierreHTML()}</div>
    ${esDueno() ? `<label class="field">Motivo del ajuste (opcional)<input class="input" data-in="cierreReal" data-k="motivo" value="${esc(r.motivo)}" placeholder="Ej. comisión no registrada" autocomplete="off"></label>
      <div class="row2 mt">
        <button type="button" class="btn" data-act="ajustarCuenta" data-cuenta="banco">Ajustar banco</button>
        <button type="button" class="btn" data-act="ajustarCuenta" data-cuenta="efectivo">Ajustar efectivo</button></div>
      <p class="note">Ajustar deja el saldo igual al real y anota la diferencia como "Ajuste". Úsalo solo si no encuentras el motivo.</p>` : ''}
    <div class="actions"><button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

Object.assign(ACT, {
  hojaIngreso() { nuevoForm('ingreso', { categoria: 'Venta de producto', monto: '', persona: '', notas: '' }); },
  hojaCambio() { nuevoForm('cambio', { direccion: 'vende', montoUsd: '', montoBs: '', persona: '', notas: '' }); },
  hojaSocios() { hojaSocios(); },
  hojaSocio(el) {
    nuevoForm('socio', { modo: el.dataset.modo, persona: el.dataset.p || '', monto: '', notas: '', volverSocios: true });
  },
  hojaCierre() { abrirCierre(); },
  async ajustarCuenta(el) {
    const cuenta = el.dataset.cuenta;
    const valor = S.cierreReal[cuenta];
    if (valor === '' || isNaN(parseNum(valor))) { toast('Escriba primero cuánto hay en ' + (cuenta === 'banco' ? 'el banco.' : 'la caja.'), true); return; }
    if (!confirm('¿Ajustar ' + (cuenta === 'banco' ? 'el banco' : 'el efectivo') + ' al saldo real?')) return;
    await conEspera(el, async () => {
      const r = await api('ajusteSaldo', { cuenta, saldoReal: parseNum(valor), fecha: S.cierre.fecha, motivo: S.cierreReal.motivo });
      S.cierre = r.cierre;
      S.cierreReal[cuenta] = '';
      pintarCierre();
      toast(Math.abs(r.diferencia) < 0.01 ? 'Ya cuadraba, no hizo falta ajustar' : 'Ajuste registrado ✓');
      cargarFinanzas();
    });
  },
});

INP.cierreReal = function (el) {
  S.cierreReal[el.dataset.k] = el.value;
  const d = document.getElementById('cierre-dif');
  if (d) d.innerHTML = diferenciaCierreHTML();
};

CH.cierreFecha = function (el) { if (el.value) abrirCierre(el.value); };

// -----------------------------------------------------------------------------
// RESPALDO: copia de la hoja en Google Drive (automática cada mes o al momento)
// -----------------------------------------------------------------------------

function pintarRespaldo(info) {
  const u = info.ultimo;
  abrirHoja(`<h3>Respaldo de los datos</h3>
    <div class="sub">Copia completa de tu hoja en Google Drive, carpeta "${esc(info.carpeta)}". Se guardan las últimas 12.</div>
    <div class="card mt">
      <div class="card-row"><span>Último respaldo</span><b>${u ? fechaCorta(u.fecha) + ' · ' + hace(u.fecha) : 'Ninguno todavía'}</b></div>
      <div class="card-row mt"><span>Respaldo mensual</span>
        <span class="badge ${info.mensualActivo ? 'ok' : 'warn'}">${info.mensualActivo ? 'Activo · día 1 de cada mes' : 'Sin activar'}</span></div>
      ${u ? `<a class="btn small block mt" href="${esc(u.url)}" target="_blank" rel="noopener">Abrir el último respaldo</a>` : ''}
    </div>
    ${info.mensualActivo ? '' : '<p class="note warn">Para activarlo, en Apps Script ejecuta una vez la función instalarRespaldoMensual.</p>'}
    <div class="actions">
      <button type="button" class="btn primary block" data-act="respaldarAhora">Hacer respaldo ahora</button>
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

Object.assign(ACT, {
  async hojaRespaldo() {
    abrirHoja('<h3>Respaldo de los datos</h3><div class="empty"><span class="spinner"></span></div>');
    try {
      pintarRespaldo(await api('respaldoInfo'));
    } catch (e) {
      cerrarHoja();
      toast(e.message, true);
    }
  },
  async respaldarAhora(el) {
    await conEspera(el, async () => {
      pintarRespaldo(await api('respaldar', {}, 'resp' + Date.now().toString(36)));
      toast('Respaldo creado ✓');
    });
  },
});

// -----------------------------------------------------------------------------
// EDITAR CLIENTE Y VEHÍCULOS
// -----------------------------------------------------------------------------

Object.assign(ACT, {
  editarCliente(el) {
    const c = clientePorId(el.dataset.id);
    S.codigoHoja = nuevoCodigo();
    abrirHoja(`<h3>Editar cliente</h3>
      <label class="field">Nombre *<input class="input" id="ec-nombre" autocomplete="off" value="${esc(c.Nombre)}"></label>
      <label class="field">Teléfono<input class="input" id="ec-tel" type="tel" inputmode="tel" value="${esc(c.Telefono ? telLocal(c.Telefono) : '')}" placeholder="0414 1234567"></label>
      <label class="field">Notas<textarea class="input" id="ec-notas" placeholder="Opcional">${esc(c.Notas || '')}</textarea></label>
      <p class="note">Las órdenes en proceso y las cotizaciones por cobrar se actualizan con el nombre nuevo. Las ya pagadas conservan el anterior.</p>
      <div class="actions"><button type="button" class="btn primary block" data-act="guardarEdicionCliente" data-id="${c.ID}">Guardar cambios</button>
      <button type="button" class="btn ghost block" data-act="verCliente" data-id="${c.ID}">Cancelar</button></div>`);
  },
  async guardarEdicionCliente(el) {
    const datos = {
      id: el.dataset.id,
      Nombre: document.getElementById('ec-nombre').value,
      Telefono: document.getElementById('ec-tel').value,
      Notas: document.getElementById('ec-notas').value,
    };
    if (!datos.Nombre.trim()) { toast('Escriba el nombre del cliente.', true); return; }
    await conEspera(el, async () => {
      const r = await api('editarCliente', datos, S.codigoHoja);
      actualizarCliente(r.cliente);
      sync(false, true);
      hojaDetalleCliente(r.cliente.ID);
      toast('Cliente actualizado ✓');
    });
  },
  editarVehiculo(el) {
    const c = clientePorId(el.dataset.cliente);
    const v = (c.Vehiculos || []).find((x) => String(x.ID) === String(el.dataset.id));
    S.codigoHoja = nuevoCodigo();
    abrirHoja(`<h3>Editar vehículo</h3><div class="sub">${esc(c.Nombre)}</div>
      <label class="field">Placa<input class="input" id="ev-placa" autocapitalize="characters" autocomplete="off" value="${esc(v.Placa)}"></label>
      <label class="field">Vehículo<input class="input" id="ev-veh" autocomplete="off" value="${esc(v.Vehiculo)}" placeholder="Marca modelo color"></label>
      <div class="actions"><button type="button" class="btn primary block" data-act="guardarVehiculoEditado" data-id="${v.ID}">Guardar cambios</button>
      ${esGerencia() ? `<button type="button" class="btn danger block" data-act="quitarVehiculo" data-id="${v.ID}">Quitar este vehículo</button>` : ''}
      <button type="button" class="btn ghost block" data-act="verCliente" data-id="${c.ID}">Cancelar</button></div>`);
  },
  async guardarVehiculoEditado(el) {
    const datos = { id: el.dataset.id, Placa: document.getElementById('ev-placa').value, Vehiculo: document.getElementById('ev-veh').value };
    if (!datos.Placa.trim() && !datos.Vehiculo.trim()) { toast('Indique la placa o el vehículo.', true); return; }
    await conEspera(el, async () => {
      const r = await api('editarVehiculo', datos, S.codigoHoja);
      actualizarCliente(r.cliente);
      hojaDetalleCliente(r.cliente.ID);
      toast('Vehículo actualizado ✓');
    });
  },
  async quitarVehiculo(el) {
    if (!confirm('¿Quitar este vehículo del cliente? Si tiene órdenes, se conservan en el historial.')) return;
    await conEspera(el, async () => {
      const r = await api('quitarVehiculo', { id: el.dataset.id }, 'qv' + el.dataset.id);
      actualizarCliente(r.cliente);
      hojaDetalleCliente(r.cliente.ID);
      toast('Vehículo quitado');
    });
  },
});

// -----------------------------------------------------------------------------
// EDICIÓN: servicios y precios, datos de pago móvil, vehículo de una orden
// -----------------------------------------------------------------------------

function pintarCatalogo(lista) {
  S.catalogoTodo = lista;
  const fila = (s) => `<div class="list-item" style="cursor:default;${s.Activo ? '' : 'opacity:.55'}">
      <div><div style="font-weight:600">${esc(s.Nombre)}</div><div class="meta">${usd(s.Precio_USD)} · ${esc(s.Tipo)}${s.Activo ? '' : ' · inactivo'}</div></div>
      ${esDueno() ? `<button type="button" class="btn small ghost" data-act="editarServicio" data-id="${s.ID}">Editar</button>` : ''}</div>`;
  abrirHoja(`<h3>Servicios y precios</h3>
    <div class="sub">Lo que aparece al registrar una orden. Cambiar un precio no altera las órdenes anteriores.</div>
    <div class="mt">${lista.filter((s) => s.Activo).map(fila).join('')}</div>
    ${lista.some((s) => !s.Activo) ? '<h2 class="section">Inactivos</h2>' + lista.filter((s) => !s.Activo).map(fila).join('') : ''}
    <div class="actions">
      ${esDueno() ? '<button type="button" class="btn primary block" data-act="editarServicio" data-id="">+ Agregar servicio o producto</button>' : ''}
      <button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

function hojaServicio(s) {
  S.codigoHoja = nuevoCodigo();
  abrirHoja(`<h3>${s ? 'Editar servicio' : 'Nuevo servicio o producto'}</h3>
    <label class="field">Nombre<input class="input" id="sv-nombre" autocomplete="off" value="${esc(s ? s.Nombre : '')}"></label>
    <div class="row2">
      <label class="field">Precio ($)<input class="input" id="sv-precio" inputmode="decimal" value="${s ? fmtIn(s.Precio_USD) : ''}"></label>
      <label class="field">Tipo<select class="input" id="sv-tipo">
        <option value="Servicio" ${!s || s.Tipo === 'Servicio' ? 'selected' : ''}>Servicio</option>
        <option value="Producto" ${s && s.Tipo === 'Producto' ? 'selected' : ''}>Producto</option></select></label>
    </div>
    <label class="field" style="display:flex;align-items:center;gap:10px;font-size:16px;color:var(--text)">
      <input type="checkbox" id="sv-activo" ${!s || s.Activo ? 'checked' : ''} style="width:22px;height:22px"> Activo (aparece al registrar órdenes)</label>
    <div class="actions"><button type="button" class="btn primary block" data-act="guardarServicio" data-id="${s ? s.ID : ''}">Guardar</button>
    <button type="button" class="btn ghost block" data-act="servicios">Volver</button></div>`);
}

function hojaConfigPago() {
  const c = S.data.config || {};
  const pct = S.fin && S.fin.comisionPct != null ? S.fin.comisionPct : 0.3;
  S.codigoHoja = nuevoCodigo();
  abrirHoja(`<h3>Datos de pago móvil</h3><div class="sub">Salen en cada cotización y recordatorio que envías.</div>
    <label class="field">Banco<input class="input" id="cp-banco" autocomplete="off" value="${esc(c.Banco)}"></label>
    <label class="field">Teléfono de pago móvil<input class="input" id="cp-tel" inputmode="tel" value="${esc(c.Telefono_Pago_Movil)}"></label>
    <label class="field">Cédula o RIF<input class="input" id="cp-ced" autocomplete="off" value="${esc(c.Cedula_RIF)}"></label>
    <label class="field">Titular (opcional)<input class="input" id="cp-tit" autocomplete="off" value="${esc(c.Titular)}"></label>
    <label class="field">Comisión del banco por pago móvil (%)<input class="input" id="cp-pct" inputmode="decimal" value="${String(pct).replace('.', ',')}"></label>
    <div class="actions"><button type="button" class="btn primary block" data-act="guardarConfigPago">Guardar</button>
    <button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
}

Object.assign(ACT, {
  async servicios() {
    abrirHoja('<h3>Servicios y precios</h3><div class="empty"><span class="spinner"></span></div>');
    try {
      pintarCatalogo(await api('catalogo'));
    } catch (e) {
      cerrarHoja();
      toast(e.message, true);
    }
  },
  editarServicio(el) {
    hojaServicio(el.dataset.id ? S.catalogoTodo.find((s) => String(s.ID) === String(el.dataset.id)) : null);
  },
  async guardarServicio(el) {
    const datos = {
      ID: el.dataset.id || '',
      Nombre: document.getElementById('sv-nombre').value,
      Precio_USD: parseNum(document.getElementById('sv-precio').value),
      Tipo: document.getElementById('sv-tipo').value,
      Activo: document.getElementById('sv-activo').checked,
    };
    if (!datos.Nombre.trim()) { toast('Escriba el nombre.', true); return; }
    if (isNaN(datos.Precio_USD) || datos.Precio_USD < 0) { toast('Precio no válido.', true); return; }
    await conEspera(el, async () => {
      const r = await api('servicioGuardar', datos, S.codigoHoja);
      S.data.catalogo = r.activos;
      guardarCache();
      pintarCatalogo(r.catalogo);
      toast('Servicio guardado ✓');
    });
  },
  editarConfigPago() { hojaConfigPago(); },
  async guardarConfigPago(el) {
    const datos = {
      Banco: document.getElementById('cp-banco').value,
      Telefono_Pago_Movil: document.getElementById('cp-tel').value,
      Cedula_RIF: document.getElementById('cp-ced').value,
      Titular: document.getElementById('cp-tit').value,
      Comision_PagoMovil_Pct: parseNum(document.getElementById('cp-pct').value),
    };
    await conEspera(el, async () => {
      const r = await api('guardarConfigPago', datos, S.codigoHoja);
      S.data.config = { Banco: r.Banco, Telefono_Pago_Movil: r.Telefono_Pago_Movil, Cedula_RIF: r.Cedula_RIF, Titular: r.Titular };
      if (S.fin) S.fin.comisionPct = r.Comision_PagoMovil_Pct;
      guardarCache();
      cerrarHoja();
      render();
      toast('Datos de pago actualizados ✓');
    });
  },
  cambiarVehiculoOrden(el) {
    const o = buscarOrden(el.dataset.id);
    const c = clientePorId(o.ClienteID);
    const vehiculos = (c && c.Vehiculos) || [];
    abrirHoja(`<h3>Cambiar vehículo</h3><div class="sub">${esc(o.ClienteNombre)} · ahora: ${vehiculoTexto(o) || 'sin vehículo'}</div>
      <div class="pills">${vehiculos.map((v) => `<button type="button" class="pill ${o.Placa === v.Placa && o.Vehiculo === v.Vehiculo ? 'on' : ''}" data-act="elegirVehiculoOrden" data-orden="${o.ID}" data-id="${v.ID}">
        ${esc([v.Vehiculo, v.Placa].filter(Boolean).join(' · ') || 'Vehículo ' + v.ID)}</button>`).join('')}</div>
      <p class="note">¿No está en la lista? Agrégalo primero en Clientes → ${esc(o.ClienteNombre)} → + Agregar vehículo.</p>
      <div class="actions"><button type="button" class="btn ghost block" data-act="cerrarHoja">Cancelar</button></div>`);
  },
  async elegirVehiculoOrden(el) {
    await conEspera(el, async () => {
      const r = await api('cambiarVehiculoOrden', { id: el.dataset.orden, vehiculoId: el.dataset.id }, 'cv' + el.dataset.orden + 'v' + el.dataset.id);
      aplicarEstado(r.estado);
      cerrarHoja();
      render();
      toast('Vehículo cambiado ✓');
    });
  },
});

// -----------------------------------------------------------------------------
// RESÚMENES DIARIO Y MENSUAL (mismos cálculos que la app original)
// -----------------------------------------------------------------------------

function capitalizar(t) {
  const x = String(t || '');
  return x.charAt(0).toUpperCase() + x.slice(1);
}

function montoDoble(usdV, bsV) {
  const partes = [];
  if (usdV) partes.push(usd(usdV));
  if (bsV) partes.push(bs(bsV));
  return partes.join(' + ') || usd(0);
}

function filaDato(label, valor) {
  return `<div class="card-row" style="padding:5px 0"><span class="muted">${label}</span><b>${valor}</b></div>`;
}

function botonesCompartirResumen() {
  return `<div class="row2 mt">
      ${navigator.share ? '<button type="button" class="btn" data-act="compartirResumen">Compartir…</button>' : ''}
      <button type="button" class="btn" data-act="copiarResumen">Copiar texto</button></div>`;
}

async function abrirResumenDiario(fecha) {
  S.resFecha = fecha || hoyISO();
  abrirHoja('<h3>Resumen diario</h3><div class="empty"><span class="spinner"></span></div>');
  try {
    S.resumen = await api('resumenDiario', { fecha: S.resFecha });
    pintarResumenDiario();
  } catch (e) {
    abrirHoja(`<h3>Resumen diario</h3><div class="empty">${esc(e.message)}</div>
      <div class="actions"><button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
  }
}

function pintarResumenDiario() {
  const r = S.resumen;
  const x = r.resumen;
  abrirHoja(`<h3>Resumen diario</h3>
    <label class="field">Día<input class="input" type="date" data-ch="resFecha" value="${esc(r.fecha)}" max="${esc(hoyISO())}"></label>
    <div class="sub mt">${esc(capitalizar(r.fechaTexto))}</div>

    <h2 class="section">Servicios</h2>
    <div class="card">
      ${filaDato('Órdenes recibidas', x.ordenesRecibidas)}
      ${filaDato('Servicios', x.serviciosPrestados)}
      ${filaDato('Órdenes procesadas', x.ordenesProcesadas)}
      ${x.ordenesCortesia || x.serviciosCortesia ? filaDato('Cortesías', x.serviciosCortesia + ' servicio(s)') : ''}
    </div>

    <h2 class="section">Dinero del día</h2>
    <div class="card">
      ${filaDato('Cobrado (' + x.cotizacionesPagadas + ' cotizaciones)', montoDoble(x.pagosUsd, x.pagosBs))}
      ${x.cobrosCxc ? filaDato('Deudas anteriores cobradas', montoDoble(x.cobrosCxcUsd, x.cobrosCxcBs)) : ''}
      ${filaDato('Gastos (' + x.egresosOperativos + ')', montoDoble(x.egresosUsd, x.egresosBs))}
      ${x.otrasSalidas ? filaDato('Otras salidas (retiros, préstamos, cambios)', montoDoble(x.otrasSalidasUsd, x.otrasSalidasBs)) : ''}
    </div>

    ${r.ordenesRecibidas.length ? '<h2 class="section">Órdenes recibidas</h2>' + r.ordenesRecibidas.map((o) => `
      <div class="list-item" style="cursor:default"><div><div style="font-weight:600">${esc(o.cliente)}</div>
        <div class="meta">${esc(o.vehiculo || '')}${o.vehiculo ? ' · ' : ''}${esc(o.servicios.map((s) => s.nombre).join(', '))}</div>
        <div class="meta">${esc(o.numero || 'sin número')} · ${esc(o.estado)}</div></div>
        <b>${usd(o.totalUsd)}</b></div>`).join('') : ''}

    ${r.pagos.length ? '<h2 class="section">Pagos recibidos</h2>' + r.pagos.map((p) => `
      <div class="list-item" style="cursor:default"><div><div style="font-weight:600">${esc(p.cliente)}</div>
        <div class="meta">${esc(p.numero)}${p.referencias.length ? ' · ref. ' + esc(p.referencias.join(', ')) : ''}</div></div>
        <b style="text-align:right">${montoDoble(p.efectivoUsd + p.otrosUsd, p.pagoMovilBs + p.otrosBs)}</b></div>`).join('') : ''}

    ${r.egresos.length ? '<h2 class="section">Gastos</h2>' + r.egresos.map((g) => `
      <div class="list-item" style="cursor:default"><div><div style="font-weight:600">${esc(g.categoria)}</div>
        <div class="meta">${esc(g.persona || g.notas || '')}</div></div><b>${montoDoble(g.usd, g.bs)}</b></div>`).join('') : ''}

    ${r.otrasSalidas.length ? '<h2 class="section">Otras salidas</h2>' + r.otrasSalidas.map((g) => `
      <div class="list-item" style="cursor:default"><div><div style="font-weight:600">${esc(g.categoria || g.tipo)}</div>
        <div class="meta">${esc(g.persona || '')}</div></div><b>${montoDoble(g.usd, g.bs)}</b></div>`).join('') : ''}

    ${botonesCompartirResumen()}
    <div class="actions"><button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

async function abrirResumenMensual(mes) {
  S.resMes = mes || hoyISO().slice(0, 7);
  abrirHoja('<h3>Resumen mensual</h3><div class="empty"><span class="spinner"></span></div>');
  try {
    S.resumen = await api('resumenMensual', { mes: S.resMes });
    pintarResumenMensual();
  } catch (e) {
    abrirHoja(`<h3>Resumen mensual</h3><div class="empty">${esc(e.message)}</div>
      <div class="actions"><button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
  }
}

function pintarResumenMensual() {
  const r = S.resumen;
  const x = r.resumen;
  const esActual = r.mes >= hoyISO().slice(0, 7);
  abrirHoja(`<h3>Resumen mensual</h3>
    <div class="month-nav" style="margin-top:8px"><button type="button" class="btn small" data-act="resMesCambio" data-d="-1" aria-label="Mes anterior">‹</button>
      <b>${esc(capitalizar(r.mesTexto))}</b>
      <button type="button" class="btn small" data-act="resMesCambio" data-d="1" ${esActual ? 'disabled' : ''} aria-label="Mes siguiente">›</button></div>

    <div class="kpis">
      <div class="kpi"><div class="label">Servicios</div><div class="value">${x.serviciosPrestados}</div><div class="hint">${x.ordenesRecibidas} órdenes · ${x.diasConActividad} días</div></div>
      <div class="kpi"><div class="label">Cotizaciones pagadas</div><div class="value">${x.cotizacionesPagadas}</div>${x.ordenesCortesia ? `<div class="hint">${x.ordenesCortesia} cortesía(s)</div>` : ''}</div>
      <div class="kpi wide"><div class="label">Cobrado</div><div class="value" style="font-size:19px">${montoDoble(x.pagosUsd, x.pagosBs)}</div>
        ${x.cobrosCxc ? `<div class="hint">+ deudas anteriores: ${montoDoble(x.cobrosCxcUsd, x.cobrosCxcBs)}</div>` : ''}</div>
      <div class="kpi wide"><div class="label">Gastos (${x.egresosOperativos})</div><div class="value" style="font-size:19px">${montoDoble(x.egresosUsd, x.egresosBs)}</div>
        ${x.otrasSalidas ? `<div class="hint">Otras salidas: ${montoDoble(x.otrasSalidasUsd, x.otrasSalidasBs)}</div>` : ''}</div>
    </div>
    <p class="note">Montos en la moneda en que entraron o salieron. Para la ganancia en dólares, mira Dinero.</p>

    ${r.servicios.length ? '<h2 class="section">Servicios del mes</h2><div class="card" style="padding:6px 12px">' + r.servicios.map((s) => `
      <div class="hist-row cierre" style="grid-template-columns:2fr .7fr 1fr"><span>${esc(s.nombre)}</span><span>${s.cantidad}${s.cortesias ? ' (' + s.cortesias + ' cort.)' : ''}</span><span>${usd(s.importeUsd)}</span></div>`).join('') + '</div>' : ''}

    ${r.egresosPorCategoria.length ? '<h2 class="section">Gastos por categoría</h2><div class="card" style="padding:6px 12px">' + r.egresosPorCategoria.map((g) => `
      <div class="hist-row cierre" style="grid-template-columns:1.6fr 1fr"><span>${esc(g.categoria)} (${g.movimientos})</span><span>${montoDoble(g.usd, g.bs)}</span></div>`).join('') + '</div>' : ''}

    ${r.dias.length ? '<h2 class="section">Día por día</h2>' + r.dias.slice().reverse().map((d) => `
      <button type="button" class="list-item" data-act="resDia" data-f="${esc(d.fecha)}"><div><div style="font-weight:600">${esc(capitalizar(d.fechaTexto))}</div>
        <div class="meta">${d.ordenesRecibidas} órdenes · cobrado ${montoDoble(d.pagosUsd, d.pagosBs)}${d.egresosOperativos ? ' · gastos ' + montoDoble(d.egresosUsd, d.egresosBs) : ''}</div></div>
        <span class="meta">›</span></button>`).join('') : '<div class="empty">Sin actividad este mes.</div>'}

    ${botonesCompartirResumen()}
    <div class="actions"><button type="button" class="btn ghost block" data-act="cerrarHoja">Cerrar</button></div>`);
}

Object.assign(ACT, {
  resumenDiario() { abrirResumenDiario(); },
  resumenMensual() { abrirResumenMensual(); },
  resDia(el) { abrirResumenDiario(el.dataset.f); },
  resMesCambio(el) {
    const [y, m] = S.resMes.split('-').map(Number);
    const d = new Date(y, m - 1 + Number(el.dataset.d), 1);
    abrirResumenMensual(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
  },
  compartirResumen() {
    navigator.share({ text: S.resumen.texto }).catch(() => { /* cancelado */ });
  },
  copiarResumen() {
    navigator.clipboard.writeText(S.resumen.texto).then(() => toast('Resumen copiado'), () => toast('No se pudo copiar', true));
  },
});

CH.resFecha = function (el) { if (el.value) abrirResumenDiario(el.value); };

// -----------------------------------------------------------------------------
// VARIOS VEHÍCULOS DE UN MISMO CLIENTE: una orden por vehículo, un solo aviso
// -----------------------------------------------------------------------------

function lotesBorrador() {
  return S.draft.lotes || (S.draft.lotes = []);
}

function totalLote(sel) {
  return Object.values(sel).reduce((s, x) => s + (x.cortesia ? 0 : Number(x.precio) || 0), 0);
}

function nombreVehiculo(c, id) {
  const v = ((c && c.Vehiculos) || []).find((x) => String(x.ID) === String(id));
  return v ? [v.Vehiculo, v.Placa].filter(Boolean).join(' · ') || 'Vehículo ' + v.ID : 'Vehículo';
}

function lotesHTML(c) {
  const lotes = lotesBorrador();
  if (!lotes.length) return '';
  return '<h2 class="section">Vehículos ya agregados</h2>' + lotes.map((l, i) => `
    <div class="card" style="padding:10px 12px"><div class="card-row">
      <div><div style="font-weight:600">🚗 ${esc(nombreVehiculo(c, l.vehiculoId))}</div>
        <div class="meta">${Object.keys(l.sel).map((id) => {
          const s = S.data.catalogo.find((x) => String(x.ID) === String(id));
          return esc(s ? s.Nombre : 'Servicio') + (l.sel[id].cortesia ? ' (cortesía)' : '');
        }).join(', ')}</div></div>
      <div style="display:flex;align-items:center;gap:6px"><b>${usd(totalLote(l.sel))}</b>
        <button type="button" class="btn small ghost danger" data-act="quitarLote" data-i="${i}" aria-label="Quitar">✕</button></div>
    </div></div>`).join('') + '<h2 class="section">Siguiente vehículo</h2>';
}

/** Lotes listos para registrar: los guardados más el vehículo actual (si está completo). */
function lotesParaRegistrar() {
  const d = S.draft;
  const lotes = lotesBorrador().slice();
  if (d.vehiculoId && Object.keys(d.sel).length) {
    lotes.push({ vehiculoId: d.vehiculoId, sel: d.sel, premioId: d.premio && d.premioId && d.sel[d.premioId] ? d.premioId : null });
  }
  return lotes;
}

function textoAvisoVarios(cliente, items, tasa) {
  const cfg = S.data.config || {};
  const total = r2(items.reduce((s, it) => s + it.r.totalUsd, 0));
  const bloques = items.map((it) => {
    const lineas = (it.orden.Servicios || []).map((s) => '• ' + s.Nombre + ': ' + (s.Cortesia ? 'Cortesía' : '$' + Number(s.Precio_USD || 0).toFixed(2)));
    return '🚗 ' + ([it.orden.Vehiculo, it.orden.Placa ? '(' + it.orden.Placa + ')' : ''].filter(Boolean).join(' ') || 'Vehículo') +
      ' — Cotización ' + it.r.numero + '\n' + lineas.join('\n') + '\nSubtotal: $' + it.r.totalUsd.toFixed(2);
  });
  const fid = cfgCrecer();
  const conPromo = Boolean(fid && fid.promoPct > 0 && fid.promoDias.length && total > 0 &&
    items.some((it) => /promoci[oó]n\s*[−-]\s*\d/i.test(it.orden.Notas || '')));
  const lineaPromo = conPromo
    ? '🏷️ Promoción del día: hoy cuenta con ' + fid.promoPct + ' % de descuento (ya incluido en este monto), vigente todos los ' + listaDias(fid.promoDias) + '.\n\n'
    : '';
  const usoPremio = items.some((it) => /lavado gratis por fidelidad/i.test(it.orden.Notas || ''));
  const pagados = items.filter((it) => it.r.totalUsd > 0 && !it.r.esCortesia).length;
  let lineaFid = '';
  if (fid && fid.fidelidadCada) {
    if (usoPremio) {
      lineaFid = '🎁 Se aplicó su lavado gratis por fidelidad. ¡Gracias por preferirnos!\n\n';
    } else if (pagados > 0) {
      const lleva = Math.min(progresoCliente(cliente.ID) + pagados, fid.fidelidadCada);
      lineaFid = '⭐ Programa de fidelidad: con estos servicios lleva ' + lleva + ' de ' + fid.fidelidadCada +
        '. ¡Al completar ' + fid.fidelidadCada + ', su siguiente lavado es gratis!\n\n';
    }
  }
  return '¡Hola, Sr(a). ' + String(cliente.Nombre).trim() + '!\n' +
    'Le informamos que sus ' + items.length + ' vehículos ya están listos y relucientes.\n\n' +
    bloques.join('\n\n') + '\n\n' +
    (total > 0
      ? 'Total a pagar: $' + total.toFixed(2) + (tasa ? ' (o ' + (total * tasa).toFixed(2) + ' Bs a la tasa BCV de hoy: ' + Number(tasa).toFixed(2) + ')' : '') + '\n\n' +
        '💳 Datos para Pago Móvil:\n* Banco: ' + cfg.Banco + '\n* Teléfono: ' + cfg.Telefono_Pago_Movil + '\n* RIF/Cédula: ' + cfg.Cedula_RIF + '\n\n' +
        'Nota: De realizar el pago en un día distinto a hoy, el monto en bolívares se actualizará según la tasa BCV vigente.\n\n'
      : 'Estos servicios han sido realizados como cortesía.\n\n') +
    lineaPromo +
    lineaFid +
    '¡Agradecemos mucho su confianza! Lo esperamos en Autolavado Burbujas.';
}

/** Barra en Hoy para clientes con 2 o más vehículos en proceso. */
function barrasVariosHTML(enProceso) {
  const porCliente = {};
  enProceso.filter((o) => !o.Pendiente).forEach((o) => {
    (porCliente[o.ClienteID] = porCliente[o.ClienteID] || []).push(o);
  });
  return Object.values(porCliente).filter((l) => l.length > 1).map((l) => `
    <div class="card" style="border-color:var(--brand)"><div class="card-row">
      <div><div class="name">${esc(l[0].ClienteNombre)}</div><div class="meta">${l.length} vehículos en proceso · ${usd(l.reduce((s, o) => s + o.TotalUSD, 0))}</div></div>
      <button type="button" class="btn primary small" data-act="finalizarTodos" data-ids="${l.map((o) => o.ID).join(',')}">Finalizar todos y avisar</button>
    </div></div>`).join('');
}

Object.assign(ACT, {
  otroVehiculo() {
    const d = S.draft;
    if (!d.vehiculoId || !Object.keys(d.sel).length) { toast('Elija el vehículo y al menos un servicio.', true); return; }
    lotesBorrador().push({ vehiculoId: d.vehiculoId, sel: d.sel, premioId: d.premio && d.premioId && d.sel[d.premioId] ? d.premioId : null });
    if (d.premioId && d.sel[d.premioId]) { d.premio = false; d.premioId = null; }
    d.vehiculoId = null;
    d.sel = {};
    guardarBorrador();
    render();
    window.scrollTo(0, 0);
    toast('Vehículo agregado. Elija el siguiente.');
  },
  quitarLote(el) {
    lotesBorrador().splice(Number(el.dataset.i), 1);
    guardarBorrador();
    render();
  },
  async finalizarTodos(el) {
    const ids = el.dataset.ids.split(',');
    const ordenes = ids.map((id) => buscarOrden(id)).filter(Boolean);
    const cliente = clientePorId(ordenes[0].ClienteID) || { ID: ordenes[0].ClienteID, Nombre: ordenes[0].ClienteNombre, Telefono: '' };
    el.disabled = true;
    const items = [];
    try {
      for (const o of ordenes) {
        el.innerHTML = '<span class="spinner"></span> ' + (items.length + 1) + ' de ' + ordenes.length;
        const r = await api('finalizarOrden', { id: o.ID }, 'fin' + o.ID);
        aplicarEstado(r.estado);
        items.push({ orden: o, r });
      }
    } catch (e) {
      render();
      toast('Se finalizaron ' + items.length + ' de ' + ordenes.length + '. ' + e.message, true);
      if (!items.length) return;
    }
    render();
    const tasa = items[0].r.tasa || tasaHoy();
    const total = r2(items.reduce((s, it) => s + it.r.totalUsd, 0));
    S.finalizado = {
      numero: items.map((it) => it.r.numero).join(', '),
      texto: textoAvisoVarios(cliente, items, tasa),
      telefonoWa: items[0].r.telefonoWa || telWa(cliente.Telefono),
      totalUsd: total,
      totalBs: tasa ? total * tasa : 0,
      esCortesia: total <= 0,
      clienteId: cliente.ID,
      varios: true,
    };
    hojaFinalizado(S.finalizado, items.length + ' cotizaciones listas · ' + cliente.Nombre);
  },
});

// -----------------------------------------------------------------------------
// Inicio
// -----------------------------------------------------------------------------

(function iniciar() {
  S.data = ls.json(K.cache, null);
  normalizarPendientes(S.data);
  S.draft = Object.assign(borradorVacio(), ls.json(K.draft, {}));
  S.fin = ls.json(K.fin, null);
  S.cola = ls.json(K.cola, []);
  reaplicarOptimistas();
  S.finMes = S.fin ? S.fin.mes.clave : '';
  render();
  if (ls.get(K.url) && ls.get(K.token)) {
    procesarCola();
    sync(true);
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => { /* sin modo sin conexión */ });
  }
})();
