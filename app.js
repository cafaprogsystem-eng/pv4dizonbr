/* صفحة البوابة: مسح QR بالكاميرا، تأكيد من الشيت، وشغل من غير نت.
 * المرجع هو الشيت (Apps Script). القائمة في الموبايل فيها hash الكود بس، مش الكود نفسه. */
'use strict';
if (window.top !== window.self) { document.documentElement.textContent = ''; throw new Error('framed'); }   // ما تتفتح جوّا صفحة تانية
const $ = s => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
  del(k) { localStorage.removeItem(k); },
};
const TEST = /[?&]test\b/.test(location.search);
const NOCAM = /[?&]nocam\b/.test(location.search);
const WAIT_MS = 2500;        // أقصى انتظار لرد الشيت قبل ما نعتبرها "بدون اتصال"
const POLL_MS = 2500;        // تحديث اللي دخلو من الموبايلات التانية
const LIST_MS = 3 * 60e3;    // تحديث القائمة (أسماء الحجوزات الجديدة)
const SAME_CODE_MS = 5000;   // نفس الكود قدام الكاميرا ما يتقري تاني

// ---------------------------------------------------------------- رابط الإعداد (#api=...)
(function readSetupLink() {
  const m = location.hash.match(/api=([^&]+)/);
  if (!m) return;
  let u = ''; try { u = decodeURIComponent(m[1]); } catch (e) { }
  const prod = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u);
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[\w/.-]*$/.test(u);
  if (prod || local) {
    if (LS.get('g_api', '') !== u) { ['g_tok', 'g_list', 'g_ent', 'g_v'].forEach(LS.del); }
    LS.set('g_api', u);
  }
  history.replaceState(null, '', location.pathname + location.search);   // الرابط ما يفضل ظاهر
})();

const S = {
  api: LS.get('g_api', ''), tok: LS.get('g_tok', ''), who: LS.get('g_who', ''),
  list: LS.get('g_list', null), ent: LS.get('g_ent', {}), v: LS.get('g_v', ''),
  queue: LS.get('g_queue', []), dups: LS.get('g_dups', 0),
  byHash: new Map(), total: 0, online: false, lat: 0, fails: 0,
  showing: false, last: { code: '', t: 0 }, det: null, polling: false, flushing: false, started: false,
};

// ---------------------------------------------------------------- أدوات
const norm = c => String(c == null ? '' : c).trim().toUpperCase().replace(/\s+/g, '');
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
async function hash(code) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
const pad = n => String(n).padStart(2, '0');
const hms = d => pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
function ar12(t) {   // '20:05:12' -> '8:05 م'
  const m = String(t || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return String(t || '');
  const h = Number(m[1]);
  return ((h + 11) % 12 + 1) + ':' + m[2] + (h < 12 ? ' ص' : ' م');
}
function show(id) {
  ['noapi', 'login', 'pick', 'ready', 'scan'].forEach(s => { $('#' + s).hidden = s !== id; });
}

// ---------------------------------------------------------------- الكلام مع الشيت
async function call(a, body, ms) {
  if (!S.api) throw { kind: 'noapi' };
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms || 10000), t0 = performance.now();
  let j;
  try {
    const r = await fetch(S.api, {
      method: 'POST', body: JSON.stringify(Object.assign({ a: a, token: S.tok }, body || {})),
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: ctl.signal, cache: 'no-store', credentials: 'omit', redirect: 'follow',
    });
    j = await r.json();
  } catch (e) {
    S.fails++; setOnline(false);
    throw { kind: 'net' };
  } finally { clearTimeout(timer); }
  S.lat = performance.now() - t0; S.fails = 0; setOnline(true);
  if (!j.ok && j.err === 'auth') { logout('الدخول انتهى. اكتب الـPIN تاني.'); throw { kind: 'auth' }; }
  return j;
}

function setOnline(v) { if (S.online !== v) { S.online = v; } renderBar(); }
window.addEventListener('offline', () => setOnline(false));
window.addEventListener('online', () => { poll(); });

// ---------------------------------------------------------------- القائمة
function useList(L) {
  S.list = L;
  S.byHash = new Map(L.tickets.map(t => [t[0], t]));
  S.total = L.tickets.length;
  $('#testBanner').hidden = !L.test;
}
async function loadList(quiet) {
  try {
    const L = await call('list', {}, 20000);
    if (!L.ok) throw { kind: 'server', err: L.err };
    useList({ tickets: L.tickets, tiers: L.tiers, tv: L.tv || '', title: L.title, test: L.test, at: Date.now() });
    LS.set('g_list', S.list);
    S.ent = L.ent || {}; S.v = L.v || ''; LS.set('g_ent', S.ent); LS.set('g_v', S.v);
    renderBar();
    return true;
  } catch (e) {
    if (e.kind === 'auth') return false;
    if (S.list) { if (!quiet) useList(S.list); return true; }   // القائمة المحفوظة (من غير نت)
    return false;
  }
}

function entered(serial) {
  if (S.ent[serial]) return S.ent[serial];
  const q = S.queue.find(x => x.serial === serial);
  return q ? [hms(new Date(q.t)), q.who + ' (بدون اتصال)'] : null;
}
function enteredCount() {
  const set = new Set(Object.keys(S.ent));
  S.queue.forEach(q => set.add(q.serial));
  return set.size;
}

// ---------------------------------------------------------------- شريط الحالة
function renderBar() {
  if (!$('#stNet')) return;
  $('#stWho').textContent = S.who || '';
  const n = S.queue.length, el = $('#stNet');
  if (S.online) {
    el.className = 'on';
    el.textContent = 'متصل' + (S.lat ? ' · ' + (S.lat / 1000).toFixed(1) + 'ث' : '') + (n ? ' - ' + n + ' مسحة بترفع' : '');
  } else {
    el.className = 'off';
    el.textContent = 'غير متصل' + (n ? ' - ' + n + ' مسحة مستنية رفع' : '');
  }
  $('#stCount').textContent = 'دخلو ' + enteredCount() + '/' + (S.total || '…');
  const d = $('#dupBanner');
  d.hidden = !S.dups;
  d.textContent = S.dups ? '⚠️ ' + S.dups + ' تذكرة اتمسحت مرتين وهي بدون اتصال: اتسجلت في الشيت (عمود تكرار)' : '';
}

// ---------------------------------------------------------------- الصوت والاهتزاز
let AC = null;
function unlockAudio() {
  try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { }
}
// الفئة الأولى: نغمتين طالعات. الفئة الثانية: تلاتة نقرات. من غير نت: نفس نغمة الفئة + نقرة واطية في الآخر
const SOUND = {
  ok1: [[880, .11], [1320, .24]],
  ok2: [[1046, .07], [1046, .07], [1046, .12]],
  used: [[196, .75, 'square']],
  invalid: [[311, .12, 'square'], [311, .12, 'square'], [311, .12, 'square']],
};
SOUND.offline1 = SOUND.ok1.concat([[523, .14, 'triangle']]);
SOUND.offline2 = SOUND.ok2.concat([[523, .14, 'triangle']]);
const VIB = { ok1: [90], ok2: [70, 70, 70, 70, 70], offline1: [90, 80, 40], offline2: [70, 70, 70, 70, 70, 80, 40], used: [600], invalid: [160, 80, 160, 80, 160] };
function feedback(kind) {
  try { if (navigator.vibrate && VIB[kind]) navigator.vibrate(VIB[kind]); } catch (e) { }
  if (!AC || !SOUND[kind]) return;
  let t = AC.currentTime + 0.01;
  SOUND[kind].forEach(([f, d, type]) => {
    const o = AC.createOscillator(), g = AC.createGain();
    o.type = type || 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g); g.connect(AC.destination); o.start(t); o.stop(t + d + 0.03);
    t += d + 0.05;
  });
}

// ---------------------------------------------------------------- شاشة النتيجة
let hideTimer = null;
function result(kind, o) {
  o = o || {};
  const el = $('#res'), T = {
    ok: ['✓', 'دخول ✓'], offline: ['✓', 'دخول ✓ (بدون اتصال)'], used: ['⛔', 'مستخدمة'], invalid: ['✕', 'تذكرة غير صالحة'], wait: ['…', 'بنتأكد…'],
  }[kind];
  el.className = kind;
  $('#resIco').textContent = T[0];
  $('#resTitle').textContent = T[1];
  $('#resSerial').textContent = o.serial || '';
  $('#resSub').textContent = o.sub || '';
  // شريط الفئة: لونه = لون الأسورة
  const ti = o.tier && kind !== 'invalid' && kind !== 'wait' ? tierInfo(o.tier) : null, band = $('#resBand');
  band.hidden = !ti;
  if (ti) {
    band.style.background = ti.color; band.style.color = ti.ink;
    band.className = kind === 'used' ? 'small' : '';
    $('#resTier').textContent = ti.name + ' - ' + ti.price;
    $('#resBandTxt').textContent = ti.band;
  }
  el.hidden = false;
  S.showing = true;
  clearTimeout(hideTimer);
  if (kind === 'wait') return;
  feedback((kind === 'ok' || kind === 'offline') ? kind + (o.tier === 2 ? '2' : '1') : kind);
  hideTimer = setTimeout(hideResult, kind === 'ok' ? 2600 : kind === 'offline' ? 3000 : 4500);
}
function hideResult() {
  clearTimeout(hideTimer);
  if ($('#res').className === 'wait') return;
  $('#res').hidden = true;
  S.showing = false;
}
$('#res').addEventListener('click', hideResult);

const TIER_DEFAULT = { 1: { name: 'الفئة الأولى', price: 750, band: 'أسورة ذهبي', color: '#E2B04A', ink: '#241a00' }, 2: { name: 'الفئة الثانية', price: 500, band: 'أسورة أزرق', color: '#1E6FD0', ink: '#ffffff' } };
function tierInfo(t) {
  const x = S.list && S.list.tiers && S.list.tiers[t];
  return x && typeof x === 'object' ? x : (TIER_DEFAULT[t] || null);
}
function usedSub(first) { return first ? 'دخلت الساعة ' + ar12(first[0]) + (first[1] ? ' من ' + first[1] : '') : ''; }

// ---------------------------------------------------------------- المسحة
async function onCode(raw) {
  const code = norm(raw);
  if (!code || S.showing || !S.list) return;
  const now = Date.now();
  if (code === S.last.code && now - S.last.t < SAME_CODE_MS) return;
  S.last = { code: code, t: now };
  const tk = S.byHash.get(await hash(code));

  if (!tk) {   // مش من التذاكر (الأكواد ما بتتغيّر، فالرفض من الموبايل مضمون)
    result('invalid', { sub: code.length > 24 ? '' : code });
    logOnly(code, 'invalid');
    return;
  }
  const serial = tk[1], info = { serial: serial, tier: tk[3] };
  const first = entered(serial);
  if (first) {
    result('used', Object.assign(info, { sub: usedSub(first) }));
    logOnly(code, 'used');
    return;
  }
  const sid = uuid();
  if (navigator.onLine === false || S.fails >= 3) return offlineEntry(code, sid, tk);
  result('wait', info);
  try {
    const r = await call('scan', { code: code, sid: sid }, WAIT_MS);
    if (!r.ok) throw { kind: 'server' };
    S.showing = false;
    if (r.res === 'ok') {
      S.ent[serial] = [hms(new Date()), S.who]; LS.set('g_ent', S.ent);
      result('ok', { serial: serial, tier: r.tier || tk[3] });
    } else if (r.res === 'used') {
      if (r.first) { S.ent[serial] = r.first; LS.set('g_ent', S.ent); }
      result('used', { serial: serial, tier: r.tier || tk[3], sub: usedSub(r.first) });
    } else {
      result('invalid', { serial: serial });
    }
  } catch (e) {
    S.showing = false;
    if (e.kind === 'auth') { $('#res').hidden = true; return; }
    offlineEntry(code, sid, tk);
  }
  renderBar();
}

/** من غير نت: القائمة المحلية تقول صالحة -> دخول (أصفر)، والمسحة تتحفظ لحدي ما النت يرجع */
function offlineEntry(code, sid, tk) {
  S.queue.push({ sid: sid, code: code, t: Date.now(), serial: tk[1], who: S.who });
  LS.set('g_queue', S.queue);
  S.showing = false;
  result('offline', { serial: tk[1], tier: tk[3], sub: 'المسحة متحفظة في الموبايل، وبتترفع للشيت أول ما النت يرجع.' });
  renderBar();
}

function logOnly(code, why) {
  if (!S.online) return;
  call('scan', { code: code, sid: uuid(), logOnly: true, why: why }, 8000).catch(() => { });
}

// ---------------------------------------------------------------- تحديث ورفع
async function poll() {
  if (S.polling || !S.tok) return;
  S.polling = true;
  try {
    const r = await call('poll', { v: S.v, q: S.queue.length }, 6000);
    if (r.ok && !r.same && r.ent) { S.ent = r.ent; S.v = r.v; LS.set('g_ent', S.ent); LS.set('g_v', S.v); }
    if (r.ok && r.tv && S.list && r.tv !== S.list.tv) await loadList(true);   // حدود الفئات اتغيّرت
    if (S.queue.length) await flush();
  } catch (e) { } finally { S.polling = false; renderBar(); }
}

async function flush() {
  if (S.flushing || !S.queue.length) return;
  S.flushing = true;
  try {
    const batch = S.queue.slice(0, 50);
    const r = await call('sync', { items: batch.map(q => ({ sid: q.sid, code: q.code, t: q.t, who: q.who })) }, 20000);
    if (r.ok && r.results) {
      const done = new Set(r.results.map(x => x.sid));
      const dup = r.results.filter(x => x.res === 'dup').length;
      r.results.forEach(x => { const q = batch.find(b => b.sid === x.sid); if (q && (x.res === 'ok' || x.res === 'dup') && !S.ent[q.serial]) S.ent[q.serial] = [hms(new Date(q.t)), q.who]; });
      S.queue = S.queue.filter(q => !done.has(q.sid));
      LS.set('g_queue', S.queue); LS.set('g_ent', S.ent);
      if (dup) { S.dups += dup; LS.set('g_dups', S.dups); feedback('used'); }
    }
  } catch (e) { } finally { S.flushing = false; renderBar(); }
}

// ---------------------------------------------------------------- الكاميرا
let jsQRp = null;
function loadJsQR() {
  if (window.jsQR) return Promise.resolve();
  jsQRp = jsQRp || new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
    s.crossOrigin = 'anonymous';
    s.onload = ok; s.onerror = () => { jsQRp = null; bad(new Error('jsqr')); };
    document.head.appendChild(s);
  });
  return jsQRp;
}
const canvas = document.createElement('canvas'), ctx2d = canvas.getContext('2d', { willReadFrequently: true });
async function detect(v) {
  if (S.det) {
    const c = await S.det.detect(v);
    return c && c.length ? c[0].rawValue : '';
  }
  if (!window.jsQR || !v.videoWidth) return '';
  const k = Math.min(1, 800 / Math.max(v.videoWidth, v.videoHeight));
  canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k);
  ctx2d.drawImage(v, 0, 0, canvas.width, canvas.height);
  const img = ctx2d.getImageData(0, 0, canvas.width, canvas.height);
  const r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
  return r ? r.data : '';
}
async function startCamera() {
  const v = $('#video');
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  v.srcObject = stream;
  await v.play().catch(() => { });
  if ('BarcodeDetector' in window) {
    try { const f = await BarcodeDetector.getSupportedFormats(); if (f.indexOf('qr_code') >= 0) S.det = new BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { }
  }
  if (!S.det) await loadJsQR();
  (function loop() {
    setTimeout(async () => {
      if (!S.showing && v.readyState >= 2) { try { const c = await detect(v); if (c) await onCode(c); } catch (e) { } }
      loop();
    }, S.det ? 120 : 160);
  })();
}

let wake = null;
async function keepAwake() { try { if (navigator.wakeLock && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen'); } catch (e) { } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.started) { keepAwake(); poll(); } });

// ---------------------------------------------------------------- الدخول
function logout(msg) {
  S.tok = ''; LS.del('g_tok');
  S.started = false;
  const v = $('#video'); if (v.srcObject) { v.srcObject.getTracks().forEach(t => t.stop()); v.srcObject = null; }
  $('#res').hidden = true; S.showing = false;
  show('login');
  $('#loginErr').textContent = msg || '';
  $('#pin').value = '';
}

const ERR = { pin: 'الـPIN غلط', locked: 'محاولات غلط كتير. الدخول مقفول ربع ساعة، كلّم المنظّم.', nopin: 'المنظّم لسه ما ضبط الـPIN', busy: 'الشيت مشغول، جرّب تاني', server: 'مشكلة في الشيت، جرّب تاني' };
let pinCache = '';
$('#loginForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  unlockAudio();
  const pin = $('#pin').value.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).trim();
  if (!pin) return;
  $('#loginBtn').disabled = true; $('#loginErr').textContent = '';
  try {
    const r = await call('login', { pin: pin }, 15000);
    if (!r.ok) { $('#loginErr').textContent = ERR[r.err] || 'ما نفع'; return; }
    if (r.role === 'admin' && !r.needScanner) { $('#loginErr').textContent = 'دا PIN لوحة المنظّم. للمسح استعمل PIN الماسحين.'; return; }
    pinCache = pin;
    const list = $('#pickList'); list.textContent = '';
    r.scanners.forEach(name => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
      b.onclick = () => pickScanner(name);
      list.appendChild(b);
    });
    show('pick');
  } catch (e) {
    $('#loginErr').textContent = e.kind === 'net' ? 'ما في نت. أول دخول محتاج نت.' : 'ما نفع';
  } finally { $('#loginBtn').disabled = false; }
});

async function pickScanner(name) {
  $('#pickErr').textContent = '';
  try {
    const r = await call('login', { pin: pinCache, scanner: name }, 15000);
    if (!r.ok || !r.token) { $('#pickErr').textContent = ERR[r.err] || 'ما نفع'; return; }
    pinCache = '';
    S.tok = r.token; S.who = r.scanner;
    LS.set('g_tok', S.tok); LS.set('g_who', S.who);
    toReady();
  } catch (e) { $('#pickErr').textContent = e.kind === 'net' ? 'ما في نت' : 'ما نفع'; }
}

async function toReady() {
  show('ready');
  $('#readyWho').textContent = S.who;
  $('#readyInfo').textContent = 'بنحمّل التذاكر…';
  $('#readyErr').textContent = '';
  $('#startBtn').disabled = true;
  const info = () => {
    $('#readyInfo').textContent = S.total + ' تذكرة جاهزة' + (S.online ? '' : ' (القائمة المحفوظة في الموبايل)') + (S.queue.length ? ' · ' + S.queue.length + ' مسحة مستنية رفع' : '');
    $('#startBtn').disabled = false;
  };
  if (S.list) {   // في قائمة محفوظة: جاهزين على طول، والتحديث في الخلفية (عشان النت البطيء ما يأخّر)
    useList(S.list); info();
    loadList(true).then(ok => { if (ok && !S.started && S.tok) info(); });
    return;
  }
  const ok = await loadList();
  if (!S.tok) return;
  if (!ok) { $('#readyInfo').textContent = ''; $('#readyErr').textContent = 'ما قدرنا نحمّل التذاكر. أول مرة محتاجة نت. جرّب تاني.'; setTimeout(() => { if (!S.started && S.tok) toReady(); }, 4000); return; }
  info();
}

$('#startBtn').addEventListener('click', async () => {
  unlockAudio();
  feedback('ok');
  show('scan');
  S.started = true;
  renderBar();
  keepAwake();
  if (!NOCAM) {
    try { await startCamera(); } catch (e) {
      $('#hint').textContent = e && e.message === 'jsqr' ? 'محتاجين نت أول مرة عشان قارئ الـQR يتحمّل' : 'ما قدرنا نفتح الكاميرا: اسمح للصفحة تستعمل الكاميرا من إعدادات المتصفح';
    }
  }
});
$('#logoutBtn').addEventListener('click', () => { if (confirm('تخرج؟ (المسحات المستنية بتفضل في الموبايل)')) logout(''); });
$('#logoutBtn2').addEventListener('click', () => logout(''));
$('#reloadBtn').addEventListener('click', async () => { $('#hint').textContent = 'بنحدّث…'; const ok = await loadList(true); $('#hint').textContent = ok && S.online ? 'القائمة اتحدّثت ✓' : 'ما في نت، شغالين بالقائمة المحفوظة'; });

// ---------------------------------------------------------------- البداية
setInterval(() => { if (S.started) poll(); }, POLL_MS);
setInterval(() => { if (S.started && S.online) loadList(true); }, LIST_MS);
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => { });
if (TEST) window.__gate = { scan: raw => onCode(raw), state: S, poll: poll, flush: flush, hide: hideResult };

if (!S.api) show('noapi');
else if (!S.tok) show('login');
else toReady();
