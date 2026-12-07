/* لوحة المنظّم: بتتحدّث كل 10 ثواني. PIN المنظّم بس. */
'use strict';
if (window.top !== window.self) { document.documentElement.textContent = ''; throw new Error('framed'); }   // ما تتفتح جوّا صفحة تانية
const $ = s => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
  del(k) { localStorage.removeItem(k); },
};
(function () {
  const m = location.hash.match(/api=([^&]+)/);
  if (!m) return;
  let u = ''; try { u = decodeURIComponent(m[1]); } catch (e) { }
  if (/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[\w/.-]*$/.test(u)) {
    if (LS.get('g_api', '') !== u) LS.del('g_atok');
    LS.set('g_api', u);
  }
  history.replaceState(null, '', location.pathname + location.search);
})();
let API = LS.get('g_api', ''), TOK = LS.get('g_atok', ''), timer = null, lastOk = 0;

async function call(a, body) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(API, { method: 'POST', body: JSON.stringify(Object.assign({ a: a, token: TOK }, body || {})), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: ctl.signal, cache: 'no-store', credentials: 'omit' });
    return await r.json();
  } finally { clearTimeout(t); }
}
const ar12 = t => { const m = String(t || '').match(/(\d{1,2}):(\d{2})/); if (!m) return String(t || ''); const h = +m[1]; return ((h + 11) % 12 + 1) + ':' + m[2] + (h < 12 ? ' ص' : ' م'); };
function rows(table, head, data) {
  table.textContent = '';
  const tr = document.createElement('tr');
  head.forEach(h => { const th = document.createElement('th'); th.textContent = h; tr.appendChild(th); });
  table.appendChild(tr);
  data.forEach(r => {
    const row = document.createElement('tr');
    r.forEach(c => { const td = document.createElement('td'); if (c && typeof c === 'object') { td.textContent = c.t; if (c.cls) td.className = c.cls; } else td.textContent = c == null ? '' : c; row.appendChild(td); });
    table.appendChild(row);
  });
}

function render(s) {
  $('#title').textContent = 'لوحة المنظّم · ' + s.title;
  $('#tb').hidden = !s.test;
  $('#inside').textContent = s.inside;
  $('#of').textContent = 'من ' + s.total + ' دخلو';
  $('#pbar').style.width = (s.total ? 100 * s.inside / s.total : 0) + '%';
  const tb = $('#tierCards'); tb.textContent = '';
  Object.keys(s.tiers).forEach(k => {
    const T = s.tiers[k], c = document.createElement('div'), h = document.createElement('div'), big = document.createElement('div'), sm = document.createElement('div'), pr = document.createElement('div'), bar = document.createElement('i');
    c.className = 'tcard'; h.className = 'th'; h.style.background = T.color; h.style.color = T.ink;
    h.textContent = T.name + ' - ' + T.price + ' · ' + T.band;
    big.className = 'tn'; big.textContent = T.in + ' من ' + T.total;
    sm.className = 'ts'; sm.textContent = 'آخر ربع ساعة: ' + T.last15 + (T.from ? ' · ' + T.from + ' لحدي ' + T.to : '');
    pr.className = 'prog'; bar.style.width = (T.total ? 100 * T.in / T.total : 0) + '%'; bar.style.background = T.color; pr.appendChild(bar);
    c.append(h, big, pr, sm); tb.appendChild(c);
  });
  rows($('#scanners'), ['الماسح', 'دخّل', 'آخر اتصال', 'مستنية رفع'], s.devices.map(d => {
    const sec = d[1];
    const seen = sec == null ? { t: 'ما اتصل', cls: 'empty' } : sec < 15 ? { t: 'متصل', cls: 'ok' } : { t: 'قبل ' + (sec < 120 ? sec + ' ث' : Math.round(sec / 60) + ' د'), cls: sec < 120 ? 'warn' : 'bad' };
    return [d[0], s.perScanner[d[0]] || 0, seen, d[2] ? { t: d[2], cls: 'warn' } : 0];
  }));
  const b = $('#buckets'); b.textContent = '';
  const max = Math.max(1, ...s.buckets.map(x => x[1])), tc = k => (s.tiers[k] || {}).color || '#e2b65a';
  if (!s.buckets.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'لسه ما في زول دخل'; b.appendChild(p); }
  s.buckets.forEach(([k, n]) => {
    const d = document.createElement('div'), em = document.createElement('em'), bar = document.createElement('b'), sp = document.createElement('span');
    em.textContent = n; bar.style.height = (100 * n / max) + '%'; sp.textContent = ar12(k);
    const x = s.buckets.find(q => q[0] === k) || [];
    bar.style.background = 'linear-gradient(to top,' + tc(1) + ' 0 ' + (n ? 100 * (x[2] || 0) / n : 0) + '%,' + tc(2) + ' 0 100%)';
    d.append(em, bar, sp); b.appendChild(d);
  });
  rows($('#last'), ['الوقت', 'التذكرة', 'الفئة', 'الماسح', 'النتيجة'], s.last.map(r => [ar12(r[0]), { t: r[1], cls: 'ltr' }, r[5] && s.tiers[r[5]] ? { t: s.tiers[r[5]].price, cls: 'tier' + r[5] } : '', r[2],
    { t: r[3] + (r[4] ? ' (بدون اتصال)' : ''), cls: /دخول/.test(r[3]) ? 'ok' : /مكرر/.test(r[3]) ? 'warn' : 'bad' }]));
  const dd = $('#dups'); dd.textContent = '';
  if (!s.dups.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'ما في ✓'; dd.appendChild(p); }
  else { const t = document.createElement('table'); rows(t, ['التذكرة', 'الفئة', 'التفاصيل'], s.dups.map(x => [{ t: x[0], cls: 'ltr' }, s.tiers[x[1]] ? s.tiers[x[1]].price : '', x[2]])); dd.appendChild(t); }
  $('#rej').textContent = 'مسحات اترفضت (مستخدمة أو غير صالحة) في آخر 300 مسحة: ' + s.rejected;
}

async function tick() {
  try {
    const s = await call('stats');
    if (!s.ok) { if (s.err === 'auth') return out('الدخول انتهى'); throw new Error(s.err); }
    render(s); lastOk = Date.now();
    $('#upd').className = 'upd'; $('#upd').textContent = 'آخر تحديث ' + ar12(s.now) + ' · كل 10 ثواني';
  } catch (e) {
    $('#upd').className = 'upd off';
    $('#upd').textContent = 'ما قدرنا نحدّث' + (lastOk ? ' (آخر تحديث قبل ' + Math.round((Date.now() - lastOk) / 1000) + ' ث)' : '');
  }
}
function start() { $('#login').hidden = true; $('#dash').hidden = false; tick(); clearInterval(timer); timer = setInterval(tick, 10000); }
function out(msg) { TOK = ''; LS.del('g_atok'); clearInterval(timer); $('#dash').hidden = true; $('#login').hidden = false; $('#loginErr').textContent = msg || ''; }

$('#loginForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  $('#loginBtn').disabled = true; $('#loginErr').textContent = '';
  try {
    const pin = $('#pin').value.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).trim();
    const r = await call('login', { pin: pin });
    if (!r.ok || r.role !== 'admin' || !r.token) { $('#loginErr').textContent = r.err === 'locked' ? 'محاولات غلط كتير، استنى ربع ساعة' : 'الـPIN غلط (دا مكان PIN المنظّم)'; return; }
    TOK = r.token; LS.set('g_atok', TOK); $('#pin').value = ''; start();
  } catch (e) { $('#loginErr').textContent = 'ما في نت'; } finally { $('#loginBtn').disabled = false; }
});
$('#out').addEventListener('click', () => out(''));

if (!API) $('#noapi').hidden = false;
else if (!TOK) $('#login').hidden = false;
else start();
