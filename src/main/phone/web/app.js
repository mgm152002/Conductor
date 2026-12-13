/* Conductor on your phone. Plain JavaScript, no external requests. */
'use strict';
const $ = (s, e = document) => e.querySelector(s);
const $$ = (s, e = document) => [...e.querySelectorAll(s)];
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* optional */ } }, del(k) { try { localStorage.removeItem(k); } catch { /* optional */ } } };
const buzz = (ms = 8) => { try { navigator.vibrate?.(ms); } catch { /* optional */ } };

const svg = (d) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + d + '</svg>';
const ICON = {
  chat: svg('<path d="M4 5h16v11H9l-5 4z"/>'),
  work: svg('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 9h8M8 13h5"/>'),
  agents: svg('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.6 3-6 7-6s7 2.4 7 6"/>'),
  inbox: svg('<path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5l1 3h6l1-3h5"/>'),
  usage: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  more: svg('<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>'),
  dots: svg('<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>'),
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  right: svg('<path d="M9 6l6 6-6 6"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  send: svg('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/></svg>',
  clip: svg('<path d="M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.2 17.2a1.7 1.7 0 0 1-2.4-2.4L14 7.6"/>'),
  eye: svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  down: svg('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  chev: svg('<path d="M6 9l6 6 6-6"/>'),
  undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
  cpu: svg('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>'),
  filter: svg('<path d="M3 5h18l-7 8v6l-4-2v-4z"/>'),
  folder: svg('<path d="M3 6h6l2 2h10v11H3z"/>'),
  copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>'),
  brain: svg('<path d="M9.5 4a3.5 3.5 0 0 0-3.3 4.7A3.2 3.2 0 0 0 5 11.2a3.3 3.3 0 0 0 1.4 2.7 3 3 0 0 0 2.6 4.6h1V4zM14.5 4a3.5 3.5 0 0 1 3.3 4.7 3.2 3.2 0 0 1 1.2 2.5 3.3 3.3 0 0 1-1.4 2.7 3 3 0 0 1-2.6 4.6h-1V4z"/>'),
  users: svg('<circle cx="9" cy="8" r="3"/><path d="M3 19c0-3 2.5-5 6-5s6 2 6 5"/><circle cx="17" cy="9" r="2.2"/><path d="M16.5 14.3c2.5.4 4.5 2 4.5 4.7"/>'),
  shield: svg('<path d="M12 3l7 3v6c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6z"/>'),
  fork: svg('<circle cx="6" cy="5" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="12" cy="19" r="2"/><path d="M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7M12 12v5"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  retry: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
  play: svg('<path d="M7 5l12 7-12 7z"/>'),
  flow: svg('<rect x="3" y="3" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/><path d="M6.5 9v3a3 3 0 0 0 3 3h4.5"/>'),
  book: svg('<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5M8 7h7"/>'),
  brain: svg('<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3h0a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3h0a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/>'),
  cap: svg('<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2 9 2 12 0v-5M22 9v6"/>'),
  bolt: svg('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'),
  phone: svg('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
  link: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  spark: svg('<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>'),
  steer: svg('<path d="M4 12h12M12 6l6 6-6 6"/>'),
  queue: svg('<path d="M4 6h16M4 12h16M4 18h10"/>'),
  space: svg('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  palette: svg('<path d="M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-.9-.7-1.3-.7-2.1 0-.9.7-1.5 1.6-1.5H17a4 4 0 0 0 4-4c0-4.4-4-8.8-9-8.8z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: svg('<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>'),
  expand: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  minus: svg('<path d="M5 12h14"/>'),
  table: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/>'),
  signout: svg('<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>'),
};
const eq = '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>';

// ---- appearance ------------------------------------------------------------------
// Like Settings > Appearance on the Mac: a colour scheme (follow the phone,
// or force light or dark) and a theme (Graphite or a built-in palette). The
// Mac sends the palettes with the page; the choice is kept on this phone.
const THEMES = (() => { try { return JSON.parse($('#themes')?.textContent || '[]'); } catch { return []; } })();
const look = { scheme: ls.get('cp.scheme') || 'system', theme: ls.get('cp.theme') || 'graphite' };
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => look.scheme === 'dark' || (look.scheme === 'system' && darkMq.matches);
function applyLook(animate) {
  const root = document.documentElement; const dark = isDark();
  if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) { root.classList.add('theming'); setTimeout(() => root.classList.remove('theming'), 360); }
  root.classList.toggle('dark', dark);
  for (const name of [...root.style]) if (name.startsWith('--')) root.style.removeProperty(name);
  const theme = THEMES.find((t) => t.id === look.theme) || THEMES[0];
  if (theme) for (const [k, v] of Object.entries(theme[dark ? 'dark' : 'light'].vars)) root.style.setProperty('--' + k, v);
  const meta = $('meta[name=theme-color]'); if (meta) meta.content = getComputedStyle(root).getPropertyValue('--chrome').trim() || (dark ? '#000000' : '#fcfcfd');
}
darkMq.addEventListener?.('change', () => { applyLook(true); S.sig = {}; if (S.view.t === 'appearance') paintList(); else refresh(); });
applyLook();

// ---- network --------------------------------------------------------------------
let token = ls.get('conductor.phone');
async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({ error: 'The Mac sent an unexpected reply.' }));
  if (r.status === 401 && token) { token = null; ls.del('conductor.phone'); S.view = { t: 'tab' }; paint(); }
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
}
const rpc = async (channel, payload) => { const j = await post('/api/rpc', { channel, payload }); if (!j.ok) throw new Error(j.error || 'Failed'); return j.value; };
const api = async (path, body) => (await post(path, body)).value;
const soft = (p, fallback) => p.catch(() => fallback);
async function upload(file) {
  const r = await fetch('/api/upload?name=' + encodeURIComponent(file.name || 'photo.jpg') + '&type=' + encodeURIComponent(file.type || 'application/octet-stream'), { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/octet-stream' }, body: file });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.error || 'Upload failed.');
  return j.value;
}

// ---- state ----------------------------------------------------------------------
const S = {
  tab: ls.get('cp.tab') || 'work', view: { t: 'tab' }, stack: [],
  work: null, agents: [], cli: [], groups: [], usage: null, range: '7d', approvals: [], questions: [], projects: [],
  suggestions: [], resume: [], inboxAt: 0, spaces: null, space: ls.get('cp.space') || '', usageView: 'overview', limits: null, limitsAt: 0,
  active: null, flows: null, workflows: null, skills: null, memory: { q: '', layer: '', hits: null }, learning: null,
  shut: { settled: true, snoozed: true }, sig: {}, chat: null, drafts: {}, chats: null, project: ls.get('cp.filter') || '',
};
const TABS = ['work', 'chat', 'agents', 'inbox', 'more'];
const TITLE = { work: 'Work', chat: 'Chat', agents: 'Agents', inbox: 'Inbox', more: 'More' };
if (!TABS.includes(S.tab)) S.tab = 'work';

function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 45) return 'now'; if (s < 3600) return Math.round(s / 60) + 'm'; if (s < 86400) return Math.round(s / 3600) + 'h';
  return Math.round(s / 86400) + 'd';
}
const when = (iso) => iso ? new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
const WORKING = ['CREATED', 'CONTEXT_LOADING', 'PLANNING', 'RUNNING', 'VERIFYING'];
const isLiveActive = (t) => WORKING.includes(t.state) || t.state === 'WAITING_FOR_APPROVAL';
const FAILED = ['FAILED', 'BLOCKED', 'RECOVERABLE_INTERRUPTION', 'CANCELLED'];
const tone = (state) => WORKING.includes(state) ? 'work' : state === 'WAITING_FOR_APPROVAL' ? 'wait' : state === 'COMPLETED' ? 'done' : FAILED.includes(state) ? 'err' : '';
const STATE_LABEL = { CREATED: 'Starting', CONTEXT_LOADING: 'Loading context', PLANNING: 'Planning', RUNNING: 'Working', VERIFYING: 'Verifying', WAITING_FOR_APPROVAL: 'Needs approval', COMPLETED: 'Done', FAILED: 'Failed', BLOCKED: 'Blocked', RECOVERABLE_INTERRUPTION: 'Interrupted', CANCELLED: 'Stopped' };
const stateLabel = (s) => STATE_LABEL[s] || String(s || '').toLowerCase().replace(/_/g, ' ');
const fmt = (n) => n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n || 0));
const money = (r) => r && r.costUsd !== undefined ? '$' + (r.costUsd >= 100 ? r.costUsd.toFixed(0) : r.costUsd.toFixed(2)) : '—';
const pct = (x) => Math.round((x || 0) * 100) + '%';
const dur = (ms) => !ms ? '—' : ms < 60000 ? Math.round(ms / 1000) + 's' : Math.round(ms / 60000) + 'm';
const ico = (name, cls = '') => '<span class="ico ' + cls + '">' + ICON[name] + '</span>';
function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  return m + 'm ' + (s % 60) + 's';
}
function working(label, sinceIso, detail) {
  const started = sinceIso ? Date.parse(sinceIso) : 0;
  const elapsed = started > 0 ? formatElapsed(Date.now() - started) : '';
  const text = label && label !== 'Thinking'
    ? (elapsed ? 'Working for ' + elapsed : label + '…')
    : (elapsed && Date.now() - started > 2000 ? 'Working for ' + elapsed : 'Thinking…');
  return '<div class="working" role="status"' + (started > 0 ? ' data-since="' + started + '" data-wlabel="' + esc(label || 'Thinking') + '"' : '') + '><span class="wico" aria-hidden="true">' + ICON.brain + '</span><span class="shimmer">' + esc(text) + '</span>' + (detail ? '<span class="wdetail">' + esc(detail) + '</span>' : '') + '</div>';
}
const emptyHtml = (icon, title, text, button) => '<div class="empty">' + (icon ? ico(icon) : '') + '<b>' + esc(title) + '</b>' + (text ? '<span>' + text + '</span>' : '') + (button || '') + '</div>';

// Live 1-second timer for T3-style "Working for 12s" rows.
setInterval(() => {
  for (const el of $$('.working[data-since]')) {
    const started = Number(el.dataset.since);
    if (!started) continue;
    const sh = $('.shimmer', el);
    if (!sh) continue;
    const elapsed = formatElapsed(Date.now() - started);
    sh.textContent = Date.now() - started > 1500 ? 'Working for ' + elapsed : 'Thinking…';
  }
}, 1000);

// ---- tiny markdown ----------------------------------------------------------------
function inline(s) {
  return esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<i>$2</i>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
}
/** Conductor's own fenced blocks, as the phone shows them; null for ordinary code. */
function fenceHtml(lang, body) {
  // Charts arrive already drawn by the Mac (a base64 SVG); only that exact shape becomes an image.
  if (lang === 'conductor-image' && /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(body.trim())) return '<img class="chart" alt="Chart" src="' + body.trim() + '">';
  if (lang === 'conductor-note') return '<p class="fnote">' + esc(body) + '</p>';
  // Charts and diagrams the Mac registered: a sandboxed frame it draws.
  if (lang === 'conductor-visual') { const [id, kind] = body.trim().split(/\s+/); if (/^[0-9a-f]{40}$/.test(id || '')) return vizHtml(id, kind === 'chart' || kind === 'mermaid' ? kind : 'html'); }
  if (lang === 'conductor-drawing') return '<div class="viz drawing">' + working(body.trim() === 'chart' ? 'Drawing the chart' : 'Drawing the diagram') + '</div>';
  if (lang === 'conductor-table') return tableHtml(body.trim());
  return null;
}
/** A code block as the Mac shows it: the language over the code, plus Copy. */
function codeBlock(lang, body) {
  return '<div class="cb"><div class="cbh"><span>' + esc(lang || 'code') + '</span><button data-act="copy" data-i="' + indexOf(COPIES, body) + '" aria-label="Copy code">' + ICON.copy + '</button></div><pre><code>' + esc(body) + '</code></pre></div>';
}
function artifactCard(raw) {
  const kind = (/"kind"\s*:\s*"(\w+)"/.exec(raw) || [])[1] || 'file';
  const title = (/"fileName"\s*:\s*"([^"]+)"/.exec(raw) || /"title"\s*:\s*"([^"]+)"/.exec(raw) || [])[1] || (KIND_LABEL[kind] || 'File');
  return fileCard({ raw }, title, KIND_LABEL[kind] || 'File');
}
/**
 * A reply the Mac rendered (micromark + GFM, as its own chat does), made
 * ready for the phone: Conductor's fences become charts, diagrams, notes and
 * file cards; code gets its header; tables scroll sideways; links open in a
 * new tab; images the page can't load become links.
 */
function richHtml(html, text) {
  const box = document.createElement('template'); box.innerHTML = html;
  const root = box.content;
  // An artifact block still being written has no closing fence yet: hide it until it does.
  const closed = new Set([...String(text).matchAll(/```artifact[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1].replace(/\n$/, '')));
  const swap = (el, markup) => { const t = document.createElement('template'); t.innerHTML = markup; el.replaceWith(t.content); };
  for (const code of [...root.querySelectorAll('pre > code')]) {
    const lang = (/(?:^|\s)language-(\S+)/.exec(code.className) || [])[1] || '';
    const body = code.textContent.replace(/\n$/, '');
    swap(code.parentElement, lang === 'artifact' ? (closed.has(body) ? artifactCard(body) : '') : fenceHtml(lang, body) ?? codeBlock(lang, body));
  }
  for (const a of [...root.querySelectorAll('a')]) {
    const href = a.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    else { const span = document.createElement('span'); span.className = 'lnk'; span.title = href; span.append(...a.childNodes); a.replaceWith(span); }
  }
  for (const img of [...root.querySelectorAll('img')]) {
    const src = img.getAttribute('src') || '';
    if (/^data:image\//.test(src)) continue;
    const a = document.createElement('a'); a.textContent = img.alt || src; if (/^https?:\/\//i.test(src)) { a.href = src; a.target = '_blank'; a.rel = 'noopener noreferrer'; } img.replaceWith(a);
  }
  // Task lists, tagged the way remark-gfm tags them on the Mac.
  for (const box of [...root.querySelectorAll('li > input[type=checkbox]:first-child')]) { box.parentElement.classList.add('task-list-item'); box.parentElement.parentElement.classList.add('contains-task-list'); }
  for (const table of [...root.querySelectorAll('table')]) { const wrap = document.createElement('div'); wrap.className = 'mdt'; table.replaceWith(wrap); wrap.append(table); }
  const out = document.createElement('div'); out.append(root);
  return out.innerHTML.trim() ? '<div class="md">' + out.innerHTML + '</div>' : '';
}
function md(text) {
  const out = []; let list = null;
  const close = () => { if (list) { out.push('</' + list + '>'); list = null; } };
  const parts = String(text).split(/```/);
  parts.forEach((part, i) => {
    if (i % 2) {
      close();
      const lang = (/^[^\n]*/.exec(part) || [''])[0].trim();
      const body = part.replace(/^[^\n]*\n/, '').replace(/\n$/, '');
      out.push(fenceHtml(lang, body) ?? codeBlock(lang, body));
      return;
    }
    for (const line of part.split('\n')) {
      let m;
      if ((m = /^\s*[-*•]\s+(.*)/.exec(line))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push('<li>' + inline(m[1]) + '</li>'); }
      else if ((m = /^\s*\d+[.)]\s+(.*)/.exec(line))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push('<li>' + inline(m[1]) + '</li>'); }
      else if ((m = /^#{1,6}\s+(.*)/.exec(line))) { close(); out.push('<h4>' + inline(m[1]) + '</h4>'); }
      else if ((m = /^>\s?(.*)/.exec(line))) { close(); out.push('<blockquote>' + inline(m[1]) + '</blockquote>'); }
      else if (line.trim() === '') close();
      else { close(); out.push('<p>' + inline(line) + '</p>'); }
    }
  });
  close();
  return '<div class="md">' + out.join('') + '</div>';
}

// ---- charts and diagrams ----------------------------------------------------------------
// Each frame reports its content height by message (it is sandboxed to an
// opaque origin); heights are remembered so a repaint keeps the same size.
const VIZH = {};
const vizSrc = (id) => '/v/' + id + '?d=' + (isDark() ? 1 : 0);
const VIZ_LABEL = { chart: 'Chart', mermaid: 'Diagram', html: 'Visual' };
function vizHtml(id, kind) {
  const h = VIZH[id] || (kind === 'chart' ? 300 : 220);
  return '<figure class="viz" data-kind="' + kind + '"><iframe data-viz="' + id + '" sandbox="allow-scripts" src="' + vizSrc(id) + '" title="' + VIZ_LABEL[kind] + '" loading="lazy" style="height:' + h + 'px"></iframe>'
    + '<figcaption><button data-act="vizfull" data-id="' + id + '" data-k="' + kind + '">' + ICON.expand + 'Full screen</button></figcaption></figure>';
}
function tableHtml(b64) {
  let t; try { t = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))); } catch { return ''; }
  if (!t || !Array.isArray(t.header) || !Array.isArray(t.rows) || !t.rows.length) return '';
  return '<details class="ctable"><summary>' + ICON.right + 'Show data · ' + t.rows.length + ' rows</summary><div class="tw"><table><thead><tr>' + t.header.map((x) => '<th scope="col">' + esc(x) + '</th>').join('') + '</tr></thead><tbody>'
    + t.rows.map((r) => '<tr>' + r.map((x, i) => i ? '<td>' + esc(x) + '</td>' : '<th scope="row">' + esc(x) + '</th>').join('') + '</tr>').join('') + '</tbody></table></div></details>';
}
addEventListener('message', (e) => {
  const d = e.data; if (!d || typeof d.cv !== 'string' || typeof d.h !== 'number' || !Number.isFinite(d.h)) return;
  const f = $$('iframe[data-viz]').find((x) => x.contentWindow === e.source); if (!f || f.dataset.viz !== d.cv) return;
  const h = Math.max(40, Math.min(f.dataset.full ? 8000 : 1400, Math.round(d.h)));
  if (!f.dataset.full) VIZH[d.cv] = h;
  if (f.style.height !== h + 'px') f.style.height = h + 'px';
});
function vizFull(id, kind) {
  $('.vizfull')?.remove();
  const el = document.createElement('div'); el.className = 'vizfull'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', VIZ_LABEL[kind]);
  el.innerHTML = '<header><button class="ib" data-z="close" aria-label="Close">' + ICON.x + '</button><b>' + VIZ_LABEL[kind] + '</b><button class="ib" data-z="out" aria-label="Zoom out">' + ICON.minus + '</button><span class="zl">100%</span><button class="ib" data-z="in" aria-label="Zoom in">' + ICON.plus + '</button></header>'
    + '<div class="vbody"><iframe data-viz="' + id + '" data-full="1" sandbox="allow-scripts" src="' + vizSrc(id) + '" title="' + VIZ_LABEL[kind] + '" style="height:' + (VIZH[id] || 320) + 'px"></iframe></div>';
  let zoom = 1; const f = $('iframe', el);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-z]'); if (!b) return;
    if (b.dataset.z === 'close') { el.classList.add('out'); setTimeout(() => el.remove(), 140); return; }
    zoom = Math.min(4, Math.max(1, zoom + (b.dataset.z === 'in' ? 0.5 : -0.5))); buzz(4);
    f.style.width = zoom * 100 + '%'; $('.zl', el).textContent = Math.round(zoom * 100) + '%';
  });
  document.body.appendChild(el);
}

// ---- files the agent made --------------------------------------------------------------
// A file reaches the phone two ways: stored with the task (a hand-back or an
// output), or as an ```artifact block in the reply, which the Mac turns into
// the real file on request. Both show as a card that opens a preview or
// downloads the file.
const FILES = []; // what each card refers to, by index
const KIND_LABEL = { pdf: 'PDF', document: 'Word document', presentation: 'Presentation', video: 'Video', markdown: 'Markdown file', zip: 'Zip archive', file: 'File' };
const indexOf = (list, ref) => { const key = JSON.stringify(ref); let i = list.findIndex((f) => JSON.stringify(f) === key); if (i < 0) i = list.push(ref) - 1; return i; };
function fileCard(ref, name, sub) {
  // The same file keeps the same index, so a repaint of an unchanged chat is identical.
  const i = indexOf(FILES, ref);
  return '<div class="fcard"><div class="ficon">' + ICON.folder + '</div><div class="fmeta"><b>' + esc(name) + '</b><span>' + esc(sub) + '</span></div>'
    + '<button class="fbtn" data-file="' + i + '" data-do="view">View</button><button class="fbtn" data-file="' + i + '" data-do="save" aria-label="Download ' + esc(name) + '">' + ICON.down + '</button></div>';
}
const bytesLabel = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
/** A reply's text with its artifact blocks cut out, and a card for each one. */
/**
 * A reply as HTML: the Mac's rendering when it sent one, else the phone's own
 * small parser. Artifact blocks become file cards; stored files follow.
 */
function agentBody(text, files, html) {
  const stored = (files || []).map((f) => fileCard({ taskId: f.taskId, artifactId: f.id }, f.name, f.sizeBytes !== undefined ? bytesLabel(f.sizeBytes) : (f.mimeType || 'File'))).join('');
  if (typeof html === 'string') return richHtml(html, text) + stored;
  const cards = [];
  const stripped = String(text).replace(/```artifact[^\n]*\n([\s\S]*?)```/g, (_all, raw) => { cards.push(artifactCard(raw)); return ''; })
    .replace(/```artifact[\s\S]*$/, ''); // a block still being written
  return (stripped.trim() ? md(stripped) : '') + cards.join('') + stored;
}
// Text each Copy button copies, by index (like FILES).
const COPIES = [];
function msgActions(text, forkId) {
  if (!String(text).trim()) return '';
  return '<div class="acts"><button data-act="copy" data-i="' + indexOf(COPIES, String(text)) + '">' + ICON.copy + 'Copy</button>'
    + (forkId ? '<button data-act="fork" data-id="' + esc(forkId) + '">' + ICON.fork + 'Branch from here</button>' : '') + '</div>';
}
// Smooth 60fps character-by-character token reveal for live streaming replies.
const SMOOTH = { key: '', target: '', shown: 0, raf: 0, lastTs: 0 };
const REDUCED_MOTION = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function smoothStop() {
  if (SMOOTH.raf) { cancelAnimationFrame(SMOOTH.raf); SMOOTH.raf = 0; }
  SMOOTH.key = ''; SMOOTH.target = ''; SMOOTH.shown = 0; SMOOTH.lastTs = 0;
}
function smoothTick(ts) {
  SMOOTH.raf = 0;
  if (!SMOOTH.key || SMOOTH.shown >= SMOOTH.target.length) return;
  const el = document.querySelector('.ag[data-live-key="' + CSS.escape(SMOOTH.key) + '"] .live-md');
  if (!el) return;
  const dt = SMOOTH.lastTs ? Math.min(64, Math.max(8, ts - SMOOTH.lastTs)) : 16;
  SMOOTH.lastTs = ts;
  const backlog = SMOOTH.target.length - SMOOTH.shown;
  const charsPerSec = Math.max(48, backlog * 8);
  const step = Math.max(1, Math.ceil((charsPerSec * dt) / 1000));
  SMOOTH.shown = Math.min(SMOOTH.target.length, SMOOTH.shown + step);
  el.innerHTML = md(SMOOTH.target.slice(0, SMOOTH.shown));
  const c = $('#chat');
  if (c && atBottom) c.scrollTop = c.scrollHeight;
  if (SMOOTH.shown < SMOOTH.target.length) SMOOTH.raf = requestAnimationFrame(smoothTick);
}
function smoothText(key, fullText) {
  if (REDUCED_MOTION() || !fullText) return fullText;
  if (SMOOTH.key !== key || !fullText.startsWith(SMOOTH.target)) {
    SMOOTH.key = key;
    SMOOTH.target = fullText;
    // Start slightly behind only when a fresh chunk arrives; avoid re-typing old history.
    SMOOTH.shown = fullText.length <= 160 ? 0 : Math.max(0, fullText.length - 80);
    SMOOTH.lastTs = 0;
  } else if (fullText.length > SMOOTH.target.length) {
    SMOOTH.target = fullText;
  }
  if (SMOOTH.shown < SMOOTH.target.length && !SMOOTH.raf) {
    SMOOTH.raf = requestAnimationFrame(smoothTick);
  }
  return SMOOTH.target.slice(0, SMOOTH.shown);
}
function agentMsg(text, files, forkId, busy, html, liveKey) {
  if (busy && liveKey && !REDUCED_MOTION()) {
    const shown = smoothText(liveKey, String(text || ''));
    return '<div class="ag" data-live-key="' + esc(liveKey) + '"><div class="live-md">' + md(shown) + '</div></div>';
  }
  return '<div class="ag">' + agentBody(text, files, html) + (busy ? '' : msgActions(text, forkId)) + '</div>';
}
// Screenshot cache & lightbox for inline 2-column agent screenshot galleries.
const SHOT_CACHE = new Map();
const SHOT_LISTS = [];
function hydrateShots() {
  for (const el of $$('.shot[data-ref]:not([data-loaded])')) {
    el.dataset.loaded = '1';
    const ref = el.dataset.ref;
    const taskId = el.dataset.task || '';
    const key = taskId + '|' + ref;
    const show = (src) => {
      if (!src) return;
      const img = document.createElement('img');
      img.src = src; img.alt = el.dataset.label || 'Screenshot';
      el.prepend(img);
    };
    if (SHOT_CACHE.has(key)) { show(SHOT_CACHE.get(key)); continue; }
    post('/api/screenshot', { ref, ...(taskId ? { taskId } : {}) })
      .then((j) => {
        const v = j.value || {};
        const src = v.dataUrl || (v.dataBase64 ? 'data:' + (v.mimeType || 'image/png') + ';base64,' + v.dataBase64 : '');
        if (src) { SHOT_CACHE.set(key, src); show(src); }
      }).catch(() => undefined);
  }
}
function openLightbox(listIdx, startIdx) {
  const list = SHOT_LISTS[listIdx] || [];
  if (!list.length) return;
  let idx = Math.max(0, Math.min(startIdx, list.length - 1));
  const box = document.createElement('div');
  box.className = 'lightbox';
  const render = () => {
    const item = list[idx];
    const key = (item.taskId || '') + '|' + item.ref;
    const src = SHOT_CACHE.get(key) || '';
    box.innerHTML = '<div class="lb-bar"><span class="grow">' + esc(item.label || 'Screenshot') + ' (' + (idx + 1) + '/' + list.length + ')</span>'
      + (list.length > 1 ? '<button data-lb="prev">Prev</button><button data-lb="next">Next</button>' : '')
      + '<button data-lb="close">Done</button></div><div class="lb-img">' + (src ? '<img src="' + src + '" alt="">' : '<span style="color:#aaa">Loading…</span>') + '</div>';
  };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lb]');
    if (!b) return;
    if (b.dataset.lb === 'close') { box.remove(); return; }
    if (b.dataset.lb === 'prev') { idx = (idx - 1 + list.length) % list.length; render(); }
    if (b.dataset.lb === 'next') { idx = (idx + 1) % list.length; render(); }
  });
  render();
  document.body.appendChild(box);
}
function shotsHtml(shots, taskId) {
  if (!shots || !shots.length) return '';
  const items = shots.map((s) => ({ ref: s.ref, label: s.label, taskId }));
  const listIdx = SHOT_LISTS.push(items) - 1;
  return '<div class="shots' + (items.length === 1 ? ' one' : '') + '">' + items.map((s, i) => '<button class="shot" data-act="shot" data-l="' + listIdx + '" data-i="' + i + '" data-ref="' + esc(s.ref) + '" data-task="' + esc(taskId || '') + '" data-label="' + esc(s.label || '') + '"><span class="slabel">' + esc(s.label || 'Screenshot') + '</span></button>').join('') + '</div>';
}
/** A turn's messages as HTML, including inline delegation cards, screenshot galleries, and user prompt edit. */
function turnHtml(turn) {
  const files = (turn.files || []).map((f) => ({ ...f, taskId: turn.id }));
  const agents = turn.messages.filter((m) => m.role === 'agent');
  const canEdit = S.view.t === 'thread' && !S.view.agentId && !S.chat?.working;
  let placed = false;
  let userPlaced = false;
  const body = turn.messages.map((m) => {
    if (m.role === 'user') {
      const firstUser = !userPlaced;
      userPlaced = true;
      return '<div class="me-wrap"><div class="me">' + esc(m.text) + '</div>'
        + (canEdit && firstUser ? '<button class="me-edit" data-act="editprompt" data-id="' + esc(turn.id) + '" data-text="' + esc(m.text) + '">Edit</button>' : '')
        + '</div>';
    }
    if (m.role === 'error') return '<div class="er">' + esc(m.text) + '</div>';
    if (m.role === 'delegation') {
      return '<button class="dcard" data-act="subagent" data-id="' + esc(m.delegationId) + '" data-thread="' + esc(m.childThreadKey) + '">'
        + '<span class="dbadge">SA</span>'
        + '<span class="dbody"><span class="dtitle">' + esc(m.title) + '</span>'
        + '<span class="dmeta"><span class="dtag">' + esc(m.roleName || 'general') + '</span>'
        + (m.agentName ? '<span>' + esc(m.agentName + (m.model ? ' · ' + m.model : '')) + '</span>' : '')
        + (m.isolation === 'worktree' ? '<span class="dtag">worktree</span>' : '')
        + '</span></span><span class="dgo">Inspect →</span></button>';
    }
    const last = m === agents[agents.length - 1];
    if (last) placed = true;
    return agentMsg(m.text, last ? files : [], null, turn.working && last, m.html, turn.working && last ? 'turn:' + turn.id : undefined);
  }).join('');
  const extraFiles = !placed && files.length ? '<div class="ag">' + agentBody('', files) + '</div>' : '';
  const gallery = turn.screenshots?.length ? shotsHtml(turn.screenshots, turn.id) : '';
  return body + gallery + extraFiles;
}
async function fetchFile(path, ref) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(ref) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'Could not open that file.'); }
  return r;
}
async function saveFile(ref) {
  toast('Preparing the file…');
  try {
    const r = await fetchFile('/api/file', ref);
    const name = decodeURIComponent(r.headers.get('x-file-name') || 'file');
    const url = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: r.headers.get('x-file-type') || 'application/octet-stream' }));
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { fail(e); }
}
function previewHtml(p) {
  if (p.format === 'pdf') return p.pages.map((pg) => pg.dataUrl ? '<img class="fpage" alt="Page ' + pg.pageNumber + '" src="' + pg.dataUrl + '">' : '<pre class="fpre">' + esc(pg.text) + '</pre>').join('') + (p.pageCount > p.pages.length ? '<p class="fnote">Showing ' + p.pages.length + ' of ' + p.pageCount + ' pages. Download it for the rest.</p>' : '');
  if (p.format === 'image') return '<img class="fpage" alt="" src="' + p.dataUrl + '">';
  if (p.format === 'markdown') return (typeof p.html === 'string' ? richHtml(p.html, p.markdown) : md(p.markdown)) + (p.truncated ? '<p class="fnote">Shortened. Download it for the rest.</p>' : '');
  if (p.format === 'text') return '<pre class="fpre">' + esc(p.text) + '</pre>' + (p.truncated ? '<p class="fnote">Shortened. Download it for the rest.</p>' : '');
  if (p.format === 'archive') return '<ul class="flist">' + p.entries.map((e) => '<li>' + esc(e.path) + (e.directory ? '' : '<span>' + bytesLabel(e.sizeBytes) + '</span>') + '</li>').join('') + '</ul>' + (p.truncated ? '<p class="fnote">' + p.entryCount + ' files in total.</p>' : '');
  return '<p class="fnote">' + esc(p.message || 'This file can’t be shown here. Download it to open it in another app.') + '</p>';
}
async function viewFile(ref) {
  toast('Opening…');
  try {
    const r = await fetchFile('/api/preview', ref); const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'Could not open that file.');
    $('.toast')?.remove();
    sheet(j.value.fileName, '<div class="fview">' + previewHtml(j.value.preview) + '</div>', (el) => {
      $('[data-save]', el)?.addEventListener('click', () => { void saveFile(ref); });
    }, { wide: true, foot: '<button class="btn" data-close>Close</button><button class="btn primary" data-save>' + ICON.down + 'Download</button>' });
  } catch (e) { fail(e); }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-file]'); if (!b) return;
  const ref = FILES[Number(b.dataset.file)]; if (!ref) return;
  if (b.dataset.do === 'save') void saveFile(ref); else void viewFile(ref);
});
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch { /* best effort */ } t.remove();
  }
  buzz(); toast('Copied', { ok: true });
}

// ---- sheets, dialogs & toasts ------------------------------------------------------------------
// The Mac app's Dialog (components/ui/primitives.tsx): a centred panel over
// a blurred backdrop, title and close at the top, actions right-aligned at
// the foot. Escape, the close button or a tap outside dismiss it.
let sheetEl = null;
function closeSheet(instant) {
  const el = sheetEl; sheetEl = null; if (!el) return;
  el._restore?.focus?.();
  if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.remove(); return; }
  el.classList.add('out'); setTimeout(() => el.remove(), 140);
}
let dialogSeq = 0;
function sheet(title, html, wire, opts = {}) {
  closeSheet(true); closeMenu();
  const el = sheetEl = document.createElement('div');
  const id = 'dlg' + (dialogSeq += 1);
  el.className = 'sheetbg';
  el._restore = document.activeElement;
  el.innerHTML = '<div class="sheet' + (opts.wide ? ' wide' : '') + '" role="dialog" aria-modal="true" aria-labelledby="' + id + '" tabindex="-1"><div class="hd"><div class="grow"><h3 id="' + id + '">' + esc(title) + '</h3>'
    + (opts.desc ? '<p class="desc">' + opts.desc + '</p>' : '') + '</div><button class="ib sm" data-close aria-label="Close">' + ICON.x + '</button></div>'
    + (html ? '<div class="body">' + html + '</div>' : '') + (opts.foot ? '<div class="foot">' + opts.foot + '</div>' : '') + '</div>';
  el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close]')) { opts.onClose?.(); closeSheet(); } });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); opts.onClose?.(); closeSheet(); } });
  document.body.appendChild(el);
  wire?.(el);
  // Like the Mac's Dialog: a text field takes focus, otherwise the first button.
  if (!el.contains(document.activeElement)) ($('input:not([type=hidden]):not([type=checkbox]):not([type=radio]),textarea', el) || $('.sheet', el))?.focus({ preventScroll: true });
  return el;
}
/** A yes/no question; resolves true when the person confirms. */
function confirmSheet(title, text, label, danger = true) {
  return new Promise((resolve) => {
    let done = false; const finish = (v) => { if (!done) { done = true; resolve(v); } };
    sheet(title, '', (el) => {
      $('[data-yes]', el).addEventListener('click', () => { finish(true); closeSheet(); });
      $('[data-no]', el).addEventListener('click', () => { finish(false); closeSheet(); });
    }, { desc: esc(text), foot: '<button class="btn" data-no>Cancel</button><button class="btn ' + (danger ? 'bad' : 'primary') + '" data-yes>' + esc(label) + '</button>', onClose: () => finish(false) });
  });
}
/** Ask for one line (or a few) of text; resolves null when cancelled. */
function promptSheet(title, { value = '', placeholder = '', label = 'Save', multiline = false, desc } = {}) {
  return new Promise((resolve) => {
    let done = false; const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const field = multiline ? '<textarea class="field" id="pv" placeholder="' + esc(placeholder) + '">' + esc(value) + '</textarea>' : '<input class="field" id="pv" placeholder="' + esc(placeholder) + '" value="' + esc(value) + '" enterkeyhint="done">';
    sheet(title, field, (el) => {
      const input = $('#pv', el); setTimeout(() => { input.focus(); if (!multiline) input.select(); }, 30);
      const ok = () => { finish(input.value.trim()); closeSheet(); };
      $('[data-yes]', el).addEventListener('click', ok);
      $('[data-no]', el).addEventListener('click', () => { finish(null); closeSheet(); });
      if (!multiline) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    }, { desc: desc ? esc(desc) : '', foot: '<button class="btn" data-no>Cancel</button><button class="btn primary" data-yes>' + esc(label) + '</button>', onClose: () => finish(null) });
  });
}

// The Mac app's MenuSelect: a popover anchored to the button that opened it,
// below it or above when there is no room, the picked row marked with a check.
// Items: { label, hint, icon | mark, checked, danger, disabled, run } | '-' | { head }.
let menuEl = null;
function closeMenu() {
  if (!menuEl) return; const { el, anchor } = menuEl; menuEl = null;
  anchor?.setAttribute('aria-expanded', 'false'); anchor?.classList.remove('open');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) el.remove(); else { el.classList.add('out'); setTimeout(() => el.remove(), 100); }
}
const menuRows = (items) => items.map((it, i) => it === '-' ? '<hr>' : it.head ? '<div class="mh">' + esc(it.head) + '</div>'
  : '<button class="mi' + (it.checked ? ' on' : '') + (it.danger ? ' danger' : '') + '" role="' + (it.checked !== undefined ? 'menuitemradio' : 'menuitem') + '"' + (it.checked !== undefined ? ' aria-checked="' + !!it.checked + '"' : '') + ' data-i="' + i + '"' + (it.disabled ? ' disabled' : '') + '>'
    + '<span class="mk">' + (it.mark || (it.icon ? ICON[it.icon] : '')) + '</span><span class="ml"><span>' + esc(it.label) + '</span>' + (it.hint ? '<small>' + esc(it.hint) + '</small>' : '') + '</span>'
    + (it.checked ? '<span class="mc">' + ICON.check + '</span>' : '') + '</button>').join('');
function popMenu(anchor, { label, items, search }) {
  if (menuEl && menuEl.anchor === anchor) { closeMenu(); return; }
  closeMenu();
  if (!anchor || !anchor.isConnected) return dialogMenu(label, items);
  const el = document.createElement('div'); el.className = 'menu'; el.setAttribute('role', 'menu'); el.setAttribute('aria-label', label);
  el.innerHTML = (search ? '<div class="ms">' + ICON.search + '<input placeholder="Search ' + esc(label.toLowerCase()) + '…" aria-label="Search ' + esc(label.toLowerCase()) + '"></div>' : '') + '<div class="mb">' + menuRows(items) + '</div>';
  document.body.appendChild(el);
  const r = anchor.getBoundingClientRect(); const vw = innerWidth, vh = innerHeight;
  const w = Math.min(vw - 16, Math.max(r.width, 240));
  el.style.width = w + 'px'; el.style.left = Math.min(Math.max(8, r.left), vw - 8 - w) + 'px';
  const below = vh - r.bottom - 12, above = r.top - 12, h = el.offsetHeight;
  if (below >= Math.min(h, 260) || below >= above) { el.style.top = r.bottom + 6 + 'px'; el.style.maxHeight = Math.max(120, below) + 'px'; el.dataset.side = 'below'; }
  else { el.style.bottom = vh - r.top + 6 + 'px'; el.style.maxHeight = Math.max(120, above) + 'px'; el.dataset.side = 'above'; }
  anchor.setAttribute('aria-expanded', 'true'); anchor.classList.add('open');
  menuEl = { el, anchor };
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (!b || b.disabled) return; const it = items[+b.dataset.i]; closeMenu(); buzz(4); Promise.resolve(it.run?.()).catch(fail); });
  el.addEventListener('keydown', (e) => {
    const rows = $$('.mi:not([hidden]):not([disabled])', el); const i = rows.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); rows[(i + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus(); }
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); anchor.focus(); }
  });
  if (search) {
    const q = $('.ms input', el); setTimeout(() => q.focus({ preventScroll: true }), 30);
    q.addEventListener('input', () => { const t = q.value.toLowerCase(); $$('.mi', el).forEach((b) => { b.hidden = !items[+b.dataset.i].label.toLowerCase().includes(t); }); });
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.mi:not([hidden]):not([disabled])', el)?.click(); } });
  }
}
/** The same list in a Dialog, for actions with nothing on screen to anchor to (a swipe). */
function dialogMenu(label, items) {
  sheet(label, '<div class="menu inline">' + menuRows(items) + '</div>', (el) => {
    el.addEventListener('click', (e) => { const b = e.target.closest('.mi[data-i]'); if (!b || b.disabled) return; closeSheet(true); const it = items[+b.dataset.i]; buzz(4); Promise.resolve(it.run?.()).catch(fail); });
  });
}
// Keyboard: arrows move into an open menu from its trigger; Escape closes it.
document.addEventListener('keydown', (e) => {
  if (!menuEl || menuEl.el.contains(document.activeElement)) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ($('.mi.on', menuEl.el) || $('.mi:not([disabled])', menuEl.el))?.focus(); }
  if (e.key === 'Escape') { e.preventDefault(); const a = menuEl.anchor; closeMenu(); a.focus(); }
});
// A tap outside an open menu only closes it, as on the Mac.
document.addEventListener('pointerdown', (e) => { if (menuEl && !menuEl.el.contains(e.target) && !menuEl.anchor.contains(e.target)) { closeMenu(); S.noClick = Date.now(); } }, true);
document.addEventListener('scroll', (e) => { if (menuEl && !menuEl.el.contains(e.target)) closeMenu(); }, true);
addEventListener('resize', () => closeMenu());
/** Older call sites: a titled list of actions, now a menu on its button. */
const menuSheet = (title, items, anchor) => popMenu(anchor, { label: title, items: items.map((it) => it === '-' ? it : { ...it, hint: it.sub }) });
let toastTimer = 0;
function toast(msg, opts = {}) {
  $('.toast')?.remove();
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status');
  t.innerHTML = (opts.ok ? '<span class="ok">' + ICON.check + '</span>' : '') + '<span>' + esc(msg) + '</span>';
  if (S.view.t !== 'tab' || !token) t.style.bottom = 'calc(96px + env(safe-area-inset-bottom))';
  document.body.appendChild(t);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 3200);
}
const fail = (e) => toast(e && e.message ? e.message : 'Something went wrong.');

// ---- navigation --------------------------------------------------------------------
// One orchestrated moment per navigation: the incoming page rises a few
// pixels and settles (conductor-page-in on the Mac).
let enter = '';
// Once a screen has risen in, drop the animation: a screen that keeps one
// stops its glass header and composer from blurring what scrolls under them.
document.addEventListener('animationend', (e) => { if (e.target.classList?.contains('screen')) e.target.classList.remove('page-in', 'fade-in'); }, true);
const anim = () => { const a = enter === 'page' ? 'page-in' : enter === 'fade' ? 'fade-in' : ''; enter = ''; return a; };
function open(view) { S.stack.push(S.view); history.pushState({ d: S.stack.length }, ''); S.view = view; enter = 'page'; S.fresh = true; paint(); }
function back() { if (S.stack.length) history.back(); else { S.view = { t: 'tab' }; enter = 'fade'; paint(); } }
addEventListener('popstate', () => { S.view = S.stack.pop() ?? { t: 'tab' }; closeSheet(true); $('.watch')?.remove(); $('.vizfull')?.remove(); enter = 'fade'; paint(); refresh(); });

function setTab(tab) { if (S.tab === tab && S.view.t === 'tab') { const sc = $('#scroller'); if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' }); return; } S.tab = tab; ls.set('cp.tab', tab); S.view = { t: 'tab' }; S.stack = []; enter = 'fade'; S.fresh = true; buzz(4); paint(); refresh(); }

// ---- shell -----------------------------------------------------------------------------
function inboxCount() { return (S.work?.waiting ?? 0) + S.suggestions.length + S.resume.length; }
function tabBar() {
  const n = inboxCount();
  const workLive = (S.work?.groups ?? []).some((g) => g.threads.some((t) => t.working));
  const agentLive = (S.work?.agentChats ?? []).some((c) => c.working);
  return '<nav class="tabs" aria-label="Sections">' + TABS.map((k) => '<button class="tab ' + (S.tab === k ? 'on' : '') + '" data-act="tab" data-v="' + k + '"' + (S.tab === k ? ' aria-current="page"' : '') + '><span class="ic">' + ICON[k] + '</span><span>' + TITLE[k] + '</span>'
    + (k === 'inbox' && n ? '<b class="n">' + n + '</b>' : '') + ((k === 'work' && workLive) || (k === 'agents' && agentLive) ? eq : '') + '</button>').join('') + '</nav>';
}
function paint() {
  S.sig = {}; closeMenu();
  if (!token) {
    app.innerHTML = '<div class="screen fade-in"><div class="empty" style="margin:auto;max-width:340px">' + ico('phone')
      + '<b>Not connected</b>'
      + '<p>Scan the QR code from Conductor or paste your pairing code / access token below.</p>'
      + '<form id="tok-form" style="display:flex;flex-direction:column;gap:8px;width:100%;margin-top:14px">'
      + '<input class="field" id="tok-input" type="password" placeholder="Pairing code or access token" autocomplete="off" style="width:100%;text-align:center">'
      + '<button class="btn primary" type="submit" id="tok-btn" style="width:100%">Connect</button>'
      + '<div class="tiny" id="tok-err" style="color:var(--bad-fg);min-height:16px"></div>'
      + '</form></div></div>';
    $('#tok-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const code = ($('#tok-input').value || '').trim();
      if (!code) return;
      const btn = $('#tok-btn'); const err = $('#tok-err');
      btn.disabled = true; err.textContent = '';
      try {
        const j = await post('/api/pair', { code });
        token = j.token; ls.set('conductor.phone', token);
        S.fresh = true; paint();
        try { S.cli = await rpc('agents.list'); } catch { /* optional */ }
        refresh();
      } catch (e) { err.textContent = e.message || 'Could not connect.'; btn.disabled = false; }
    });
    return;
  }
  const v = S.view;
  if (v.t === 'thread' || v.t === 'chat') return paintThreadShell();
  if (v.t === 'group') return paintGroupShell();
  if (PAGES[v.t]) return paintPage(PAGES[v.t]);
  const pname = S.project ? ((S.projects.find((p) => p.id === S.project) || {}).name || 'Project') : 'All projects';
  const filter = S.tab === 'work' ? trig('filter', pname, { icon: 'folder', on: !!S.project }).replace('class="chip', 'style="max-width:44vw" class="chip') : '';
  const plus = { work: ['newtask', 'New task'], chat: ['newchat', 'New chat'], agents: ['newgroup', 'New group chat'] }[S.tab];
  const action = '<button class="ib" data-act="search" aria-label="Search">' + ICON.search + '</button>' + filter + (plus ? '<button class="ib" data-act="' + plus[0] + '" aria-label="' + plus[1] + '">' + ICON.plus + '</button>' : '');
  app.innerHTML = '<div class="screen ' + anim() + '"><header class="bar"><div class="lead"><h1>' + TITLE[S.tab] + '</h1></div>' + action + '</header><div class="scroller" id="scroller"><div class="ptr" id="ptr"></div><div id="list"></div></div>' + tabBar() + '</div>';
  paintList();
}
function setList(html, key) {
  const l = $('#list'); if (!l) return; if (S.sig.list === key) return;
  // Rows cascade in once when a list first shows, not on every poll.
  const first = S.fresh || S.sig.list === undefined || /^(load|.*load)$/.test(S.sig.list);
  S.sig.list = key; l.innerHTML = html;
  if (first && !/load$/.test(key)) { l.classList.remove('cascade'); void l.offsetWidth; l.classList.add('cascade'); S.fresh = false; }
}
const loading = () => '<div class="empty">' + working('Loading') + '</div>';

// ---- tab content -------------------------------------------------------------------------
function swipeRow(inner, { key, left, right }) {
  const under = '<div class="under">' + (right ? '<span>' + right.icon + right.label + '</span>' : '<span></span>') + (left ? '<span>' + left.label + left.icon + '</span>' : '<span></span>') + '</div>';
  return '<div class="swipe" data-key="' + esc(key) + '" data-l="' + (left ? left.act : '') + '" data-r="' + (right ? right.act : '') + '" data-lc="' + (left?.color ?? '') + '" data-rc="' + (right?.color ?? '') + '">' + under + '<div class="fg">' + inner + '</div></div>';
}
const THREAD_LEFT = { act: 'settle', label: 'Settle', icon: ICON.check, color: 'var(--ok)' };
const THREAD_RIGHT = { act: 'snooze', label: 'Snooze', icon: ICON.clock, color: 'var(--warn)' };
function threadRow(t, extra) {
  const pill = t.label ? '<span class="pill ' + tone(t.state) + '">' + esc(t.label) + '</span>' : '';
  const inner = '<div class="row" data-act="thread" data-k="' + esc(t.key) + '"><span class="dot ' + tone(t.state) + '"></span><div class="grow"><div class="t">' + esc(t.title) + '</div><div class="m">' + pill + (pill ? ' ' : '') + esc([extra, t.project, t.turns > 1 ? t.turns + ' turns' : ''].filter(Boolean).join(' · ')) + '</div></div><span class="end">' + (t.pr ? ICON.link.replace('<svg', '<svg width="13" height="13"') : '') + ago(t.updatedAt) + '</span></div>';
  return swipeRow(inner, { key: t.key, left: t.settledTier ? { act: 'restore', label: 'Restore', icon: ICON.undo, color: 'var(--primary)' } : THREAD_LEFT, right: t.settledTier ? null : THREAD_RIGHT });
}
const spaceName = (id) => ((S.spaces || []).find((x) => x.id === id) || {}).name;
function spaceMark(sp, big) {
  const size = big ? 30 : 16;
  if (sp && typeof sp.icon === 'string' && /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(sp.icon)) return '<img class="spimg" alt="" width="' + size + '" height="' + size + '" src="' + sp.icon + '">';
  return big ? ico('space', 'blue') : ICON.space;
}
function paintChats() {
  const list = S.chats;
  if (!list) return setList(loading(), 'cload');
  const spaces = S.spaces || [];
  const cur = spaces.find((x) => x.id === S.space);
  if (S.space && !cur && S.spaces) { S.space = ''; ls.del('cp.space'); }
  const chips = '<div class="chips top spaces" role="tablist" aria-label="Spaces"><button class="chip ' + (!cur ? 'on' : '') + '" data-act="space" data-v="" role="tab" aria-selected="' + !cur + '"><span>All chats</span></button>'
    + spaces.map((x) => '<button class="chip ' + (cur === x ? 'on' : '') + '" data-act="space" data-v="' + x.id + '" role="tab" aria-selected="' + (cur === x) + '">' + spaceMark(x) + '<span>' + esc(x.name) + '</span><span class="n">' + x.threadCount + '</span></button>').join('')
    + '<button class="chip" data-act="spacenew">' + ICON.plus + '<span>Space</span></button></div>';
  const head = cur ? '<div class="card spacecard">' + spaceMark(cur, true) + '<div class="grow"><b>' + esc(cur.name) + '</b><div class="tiny mute">Chats in this space share context with each other.</div></div><button class="ib" data-act="spacemenu" aria-label="Space actions">' + ICON.dots + '</button></div>' : '';
  const shown = list.filter((c) => !cur || c.spaceId === cur.id);
  const key = JSON.stringify([shown, spaces, S.space, !!ls.get('cp.hint3')]);
  if (!list.length && !spaces.length) return setList(emptyHtml('chat', 'No chats yet', 'Ask anything. Chats aren’t tied to a project.', '<button class="btn primary" data-act="newchat">' + ICON.plus + 'New chat</button>'), 'cnone');
  if (!shown.length) return setList(chips + head + emptyHtml('', cur ? 'No chats in this space yet' : 'No chats yet', cur ? 'New chats you start here join the space.' : '', '<button class="btn primary" data-act="newchat">' + ICON.plus + 'New chat</button>'), key);
  const hint = ls.get('cp.hint3') ? '' : '<div class="hint">' + ICON.edit + 'Swipe a chat right to rename it, left to delete.</div>';
  setList(chips + head + hint + '<div class="group">' + shown.map((c) => swipeRow('<div class="row" data-act="chat" data-id="' + c.id + '">' + ico('chat') + '<div class="grow"><div class="t">' + esc(c.title) + '</div><div class="m">' + esc([cliName(c.agentId), !cur && c.spaceId ? spaceName(c.spaceId) : ''].filter(Boolean).join(' · ')) + '</div></div><span class="end">' + ago(c.updatedAt) + '</span></div>',
    { key: c.id, left: { act: 'delchat', label: 'Delete', icon: ICON.trash, color: 'var(--bad)' }, right: { act: 'renchat', label: 'Rename', icon: ICON.edit, color: 'var(--primary)' } })).join('') + '</div>', key);
}
function paintList() {
  const l = $('#list'); if (!l) return;
  if (S.view.t !== 'tab') { const p = PAGES[S.view.t]; if (p) p.paint(); return; }
  if (S.tab === 'chat') return paintChats();
  if (S.tab === 'work') {
    if (!S.work) return setList(loading(), 'load');
    const groups = S.work.groups;
    if (!groups.length) return setList(emptyHtml('work', 'Nothing here yet', 'Start a task and it shows up here while it runs.', '<button class="btn primary" data-act="newtask">' + ICON.plus + 'New task</button>'), 'none');
    const hint = ls.get('cp.hint') ? '' : '<div class="hint">' + ICON.check + 'Swipe a thread left to settle it, right to snooze.</div>';
    const html = hint + groups.map((g) => {
      const shut = S.shut[g.id];
      return '<button class="sec ' + (shut ? 'shut' : '') + '" data-act="sec" data-v="' + g.id + '" style="width:100%">' + esc(g.label) + '<span class="c">' + g.threads.length + '</span><span class="chev">' + ICON.chev + '</span></button>'
        + (shut ? '' : '<div class="group">' + g.threads.map((t) => threadRow({ ...t, settledTier: g.id === 'settled' || g.id === 'snoozed' }, t.until ? 'until ' + new Date(t.until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '')).join('') + '</div>');
    }).join('');
    return setList(html, JSON.stringify([groups, S.shut, !!ls.get('cp.hint')]));
  }
  if (S.tab === 'agents') {
    if (!S.agents.length && S.work) return setList(emptyHtml('agents', 'No agents yet', 'Create one on your Mac, then chat with it here.'), 'noag');
    if (!S.work) return setList(loading(), 'agload');
    const chats = S.work?.agentChats ?? [];
    const rows = S.agents.map((a) => {
      const mine = chats.filter((c) => c.agentId === a.id);
      const last = mine[0];
      const live = mine.some((c) => c.working);
      const waitingOn = mine.some((c) => c.state === 'WAITING_FOR_APPROVAL');
      return '<div class="row" data-act="agent" data-id="' + a.id + '">' + avatar(a, waitingOn ? 'wait' : live ? 'work' : last ? tone(last.state) : '') + '<div class="grow"><div class="t">' + esc(a.name) + '</div><div class="m">' + esc(live ? 'Working…' : waitingOn ? 'Waiting for approval' : last ? last.title : a.description || a.clis.join(' → ')) + '</div></div>' + (last ? '<span class="end">' + ago(last.updatedAt) + '</span>' : '') + '</div>';
    }).join('');
    const groups = S.groups.map((g) => '<div class="row" data-act="group" data-id="' + g.id + '">' + ico('chat', 'blue') + '<div class="grow"><div class="t">' + esc(g.name || g.agentIds.map((id) => agentById(id)?.name).filter(Boolean).join(', ')) + '</div><div class="m">' + g.agentIds.length + ' agents</div></div><span class="go">' + ICON.right + '</span></div>').join('');
    const flows = '<div class="sec">Automations</div><div class="group"><div class="row" data-act="page" data-v="flows">' + ico('flow') + '<div class="grow"><div class="t">Workflows</div><div class="m">Run agent flows and workflows</div></div><span class="go">' + ICON.right + '</span></div></div>';
    return setList((rows ? '<div class="group">' + rows + '</div>' : '') + (groups ? '<div class="sec">Group chats</div><div class="group">' + groups + '</div>' : '') + flows, JSON.stringify([S.agents, chats, S.groups]));
  }
  if (S.tab === 'inbox') return paintInbox();
  if (S.tab === 'more') return paintMore();
}
function avatar(a, st, small) {
  return '<span class="av ' + (small ? 'sm' : '') + '" style="background:' + esc(a.color || '#5b6cf0') + '">' + esc((a.name || '?').trim().charAt(0).toUpperCase()) + (st !== undefined ? '<i class="st ' + st + '"></i>' : '') + '</span>';
}

function paintInbox() {
  const ap = S.approvals, qs = S.questions, sg = S.suggestions, rs = S.resume;
  if (!S.inboxAt) return setList(loading(), 'iload');
  if (!ap.length && !qs.length && !sg.length && !rs.length) return setList(emptyHtml('check', 'All clear', 'Nothing is waiting on you.'), 'clear');
  const hint = ap.length && !ls.get('cp.hint2') ? '<div class="hint">' + ICON.check + 'Swipe right to approve, left to deny.</div>' : '';
  const a = ap.map((x) => '<div class="swipe" data-key="' + x.id + '" data-l="deny" data-r="approve" data-lc="var(--bad)" data-rc="var(--ok)"><div class="under"><span>' + ICON.check + 'Approve</span><span>Deny' + ICON.x + '</span></div><div class="fg"><div class="card appr" style="border:0;border-radius:0"><div class="tiny mute"><span class="pill wait" style="margin:0 6px 0 0">Approval</span>' + esc(x.where || '') + ago(x.createdAt) + ' ago</div><div class="sum md" style="margin-top:6px;font-size:15px">' + inline(x.summary) + '</div><div class="actions"><button class="btn primary" data-act="approve" data-id="' + x.id + '">Approve</button><button class="btn" data-act="deny" data-id="' + x.id + '">Deny</button></div></div></div></div>').join('');
  const q = qs.map((x) => '<div class="card"><div class="tiny mute"><span class="pill info" style="margin:0 6px 0 0">Question</span>' + esc(x.agent || 'An agent') + ' asks</div>' + x.questions.map((qq) => '<h3 style="margin-top:8px">' + esc(qq.question || qq.header || '') + '</h3>' + (qq.options || []).map((o) => '<button class="opt" data-act="answer" data-id="' + x.id + '" data-q="' + qq.id + '" data-o="' + esc(o.id) + '" style="border:1px solid var(--border);margin-top:6px"><div class="grow"><div>' + esc(o.label) + '</div>' + (o.description ? '<div class="m">' + esc(o.description) + '</div>' : '') + '</div><span class="go">' + ICON.right + '</span></button>').join('')).join('') + '</div>').join('');
  const s = sg.map((x) => '<div class="card"><div class="tiny mute"><span class="pill blue" style="margin:0 6px 0 0">Suggestion</span>' + ago(x.createdAt) + ' ago</div><div style="font-weight:500;margin-top:6px">' + esc(x.action?.summary || '') + '</div><div class="small mute" style="margin-top:2px">' + esc(x.explanation || '') + '</div>' + (x.action?.externalSideEffect ? '<div class="tiny" style="color:var(--warn);margin-top:6px">Acts outside Conductor</div>' : '') + '<div class="actions"><button class="btn primary" data-act="sgconfirm" data-id="' + x.id + '">Do it</button><button class="btn" data-act="sgdismiss" data-id="' + x.id + '">Dismiss</button></div></div>').join('');
  const r = rs.map((x) => '<div class="card"><div class="tiny mute"><span class="pill err" style="margin:0 6px 0 0">' + esc(x.classification === 'BLOCKED' ? 'Blocked' : 'Interrupted') + '</span>' + (['Interrupted', 'Blocked'].includes(stateLabel(x.state)) ? '' : esc(stateLabel(x.state))) + '</div><div style="font-weight:500;margin-top:6px;overflow-wrap:anywhere">' + esc((x.objective || '').split('\n')[0].slice(0, 200)) + '</div>' + (x.recommendedNextAction ? '<div class="small mute" style="margin-top:2px">' + esc(x.recommendedNextAction) + '</div>' : '') + '<div class="actions"><button class="btn primary" data-act="resume" data-v="resume" data-id="' + x.taskId + '">Resume</button><button class="btn" data-act="resume" data-v="restart" data-id="' + x.taskId + '">Restart</button><button class="btn bad-outline" data-act="resume" data-v="discard" data-id="' + x.taskId + '">Discard</button></div></div>').join('');
  setList(hint + (a ? '<div class="sec">Approvals<span class="c">' + ap.length + '</span></div><div class="group">' + a + '</div>' : '') + (q ? '<div class="sec">Questions<span class="c">' + qs.length + '</span></div>' + q : '') + (r ? '<div class="sec">Interrupted work<span class="c">' + rs.length + '</span></div>' + r : '') + (s ? '<div class="sec">Suggestions<span class="c">' + sg.length + '</span></div>' + s : ''), JSON.stringify([ap, qs, sg, rs]));
}
function paintMore() {
  const navRow = (page, icon, t, m, end = '') => '<div class="row" data-act="page" data-v="' + page + '">' + ico(icon) + '<div class="grow"><div class="t">' + t + '</div><div class="m">' + m + '</div></div>' + (end ? '<span class="end">' + end + '</span>' : '') + '<span class="go">' + ICON.right + '</span></div>';
  const active = S.active ? S.active.filter(isLiveActive).length : 0;
  const proj = S.projects.map((p) => '<div class="row" data-act="project" data-id="' + p.id + '">' + ico('folder') + '<div class="grow"><div class="t">' + esc(p.name) + '</div></div><span class="go">' + ICON.right + '</span></div>').join('');
  setList('<div class="group">'
    + navRow('hoststatus', 'cpu', 'Host status', S.hostStatus ? (esc(S.hostStatus.hostname) + ' · ' + esc(S.hostStatus.mode)) : 'Remote host health, uptime and CLIs')
    + navRow('active', 'bolt', 'Active tasks', 'Everything running right now', active ? '<span class="pill work">' + active + '</span>' : '')
    + navRow('flows', 'flow', 'Workflows', 'Run agent flows and saved workflows')
    + navRow('skills', 'book', 'Skills', 'What your agents know how to do')
    + navRow('memory', 'brain', 'Memory', 'Search what Conductor remembers')
    + navRow('learning', 'cap', 'Learning', 'Routing proposals from your agents’ results')
    + navRow('usage', 'usage', 'Usage', 'Tokens, cost and limits', limitPill())
    + '</div>' + (proj ? '<div class="sec">Projects</div><div class="group">' + proj + '</div>' : '')
    + '<div class="sec">This phone</div><div class="group">' + navRow('appearance', 'palette', 'Appearance', (THEMES.find((t) => t.id === look.theme) || {}).label + ' · ' + { system: 'follows the phone', light: 'light', dark: 'dark' }[look.scheme]) + '<button class="row" data-act="signout"><span class="ico" style="color:var(--bad-fg)">' + ICON.signout + '</span><div class="grow"><div class="t" style="color:var(--bad-fg)">Sign out</div><div class="m">Scan the QR code again to reconnect.</div></div></button></div><p class="tiny mute" style="margin:14px 4px">Connected to your Mac through a private tunnel. Settings, secrets and connected apps stay on the Mac. Turn this off from Control on phone on your Mac.</p>', JSON.stringify([S.projects, active, S.limits, look]));
}

// ---- sub-pages (More) ------------------------------------------------------------------------
function paintPage(page) {
  const v = S.view;
  const title = typeof page.title === 'function' ? page.title(v) : page.title;
  const actions = page.actions ? page.actions(v) : '';
  app.innerHTML = '<div class="screen no-tabs ' + anim() + '"><header class="bar sub-page"><button class="ib" data-act="back" aria-label="Back">' + ICON.back + '</button><div class="lead"><div class="ttl"><h2 id="ttl">' + esc(title) + '</h2><div class="sub" id="sub"></div></div></div>' + actions + '</header><div class="scroller" id="scroller"><div class="ptr" id="ptr"></div>' + (page.top ? '<div id="top">' + page.top(v) + '</div>' : '') + '<div id="list"></div></div></div>';
  page.wire?.(v);
  page.paint();
  refresh();
}
const PAGES = {
  hoststatus: {
    title: 'Host status',
    load: async () => { S.hostStatus = await api('/api/status', {}); },
    paint: () => {
      const h = S.hostStatus;
      if (!h) { setList('<div class="empty">Loading host status…</div>', 'hs-load'); return; }
      const up = h.uptimeSec >= 3600 ? Math.floor(h.uptimeSec / 3600) + 'h ' + Math.floor((h.uptimeSec % 3600) / 60) + 'm' : h.uptimeSec >= 60 ? Math.floor(h.uptimeSec / 60) + 'm ' + (h.uptimeSec % 60) + 's' : h.uptimeSec + 's';
      const kv = (k, v) => '<div class="row"><div class="grow"><div class="t">' + esc(k) + '</div></div><span class="end mute">' + esc(v) + '</span></div>';
      const clis = (h.adapters || []).map((a) => '<div class="row"><div class="grow"><div class="t">' + esc(a.name || a.id) + '</div><div class="m">' + esc(a.id) + '</div></div><span class="pill ' + (a.available ? 'ok' : '') + '">' + (a.available ? 'Ready' : 'Unavailable') + '</span></div>').join('');
      setList('<div class="sec">Host</div><div class="group">'
        + kv('Hostname', h.hostname)
        + kv('Mode', h.mode)
        + kv('Platform', h.platform + ' / ' + h.arch)
        + kv('Node', h.nodeVersion)
        + kv('Uptime', up)
        + kv('Connected sessions', String((h.devices || 0) + (h.remoteClients || 0)))
        + '</div><div class="sec">Activity</div><div class="group">'
        + kv('Active tasks', String(h.activeTasks || 0))
        + kv('Pending approvals', String(h.pendingApprovals || 0))
        + kv('Pending questions', String(h.pendingQuestions || 0))
        + '</div>' + (clis ? '<div class="sec">Agent CLIs</div><div class="group">' + clis + '</div>' : ''), JSON.stringify(h));
    },
  },
  usage: { title: 'Usage', load: async () => { S.usage = await rpc('usage.summary', { range: S.range }); S.limits = S.usage.clients; S.limitsAt = Date.now(); }, paint: () => paintUsage() },
  appearance: { title: 'Appearance', load: async () => {}, paint: () => paintAppearance() },
  search: {
    title: 'Search',
    top: () => '<div class="search">' + ICON.search + '<input class="field" id="q" type="search" placeholder="Threads, chats, agents, memory…" enterkeyhint="go" autocomplete="off" autocapitalize="off" value="' + esc(S.view.q || '') + '"></div>',
    wire: () => {
      const q = $('#q'); setTimeout(() => q.focus(), 220); let timer = 0;
      q.addEventListener('input', (e) => { S.view.q = e.target.value; S.view.mem = null; PAGES.search.paint(); clearTimeout(timer); timer = setTimeout(searchMemory, 380); });
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#list [data-act]')?.click(); } });
    },
    load: async () => {
      const jobs = [];
      if (!S.chats) jobs.push(rpc('chat.list').then((c) => { S.chats = c.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }));
      if (!S.spaces) jobs.push(soft(rpc('chat.listSpaces'), []).then((x) => { S.spaces = x; }));
      if (!S.work) jobs.push(api('/api/work', {}).then((w) => { S.work = w; }));
      if (!S.projects.length) jobs.push(rpc('workspace.list').then((x) => { S.projects = x; }));
      await Promise.all(jobs);
    },
    paint: () => paintSearch(),
  },
  project: {
    title: (v) => (S.projects.find((x) => x.id === v.id) || {}).name || 'Project',
    actions: (v) => '<button class="ib" data-act="newtask" data-p="' + esc(v.id) + '" aria-label="New task">' + ICON.plus + '</button>',
    load: async () => { S.view.tasks = await rpc('task.list', { workspaceId: S.view.id, limit: 100 }); },
    paint: () => {
      const tasks = S.view.tasks; if (!tasks) return setList(loading(), 'pload');
      const roots = tasks.filter((t) => !t.parentTaskId || t.threadId === t.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      setList(roots.length ? '<div class="group">' + roots.map((t) => '<div class="row" data-act="thread" data-k="' + esc(t.threadId || t.id) + '"><span class="dot ' + tone(t.state) + '"></span><div class="grow"><div class="t">' + esc((t.title || t.objective || '').split('\n')[0].slice(0, 100)) + '</div><div class="m">' + esc(stateLabel(t.state)) + '</div></div><span class="end">' + ago(t.updatedAt) + '</span></div>').join('') + '</div>' : emptyHtml('folder', 'No tasks in this project', 'Start one with the + button.'), JSON.stringify(roots));
    },
  },
  active: {
    title: 'Active tasks',
    load: async () => { S.active = await rpc('task.listActive'); },
    paint: () => {
      const list = S.active ? S.active.filter(isLiveActive) : null; if (!list) return setList(loading(), 'aload');
      if (!list.length) return setList(emptyHtml('bolt', 'Nothing running', 'Tasks show up here while an agent works on them.'), 'anone');
      const project = (id) => (S.projects.find((p) => p.id === id) || {}).name;
      setList('<div class="group">' + list.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((t) => '<div class="row" data-act="thread" data-k="' + esc(t.threadId || t.id) + '"><span class="dot ' + tone(t.state) + '"></span><div class="grow"><div class="t">' + esc((t.title || t.objective || '').split('\n')[0].slice(0, 100)) + '</div><div class="m"><span class="pill ' + tone(t.state) + '">' + esc(stateLabel(t.state)) + '</span> ' + esc([project(t.workspaceId), t.agentId ? cliName(t.agentId) : ''].filter(Boolean).join(' · ')) + '</div></div><span class="end">' + ago(t.updatedAt) + '</span></div>').join('') + '</div>', JSON.stringify(list));
    },
  },
  flows: {
    title: 'Workflows',
    load: async () => { [S.flows, S.workflows] = await Promise.all([soft(rpc('flows.list'), []), soft(rpc('workflow.list'), [])]); },
    paint: () => {
      if (!S.flows) return setList(loading(), 'fload');
      if (!S.flows.length && !S.workflows.length) return setList(emptyHtml('flow', 'No workflows yet', 'Build agent flows and workflows on your Mac, then run them from here.'), 'fnone');
      const flows = S.flows.map((f) => '<div class="row" data-act="flow" data-id="' + f.id + '">' + ico('flow', 'blue') + '<div class="grow"><div class="t">' + esc(f.name) + '</div><div class="m">' + esc([f.nodes.length + ' steps', f.schedule ? 'next ' + (f.nextRunAt ? ago(f.nextRunAt).replace('now', 'soon') : 'scheduled') : '', f.lastRunAt ? 'last ran ' + ago(f.lastRunAt) + ' ago' : 'never run'].filter(Boolean).join(' · ')) + '</div></div><span class="go">' + ICON.right + '</span></div>').join('');
      const wfs = latestVersions(S.workflows).map((w) => '<div class="row" data-act="workflow" data-id="' + w.workflowId + '">' + ico('work') + '<div class="grow"><div class="t">' + esc(w.name) + '</div><div class="m">v' + w.version + ' · ' + w.steps.length + ' steps</div></div><span class="go">' + ICON.right + '</span></div>').join('');
      setList((flows ? '<div class="sec">Agent flows</div><div class="group">' + flows + '</div>' : '') + (wfs ? '<div class="sec">Workflows</div><div class="group">' + wfs + '</div>' : ''), JSON.stringify([S.flows, S.workflows]));
    },
  },
  flow: {
    title: (v) => (S.flows?.find((f) => f.id === v.id) || {}).name || 'Flow',
    actions: () => '<button class="btn primary sm" data-act="runflow" style="margin-right:6px">' + ICON.play + 'Run</button>',
    load: async () => { const v = S.view; const [flows, runs] = await Promise.all([rpc('flows.list'), rpc('flows.runs', { flowId: v.id })]); S.flows = flows; v.runs = runs; },
    paint: () => {
      const v = S.view; const f = S.flows?.find((x) => x.id === v.id); if (!f) return setList(loading(), 'flload');
      const name = (n) => n.kind === 'reply' ? 'Wait for a reply' : n.kind === 'review' ? 'Review' : (agentById(n.agentId)?.name || 'Agent');
      const steps = '<div class="card"><h3>Steps</h3><ol class="steps">' + f.nodes.map((n) => '<li><b>' + esc(name(n)) + '</b>' + (n.prompt ? '<span class="tiny mute">' + esc(n.prompt.slice(0, 160)) + '</span>' : '') + '</li>').join('') + '</ol>' + (f.schedule ? '<div class="tiny mute" style="margin-top:8px">' + ICON.clock.replace('<svg', '<svg width="12" height="12" style="vertical-align:-2px"') + ' Scheduled · next run ' + esc(when(f.nextRunAt)) + '</div>' : '') + '</div>';
      const runs = (v.runs || []).slice().sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 20).map((r) => '<div class="row"' + (r.status === 'running' ? '' : '') + '><span class="dot ' + (r.status === 'running' ? 'work' : r.status === 'done' ? 'done' : 'err') + '"></span><div class="grow"><div class="t">' + esc(r.status === 'running' ? 'Running' : r.status === 'done' ? 'Finished' : 'Failed') + ' <span class="mute" style="font-weight:400">· ' + esc(r.trigger === 'schedule' ? 'scheduled' : 'manual') + '</span></div><div class="m">' + esc(when(r.startedAt)) + (r.input ? ' · ' + esc(r.input.slice(0, 60)) : '') + '</div><div class="runs">' + r.nodes.map((n) => '<span class="' + n.status + '"></span>').join('') + '</div></div>' + (r.status === 'running' ? '<button class="btn sm bad-outline" data-act="stopflow" data-id="' + r.id + '">Stop</button>' : '') + '</div>').join('');
      setList(steps + '<div class="sec">Runs</div>' + (runs ? '<div class="group">' + runs + '</div>' : '<div class="card small mute">No runs yet. Tap Run to start one.</div>'), JSON.stringify([f, v.runs]));
    },
  },
  workflow: {
    title: (v) => (latestVersions(S.workflows || []).find((w) => w.workflowId === v.id) || {}).name || 'Workflow',
    actions: () => '<button class="btn primary sm" data-act="startwf" style="margin-right:6px">' + ICON.play + 'Start</button>',
    load: async () => { const v = S.view; const [list, history] = await Promise.all([rpc('workflow.list'), soft(rpc('workflow.history', { workflowId: v.id }), [])]); S.workflows = list; v.history = history; },
    paint: () => {
      const v = S.view; const w = latestVersions(S.workflows || []).find((x) => x.workflowId === v.id); if (!w) return setList(loading(), 'wload');
      const steps = '<div class="card"><h3>Steps <span class="pill">v' + w.version + '</span></h3><ol class="steps">' + w.steps.map((s) => '<li>' + esc(s.description) + '<span class="tiny mute">' + esc(s.requiredCapability) + (s.requiresApproval ? ' · needs approval' : '') + '</span></li>').join('') + '</ol></div>';
      const hist = (v.history || []).slice(0, 20).map((r) => { const t = r.status === 'running' ? 'work' : r.status === 'waiting_for_approval' ? 'wait' : r.status === 'completed' || r.status === 'succeeded' ? 'done' : 'err'; return '<div class="row"' + (r.taskId ? ' data-act="thread" data-k="' + esc(r.taskId) + '"' : '') + '><span class="dot ' + t + '"></span><div class="grow"><div class="t">v' + r.version + ' · ' + esc(String(r.status).replace(/_/g, ' ')) + '</div><div class="m">' + esc(when(r.startedAt)) + ' · ' + r.history.length + ' steps</div></div>' + (r.taskId ? '<span class="go">' + ICON.right + '</span>' : '') + '</div>'; }).join('');
      setList(steps + '<div class="sec">History</div>' + (hist ? '<div class="group">' + hist + '</div>' : '<div class="card small mute">No runs recorded yet.</div>'), JSON.stringify([w, v.history]));
    },
  },
  skills: {
    title: 'Skills',
    top: () => '<div class="search">' + ICON.search + '<input class="field" id="q" type="search" placeholder="Filter skills" value="' + esc(S.view.q || '') + '"></div>',
    wire: () => { $('#q').addEventListener('input', (e) => { S.view.q = e.target.value; PAGES.skills.paint(); }); },
    load: async () => { S.skills = await rpc('skill.list'); },
    paint: () => {
      if (!S.skills) return setList(loading(), 'sload');
      const q = (S.view.q || '').toLowerCase();
      const list = S.skills.filter((s) => !q || s.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
      if (!S.skills.length) return setList(emptyHtml('book', 'No skills yet', 'Agents learn skills as they work, or you can write them on your Mac.'), 'snone');
      if (!list.length) return setList('<div class="card small mute">No skills match “' + esc(S.view.q) + '”.</div>', 'snomatch' + q);
      setList('<div class="group">' + list.map((s) => '<div class="row" data-act="skill" data-id="' + s.id + '">' + ico('book') + '<div class="grow"><div class="t">' + esc(s.name) + '</div><div class="m"><span class="pill">' + esc(s.scope) + '</span> v' + s.currentVersion + ' · updated ' + ago(s.updatedAt) + ' ago</div></div><span class="go">' + ICON.right + '</span></div>').join('') + '</div>', JSON.stringify([list, q]));
    },
  },
  skill: {
    title: (v) => (S.skills?.find((s) => s.id === v.id) || {}).name || 'Skill',
    load: async () => { S.view.skill = await rpc('skill.get', { skillId: S.view.id }); },
    paint: () => {
      const s = S.view.skill; if (!s) return setList(loading(), 'skload');
      const b = s.body || {};
      const list = (items) => (items || []).length ? '<ul class="steps">' + items.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '<div class="small mute">—</div>';
      setList('<div class="card"><div class="tiny mute"><span class="pill" style="margin:0 6px 0 0">' + esc(s.scope) + '</span>v' + s.currentVersion + ' · updated ' + esc(when(s.updatedAt)) + '</div><p class="prose" style="margin:10px 0 0">' + esc(b.purpose) + '</p>' + (b.applicability ? '<p class="small mute" style="margin:6px 0 0">' + esc(b.applicability) + '</p>' : '') + '</div>'
        + '<div class="card"><h3>Steps</h3><ol class="steps">' + (b.steps || []).map((st) => '<li>' + esc(st.instruction) + ((st.constraints || []).length ? '<span class="tiny mute">' + esc(st.constraints.join(' · ')) + '</span>' : '') + '</li>').join('') + '</ol></div>'
        + '<div class="card"><h3>Needs</h3>' + list(b.requiredContext) + '<h3 style="margin-top:10px">Tools</h3>' + list(b.toolRequirements) + '</div>'
        + '<div class="card"><h3>Done when</h3>' + list(b.verificationCriteria) + (b.failureHandling ? '<h3 style="margin-top:10px">If it fails</h3><p class="prose small" style="margin:4px 0 0">' + esc(b.failureHandling) + '</p>' : '') + '</div>', JSON.stringify(s));
    },
  },
  memory: {
    title: 'Memory',
    top: () => '<div class="search">' + ICON.search + '<input class="field" id="q" type="search" placeholder="Search memory" enterkeyhint="search" value="' + esc(S.memory.q) + '"></div><div class="seg" id="layers">' + [['', 'All'], ['personal', 'Personal'], ['project', 'Project'], ['task', 'Task'], ['procedural', 'How-to']].map(([k, l]) => '<button class="' + (S.memory.layer === k ? 'on' : '') + '" data-layer="' + k + '">' + l + '</button>').join('') + '</div>',
    wire: () => {
      let timer = 0;
      $('#q').addEventListener('input', (e) => { S.memory.q = e.target.value; clearTimeout(timer); timer = setTimeout(() => { S.memory.hits = null; S.sig = {}; PAGES.memory.paint(); refresh(); }, 350); });
      $('#layers').addEventListener('click', (e) => { const b = e.target.closest('[data-layer]'); if (!b) return; S.memory.layer = b.dataset.layer; $$('#layers button').forEach((x) => x.classList.toggle('on', x === b)); S.memory.hits = null; S.sig = {}; PAGES.memory.paint(); refresh(); });
    },
    load: async () => { const m = S.memory; m.hits = await rpc('memory.search', { ...(m.q.trim() ? { text: m.q.trim() } : {}), ...(m.layer ? { layer: m.layer } : {}), limit: 100 }); },
    paint: () => {
      const hits = S.memory.hits; if (!hits) return setList(loading(), 'mload');
      if (!hits.length) return setList(emptyHtml('brain', S.memory.q ? 'Nothing found' : 'No memories yet', S.memory.q ? 'Try other words, or another layer.' : 'Conductor remembers facts and preferences as you work.'), 'mnone' + S.memory.q + S.memory.layer);
      setList('<div class="group">' + hits.map((h) => { const m = h.memory; return '<div class="row" data-act="mem" data-id="' + m.id + '" style="align-items:flex-start"><div class="grow"><div style="font-size:14.5px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere" class="md">' + inline(m.content) + '</div><div class="m" style="margin-top:4px"><span class="pill">' + esc(m.layer) + '</span> ' + esc(String(m.veracity || '').replace(/_/g, ' ')) + ' · ' + ago(m.createdAt) + ' ago</div></div></div>'; }).join('') + '</div>', JSON.stringify(hits));
    },
  },
  learning: {
    title: 'Learning',
    actions: () => '<button class="btn sm" data-act="learnrun" style="margin-right:6px">' + ICON.retry + 'Run now</button>',
    load: async () => { const [status, proposals] = await Promise.all([rpc('learning.status'), rpc('learning.proposals')]); S.learning = { status, proposals }; },
    paint: () => {
      const L = S.learning; if (!L) return setList(loading(), 'lload');
      const st = L.status || {}; const last = st.lastRun;
      const head = '<div class="stats"><div class="stat"><div class="k">Mode</div><div class="v" style="font-size:16px">' + (st.config?.enabled === false ? 'Off' : st.config?.mode === 'auto' ? 'Automatic' : 'Ask me') + '</div></div><div class="stat"><div class="k">Next review</div><div class="v" style="font-size:16px">' + (st.running ? 'Running' + eq : st.nextRunAt ? esc(new Date(st.nextRunAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : '—') + '</div></div></div>'
        + (last ? '<div class="card small"><span class="dot ' + (last.status === 'completed' ? 'done' : last.status === 'failed' ? 'err' : '') + '" style="display:inline-block;margin-right:6px"></span>Last review ' + ago(last.startedAt) + ' ago · ' + esc(last.detail || last.status) + '</div>' : '');
      const all = (L.proposals || []).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const open = all.filter((p) => p.status === 'proposed'); const past = all.filter((p) => p.status !== 'proposed').slice(0, 20);
      const evidence = (p) => '<dl class="kv" style="margin-top:8px"><dt>Failure rate</dt><dd>' + pct(p.baseline?.failureRate) + ' → <b>' + pct(p.projected?.failureRate) + '</b></dd><dt>Time</dt><dd>' + dur(p.baseline?.meanDurationMs) + ' → <b>' + dur(p.projected?.meanDurationMs) + '</b></dd><dt>Based on</dt><dd>' + (p.baseline?.sampleSize ?? 0) + ' runs</dd></dl>';
      const card = (p) => '<div class="card"><div class="tiny mute"><span class="pill blue" style="margin:0 6px 0 0">' + esc(String(p.kind).replace(/_/g, ' ')) + '</span>' + ago(p.createdAt) + ' ago</div><div style="font-weight:500;margin-top:6px">' + esc(p.summary) + '</div>' + evidence(p) + '<div class="actions"><button class="btn primary" data-act="learnyes" data-id="' + p.id + '">Approve</button><button class="btn" data-act="learnno" data-id="' + p.id + '">Reject</button></div></div>';
      const pastRows = past.map((p) => '<div class="row"><span class="dot ' + (p.status === 'approved' ? 'done' : '') + '"></span><div class="grow"><div class="t" style="font-weight:400;font-size:14px">' + esc(p.summary) + '</div><div class="m">' + esc(p.rolledBackAt ? 'rolled back' : p.status) + ' · ' + ago(p.resolvedAt || p.createdAt) + ' ago</div></div></div>').join('');
      setList(head + '<div class="sec">Waiting for you<span class="c">' + open.length + '</span></div>' + (open.length ? open.map(card).join('') : '<div class="card small mute">No proposals right now. Conductor reviews your agents’ results every few minutes.</div>') + (pastRows ? '<div class="sec">Decided</div><div class="group">' + pastRows + '</div>' : ''), JSON.stringify(L));
    },
  },
};
// ---- search (the Mac's ⌘K palette) ---------------------------------------------------------------
/** Text with each search term highlighted; escaped piece by piece so no markup breaks. */
function mark(text, terms) {
  const s = String(text ?? ''); if (!terms.length) return esc(s);
  const low = s.toLowerCase(); const on = new Array(s.length).fill(false);
  for (const t of terms) { let i = low.indexOf(t); while (i >= 0) { for (let k = i; k < i + t.length; k += 1) on[k] = true; i = low.indexOf(t, i + t.length); } }
  let out = '', cur = false, buf = '';
  const flush = () => { out += cur ? '<mark>' + esc(buf) + '</mark>' : esc(buf); buf = ''; };
  for (let i = 0; i < s.length; i += 1) { if (on[i] !== cur) { flush(); cur = on[i]; } buf += s[i]; }
  flush(); return out;
}
async function searchMemory() {
  const v = S.view; const q = (v.q || '').trim(); if (q.length < 3) return;
  try { const hits = await rpc('memory.search', { text: q, limit: 8 }); if (S.view === v && (v.q || '').trim() === q) { v.mem = hits; PAGES.search.paint(); } } catch { /* memory is optional */ }
}
function paintSearch() {
  const v = S.view; const terms = (v.q || '').toLowerCase().split(/\s+/).filter(Boolean); const idle = !terms.length;
  const hit = (...xs) => terms.every((t) => xs.join(' ').toLowerCase().includes(t));
  const row = (attrs, icon, label, hint) => '<div class="row" ' + attrs + '>' + icon + '<div class="grow"><div class="t">' + mark(label, terms) + '</div>' + (hint ? '<div class="m">' + mark(hint, terms) + '</div>' : '') + '</div><span class="go">' + ICON.right + '</span></div>';
  const groups = [];
  const add = (label, items, idleLimit) => { const list = idle ? (idleLimit === 0 ? [] : items.slice(0, idleLimit ?? items.length)) : items.filter((x) => hit(x.label, x.hint || '', x.kw || '')).slice(0, 20); if (list.length) groups.push('<div class="sec">' + label + '</div><div class="group">' + list.map((x) => row(x.attrs, x.icon, x.label, x.hint)).join('') + '</div>'); };
  add('Actions', [
    { attrs: 'data-act="newtask"', icon: ico('edit'), label: 'New task', kw: 'thread work start' },
    { attrs: 'data-act="newchat"', icon: ico('chat'), label: 'New chat', kw: 'conversation ask' },
    { attrs: 'data-act="newgroup"', icon: ico('agents'), label: 'New group chat', kw: 'agents' },
    ...S.projects.map((p) => ({ attrs: 'data-act="newtask" data-p="' + esc(p.id) + '"', icon: ico('folder'), label: 'New task in ' + p.name, kw: 'project thread' })),
  ], 2);
  add('Go to', [
    ...['work', 'chat', 'agents', 'inbox'].map((k) => ({ attrs: 'data-act="tab" data-v="' + k + '"', icon: ico(k), label: TITLE[k], kw: { work: 'threads board', chat: 'home conversations spaces', agents: 'sandbox bots', inbox: 'approvals questions suggestions' }[k] })),
    { attrs: 'data-act="page" data-v="active"', icon: ico('bolt'), label: 'Active tasks', kw: 'running' },
    { attrs: 'data-act="page" data-v="flows"', icon: ico('flow'), label: 'Workflows', kw: 'flows automations run' },
    { attrs: 'data-act="page" data-v="skills"', icon: ico('book'), label: 'Skills' },
    { attrs: 'data-act="page" data-v="memory"', icon: ico('brain'), label: 'Memory', kw: 'remember facts' },
    { attrs: 'data-act="page" data-v="learning"', icon: ico('cap'), label: 'Learning', kw: 'routing proposals' },
    { attrs: 'data-act="page" data-v="usage"', icon: ico('usage'), label: 'Usage', kw: 'cost tokens limits quota' },
    { attrs: 'data-act="page" data-v="appearance"', icon: ico('palette'), label: 'Appearance', kw: 'theme dark light colour color' },
  ], 0);
  const threads = [...(S.work?.groups ?? []).flatMap((g) => g.threads), ...(S.work?.agentChats ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  add('Threads', threads.map((t) => ({ attrs: 'data-act="thread" data-k="' + esc(t.key) + '"', icon: '<span class="ico"><span class="dot ' + tone(t.state) + '"></span></span>', label: t.title, hint: [t.project || (t.agentId ? agentById(t.agentId)?.name : ''), ago(t.updatedAt)].filter(Boolean).join(' · ') })), 6);
  add('Chats', (S.chats || []).map((c) => ({ attrs: 'data-act="chat" data-id="' + c.id + '"', icon: ico('chat'), label: c.title, hint: [spaceName(c.spaceId), ago(c.updatedAt)].filter(Boolean).join(' · ') })), 5);
  add('Agents', S.agents.map((a) => ({ attrs: 'data-act="agent" data-id="' + a.id + '"', icon: avatar(a, undefined, true), label: a.name, hint: a.description || '' })), 0);
  add('Projects', S.projects.map((p) => ({ attrs: 'data-act="project" data-id="' + p.id + '"', icon: ico('folder'), label: p.name })), 0);
  if (!idle && v.mem && v.mem.length) groups.push('<div class="sec">Memory</div><div class="group">' + v.mem.map((h) => '<div class="row" data-act="mem" data-id="' + h.memory.id + '">' + ico('brain') + '<div class="grow"><div class="t" style="font-weight:400;font-size:14px">' + mark(h.memory.content, terms) + '</div><div class="m">' + esc(h.memory.layer) + '</div></div></div>').join('') + '</div>');
  const none = !groups.length ? '<div class="empty">' + ico('search') + '<b>No matches</b><span>Nothing matches “' + esc(v.q) + '”.' + ((v.q || '').trim().length >= 3 && !v.mem ? ' Still searching memory…' : '') + '</span></div>' : '';
  setList(groups.join('') + none, JSON.stringify([v.q, v.mem, S.chats, S.work, S.agents, S.projects, S.spaces]));
}

// ---- appearance page --------------------------------------------------------------------------------
const swatch = (id, mode) => ((THEMES.find((t) => t.id === id) || THEMES[0] || {})[mode] || { sw: {} }).sw;
function sketch(sw) {
  return '<span class="sk" style="' + esc('background:' + sw.canvas) + '"><i style="' + esc('background:' + sw.surfaceOverlay + ';box-shadow:0 0 0 1px ' + sw.border) + '"></i><b style="' + esc('background:' + sw.border) + '"></b><b style="' + esc('background:' + sw.border) + '"></b><u style="' + esc('background:' + sw.surfaceOverlay + ';box-shadow:0 0 0 1px ' + sw.border) + '"><em style="' + esc('background:' + sw.messageAction) + '"></em></u></span>';
}
function orb(theme, mode, picked) {
  const sw = theme[mode].sw;
  const spec = mode === 'light' ? { base: '#ffffff', a: '72% 22%', b: '18% 82%', m: 72 } : { base: '#09090b', a: '28% 78%', b: '82% 18%', m: 62 };
  const paint = 'background-color:color-mix(in oklab,' + sw.canvas + ' 80%,' + spec.base + ');background-image:radial-gradient(circle at ' + spec.a + ',' + sw.accent + ' 0%,color-mix(in oklab,' + sw.accent + ' ' + spec.m + '%,transparent) 28%,transparent 58%),radial-gradient(circle at ' + spec.b + ',color-mix(in oklab,' + sw.messageAction + ' 45%,transparent) 0%,transparent 55%)';
  return '<button class="orb ' + mode + (picked ? ' on' : '') + '" data-act="orb" data-v="' + esc(theme.id) + '" data-m="' + mode + '" aria-pressed="' + picked + '" aria-label="Use ' + esc(theme.label) + ' ' + mode + '"><span><span style="' + esc(paint) + '"></span></span>' + (picked ? '<i>' + (mode === 'light' ? ICON.sun : ICON.moon) + '</i>' : '') + '</button>';
}
function paintAppearance() {
  const shown = isDark() ? 'dark' : 'light';
  const scheme = (k) => '<button class="scheme' + (look.scheme === k ? ' on' : '') + '" data-act="scheme" data-v="' + k + '" role="radio" aria-checked="' + (look.scheme === k) + '">'
    + (k === 'system' ? '<span class="sk2">' + sketch(swatch(look.theme, 'light')) + '<span class="half">' + sketch(swatch(look.theme, 'dark')) + '</span></span>' : sketch(swatch(look.theme, k)))
    + '<span>' + { system: 'System', light: 'Light', dark: 'Dark' }[k] + '</span></button>';
  const themes = THEMES.map((t) => '<div class="theme' + (look.theme === t.id ? ' on' : '') + '" data-act="theme" data-v="' + esc(t.id) + '" role="button" tabindex="0" aria-pressed="' + (look.theme === t.id) + '"><div class="orbs">' + ['light', 'dark'].map((m) => orb(t, m, look.theme === t.id && (look.scheme === 'system' || shown === m))).join('') + '</div><b>' + esc(t.label) + '</b></div>').join('');
  setList('<div class="sec">Color scheme</div><div class="schemes" role="radiogroup" aria-label="Color scheme">' + ['system', 'light', 'dark'].map(scheme).join('') + '</div><div class="sec">Theme</div><div class="themes">' + themes + '</div><p class="tiny mute" style="margin:14px 4px">The same themes as Conductor on your Mac. This phone keeps its own choice.</p>', JSON.stringify(look) + shown);
}
function setLook(next) { Object.assign(look, next); ls.set('cp.scheme', look.scheme); ls.set('cp.theme', look.theme); applyLook(true); buzz(4); S.sig = {}; paintList(); }

// ---- usage limits (the Mac's Limits view) -------------------------------------------------------------
const clamp = (x) => Math.min(100, Math.max(0, Math.round(x)));
const pctLeft = (l) => typeof l.remainingPercent === 'number' && Number.isFinite(l.remainingPercent) ? clamp(l.remainingPercent) : typeof l.usedPercent === 'number' && Number.isFinite(l.usedPercent) ? clamp(100 - l.usedPercent) : undefined;
function countdown(iso) {
  const ms = Date.parse(iso || '') - Date.now(); if (!(ms > 0)) return undefined;
  const m = Math.floor(ms / 60000); if (m < 1) return '<1m';
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + mm + 'm' : mm + 'm';
}
const KIND = { session: 'Session', daily: 'Daily', weekly: 'Weekly' };
const levelOf = (p) => p <= 5 ? 'crit' : p <= 20 ? 'low' : '';
/** The window with the least left, across every CLI (or just one). */
function tightest(clients, key) {
  let best = null;
  for (const c of clients || []) { if (key && c.key !== key) continue; for (const l of c.limits || []) { const p = pctLeft(l); if (p !== undefined && (!best || p < best.p)) best = { p, l, c }; } }
  return best;
}
function limitPill() { const t = tightest(S.limits); return t ? '<span class="pill ' + (t.p <= 5 ? 'err' : t.p <= 20 ? 'wait' : '') + '">' + t.p + '% left</span>' : ''; }
function limitCard(l, client) {
  const p = pctLeft(l); const reset = countdown(l.resetsAt);
  const at = Date.parse(l.resetsAt || ''); const win = (l.windowMinutes || 0) * 60000;
  const pace = Number.isFinite(at) && win > 0 ? Math.min(1, Math.max(0, (at - Date.now()) / win)) : undefined;
  const name = KIND[l.kind] || l.kind;
  return '<div class="limit"><div class="small">' + esc(name) + (l.label ? ' <span class="mute">' + esc(l.label) + '</span>' : '') + '</div>'
    + (p !== undefined ? '<div class="lp"><b>' + p + '%</b> left</div><div class="track ' + levelOf(p) + '" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + p + '" aria-valuetext="' + p + '% left" aria-label="' + esc(client + ' ' + (l.label ? l.label + ' ' : '') + name.toLowerCase() + ' limit') + '"><i style="width:' + p + '%"></i>' + (pace !== undefined ? '<s style="left:' + (pace * 100).toFixed(1) + '%" title="Time left in this window"></s>' : '') + (reset ? '<em>' + ICON.retry + reset + '</em>' : '') + '</div>'
      : '<div class="small mute" style="margin-top:4px">Remaining percentage not reported' + (reset ? ' · resets in ' + reset : '') + '</div>')
    + '</div>';
}
function limitsHtml(u) {
  const clients = u.clients || [];
  if (!clients.length) return emptyHtml('usage', 'No attached CLIs', 'Attach an agent CLI on your Mac to see its session, daily and weekly limits here.');
  const reporting = clients.filter((c) => (c.limits || []).length);
  const explained = clients.filter((c) => !(c.limits || []).length && c.limitStatus);
  const order = ['daily', 'session', 'weekly'];
  let h = reporting.length ? '' : '<div class="hint">' + ICON.usage + 'No CLI has reported a quota window yet. Claude Code, Codex, Antigravity and OpenCode report theirs after they run.</div>';
  h += reporting.map((c) => {
    const checked = c.limits.reduce((a, l) => l.reportedAt && (!a || l.reportedAt > a) ? l.reportedAt : a, undefined);
    return '<div class="sec"><b style="color:var(--fg);font-weight:600;font-size:14px">' + esc(c.label) + '</b><span class="end tiny">' + c.sessions + ' sessions · ' + fmt(c.totalTokens) + ' tokens' + (checked ? ' · ' + (ago(checked) === 'now' ? 'just now' : ago(checked) + ' ago') : '') + '</span></div>'
      + order.flatMap((k) => c.limits.filter((l) => l.kind === k)).map((l) => limitCard(l, c.label)).join('');
  }).join('');
  if (explained.length) h += '<div class="sec">No limit data</div><div class="group">' + explained.map((c) => '<div class="row" style="align-items:flex-start"><div class="grow"><div class="t">' + esc(c.label) + ' <span class="pill ' + (c.limitStatus.state === 'signed-out' ? 'wait' : '') + '">' + ({ 'signed-out': 'Signed out', 'no-subscription': 'No quota plan' }[c.limitStatus.state] || 'No answer') + '</span></div><div class="m" style="white-space:normal">' + esc(c.limitStatus.detail) + '</div></div></div>').join('') + '</div>';
  return h;
}
/** A warning over the composer when the CLI this message will run on is nearly out. */
function limitWarn() {
  const p = pickState(); const a = S.view.agentId ? agentById(S.view.agentId) : null;
  const cli = p.cli || (a && a.clis.length === 1 ? a.clis[0] : ''); if (!cli) return '';
  const t = tightest(S.limits, cli); if (!t || t.p > 10) return '';
  const reset = countdown(t.l.resetsAt);
  return '<div class="lowlim ' + levelOf(t.p) + '">' + ICON.usage + '<span>' + esc(cliName(cli)) + ' has ' + t.p + '% of its ' + (KIND[t.l.kind] || '').toLowerCase() + ' limit left' + (reset ? ' · resets in ' + reset : '') + '</span></div>';
}

function latestVersions(list) { const by = new Map(); for (const w of list || []) { const c = by.get(w.workflowId); if (!c || w.version > c.version) by.set(w.workflowId, w); } return [...by.values()].sort((a, b) => a.name.localeCompare(b.name)); }

function bar(left) { const p = clamp(left); return '<div class="bar2 ' + (p <= 5 ? 'full' : p <= 20 ? 'hot' : '') + '"><i style="width:' + p + '%"></i></div>'; }
function paintUsage() {
  const u = S.usage;
  const views = '<div class="seg">' + [['overview', 'Overview'], ['limits', 'Limits']].map(([k, l]) => '<button class="' + (S.usageView === k ? 'on' : '') + '" data-act="uview" data-v="' + k + '">' + l + '</button>').join('') + '</div>';
  if (!u) return setList(views + loading(), 'uload');
  if (S.usageView === 'limits') return setList(views + limitsHtml(u), JSON.stringify(['l', u.clients]));
  const chips = '<div class="seg">' + [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']].map(([k, l]) => '<button class="' + (S.range === k ? 'on' : '') + '" data-act="range" data-v="' + k + '">' + l + '</button>').join('') + '</div>';
  const head = '<div class="stats"><div class="stat"><div class="k">Tokens</div><div class="v">' + fmt(u.totals.totalTokens) + '</div></div><div class="stat"><div class="k">Est. cost</div><div class="v">' + money(u.totals) + '</div></div></div><p class="lede">' + u.totals.sessions + ' runs across chats, tasks and agents</p>';
  const cl = u.clients.map((c) => '<div class="card"><div style="display:flex;align-items:baseline;gap:8px"><h3 style="flex:1">' + esc(c.label) + '</h3><b style="font-variant-numeric:tabular-nums">' + money(c) + '</b></div><div class="tiny mute">' + fmt(c.totalTokens) + ' tokens · ' + c.sessions + ' runs</div>'
    + (c.limits || []).map((l) => { const left = pctLeft(l); return left === undefined ? '' : '<div class="small" style="margin-top:10px;display:flex;gap:6px"><span style="flex:1">' + esc((KIND[l.kind] || l.kind) + (l.label ? ' · ' + l.label : '')) + '</span><span class="mute" style="font-variant-numeric:tabular-nums">' + left + '% left' + (countdown(l.resetsAt) ? ' · ' + countdown(l.resetsAt) : '') + '</span></div>' + bar(left); }).join('')
    + (!(c.limits || []).length && c.limitStatus ? '<div class="small mute" style="margin-top:8px">' + esc(c.limitStatus.detail || '') + '</div>' : '') + '</div>').join('');
  const proj = u.byProject.length ? '<div class="sec">By project</div><div class="group">' + u.byProject.slice(0, 8).map((p) => '<div class="row" style="min-height:50px"><div class="grow"><div class="t">' + esc(p.label) + '</div><div class="m">' + fmt(p.totalTokens) + ' tokens</div></div><b class="end" style="color:var(--fg)">' + money(p) + '</b></div>').join('') + '</div>' : '';
  setList(views + chips + head + cl + proj, JSON.stringify([u, S.range]));
}

// ---- data loading ----------------------------------------------------------------------------
async function loadInbox() {
  const [ap, qs, sg, rs] = await Promise.all([rpc('approval.list'), rpc('question.list'), soft(rpc('suggestion.list'), []), soft(rpc('resume.snapshot'), { items: [] })]);
  S.approvals = ap.filter((a) => a.status === 'pending'); S.questions = qs.filter((q) => q.status === 'pending');
  S.suggestions = sg.filter((s) => s.status === 'suggested' || s.status === 'awaiting_authorization');
  S.resume = (rs.items || []).filter((x) => x.classification !== 'RESUMABLE' || FAILED.includes(x.state));
  S.inboxAt = Date.now();
}
async function refresh() {
  if (!token || document.hidden) return;
  // Limits change slowly; keep a copy for the composer warning and the More tab.
  if (Date.now() - S.limitsAt > 60000) { S.limitsAt = Date.now(); soft(rpc('usage.summary', { range: '24h' }), null).then((u) => { if (u) { S.limits = u.clients; const w = $('#lowlim'); if (w) w.innerHTML = limitWarn(); } }); }
  try {
    if (S.view.t === 'thread') return await refreshThread();
    if (S.view.t === 'chat') return await refreshChat();
    if (S.view.t === 'group') return await refreshGroup();
    const page = PAGES[S.view.t];
    if (page) { const v = S.view; await page.load(); if (S.view === v && !swiping) page.paint(); return; }
    const [work, agents, groupInfo] = await Promise.all([api('/api/work', S.project ? { workspaceId: S.project } : {}), rpc('agents.sandbox.list'), rpc('agents.group.list')]);
    S.work = work; S.agents = agents; S.groups = Array.isArray(groupInfo) ? groupInfo : (groupInfo.groups || []);
    if (S.tab === 'inbox' || Date.now() - S.inboxAt > 20000) await loadInbox();
    if (S.tab === 'chat') { const [chats, spaces] = await Promise.all([rpc('chat.list'), soft(rpc('chat.listSpaces'), S.spaces || [])]); S.chats = chats.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); S.spaces = spaces; }
    if (S.tab === 'more') S.active = await soft(rpc('task.listActive'), S.active);
    if (S.tab === 'more' || !S.projects.length) S.projects = await rpc('workspace.list');
    if (S.view.t === 'tab' && !swiping) { updateTabBadge(); paintList(); }
  } catch (e) { if (!S.err) { S.err = true; toast(e.message); setTimeout(() => { S.err = false; }, 8000); } }
}
function updateTabBadge() { const tb = $('.tabs'); if (tb) { const html = tabBar(); if (tb.outerHTML !== html) tb.outerHTML = html; } }
let pollTimer = 0;
let pollBusy = false;
function schedulePoll() {
  clearTimeout(pollTimer);
  const fast = (S.view.t === 'thread' || S.view.t === 'chat') && S.chat?.working;
  pollTimer = setTimeout(async () => {
    if (!sheetEl && !pollBusy) {
      pollBusy = true;
      try { await refresh(); } finally { pollBusy = false; }
    }
    schedulePoll();
  }, fast ? 280 : 3000);
}
schedulePoll();
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); schedulePoll(); } });

// ---- thread view (Work threads and agent chats) -------------------------------------------------------
const agentById = (id) => S.agents.find((a) => a.id === id);
function cliName(id) { return (S.cli.find((c) => c.id === id) || {}).name || id; }
const stick = (agentId) => { try { return JSON.parse(ls.get('cp.pick.' + agentId) || '{}'); } catch { return {}; } };
function pickState() {
  const v = S.view;
  if (v.t === 'chat') { const st = stick('chat'); return { cli: st.cli || '', model: st.model || '', modelLabel: st.modelLabel || '', effort: st.effort || '' }; }
  if (v.agentId) { const st = stick(v.agentId); return { cli: st.cli || '', model: st.model || '', modelLabel: st.modelLabel || '', effort: st.effort || '' }; }
  return v.pick || { cli: '', model: '', effort: '' };
}
function setPick(p) { if (S.view.t === 'chat') ls.set('cp.pick.chat', JSON.stringify(p)); else if (S.view.agentId) ls.set('cp.pick.' + S.view.agentId, JSON.stringify(p)); else S.view.pick = p; }

function paintThreadShell() {
  const v = S.view; const a = v.agentId ? agentById(v.agentId) : null;
  const title = a ? a.name : (v.title || (v.t === 'chat' ? 'New chat' : 'Thread'));
  const lead = a ? avatar(a, undefined, true) : '';
  const buttons = (v.t === 'thread' && !a ? '<button class="ib" id="subbtn" data-act="subagents" aria-label="Subagents" style="display:none;width:auto;padding:0 8px;gap:2px">' + ICON.users + '<span class="hdr-badge" id="subcnt">0</span></button>' : '')
    + (a ? '<button class="ib" data-act="watch" aria-label="Watch the sandbox">' + ICON.eye + '</button><button class="ib" data-act="chats" aria-label="Chats">' + ICON.clock + '</button>' : '')
    + '<button class="ib" data-act="tmenu" aria-label="More actions">' + ICON.dots + '</button>';
  app.innerHTML = '<div class="screen no-tabs glass ' + anim() + '"><header class="bar sub-page"><button class="ib" data-act="back" aria-label="Back">' + ICON.back + '</button><div class="lead">' + lead + '<div class="ttl"><div style="display:flex;align-items:center;min-width:0"><span id="pcrumb"></span><h2 id="ttl">' + esc(title) + '</h2></div><div class="sub" id="sub"></div></div></div>' + buttons + '</header>'
    + '<div class="stage"><div class="chat" id="chat">' + '<div class="empty" style="margin:auto">' + working('Loading') + '</div>' + '</div><button class="jump" id="jump" data-act="jump" aria-label="Jump to latest">' + ICON.down + '</button></div>'
    + composerHtml() + '</div>';
  wireComposer();
  $('#chat').addEventListener('scroll', onChatScroll, { passive: true });
  glassify(); S.chat = null; atBottom = true; refresh();
}
const PERM_LABELS = { read_only: 'Read-only', assisted_execution: 'Assisted', trusted_automation: 'Trusted' };
/** A MenuSelect trigger, the Mac app's pill variant: label and a chevron that turns while open. */
const trig = (act, label, { icon, on, cls } = {}) => '<button class="chip trig' + (on ? ' on' : '') + (cls ? ' ' + cls : '') + '" data-act="' + act + '" aria-haspopup="menu" aria-expanded="false">' + (icon ? ICON[icon] : '') + '<span>' + esc(label) + '</span><i class="cv">' + ICON.chev + '</i></button>';
function composerHtml(opts = {}) {
  const v = S.view; const p = pickState();
  const a = v.agentId ? agentById(v.agentId) : null;
  const group = v.t === 'group';
  const steerLabel = S.chat?.steerInPlace ? 'Steer' : 'Interrupt';
  const perm = v.permissionMode || '';
  // The Mac app's ModelEffortPicker + per-thread permission scope + in-place steer.
  const chips = group ? '' : trig('pickcli', p.cli ? cliName(p.cli) : 'Auto', { icon: 'cpu', on: !!p.cli })
    + (p.cli ? trig('pickmodel', p.model ? (p.modelLabel || p.model) : 'Auto model', { on: !!p.model }) : '')
    + (p.cli && p.model ? trig('pickeffort', p.effort ? p.effort.charAt(0).toUpperCase() + p.effort.slice(1) : 'Auto effort', { on: !!p.effort }) : '')
    + (v.t === 'thread' && !a ? trig('pickperm', perm ? (PERM_LABELS[perm] || perm) : 'Default perms', { icon: 'shield', on: !!perm }) : '')
    + (v.t === 'thread' && S.chat?.working ? trig('mode', v.mode === 'steer' ? steerLabel : 'Queue', { icon: v.mode === 'steer' ? 'steer' : 'queue', cls: v.mode === 'steer' ? 'warn' : 'blue' }) : '');
  const draft = S.drafts[draftKey()] || { text: '', atts: [] };
  const ph = opts.placeholder || (a ? 'Message ' + a.name : v.t === 'chat' ? 'Ask anything' : v.key ? 'Reply or /compact, /clear, /restart' : 'Describe the task');
  return '<div class="composer">' + (group ? '<div class="chips top" id="targets"></div>' : '<div id="lowlim">' + limitWarn() + '</div>') + '<div class="inline-inbox" id="inline-inbox"></div><div id="suggest"></div><div class="queue" id="queue"></div><div class="box"><div class="atts" id="atts">' + attChips(draft.atts) + '</div><textarea id="ta" rows="1" placeholder="' + esc(ph) + '" enterkeyhint="send">' + esc(draft.text) + '</textarea><div class="tools"><button class="ib" data-act="attach" aria-label="Attach">' + ICON.clip + '</button><div class="grow" id="chips">' + chips + '</div><button class="send" id="send" data-act="' + (group ? 'gsend' : 'send') + '" aria-label="Send" disabled>' + ICON.send + '</button></div></div><input id="file" type="file" multiple hidden></div>';
}
const attChips = (atts) => atts.map((x, i) => '<div class="att"><span>' + esc(x.name) + '</span>' + (x.busy ? '<span class="glyph" aria-label="Uploading">·</span>' : '') + '<button data-act="rmatt" data-i="' + i + '" aria-label="Remove">×</button></div>').join('');
function draftKey() { return S.view.t + ':' + (S.view.agentId || '') + ':' + (S.view.key || S.view.id || 'new'); }
function draft() { return (S.drafts[draftKey()] ||= { text: '', atts: [] }); }
function wireComposer() {
  const ta = $('#ta'); if (!ta) return;
  const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 150) + 'px'; };
  ta.addEventListener('input', () => { draft().text = ta.value; grow(); syncSend(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(hover:hover)').matches) { e.preventDefault(); $('#send').click(); } });
  $('#file').addEventListener('change', async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    for (const f of files) {
      const d = draft(); const item = { name: f.name || 'photo', busy: true }; d.atts.push(item); $('#atts').innerHTML = attChips(d.atts); syncSend();
      try { const ref = await upload(f); item.id = ref.id; item.name = ref.name || item.name; } catch (err) { d.atts.splice(d.atts.indexOf(item), 1); fail(err); }
      item.busy = false; const el = $('#atts'); if (el) el.innerHTML = attChips(draft().atts); syncSend();
    }
  });
  grow(); syncSend();
}
function syncSend() {
  const b = $('#send'); if (!b) return;
  const d = draft(); const busy = S.chat?.working && S.view.t !== 'group';
  const has = d.text.trim() !== '' && !d.atts.some((x) => x.busy);
  if (busy && !has) { b.className = 'send stop'; b.innerHTML = ICON.stop; b.dataset.mode = 'stop'; b.disabled = false; b.setAttribute('aria-label', 'Stop'); }
  else { b.className = 'send'; b.innerHTML = ICON.send; b.dataset.mode = 'send'; b.disabled = !has; b.setAttribute('aria-label', 'Send'); }
}
function syncChips() { const w = $('#lowlim'); if (w) w.innerHTML = limitWarn(); const c = $('#chips'); if (!c) return; const tmp = document.createElement('div'); tmp.innerHTML = composerHtml(); const n = $('#chips', tmp); if (n && c.innerHTML !== n.innerHTML) c.innerHTML = n.innerHTML; }
let atBottom = true;
// Glass chat (the Mac's floating message box): the header and composer sit
// over the conversation, which scrolls underneath them blurred. The chat is
// padded by their live heights so the first and last messages stay clear.
let glassObserver = null;
function glassify() {
  glassObserver?.disconnect();
  const screen = $('.screen.glass'); if (!screen) return;
  const head = $('header.bar', screen), foot = $('.composer', screen);
  const set = () => {
    screen.style.setProperty('--top', head.offsetHeight + 'px');
    screen.style.setProperty('--bot', foot.offsetHeight + 'px');
    const c = $('#chat'); if (c && atBottom) c.scrollTop = c.scrollHeight;
  };
  glassObserver = new ResizeObserver(set); glassObserver.observe(head); glassObserver.observe(foot); set();
}
function onChatScroll() { const c = $('#chat'); atBottom = c.scrollHeight - c.scrollTop - c.clientHeight < 80; $('#jump')?.classList.toggle('show', !atBottom); }
/**
 * Bring `from` in line with `to`, touching only what changed: earlier
 * messages, their frames and open data tables stay put while a reply streams.
 */
function morph(from, to) {
  const a = [...from.childNodes], b = [...to.childNodes];
  for (let i = 0; i < b.length; i += 1) {
    const o = a[i], n = b[i];
    if (!o) { from.appendChild(n); continue; }
    if (o.isEqualNode(n)) continue;
    if (o.nodeType === 3 && n.nodeType === 3) { o.nodeValue = n.nodeValue; continue; }
    if (o.nodeName === 'IFRAME' && n.nodeName === 'IFRAME' && o.getAttribute('src') === n.getAttribute('src')) continue;
    if (o.nodeType === 1 && n.nodeType === 1 && o.nodeName === n.nodeName && o.nodeName !== 'IFRAME') {
      for (const { name } of [...o.attributes]) if (!n.hasAttribute(name) && !(name === 'open' && o.nodeName === 'DETAILS')) o.removeAttribute(name);
      for (const { name, value } of [...n.attributes]) if (o.getAttribute(name) !== value) o.setAttribute(name, value);
      morph(o, n); continue;
    }
    from.replaceChild(n, o);
  }
  for (let i = b.length; i < a.length; i += 1) a[i].remove();
}
function setChat(html) {
  const c = $('#chat'); if (!c || S.sig.chat === html) return;
  const first = S.sig.chat === undefined; S.sig.chat = html;
  if (first) c.innerHTML = html; else { const next = document.createElement('div'); next.innerHTML = html; morph(c, next); }
  if (atBottom) c.scrollTop = c.scrollHeight;
}

async function refreshThread() {
  const v = S.view;
  if (!v.key) { paintChat({ turns: [], workspaceId: null }, []); return; }
  const [data, queue] = await Promise.all([post('/api/thread', { threadId: v.key }).then((j) => j.value), soft(rpc('task.queueList', { threadId: v.key }), [])]);
  if (S.view !== v) return;
  paintChat(data, queue);
}
const SUGGEST_CACHE = new Map();
const SUGGEST_DISMISSED = new Set();
function paintSuggestion(taskId) {
  const host = $('#suggest');
  if (!host) return;
  if (!taskId || SUGGEST_DISMISSED.has(taskId) || S.chat?.working) { host.innerHTML = ''; return; }
  const cached = SUGGEST_CACHE.get(taskId);
  if (cached !== undefined) {
    host.innerHTML = cached ? '<div class="suggest"><span class="stxt">' + esc(cached) + '</span><button data-act="sguse" data-id="' + esc(taskId) + '">Use</button><button class="pri" data-act="sgsend" data-id="' + esc(taskId) + '">Send</button><button class="x" data-act="sgx" data-id="' + esc(taskId) + '" aria-label="Dismiss">×</button></div>' : '';
    return;
  }
  SUGGEST_CACHE.set(taskId, null);
  soft(rpc('task.suggestNext', { taskId }), null).then((res) => {
    const text = res && typeof res.text === 'string' && res.text.trim() ? res.text.trim() : '';
    SUGGEST_CACHE.set(taskId, text);
    if (S.chat?.lastId === taskId && !S.chat?.working) paintSuggestion(taskId);
  });
}
function paintInlineInbox(approvals, questions) {
  const host = $('#inline-inbox');
  if (!host) return;
  const parts = [];
  for (const a of approvals || []) {
    parts.push('<div class="inline-card"><div class="ititle">Approval needed</div><div class="ibody">' + esc(a.summary || 'Allow this action?') + '</div><div class="iacts"><button class="pri" data-act="inapprove" data-id="' + esc(a.id) + '">Approve</button><button class="bad" data-act="indeny" data-id="' + esc(a.id) + '">Deny</button></div></div>');
  }
  for (const q of questions || []) {
    const first = (q.questions || [])[0];
    if (!first) continue;
    const opts = (first.options || []).map((o) => '<button data-act="inanswer" data-id="' + esc(q.id) + '" data-q="' + esc(first.question) + '" data-o="' + esc(o.label) + '">' + esc(o.label) + '</button>').join('');
    parts.push('<div class="inline-card"><div class="ititle">' + esc(first.header || 'Question') + '</div><div class="ibody">' + esc(first.question) + '</div><div class="iacts">' + (opts || '<button data-act="inanswerfree" data-id="' + esc(q.id) + '" data-q="' + esc(first.question) + '">Reply…</button>') + '</div></div>');
  }
  const html = parts.join('');
  if (host.innerHTML !== html) host.innerHTML = html;
}
function paintChat(data, queue) {
  const last = data.turns[data.turns.length - 1];
  const was = S.chat?.working;
  const wasSteer = S.chat?.steerInPlace;
  S.chat = {
    working: !!last && last.working,
    lastId: last?.id,
    lastState: last?.state,
    workspaceId: data.workspaceId,
    lineage: data.lineage || null,
    steerInPlace: !!data.steerInPlace,
  };
  const a = S.view.agentId ? agentById(S.view.agentId) : null;
  const sub = $('#sub'); if (sub && !S.view.fresh) sub.textContent = last?.working ? (last.activity || 'Working…') : last ? stateLabel(last.state) + (a ? ' · ' + a.clis.map(cliName).join(' → ') : '') : (a ? a.clis.map(cliName).join(' → ') : '');
  // Update parent breadcrumb & subagents count badge in header.
  const crumb = $('#pcrumb');
  if (crumb) {
    const p = data.lineage?.parent;
    crumb.innerHTML = p ? '<button class="parent-crumb" data-act="openparent" data-key="' + esc(p.parentThreadKey) + '" data-title="' + esc(p.parentTitle) + '">← ' + esc(p.parentTitle) + '</button>' : '';
  }
  const subBtn = $('#subbtn');
  const subCnt = $('#subcnt');
  const kids = data.lineage?.children || [];
  if (subBtn && subCnt) {
    subBtn.style.display = kids.length ? 'inline-flex' : 'none';
    const attn = kids.reduce((n, k) => n + (k.pendingApprovals || 0) + (k.pendingQuestions || 0), 0);
    subCnt.textContent = String(kids.length);
    subCnt.className = 'hdr-badge' + (attn > 0 ? ' warn' : '');
  }
  SHOT_LISTS.length = 0;
  const msgs = data.turns.map(turnHtml).join('');
  const live = last?.working ? working(last.activity || 'Thinking', last.createdAt, last.activity && last.activity !== 'Thinking' ? last.activity : '') : '';
  const empty = !data.turns.length ? '<div class="empty" style="margin:auto">' + (a ? avatar(a, undefined) + '<b style="margin-top:10px">' + esc(a.name) + '</b>' + esc(a.description || 'Send a message to start.') : ico('work') + '<b>' + esc(S.view.title || 'New task') + '</b>Describe what you want done. It runs on your Mac.') + '</div>' : '';
  setChat(msgs + live + empty);
  hydrateShots();
  paintInlineInbox(data.pendingApprovals, data.pendingQuestions);
  paintSuggestion(last && !last.working && last.state === 'COMPLETED' && !S.view.agentId ? last.id : null);
  const q = $('#queue'); if (q) { const html = (queue || []).filter((x) => x.status === 'pending').map((x) => '<div class="qi"><span class="pill ' + (x.mode === 'steer' ? 'wait' : 'blue') + '" style="margin:0">' + (x.mode === 'steer' ? 'Steer' : 'Queued') + '</span><span class="grow" data-act="qedit" data-id="' + esc(x.id) + '" data-text="' + esc(x.objective) + '">' + esc(x.objective) + '</span><button data-act="qcancel" data-id="' + x.id + '" aria-label="Remove">' + ICON.x + '</button></div>').join(''); if (q.innerHTML !== html) q.innerHTML = html; }
  if (was !== S.chat.working || wasSteer !== S.chat.steerInPlace) syncChips();
  if (!S.chat.working) smoothStop();
  else schedulePoll();
  syncSend();
}

async function send() {
  if (S.view.t === 'chat') return sendChat();
  const d = draft(); const text = d.text.trim(); const v = S.view;
  const b = $('#send');
  if (b && b.dataset.mode === 'stop' && !text) { try { await rpc('task.cancel', { id: S.chat.lastId }); buzz(); toast('Stopping…'); refresh(); } catch (e) { fail(e); } return; }
  if (!text || d.atts.some((x) => x.busy)) return;
  // Slash session commands: /compact, /clear, /restart.
  const slash = /^\/(compact|clear|restart)$/i.exec(text);
  if (slash && S.chat?.lastId && !S.chat?.working) {
    const cmd = slash[1].toLowerCase();
    b.disabled = true;
    try {
      await rpc('task.session', { taskId: S.chat.lastId, command: cmd });
      delete S.drafts[draftKey()]; const ta = $('#ta'); if (ta) { ta.value = ''; ta.style.height = 'auto'; }
      buzz(); toast('Session ' + cmd + ' done', { ok: true }); syncSend(); refresh();
    } catch (e) { fail(e); syncSend(); }
    return;
  }
  const attachmentIds = d.atts.filter((x) => x.id).map((x) => x.id);
  const p = pickState();
  const runOptions = {
    ...(p.cli && (p.model || p.effort) ? { main: { ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) } } : {}),
    ...(v.permissionMode ? { permissionMode: v.permissionMode } : {}),
  };
  const choice = Object.keys(runOptions).length ? { runOptions } : {};
  const common = { objective: text, ...(attachmentIds.length ? { attachmentIds } : {}), ...(p.cli ? { agentId: p.cli } : {}), ...choice };
  const key = draftKey();
  b.disabled = true;
  try {
    if (S.chat?.working) { await rpc('task.enqueue', { taskId: S.chat.lastId, mode: v.mode === 'steer' ? 'steer' : 'queue', objective: text, ...(p.cli ? { agentId: p.cli } : {}) }); toast(v.mode === 'steer' ? (S.chat.steerInPlace ? 'Steering in place' : 'Interrupting to steer') : 'Queued for after this turn', { ok: true }); }
    else if (v.key && S.chat?.lastId) await rpc('task.create', { workspaceId: S.chat.workspaceId, parentTaskId: S.chat.lastId, ...common });
    else if (v.agentId) {
      const ws = await rpc('agents.workspace'); const project = v.projectId;
      const t = await rpc('task.create', { workspaceId: project || ws, sandboxAgentId: v.agentId, ...common });
      v.key = t.threadId || t.id;
    } else {
      const t = await rpc('task.create', { workspaceId: v.workspaceId, ...common });
      v.key = t.threadId || t.id; v.fresh = false; const h = $('#ttl'); if (h) h.textContent = text.split('\n')[0].slice(0, 80); v.title = text.split('\n')[0].slice(0, 80);
    }
    delete S.drafts[key]; const ta = $('#ta'); if (ta) { ta.value = ''; ta.style.height = 'auto'; } const at = $('#atts'); if (at) at.innerHTML = '';
    atBottom = true; buzz(); syncSend(); setTimeout(refresh, 400); refresh();
  } catch (e) { fail(e); syncSend(); }
}

// ---- Chat (conversations that aren't tied to a project) ------------------------------------------------
async function refreshChat() {
  const v = S.view;
  if (!v.id) { S.chat = { working: false }; const sub = $('#sub'); if (sub) sub.textContent = v.spaceId ? 'In ' + (spaceName(v.spaceId) || 'a space') : ''; return paintMessages([], false); }
  const conv = await rpc('chat.get', { threadId: v.id });
  if (S.view !== v) return;
  v.title = conv.thread.title; v.spaceId = conv.thread.spaceId ?? null;
  const h = $('#ttl'); if (h && h.textContent !== conv.thread.title) h.textContent = conv.thread.title;
  const last = conv.messages[conv.messages.length - 1];
  const busy = !!last && last.role === 'assistant' && last.status === 'streaming';
  S.chat = { working: busy };
  const running = busy ? (last.activity || []).filter((x) => x.status === 'running').pop() : null;
  const sub = $('#sub'); if (sub) sub.textContent = busy ? (running ? running.label : 'Thinking…') : [cliName(conv.thread.agentId), v.spaceId ? 'in ' + (spaceName(v.spaceId) || 'a space') : ''].filter(Boolean).join(' · ');
  const msgs = conv.messages.filter((m) => m.role === 'user' || m.content || m.error).map((m) => m.role === 'user' ? { role: 'user', text: m.content } : m.status === 'failed' || m.error ? { role: 'error', text: m.error || m.content || 'Failed' } : { role: 'agent', text: m.content, html: m.html, id: m.id, busy: m.status === 'streaming' });
  paintMessages(msgs, busy, running ? running.label : 'Thinking', last?.createdAt);
}
function paintMessages(msgs, busy, label, sinceIso) {
  const html = msgs.map((m) => m.role === 'user' ? '<div class="me">' + esc(m.text) + '</div>' : m.role === 'error' ? '<div class="er">' + esc(m.text) + '</div>' : agentMsg(m.text, [], m.id, m.busy, m.html, m.busy ? 'chat:' + m.id : undefined)).join('')
    + (busy ? working(label || 'Thinking', sinceIso) : '')
    + (!msgs.length ? '<div class="empty" style="margin:auto">' + ico('chat') + '<b>New chat</b>Ask anything. Chats aren’t tied to a project.</div>' : '');
  setChat(html);
  if (!busy) smoothStop();
  else schedulePoll();
  syncSend();
}
async function sendChat() {
  const d = draft(); const text = d.text.trim(); const v = S.view; const b = $('#send');
  if (b && b.dataset.mode === 'stop' && !text) { try { await rpc('chat.cancel', { threadId: v.id }); buzz(); refresh(); } catch (e) { fail(e); } return; }
  if (!text || d.atts.some((x) => x.busy)) return;
  const p = pickState(); const key = draftKey(); const ids = d.atts.filter((x) => x.id).map((x) => x.id);
  b.disabled = true;
  try {
    const conv = await rpc('chat.send', { ...(v.id ? { threadId: v.id } : { ...(v.spaceId ? { spaceId: v.spaceId } : {}) }), content: text, ...(p.cli ? { agentId: p.cli } : {}), ...(p.cli && (p.model || p.effort) ? { runOptions: { ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) } } : {}), ...(ids.length ? { attachments: ids } : {}) });
    v.id = conv.thread.id; delete S.drafts[key];
    const ta = $('#ta'); if (ta) { ta.value = ''; ta.style.height = 'auto'; } const at = $('#atts'); if (at) at.innerHTML = '';
    atBottom = true; buzz(); S.chat = { working: true }; refresh();
  } catch (e) { fail(e); syncSend(); }
}
function pickFilter(anchor) {
  popMenu(anchor, { label: 'Project', items: [{ id: '', name: 'All projects' }, ...S.projects].map((p) => ({ label: p.name, icon: p.id ? 'folder' : 'work', checked: S.project === p.id, run: () => { S.project = p.id; ls.set('cp.filter', S.project); S.work = null; S.sig = {}; paint(); refresh(); } })), search: S.projects.length > 7 });
}
// ---- thread menus ----------------------------------------------------------------------------------------
async function renameThread() {
  const v = S.view; const title = await promptSheet('Rename', { value: v.title || '', placeholder: 'Thread name' }); if (!title) return;
  if (v.t === 'chat') await rpc('chat.rename', { threadId: v.id, title }); else await rpc('task.renameThread', { threadId: v.key, title });
  v.title = title; const h = $('#ttl'); if (h) h.textContent = title; buzz(); toast('Renamed', { ok: true });
}
async function deleteThread() {
  const v = S.view; const chat = v.t === 'chat';
  if (!await confirmSheet(chat ? 'Delete this chat?' : 'Delete this thread?', chat ? 'The conversation is removed from Conductor on your Mac too. This can’t be undone.' : 'Every turn in the thread, its messages and files are removed from Conductor on your Mac too. This can’t be undone.', 'Delete')) return;
  if (chat) await rpc('chat.delete', { threadId: v.id }); else await rpc('task.deleteThread', { threadId: v.key, confirmed: true });
  buzz(12); toast('Deleted', { ok: true }); S.chats = null; back();
}
function openSubagentsSheet(focusId) {
  const kids = S.chat?.lineage?.children || [];
  if (!kids.length) return toast('No subagents in this thread yet.');
  const rows = kids.map((k) => {
    const indent = Math.max(0, (k.depth || 1) - 1) * 14;
    const attn = (k.pendingApprovals || 0) + (k.pendingQuestions || 0);
    const active = focusId === k.id;
    return '<div style="padding-left:' + indent + 'px"><button class="sub-row' + (active ? ' on' : '') + '" data-subopen="' + esc(k.id) + '">'
      + '<span class="sdot ' + esc(k.workState) + '"></span>'
      + '<span class="stitle">' + esc(k.title) + '</span>'
      + '<span class="smeta">' + esc(k.role) + (k.isolation === 'worktree' ? ' · wt' : '') + '</span>'
      + (attn ? '<span class="hdr-badge warn">' + attn + '</span>' : '')
      + '</button></div>';
  }).join('');
  sheet('Subagents (' + kids.length + ')', '<div class="sub-tree">' + rows + '</div><p style="font-size:12px;color:var(--mute);margin:0">Tap a subagent to inspect its live conversation, approve tool calls, steer, or stop it.</p>', (el) => {
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-subopen]');
      if (!btn) return;
      const kid = kids.find((k) => k.id === btn.dataset.subopen);
      if (!kid) return;
      closeSheet();
      open({ t: 'thread', key: kid.childThreadKey, title: kid.title, workspaceId: kid.workspaceId });
    });
  });
}
async function openStacksSheet(workspaceId, threadKey) {
  const [stacks, prs] = await Promise.all([
    soft(rpc('github.stacks', { workspaceId }), []),
    soft(rpc('github.threadPrs', { workspaceId, threadId: threadKey }), []),
  ]);
  const parts = [];
  if (prs && prs.length) {
    parts.push('<div style="margin-bottom:10px"><div style="font-size:12px;color:var(--mute);margin-bottom:4px">Linked PRs</div>'
      + prs.map((p) => '<div class="sub-row" style="margin-bottom:4px"><span class="stitle">' + esc(p.repoName + ' #' + p.number + ' ' + p.title) + '</span><span class="smeta">' + esc(p.state) + '</span></div>').join('') + '</div>');
  }
  if (stacks && stacks.length) {
    parts.push(stacks.map((st, idx) => '<div style="margin-bottom:10px"><div style="font-size:12px;color:var(--mute);margin-bottom:4px">Stack ' + (idx + 1) + ' (' + st.prs.length + ' layers)</div>'
      + st.prs.map((p, i) => '<div class="sub-row" style="margin-bottom:4px"><span class="smeta">' + (i + 1) + '.</span><span class="stitle">#' + p.number + ' ' + esc(p.title) + '</span><span class="smeta">' + esc(p.headRef) + ' → ' + esc(p.baseRef) + '</span></div>').join('') + '</div>').join(''));
  }
  sheet('Pull requests & stacks', parts.length ? parts.join('') : '<p style="font-size:13px;color:var(--mute);margin:0">No linked PRs or stacked PRs found for this project.</p>');
}
async function pickPermission(anchor) {
  const globalProfile = await soft(rpc('permission.getProfile'), 'assisted_execution');
  const rank = { read_only: 0, assisted_execution: 1, trusted_automation: 2 };
  const cap = rank[globalProfile] ?? 1;
  const items = [
    { label: 'Default (' + (PERM_LABELS[globalProfile] || globalProfile) + ')', icon: 'shield', checked: !S.view.permissionMode, run: () => { S.view.permissionMode = ''; syncChips(); } },
    ...(['read_only', 'assisted_execution', 'trusted_automation']).filter((p) => rank[p] <= cap).map((p) => ({
      label: PERM_LABELS[p], icon: 'shield', checked: S.view.permissionMode === p,
      run: () => { S.view.permissionMode = p; syncChips(); },
    })),
  ];
  popMenu(anchor, { label: 'Thread permissions', items });
}
function threadMenu(anchor) {
  const v = S.view; const items = [];
  if (v.t === 'chat') {
    const move = { label: v.spaceId ? 'Move to another space' : 'Add to a space', icon: 'space', sub: v.spaceId ? 'In ' + (spaceName(v.spaceId) || 'a space') : 'Chats in a space share context', run: () => moveToSpace(anchor) };
    if (!v.id) { items.push(move); return menuSheet('New chat', items, anchor); }
    items.push({ label: 'Rename', icon: 'edit', run: renameThread }, move, '-', { label: 'Delete chat', icon: 'trash', danger: true, run: deleteThread });
  } else {
    if (!v.key) return toast('Send a message first.');
    items.push({ label: 'Rename', icon: 'edit', run: renameThread });
    if (S.chat?.working) items.push({ label: 'Stop', icon: 'x', sub: 'Cancel the turn that’s running', run: async () => { await rpc('task.cancel', { id: S.chat.lastId }); toast('Stopping…'); refresh(); } });
    if (S.chat && FAILED.includes(S.chat.lastState)) items.push({ label: 'Retry', icon: 'retry', sub: 'Run the last turn again', run: async () => { await rpc('task.retry', { id: S.chat.lastId }); buzz(); toast('Retrying', { ok: true }); refresh(); } });
    if (v.pr) items.push({ label: 'Open pull request', icon: 'link', run: () => { window.open(v.pr, '_blank', 'noopener'); } });
    if (S.chat?.lineage?.children?.length) items.push({ label: 'Subagents (' + S.chat.lineage.children.length + ')', icon: 'users', run: () => openSubagentsSheet() });
    if (S.chat?.workspaceId && !v.agentId) items.push({ label: 'Pull request stacks', icon: 'link', run: () => openStacksSheet(S.chat.workspaceId, v.key) });
    if (!v.agentId) items.push({ label: 'Settle', icon: 'check', sub: 'Move out of the Work board', run: async () => { await api('/api/tier', { key: v.key, action: 'settle' }); toast('Settled', { ok: true }); } }, { label: 'Snooze', icon: 'clock', run: () => snoozeSheet(v.key, anchor) });
    items.push('-', { label: 'Delete thread', icon: 'trash', danger: true, run: deleteThread });
  }
  menuSheet(v.title || 'Thread', items, anchor);
}
// ---- spaces (groups of chats that share context) -----------------------------------------------------
async function newSpace() {
  const name = await promptSheet('New space', { placeholder: 'Space name', label: 'Create', desc: 'Chats in a space share context with each other.' });
  if (!name) return null;
  const sp = await rpc('chat.createSpace', { name }); S.spaces = [sp, ...(S.spaces || [])]; buzz(); return sp;
}
async function moveToSpace(anchor) {
  const v = S.view; if (!S.spaces) S.spaces = await soft(rpc('chat.listSpaces'), []);
  const cur = v.spaceId || '';
  const assign = async (id) => {
    if (id === '__new') { const sp = await newSpace(); if (!sp) return; id = sp.id; }
    if (v.id) await rpc('chat.setThreadSpace', { threadId: v.id, spaceId: id || null });
    v.spaceId = id || null; S.chats = null; S.spaces = await soft(rpc('chat.listSpaces'), S.spaces);
    toast(id ? 'In ' + spaceName(id) : 'Not in a space', { ok: true }); refresh();
  };
  popMenu(anchor, { label: 'Space', items: [
    { head: 'Chats in a space share context' },
    ...[{ id: '', name: 'No space' }, ...S.spaces].map((x) => ({ label: x.name, mark: x.id ? spaceMark(x) : ICON.chat, checked: cur === x.id, run: () => assign(x.id) })),
    '-', { label: 'New space…', icon: 'plus', run: () => assign('__new') },
  ] });
}
function spaceMenu(anchor) {
  const cur = (S.spaces || []).find((x) => x.id === S.space); if (!cur) return;
  menuSheet(cur.name, [
    { label: 'New chat in this space', icon: 'plus', run: () => { open({ t: 'chat', id: null, title: 'New chat', spaceId: cur.id }); setTimeout(() => $('#ta')?.focus(), 0); } },
    { label: 'Rename space', icon: 'edit', run: async () => { const name = await promptSheet('Rename space', { value: cur.name, placeholder: 'Space name' }); if (!name) return; await rpc('chat.renameSpace', { spaceId: cur.id, name }); cur.name = name; toast('Renamed', { ok: true }); S.sig = {}; paintList(); } },
    '-',
    { label: 'Delete space', icon: 'trash', danger: true, sub: 'Its chats stay, just not in a space', run: async () => { if (!await confirmSheet('Delete this space?', 'Its ' + cur.threadCount + ' chats stay in Conductor. They just won’t share context any more.', 'Delete space')) return; await rpc('chat.deleteSpace', { spaceId: cur.id }); S.spaces = S.spaces.filter((x) => x.id !== cur.id); S.space = ''; ls.del('cp.space'); buzz(12); toast('Space deleted', { ok: true }); S.sig = {}; refresh(); } },
  ], anchor);
}
// ---- pickers ----------------------------------------------------------------------------------------------
async function pickCli(anchor) {
  const v = S.view; const p = pickState(); const a = v.agentId ? agentById(v.agentId) : null;
  const ids = a ? a.clis : S.cli.filter((c) => c.available && !c.remote).map((c) => c.id);
  const left = (id) => { const t = tightest(S.limits, id); return t ? t.p + '% left' : ''; };
  popMenu(anchor, { label: 'Agent CLI', items: [
    { label: 'Auto', icon: 'cpu', hint: a ? 'First available, falling back in order' : 'Conductor picks the best available', checked: !p.cli, run: () => { setPick({ cli: '', model: '', effort: '' }); syncChips(); } },
    ...ids.map((id) => { const c = S.cli.find((x) => x.id === id) || {}; return { label: cliName(id), icon: 'cpu', hint: c.available === false ? 'Not available' : left(id), disabled: c.available === false, checked: p.cli === id, run: () => { setPick({ cli: id, model: '', effort: '' }); syncChips(); } }; }),
  ], search: ids.length > 7 });
}
const modelCatalogs = {};
async function modelCatalog(cli) { return (modelCatalogs[cli] ||= rpc('agents.models', { agentId: cli }).catch((e) => { delete modelCatalogs[cli]; throw e; })); }
async function pickModel(anchor) {
  const p = pickState(); if (!p.cli) return;
  let cat; try { cat = await modelCatalog(p.cli); } catch (e) { return fail(e); }
  const tier = (m) => m.tier === 'economy' ? 'Cheaper' : m.tier === 'premium' ? 'Most capable' : '';
  const models = cat.models || [];
  popMenu(anchor, { label: 'Model', items: [
    { label: 'Auto model', hint: 'Cheaper for quick requests', checked: !p.model, run: () => { setPick({ ...p, model: '', modelLabel: '', effort: '' }); syncChips(); } },
    ...models.map((m) => ({ label: m.label, hint: tier(m), checked: p.model === m.id, run: () => { setPick({ ...p, model: m.id, modelLabel: m.label, effort: '' }); syncChips(); } })),
  ], search: models.length > 7 });
}
async function pickEffort(anchor) {
  const p = pickState(); if (!p.cli) return;
  let cat; try { cat = await modelCatalog(p.cli); } catch (e) { return fail(e); }
  const efforts = p.model ? ((cat.models || []).find((m) => m.id === p.model)?.efforts || []) : (cat.efforts || []);
  if (!efforts.length) return toast('This model has no effort levels.');
  popMenu(anchor, { label: 'Effort', items: [
    { label: 'Auto effort', checked: !p.effort, run: () => { setPick({ ...p, effort: '' }); syncChips(); } },
    ...efforts.map((x) => ({ label: x.charAt(0).toUpperCase() + x.slice(1), checked: p.effort === x, run: () => { setPick({ ...p, effort: x }); syncChips(); } })),
  ] });
}
// ---- group chat ---------------------------------------------------------------------------------------------------
function paintGroupShell() {
  const g = S.groups.find((x) => x.id === S.view.id);
  if (!g) { S.view = { t: 'tab' }; return paint(); }
  const members = g.agentIds.map(agentById).filter(Boolean);
  S.view.key = 'g:' + g.id; S.view.targets ||= [];
  app.innerHTML = '<div class="screen no-tabs glass ' + anim() + '"><header class="bar sub-page"><button class="ib" data-act="back" aria-label="Back">' + ICON.back + '</button><div class="lead">' + ico('chat', 'blue') + '<div class="ttl"><h2>' + esc(g.name || members.map((m) => m.name).join(', ')) + '</h2><div class="sub">' + members.map((m) => esc(m.name)).join(', ') + '</div></div></div></header>'
    + '<div class="stage"><div class="chat" id="chat"><div class="empty" style="margin:auto">' + working('Loading') + '</div></div><button class="jump" id="jump" data-act="jump" aria-label="Jump to latest">' + ICON.down + '</button></div>'
    + composerHtml({ placeholder: 'Message the group' }) + '</div>';
  paintTargets(members); wireComposer(); $('#chat').addEventListener('scroll', onChatScroll, { passive: true }); glassify(); S.chat = null; atBottom = true; refresh();
}
function paintTargets(members) {
  const el = $('#targets'); if (!el) return;
  el.innerHTML = '<button class="chip outline ' + (S.view.targets.length ? '' : 'blue') + '" data-act="gall"><span>Everyone</span></button>' + members.map((m) => '<button class="chip outline ' + (S.view.targets.includes(m.id) ? 'blue' : '') + '" data-act="gt" data-id="' + m.id + '"><span>@' + esc(m.name) + '</span></button>').join('');
}
async function refreshGroup() {
  const v = S.view; const g = S.groups.find((x) => x.id === v.id); if (!g) return;
  const msgs = await rpc('agents.group.messages', { groupId: g.id });
  const parts = [];
  for (const m of msgs) {
    parts.push('<div class="me">' + esc(m.text) + '</div>');
    for (const [agentId, taskId] of Object.entries(m.replies)) {
      const a = agentById(agentId); const turn = await api('/api/task', { id: taskId });
      if (!turn) continue;
      const body = turnHtml({ ...turn, messages: turn.messages.filter((x) => x.role !== 'user') }) || (turn.working ? '' : '<div class="ag mute">No reply.</div>');
      parts.push('<div class="who">' + (a ? avatar(a, undefined, true).replace('class="av sm"', 'class="av sm" style="width:20px;height:20px;font-size:10px;border-radius:5px;background:' + esc(a.color || '#5b6cf0') + '"') : '') + esc(a ? a.name : 'Agent') + '</div>' + body + (turn.working ? working(turn.activity || 'Thinking') : ''));
    }
  }
  if (S.view !== v) return;
  setChat(parts.join('') || '<div class="empty" style="margin:auto">' + ico('chat', 'blue') + '<b>' + esc(g.name || 'Group chat') + '</b>Message everyone, or tap names to ask specific agents.</div>');
}
async function gsend() {
  const d = draft(); const text = d.text.trim(); if (!text) return;
  const g = S.groups.find((x) => x.id === S.view.id);
  try {
    const ws = await rpc('agents.workspace');
    await rpc('agents.group.send', { groupId: g.id, workspaceId: ws, text, ...(S.view.targets.length ? { agentIds: S.view.targets } : {}), ...(d.atts.some((x) => x.id) ? { attachmentIds: d.atts.filter((x) => x.id).map((x) => x.id) } : {}) });
    delete S.drafts[draftKey()]; const ta = $('#ta'); ta.value = ''; ta.style.height = 'auto'; $('#atts').innerHTML = ''; atBottom = true; buzz(); syncSend(); refresh();
  } catch (e) { fail(e); }
}

// ---- projects, new task -----------------------------------------------------------------------------------------------
async function newTask(projectId) {
  let projects = S.projects; if (!projects.length) { try { projects = S.projects = await rpc('workspace.list'); } catch (e) { return fail(e); } }
  if (!projects.length) return toast('Add a project on your Mac first.');
  const sel = projectId || ls.get('cp.project') || projects[0].id;
  open({ t: 'thread', key: null, title: 'New task', workspaceId: sel, pick: { cli: '', model: '', effort: '' }, fresh: true });
  setTimeout(() => { setProjectChip(); $('#ta')?.focus(); }, 0);
}
function setProjectChip() {
  const p = S.projects.find((x) => x.id === S.view.workspaceId) || S.projects[0]; const sub = $('#sub'); if (!sub || !p) return;
  sub.innerHTML = trig('pickproject', p.name, { icon: 'folder', on: true }).replace('class="chip', 'class="chip mini');
}
function pickProject(anchor) {
  popMenu(anchor, { label: 'Project', items: S.projects.map((p) => ({ label: p.name, icon: 'folder', checked: S.view.workspaceId === p.id, run: () => { S.view.workspaceId = p.id; ls.set('cp.project', p.id); setProjectChip(); } })), search: S.projects.length > 7 });
}
function chooseProject(title, anchor) {
  return new Promise((resolve) => {
    if (!S.projects.length) { toast('Add a project on your Mac first.'); return resolve(null); }
    popMenu(anchor, { label: title, items: [{ head: title }, ...S.projects.map((p) => ({ label: p.name, icon: 'folder', run: () => resolve(p.id) }))], search: S.projects.length > 7 });
    // Closing the menu without a pick answers null (a pick resolves first).
    const watch = setInterval(() => { if (!menuEl) { clearInterval(watch); setTimeout(() => resolve(null), 0); } }, 200);
  });
}
// ---- automations, memory, learning, inbox actions -------------------------------------------------------------------
async function runFlow() {
  const f = S.flows?.find((x) => x.id === S.view.id); if (!f) return;
  const input = await promptSheet('Run ' + f.name, { value: f.input || '', placeholder: 'What should this run start from?', label: 'Run', multiline: true, desc: 'Every step sees this as its input.' });
  if (input === null) return;
  await rpc('flows.run', { id: f.id, ...(input ? { input } : {}) }); buzz(); toast('Flow started', { ok: true }); refresh();
}
async function startWorkflow() {
  const w = latestVersions(S.workflows || []).find((x) => x.workflowId === S.view.id); if (!w) return;
  if (!S.projects.length) S.projects = await rpc('workspace.list');
  const ws = await chooseProject('Start in which project?', $('[data-act=startwf]')); if (!ws) return;
  const task = await rpc('workflow.start', { workflowId: w.workflowId, version: w.version, workspaceId: ws });
  buzz(); toast('Workflow started', { ok: true });
  open({ t: 'thread', key: task.threadId || task.id, title: w.name });
}
async function memorySheet(id) {
  let info; try { info = await rpc('memory.inspect', { id }); } catch (e) { return fail(e); }
  const m = info.memory;
  sheet('Memory', '<p class="prose" style="margin:0 8px 12px">' + esc(m.content) + '</p><div class="card" style="margin:0 0 4px"><dl class="kv"><dt>Layer</dt><dd>' + esc(m.layer) + '</dd><dt>Kind</dt><dd>' + esc(String(m.veracity || '').replace(/_/g, ' ')) + '</dd><dt>Confidence</dt><dd>' + pct(m.confidence) + '</dd><dt>Saved</dt><dd>' + esc(when(m.createdAt)) + '</dd>' + (m.expiresAt ? '<dt>Expires</dt><dd>' + esc(when(m.expiresAt)) + '</dd>' : '') + (m.provenance?.source ? '<dt>From</dt><dd>' + esc(m.provenance.source) + '</dd>' : '') + '</dl></div>', (el) => {
    $('[data-del]', el).addEventListener('click', async () => {
      closeSheet(true);
      if (!await confirmSheet('Forget this memory?', 'Agents stop using it. This can’t be undone.', 'Forget')) return;
      try { await rpc('memory.delete', { id }); buzz(12); toast('Forgotten', { ok: true }); S.memory.hits = (S.memory.hits || []).filter((h) => h.memory.id !== id); S.sig = {}; PAGES.memory.paint(); } catch (e) { fail(e); }
    });
  }, { foot: '<button class="btn bad-outline" data-del>Forget</button><button class="btn" data-close>Done</button>' });
}
async function resumeAct(taskId, action) {
  if (action === 'discard' && !await confirmSheet('Discard this task?', 'It stops for good and its unfinished work is dropped.', 'Discard')) return;
  let r = await rpc('resume.act', { taskId, action, ...(action === 'discard' ? { confirmed: true } : {}) });
  if (r.status === 'confirmation_required') {
    if (!await confirmSheet('Run this again?', 'Picking up where it left off would repeat an action that changes things outside Conductor.', action === 'restart' ? 'Restart' : 'Resume', false)) return;
    r = await rpc('resume.act', { taskId, action, confirmed: true });
  }
  buzz(); toast(action === 'discard' ? 'Discarded' : action === 'restart' ? 'Restarted' : 'Resumed', { ok: true });
  S.resume = S.resume.filter((x) => x.taskId !== taskId); S.sig = {}; paintList(); updateTabBadge(); refresh();
}

// ---- thread actions ----------------------------------------------------------------------------------------------------------
async function watch() {
  const id = S.view.agentId; if (!id) return;
  let r; try { r = await api('/api/watch', { agentId: id }); } catch (e) { return fail(e); }
  const a = agentById(id);
  const el = document.createElement('div'); el.className = 'watch';
  el.innerHTML = '<header><button class="ib" data-act="unwatch" aria-label="Close">' + ICON.x + '</button><b>' + esc(a ? a.name : 'Agent') + '</b><span class="pill done">Live</span></header><iframe title="Live sandbox" src="' + esc(r.src) + '" allow="clipboard-read; clipboard-write"></iframe><div class="note">Tap and drag on the screen to take over.</div>';
  document.body.appendChild(el);
}
function chatsSheet(anchor) {
  const id = S.view.agentId; const mine = (S.work?.agentChats ?? []).filter((c) => c.agentId === id);
  const go = (key, title) => { S.view.key = key; S.view.title = title || ''; enter = 'fade'; paint(); };
  popMenu(anchor, { label: 'Chats', items: [
    { label: 'New chat', icon: 'plus', run: () => go(null, '') },
    ...(mine.length ? ['-'] : []),
    ...mine.map((c) => ({ label: c.title, mark: '<span class="dot ' + tone(c.state) + '"></span>', hint: ago(c.updatedAt) === 'now' ? 'just now' : ago(c.updatedAt) + ' ago', checked: S.view.key === c.key, run: () => go(c.key, c.title) })),
  ], search: mine.length > 7 });
}
function snoozeSheet(key, anchor) {
  const at = (fn) => { const d = new Date(); fn(d); return d.toISOString(); };
  const opts = [['In 1 hour', () => at((d) => d.setHours(d.getHours() + 1))], ['Later today', () => at((d) => { d.setHours(18, 0, 0, 0); if (d <= new Date()) d.setDate(d.getDate() + 1), d.setHours(9, 0, 0, 0); })], ['Tomorrow morning', () => at((d) => { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); })], ['Next week', () => at((d) => { d.setDate(d.getDate() + 7); d.setHours(9, 0, 0, 0); })], ['Until I wake it', () => undefined]];
  popMenu(anchor, { label: 'Snooze', items: opts.map(([l, fn]) => ({ label: l, icon: 'clock', run: async () => { await api('/api/tier', { key, action: 'snooze', until: fn() }); buzz(); toast('Snoozed', { ok: true }); refresh(); } })) });
}
// ---- gestures -------------------------------------------------------------------------------------------------------------------------
let swiping = false;
(function gestures() {
  let row = null, fg = null, x0 = 0, y0 = 0, dx = 0, lock = null, w = 0, armed = false;
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || sheetEl) return;
    const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; dx = 0; lock = null; armed = false;
    row = e.target.closest?.('.swipe') || null; fg = row ? $('.fg', row) : null; w = row ? row.offsetWidth : 0;
    S.edge = x0 < 24 && S.view.t !== 'tab'; S.pull = false;
    const sc = $('#scroller'); if (sc && sc.scrollTop <= 0 && !row) S.pull = true;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    const t = e.touches[0]; const mx = t.clientX - x0, my = t.clientY - y0;
    if (!lock) { if (Math.abs(mx) > 10 || Math.abs(my) > 10) lock = Math.abs(mx) > Math.abs(my) * 1.2 ? 'x' : 'y'; else return; }
    if (lock === 'x' && fg) {
      const l = row.dataset.l, r = row.dataset.r;
      dx = Math.max(l ? -w : 0, Math.min(r ? w : 0, mx));
      swiping = true; fg.classList.remove('snap'); fg.style.transform = 'translateX(' + dx + 'px)';
      const under = $('.under', row); const col = dx < 0 ? row.dataset.lc : row.dataset.rc;
      under.style.background = Math.abs(dx) > 8 ? col : 'transparent';
      under.children[0].style.visibility = dx > 0 ? 'visible' : 'hidden'; under.children[1].style.visibility = dx < 0 ? 'visible' : 'hidden';
      const past = Math.abs(dx) > Math.min(w * 0.38, 150); if (past !== armed) { armed = past; if (past) buzz(6); under.style.opacity = past ? '1' : '.75'; }
    } else if (lock === 'y' && S.pull && my > 0) {
      const p = $('#ptr'); if (p) { p.style.height = Math.min(my / 2.2, 52) + 'px'; p.innerHTML = my > 130 ? '<span class="glyph">✳</span>Release to refresh' : 'Pull to refresh'; S.pullY = my; }
    }
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    const mx = e.changedTouches[0].clientX - x0;
    if (fg && swiping) {
      const commit = Math.abs(dx) > Math.min(w * 0.38, 150);
      fg.classList.add('snap');
      const act = dx < 0 ? row.dataset.l : row.dataset.r; const key = row.dataset.key;
      // Renames and deletes ask first, so the row slides back instead of away.
      const keep = act === 'renchat' || act === 'delchat' || act === 'snooze';
      if (commit) {
        fg.style.transform = keep ? '' : 'translateX(' + (dx < 0 ? -w : w) + 'px)'; buzz(12);
        ls.set('cp.hint', '1'); ls.set('cp.hint2', '1'); if (act === 'renchat' || act === 'delchat') ls.set('cp.hint3', '1');
        setTimeout(() => rowAction(act, key), keep ? 60 : 140);
      } else { fg.style.transform = ''; }
      setTimeout(() => { swiping = false; }, 200);
      e.preventDefault?.(); S.noClick = Date.now();
    } else if (S.edge && lock === 'x' && mx > 90) { back(); }
    else if (S.pull && lock === 'y' && (S.pullY || 0) > 130) { buzz(); refresh(); }
    else if (lock === 'x' && !fg && Math.abs(mx) > 90 && S.view.t === 'tab' && !e.target.closest?.('input,textarea,.chips,.seg')) {
      const i = TABS.indexOf(S.tab) + (mx < 0 ? 1 : -1); if (TABS[i]) setTab(TABS[i]);
    }
    const p = $('#ptr'); if (p) { p.style.height = '0'; p.textContent = ''; } S.pullY = 0; row = fg = null; lock = null;
  });
})();
async function rowAction(act, key) {
  try {
    if (act === 'settle') { await api('/api/tier', { key, action: 'settle' }); toast('Settled', { ok: true }); }
    else if (act === 'restore') { await api('/api/tier', { key, action: 'clear' }); toast('Restored', { ok: true }); }
    else if (act === 'snooze') { snoozeSheet(key); return; }
    else if (act === 'approve' || act === 'deny') { await rpc('approval.resolve', { approvalId: key, decision: act === 'approve' ? 'approved' : 'denied' }); toast(act === 'approve' ? 'Approved' : 'Denied', { ok: act === 'approve' }); S.approvals = S.approvals.filter((a) => a.id !== key); if (S.work) S.work.waiting = Math.max(0, S.work.waiting - 1); updateTabBadge(); }
    else if (act === 'renchat') {
      const c = (S.chats || []).find((x) => x.id === key); const title = await promptSheet('Rename chat', { value: c?.title || '', placeholder: 'Chat name' }); if (!title) return;
      await rpc('chat.rename', { threadId: key, title }); if (c) c.title = title; toast('Renamed', { ok: true });
    } else if (act === 'delchat') {
      if (!await confirmSheet('Delete this chat?', 'The conversation is removed from Conductor on your Mac too. This can’t be undone.', 'Delete')) return;
      await rpc('chat.delete', { threadId: key }); S.chats = (S.chats || []).filter((x) => x.id !== key); toast('Deleted', { ok: true });
    }
    S.sig = {}; refresh();
  } catch (e) { fail(e); S.sig = {}; paintList(); }
}

// ---- clicks ------------------------------------------------------------------------------------------------------------------------------
document.addEventListener('click', async (e) => {
  if (S.noClick && Date.now() - S.noClick < 350) return;
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act;
  try {
    switch (act) {
      case 'tab': return setTab(el.dataset.v);
      case 'back': return back();
      case 'page': return open({ t: el.dataset.v });
      case 'sec': S.shut[el.dataset.v] = !S.shut[el.dataset.v]; S.sig = {}; return paintList();
      case 'thread': { const k = el.dataset.k; const w = [...(S.work?.groups ?? []).flatMap((g) => g.threads), ...(S.work?.agentChats ?? [])].find((t) => t.key === k); return open({ t: 'thread', key: k, title: w?.title || 'Thread', ...(w?.pr ? { pr: w.pr } : {}), ...(w?.agentId ? { agentId: w.agentId } : {}) }); }
      case 'agent': { const a = agentById(el.dataset.id); const chats = (S.work?.agentChats ?? []).filter((c) => c.agentId === a.id); return open({ t: 'thread', key: chats[0]?.key || null, agentId: a.id, title: chats[0]?.title || a.name }); }
      case 'group': return open({ t: 'group', id: el.dataset.id });
      case 'project': return open({ t: 'project', id: el.dataset.id });
      case 'flow': return open({ t: 'flow', id: el.dataset.id });
      case 'workflow': return open({ t: 'workflow', id: el.dataset.id });
      case 'skill': return open({ t: 'skill', id: el.dataset.id });
      case 'mem': return memorySheet(el.dataset.id);
      case 'newtask': return newTask(el.dataset.p || S.project || undefined);
      case 'filter': return pickFilter(el);
      case 'chat': return open({ t: 'chat', id: el.dataset.id, title: (S.chats.find((c) => c.id === el.dataset.id) || {}).title || 'Chat' });
      case 'newchat': open({ t: 'chat', id: null, title: 'New chat', spaceId: S.tab === 'chat' && S.space ? S.space : null }); return setTimeout(() => $('#ta')?.focus(), 0);
      case 'search': return open({ t: 'search', q: '' });
      case 'vizfull': return vizFull(el.dataset.id, el.dataset.k);
      case 'space': S.space = el.dataset.v; if (S.space) ls.set('cp.space', S.space); else ls.del('cp.space'); buzz(4); S.sig = {}; S.fresh = true; return paintList();
      case 'spacenew': { const sp = await newSpace(); if (!sp) return; S.space = sp.id; ls.set('cp.space', sp.id); S.sig = {}; paintList(); return refresh(); }
      case 'spacemenu': return spaceMenu(el);
      case 'uview': S.usageView = el.dataset.v; buzz(4); S.sig = {}; return paintList();
      case 'scheme': return setLook({ scheme: el.dataset.v });
      case 'theme': return setLook({ theme: el.dataset.v });
      case 'orb': e.stopPropagation(); return setLook({ theme: el.dataset.v, ...(look.scheme === 'system' ? {} : { scheme: el.dataset.m }) });
      case 'pickproject': return pickProject(el);
      case 'newgroup': return newGroup();
      case 'send': return send();
      case 'gsend': return gsend();
      case 'attach': return $('#file').click();
      case 'rmatt': draft().atts.splice(+el.dataset.i, 1); $('#atts').innerHTML = attChips(draft().atts); return syncSend();
      case 'pickcli': return pickCli(el);
      case 'pickmodel': return pickModel(el);
      case 'pickeffort': return pickEffort(el);
      case 'mode': return popMenu(el, { label: 'When to send', items: [
        { label: 'Queue', icon: 'queue', hint: 'Run after the current turn', checked: S.view.mode !== 'steer', run: () => { S.view.mode = 'queue'; syncChips(); } },
        { label: S.chat?.steerInPlace ? 'Steer' : 'Interrupt', icon: 'steer', hint: S.chat?.steerInPlace ? 'Guide the running agent mid-turn' : 'Interrupt the agent and run this next', checked: S.view.mode === 'steer', run: () => { S.view.mode = 'steer'; syncChips(); } },
      ] });
      case 'pickperm': return pickPermission(el);
      case 'subagents': return openSubagentsSheet();
      case 'subagent': return open({ t: 'thread', key: el.dataset.thread, title: $('.dtitle', el)?.textContent || 'Subagent', workspaceId: S.chat?.workspaceId });
      case 'openparent': return open({ t: 'thread', key: el.dataset.key, title: el.dataset.title || 'Parent thread', workspaceId: S.chat?.workspaceId });
      case 'shot': return openLightbox(+el.dataset.l, +el.dataset.i);
      case 'sguse': { const txt = SUGGEST_CACHE.get(el.dataset.id); if (txt) { const ta = $('#ta'); if (ta) { ta.value = txt; draft().text = txt; ta.dispatchEvent(new Event('input')); ta.focus(); } } SUGGEST_DISMISSED.add(el.dataset.id); return paintSuggestion(null); }
      case 'sgsend': { const txt = SUGGEST_CACHE.get(el.dataset.id); if (txt) { const ta = $('#ta'); if (ta) { ta.value = txt; draft().text = txt; } SUGGEST_DISMISSED.add(el.dataset.id); paintSuggestion(null); return send(); } return; }
      case 'sgx': SUGGEST_DISMISSED.add(el.dataset.id); return paintSuggestion(null);
      case 'inapprove': case 'indeny': { await rpc('approval.resolve', { approvalId: el.dataset.id, decision: act === 'inapprove' ? 'approved' : 'denied' }); buzz(); toast(act === 'inapprove' ? 'Approved' : 'Denied', { ok: act === 'inapprove' }); return refresh(); }
      case 'inanswer': { await rpc('question.answer', { id: el.dataset.id, answers: { [el.dataset.q]: [el.dataset.o] } }); buzz(); toast('Answered', { ok: true }); return refresh(); }
      case 'inanswerfree': { const ans = await promptSheet('Answer question', { placeholder: 'Type your answer…', label: 'Send' }); if (!ans) return; await rpc('question.answer', { id: el.dataset.id, answers: { [el.dataset.q]: [ans] } }); buzz(); toast('Answered', { ok: true }); return refresh(); }
      case 'qedit': { const next = await promptSheet('Edit queued message', { value: el.dataset.text || '', label: 'Save' }); if (!next) return; await rpc('task.queueEdit', { id: el.dataset.id, objective: next, sendNow: false }); buzz(); toast('Updated', { ok: true }); return refresh(); }
      case 'editprompt': { const next = await promptSheet('Edit prompt & rewind', { value: el.dataset.text || '', label: 'Rewind & resend', desc: 'Supersedes this turn and later turns in the thread.' }); if (!next) return; await rpc('task.rewind', { taskId: el.dataset.id, objective: next, restoreFiles: false }); buzz(); toast('Rewound & resent', { ok: true }); return refresh(); }
      case 'qcancel': await rpc('task.queueCancel', { id: el.dataset.id }); buzz(); return refresh();
      case 'tmenu': return threadMenu(el);
      case 'copy': return copyText(COPIES[+el.dataset.i] || '');
      case 'fork': { const conv = await rpc('chat.fork', { threadId: S.view.id, messageId: el.dataset.id }); buzz(); toast('Branched into a new chat', { ok: true }); S.chats = null; return open({ t: 'chat', id: conv.thread.id, title: conv.thread.title }); }
      case 'watch': return watch();
      case 'unwatch': $('.watch')?.remove(); return;
      case 'chats': return chatsSheet(el);
      case 'jump': { const c = $('#chat'); c.scrollTo({ top: c.scrollHeight, behavior: 'smooth' }); return; }
      case 'range': S.range = el.dataset.v; S.usage = null; S.sig = {}; paintList(); return refresh();
      case 'approve': case 'deny': return rowAction(act, el.dataset.id);
      case 'answer': { await rpc('question.answer', { id: el.dataset.id, answers: { [el.dataset.q]: [el.dataset.o] } }); buzz(); toast('Answered', { ok: true }); S.questions = S.questions.filter((q) => q.id !== el.dataset.id); if (S.work) S.work.waiting = Math.max(0, S.work.waiting - 1); S.sig = {}; paintList(); updateTabBadge(); return refresh(); }
      case 'sgconfirm': case 'sgdismiss': { el.disabled = true; await rpc(act === 'sgconfirm' ? 'suggestion.confirm' : 'suggestion.dismiss', { id: el.dataset.id }); buzz(); toast(act === 'sgconfirm' ? 'Done' : 'Dismissed', { ok: act === 'sgconfirm' }); S.suggestions = S.suggestions.filter((s) => s.id !== el.dataset.id); S.sig = {}; paintList(); return updateTabBadge(); }
      case 'resume': el.disabled = true; try { return await resumeAct(el.dataset.id, el.dataset.v); } finally { el.disabled = false; }
      case 'runflow': return runFlow();
      case 'stopflow': { if (!await confirmSheet('Stop this run?', 'Steps that haven’t started won’t run.', 'Stop')) return; await rpc('flows.stop', { runId: el.dataset.id }); buzz(); toast('Stopped', { ok: true }); return refresh(); }
      case 'startwf': return startWorkflow();
      case 'learnrun': { el.disabled = true; try { const run = await rpc('learning.runNow'); toast(run.status === 'completed' ? 'Review finished' : (run.detail || 'Review ' + run.status), { ok: run.status === 'completed' }); } finally { el.disabled = false; } return refresh(); }
      case 'learnyes': case 'learnno': { el.disabled = true; await rpc(act === 'learnyes' ? 'learning.approve' : 'learning.reject', { id: el.dataset.id }); buzz(); toast(act === 'learnyes' ? 'Approved' : 'Rejected', { ok: act === 'learnyes' }); return refresh(); }
      case 'gall': S.view.targets = []; return paintTargets(S.groups.find((g) => g.id === S.view.id).agentIds.map(agentById).filter(Boolean));
      case 'gt': { const t = S.view.targets; const i = t.indexOf(el.dataset.id); if (i >= 0) t.splice(i, 1); else t.push(el.dataset.id); buzz(4); return paintTargets(S.groups.find((g) => g.id === S.view.id).agentIds.map(agentById).filter(Boolean)); }
      case 'signout': { if (!await confirmSheet('Sign out this phone?', 'You’ll need to scan the QR code on your Mac again to reconnect.', 'Sign out')) return; token = null; ls.del('conductor.phone'); S.view = { t: 'tab' }; return paint(); }
    }
  } catch (err) { fail(err); }
});
function newGroup() {
  if (S.agents.length < 2) return toast('You need at least two agents for a group chat.');
  sheet('New group chat', '<div class="checks">' + S.agents.map((a) => '<label class="check"><input type="checkbox" value="' + a.id + '">' + avatar(a, undefined, true) + '<span>' + esc(a.name) + '</span></label>').join('') + '</div>', (el) => {
    const mk = $('#mk', el); const chosen = () => $$('input:checked', el).map((x) => x.value);
    el.addEventListener('change', () => { const n = chosen().length; buzz(4); mk.disabled = n < 2; mk.textContent = n < 2 ? 'Create group' : 'Create group of ' + n; });
    mk.addEventListener('click', async () => { try { const g = await rpc('agents.group.create', { name: '', agentIds: chosen() }); closeSheet(true); S.groups.unshift(g); open({ t: 'group', id: g.id }); } catch (err) { fail(err); } });
  }, { desc: 'Pick at least two agents. Message everyone, or mention one.', foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="mk" disabled>Create group</button>' });
}
// ---- start --------------------------------------------------------------------------------------------------------------------------------------
async function boot() {
  const m = /(?:pair|token)=([^\s&]+)/.exec(location.hash);
  if (m) {
    history.replaceState(null, '', location.pathname);
    try { const j = await post('/api/pair', { code: decodeURIComponent(m[1]) }); token = j.token; ls.set('conductor.phone', token); } catch (e) { app.innerHTML = '<div class="screen fade-in"><div class="empty" style="margin:auto">' + ico('x') + '<b>Couldn’t connect</b>' + esc(e.message) + '</div></div>'; return; }
  }
  history.replaceState({ d: 0 }, '');
  enter = 'fade'; S.fresh = true;
  paint();
  if (token) { try { S.cli = await rpc('agents.list'); } catch { /* names fall back to ids */ } refresh(); }
}
boot();
