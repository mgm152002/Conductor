import type { MiniAppFile, MiniAppTemplate } from '@shared/mini-apps';

export const CONDUCTOR_APP_SDK_JS = String.raw`(() => {
  'use strict';
  const appId = location.pathname.match(/^\/apps\/([a-zA-Z0-9_-]+)(?:\/|$)/)?.[1];
  if (!appId) throw new Error('Missing mini app ID');
  const api = '/api/apps/' + appId;
  async function request(method, data) {
    const options = { method };
    if (method !== 'GET') {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(data);
    }
    const response = await fetch(api + '/data', options);
    if (!response.ok) throw new Error('Data request failed (' + response.status + ')');
    return response.json();
  }

  const events = new EventSource(api + '/events');
  const reloadHandlers = new Set();
  events.addEventListener('reload', () => {
    if (!reloadHandlers.size) location.reload();
    else reloadHandlers.forEach(handler => handler());
  });
  window.conductorApp = {
    appId,
    async getData() { return request('GET'); },
    async setData(data) { return request('PUT', data); },
    async patchData(patch) { return request('PATCH', patch); },
    onDataChange(callback) {
      const handler = event => callback(JSON.parse(event.data));
      events.addEventListener('data', handler);
      return () => events.removeEventListener('data', handler);
    },
    onReload(callback) {
      reloadHandlers.add(callback);
      return () => reloadHandlers.delete(callback);
    }
  };
})();`;

const styles = `
.c-inline-row { display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
#error:empty { display: none; }
`;

const common = `
'use strict';
const app = window.conductorApp;
const $ = selector => document.querySelector(selector);
const format = value => Number(value).toLocaleString('en-US');
const darkQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
if (darkQuery) {
  const syncTheme = () => document.documentElement.classList.toggle('dark', darkQuery.matches);
  syncTheme();
  darkQuery.addEventListener?.('change', syncTheme);
}
function escapeText(value) {
  const span = document.createElement('span');
  span.textContent = value ?? '';
  return span.innerHTML;
}
let state;
function receive(data) {
  state = data;
  $('#error').textContent = '';
  render();
}
function failed(error) { $('#error').textContent = error.message + '. Please try again.'; }
function connect() {
  app.onDataChange(receive);
  app.getData().then(data => { if (!state) receive(data); }).catch(failed);
}
`;

const tracker = {
  icon: 'briefcase',
  description: 'Track roles, compensation and next steps from shortlist to offer.',
  data: {
    jobs: [
      ['Figma', 'Design Engineer', 'Saved', '$165–210k', 'Ask Mira about the prototyping team.'],
      ['Notion', 'Product Engineer', 'Saved', '$175–225k', 'Tailor the editor case study.'],
      ['Linear', 'Frontend Engineer', 'Applied', '$165–205k', 'Referred by Alex on Monday.'],
      ['Stripe', 'UI Engineer', 'Applied', '$172–238k', 'Submitted portfolio and writing sample.'],
      ['Vercel', 'Developer Experience', 'Interview', '$158–204k', 'Prepare a five-minute SDK demo.'],
      ['Ramp', 'Product Designer', 'Interview', '$155–192k', 'Panel on Thursday at 10 am PT.'],
      ['Mercury', 'Design Engineer', 'Offer', '$188k + equity', 'Review vesting schedule by Friday.'],
      ['Dropbox', 'Staff Designer', 'Rejected', '$186–240k', 'Reconnect next quarter.'],
    ].map(([company, role, stage, compensation, notes], id) => ({ id, company, role, stage, compensation, notes })),
  },
  actions: '<button class="c-btn c-btn-primary" id="add" disabled>+ Add application</button>',
  body: `<section class="c-metrics-grid" id="stats"></section>
<section class="c-group-card">
  <div class="c-toolbar">
    <div id="filters" class="c-seg-control"></div>
    <div class="c-inline-row" style="margin-inline-start:auto">
      <input type="search" id="search" class="c-field" placeholder="Search roles, companies…" aria-label="Search applications">
      <div id="views" class="c-seg-control">
        <button class="c-seg-item" aria-pressed="true">Kanban</button>
        <button class="c-seg-item" aria-pressed="false">Table</button>
      </div>
    </div>
  </div>
  <section id="results" class="c-table-wrap"></section>
</section>
<dialog class="c-dialog">
  <form>
    <div class="c-dialog-header">
      <h2 class="c-dialog-title">Add application</h2>
      <button type="button" class="c-btn c-btn-ghost c-btn-xs" id="cancel">Close</button>
    </div>
    <div class="c-dialog-body">
      <div class="c-form-grid">
        <label class="c-label">Company<input class="c-field" name="company" required autofocus></label>
        <label class="c-label">Role<input class="c-field" name="role" required></label>
        <label class="c-label">Stage<select class="c-field" name="stage"></select></label>
        <label class="c-label">Compensation<input class="c-field" name="compensation" placeholder="$140–170k + equity"></label>
        <label class="c-label c-form-wide">Notes<textarea class="c-field" name="notes" rows="3"></textarea></label>
      </div>
      <p role="alert" class="c-alert" id="form-error"></p>
    </div>
    <div class="c-dialog-footer">
      <button type="button" class="c-btn c-btn-outline" id="cancel-btn">Cancel</button>
      <button class="c-btn c-btn-primary">Add application</button>
    </div>
  </form>
</dialog>`,
  css: `
#results { padding: 16px; }
#results:has(> table) { padding: 0; }
#form-error:empty { display: none; }
.board { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(220px, 1fr); gap: 12px; }
.lane { display: flex; flex-direction: column; gap: 10px; }
.lane-head { display: flex; align-items: center; justify-content: space-between; padding: 4px 2px; }
.job-card { padding: 12px; display: flex; flex-direction: column; gap: 8px; overflow-wrap: anywhere; }
.job-card .job-pay { font-size: 12px; font-weight: 500; color: var(--foreground); }
.job-card .job-notes { font-size: 12px; color: var(--muted-foreground); min-height: 32px; }
.stage-select { width: auto; height: 26px; padding: 0 8px; font-size: 12px; }
td:nth-child(5) { min-width: 180px; max-width: 360px; overflow-wrap: anywhere; color: var(--muted-foreground); }
`,
  js: `
const stages = ['Saved','Applied','Interview','Offer','Rejected'];
const tones = { Saved:'neutral', Applied:'info', Interview:'warning', Offer:'success', Rejected:'destructive' };
const dialog = $('dialog');
const form = $('form');
let filter = 'All', view = 'Kanban', saving = false;
function options(current) {
  return stages.map(s => '<option value="' + s + '"' + (current === s ? ' selected' : '') + '>' + s + '</option>').join('');
}
form.elements.stage.innerHTML = options('Saved');
function render() {
  const jobs = Array.isArray(state.jobs) ? state.jobs : [];
  const count = stage => jobs.filter(job => job.stage === stage).length;
  const sent = jobs.length - count('Saved');
  const rate = sent ? Math.round(100 * (sent - count('Applied')) / sent) : 0;
  const metrics = { Total: jobs.length, 'Active Interviews': count('Interview'), Offers: count('Offer'), 'Response Rate': rate + '%' };
  $('#stats').innerHTML = Object.entries(metrics).map(([k,v]) => '<div class="c-metric-card"><span class="c-metric-label">'+k+'</span><strong class="c-metric-value">'+v+'</strong></div>').join('');
  $('#filters').innerHTML = ['All',...stages].map(s => '<button class="c-seg-item" data-stage="'+s+'" aria-pressed="'+(s===filter)+'">'+s+' <span class="c-card-meta">'+(s==='All'?jobs.length:count(s))+'</span></button>').join('');
  const term = $('#search').value.trim().toLowerCase();
  const visible = jobs.map((job,index) => ({...job,index})).filter(job =>
    (filter==='All' || filter===job.stage) && [job.company,job.role,job.notes].join(' ').toLowerCase().includes(term));
  function item(job) {
    const [company,role,pay,notes] = [job.company,job.role,job.compensation,job.notes].map(escapeText);
    const selector = '<select class="c-field stage-select" aria-label="Stage" data-index="'+job.index+'">'+options(job.stage)+'</select>';
    const remove = '<button class="c-btn c-btn-ghost c-btn-xs remove" data-index="'+job.index+'">Delete</button>';
    if (view==='Table') return '<tr><td><span class="c-company-name">'+company+'</span></td><td><span class="c-role-name">'+role+'</span></td><td>'+selector+'</td><td>'+pay+'</td><td>'+notes+'</td><td class="c-cell-actions">'+remove+'</td></tr>';
    return '<article class="c-bar-card job-card"><div><strong class="c-company-name">'+company+'</strong><span class="c-role-name">'+role+'</span></div><div class="job-pay">'+pay+'</div><p class="job-notes">'+notes+'</p><div class="c-inline-row">'+selector+remove+'</div></article>';
  }
  const lanes = stages.filter(s => filter==='All' || filter===s).map(s => {
    const list = visible.filter(job => job.stage===s);
    const badge = '<span class="c-badge c-badge-'+(tones[s]||'neutral')+'"><span class="c-badge-dot"></span>'+s+'</span>';
    return '<section class="lane"><div class="lane-head">'+badge+'<span class="c-card-meta">'+list.length+'</span></div>'+list.map(item).join('')+'</section>';
  });
  $('#results').innerHTML = !visible.length ? '<div class="c-empty-state"><p class="c-empty-title">No matching applications</p><p class="c-empty-desc">Clear filters or add a new application.</p></div>' :
    view==='Kanban' ? '<div class="board">'+lanes.join('')+'</div>' :
    '<table class="c-table"><thead><tr><th>Company</th><th>Role</th><th>Stage</th><th>Compensation</th><th>Notes</th><th></th></tr></thead><tbody>'+visible.map(item).join('')+'</tbody></table>';
  $('#add').disabled = saving;
  document.querySelectorAll('#results select').forEach(el => el.value = jobs[el.dataset.index].stage);
  document.querySelectorAll('#results select,#results button,form .c-btn-primary').forEach(el => el.disabled = saving);
}
async function save(jobs) {
  if (saving) return false;
  saving = true;
  render();
  try {
    const before = state;
    const saved = await app.setData({...before,jobs});
    // A newer SSE update may already have arrived while the PUT was in flight.
    if (state === before) receive(saved);
    return true;
  } catch (error) {
    failed(error);
    $('#form-error').textContent = error.message;
    return false;
  } finally { saving = false; render(); }
}
$('#add').onclick = () => { $('#form-error').textContent = ''; dialog.showModal(); };
$('#cancel').onclick = $('#cancel-btn').onclick = () => dialog.close();
form.onsubmit = async event => {
  event.preventDefault();
  const job = {id:crypto.randomUUID(), ...Object.fromEntries(new FormData(form))};
  if (await save([job,...(state.jobs ?? [])])) {
    filter = 'All';
    $('#search').value = '';
    dialog.close();
    form.reset();
    render();
  }
};
$('#results').onchange = ({target}) => {
  if (target.matches('select')) save(state.jobs.map((job,i) => i===Number(target.dataset.index) ? {...job,stage:target.value} : job));
};
$('#results').onclick = ({target}) => {
  if (target.matches('.remove')) save(state.jobs.filter((_,i) => i!==Number(target.dataset.index)));
};
$('#filters').onclick = ({target}) => {
  const btn = target.closest('[data-stage]');
  if (btn) { filter = btn.dataset.stage; render(); }
};
$('#views').onclick = ({target}) => {
  if (!target.matches('button') || !state) return;
  view = target.textContent;
  document.querySelectorAll('#views button').forEach(b => b.setAttribute('aria-pressed',b===target));
  render();
};
$('#search').oninput = () => { if (state) render(); };
connect();
`,
};

function analyticsData() {
  const today = new Date();
  const daily = Array.from({ length: 180 }, (_, i) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() - 179 + i);
    const weekday = date.getUTCDay() % 6 !== 0;
    const volume = (1200 + i * 6 + 210 * Math.sin(i * 1.7)) * (weekday ? 1 : 0.68);
    const channels = {
      Search: Math.round(volume * 0.46),
      Direct: Math.round(volume * 0.29),
      Referral: Math.round(volume * (0.16 + 0.04 * Math.cos(i))),
      Social: Math.round(volume * (0.09 + 0.03 * Math.sin(i))),
    };
    const visitors = Object.values(channels).reduce((sum, n) => sum + n, 0);
    const orders = Math.round(visitors * (0.034 + 0.006 * Math.sin(i * 0.6)));
    return { date: date.toISOString().slice(0, 10), channels, visitors, orders, revenue: orders * (62 + i % 17) };
  });
  return {
    daily,
    activity: [
      { time: '14:32', title: 'Annual plan purchased', detail: 'Austin · $240' },
      { time: '14:26', title: 'Trial started', detail: 'London · Search' },
      { time: '14:19', title: 'Monthly plan renewed', detail: 'Seattle · $24' },
      { time: '14:08', title: 'Team plan purchased', detail: 'Berlin · $96' },
    ],
  };
}

const analytics = {
  icon: 'chart-column',
  description: 'Compare traffic and revenue with the previous period and follow customer activity.',
  actions: '<nav class="c-seg-control" aria-label="Timeframe"><button class="c-seg-item">7d</button><button class="c-seg-item" aria-pressed="true">30d</button><button class="c-seg-item">90d</button></nav>',
  body: `<section class="c-metrics-grid" id="stats"></section>
<div class="charts-grid">
  <section class="c-group-card"><div class="c-card-header"><h2 class="c-card-title">Daily visitors</h2></div><div class="chart-body" id="traffic"></div></section>
  <section class="c-group-card"><div class="c-card-header"><h2 class="c-card-title">Daily revenue</h2></div><div class="chart-body" id="revenue"></div></section>
  <section class="c-group-card"><div class="c-card-header"><h2 class="c-card-title">Acquisition</h2></div>
    <div class="c-table-wrap"><table class="c-table"><thead><tr><th>Channel</th><th>Visitors</th><th>Share</th></tr></thead><tbody></tbody></table></div>
  </section>
  <section class="c-group-card"><div class="c-card-header"><h2 class="c-card-title">Live activity</h2></div><div aria-live="polite" id="feed" class="c-follow-list"></div></section>
</div>`,
  css: `
.charts-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.chart-body { padding: 14px 16px; }
.up { color: var(--success); }
.down { color: var(--destructive-foreground); }
svg { width: 100%; display: block; overflow: visible; }
svg text { fill: var(--muted-foreground); font: 11px var(--font-sans); }
svg .hit { cursor: crosshair; fill: transparent; }
svg .hit.selected { fill: var(--primary); opacity: .14; }
output { display: block; margin-bottom: 8px; color: var(--muted-foreground); font-size: 12px; font-weight: 500; }
.c-table th:not(:first-child), .c-table td:not(:first-child) { text-align: end; }
.share-bar { margin-top: 4px; }
@media (max-width: 800px) { .charts-grid { grid-template-columns: 1fr; } }
`,
  js: `
let days = 30;
const money = n => '$' + format(n);
const dateLabel = date => new Date(date).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
function totals(rows) {
  const sum = key => rows.reduce((n,row) => n + Number(row[key] || 0),0);
  const visitors = sum('visitors'), orders = sum('orders');
  return {Visitors:visitors, Revenue:sum('revenue'), Orders:orders, Conversion:visitors ? 100*orders/visitors : 0};
}
function chart(root, rows, key, bars) {
  const values = rows.map(row => Number(row[key]) || 0);
  const max = Math.max(1,...values);
  const width = 424 / rows.length;
  const x = i => 50 + width*(i+.5);
  const y = n => 184 - 164*n/max;
  const display = bars ? money : format;
  const grid = [0,.5,1].map(t => '<path d="M50 '+y(max*t)+'h424" stroke="var(--border)"/><text x="44" y="'+(y(max*t)+4)+'" text-anchor="end">'+display(Math.round(max*t))+'</text>').join('');
  const marks = bars
    ? values.map((n,i) => '<rect x="'+(x(i)-width*.38)+'" y="'+y(n)+'" width="'+width*.76+'" height="'+(184-y(n))+'" rx="2" fill="var(--success)"/>').join('')
    : '<polyline fill="none" stroke="var(--primary)" stroke-width="2.5" stroke-linejoin="round" points="'+values.map((n,i) => x(i)+','+y(n)).join(' ')+'"/>';
  const hits = rows.map((row,i) => '<rect class="hit" data-i="'+i+'" x="'+(50+i*width)+'" y="12" width="'+width+'" height="172"/>').join('');
  root.innerHTML = '<output></output><svg viewBox="0 0 480 214" tabindex="0" role="img" aria-label="Daily '+key+'. Use arrow keys to inspect dates.">'+grid+marks+hits+
    '<text x="50" y="207">'+dateLabel(rows[0].date)+'</text><text x="474" y="207" text-anchor="end">'+dateLabel(rows.at(-1).date)+'</text></svg>';
  return i => {
    root.querySelector('.selected')?.classList.remove('selected');
    root.querySelectorAll('.hit')[i].classList.add('selected');
    root.querySelector('output').textContent = dateLabel(rows[i].date)+' · '+display(values[i]);
  };
}
function render() {
  const daily = state.daily ?? [];
  const rows = daily.slice(-days);
  const current = totals(rows), previous = totals(daily.slice(-2*days,-days));
  $('#stats').innerHTML = Object.entries(current).map(([label,value]) => {
    const delta = previous[label] && daily.length>=days*2 ? 100*(value/previous[label]-1) : null;
    const shown = label==='Revenue' ? money(value) : label==='Conversion' ? value.toFixed(2)+'%' : format(value);
    const change = delta===null ? 'No comparison' : (delta>0?'+':'')+delta.toFixed(1)+'% vs prior '+days+'d';
    return '<div class="c-metric-card"><span class="c-metric-label">'+label+'</span><strong class="c-metric-value">'+shown+'</strong><span class="c-metric-detail '+(delta!==null?(delta<0?'down':'up'):'')+'">'+change+'</span></div>';
  }).join('');
  const sources = new Map();
  for (const row of rows) {
    for (const [source,n] of Object.entries(row.channels ?? {})) sources.set(source,(sources.get(source)||0)+Number(n));
  }
  $('tbody').innerHTML = [...sources].sort((a,b) => b[1]-a[1]).map(([source,n]) => {
    const share = (100*n/(current.Visitors||1)).toFixed(1);
    return '<tr><td>'+escapeText(source)+'</td><td>'+format(n)+'</td><td>'+share+'%<span class="c-stage-track share-bar"><span class="c-stage-fill" style="--progress:'+share+'%"></span></span></td></tr>';
  }).join('');
  $('#feed').innerHTML = (state.activity ?? []).map(item => '<div class="c-group-row"><div class="c-follow-main"><span class="c-follow-title">'+escapeText(item.title)+'</span><span class="c-follow-sub">'+escapeText(item.detail)+'</span></div><span class="c-card-meta">'+escapeText(item.time)+'</span></div>').join('');
  if (!rows.length) {
    $('#traffic').textContent = $('#revenue').textContent = 'No daily metrics yet.';
    return;
  }
  const traffic = chart($('#traffic'),rows,'visitors',false);
  const revenue = chart($('#revenue'),rows,'revenue',true);
  let index = rows.length-1;
  function inspect(i) {
    index = Math.max(0,Math.min(rows.length-1,i));
    traffic(index);
    revenue(index);
  }
  inspect(index);
  document.querySelectorAll('svg').forEach(svg => {
    svg.onpointerover = svg.onclick = ({target}) => { if (target.matches('.hit')) inspect(Number(target.dataset.i)); };
    svg.onkeydown = event => {
      if (['ArrowLeft','ArrowRight'].includes(event.key)) {
        event.preventDefault();
        inspect(index + (event.key==='ArrowRight'?1:-1));
      }
    };
  });
}
$('nav').onclick = ({target}) => {
  if (!target.matches('button')) return;
  days = parseInt(target.textContent,10);
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-pressed',b===target));
  if (state) render();
};
connect();
`,
};

const blank = {
  icon: 'layout-grid',
  description: 'A shared counter with live updates.',
  data: { count: 0 },
  actions: '',
  body: '<section class="c-group-card"><div class="c-group-row"><div class="c-follow-main"><span class="c-metric-label">Shared count</span><output class="c-metric-value" style="display:block" aria-live="polite">…</output></div><button class="c-btn c-btn-primary" disabled>+ Increment</button></div></section>',
  css: '.c-container { max-width: 560px; }',
  js: `
function render() {
  $('output').textContent = format(state.count ?? 0);
  $('button').disabled = false;
}
$('button').onclick = async () => {
  $('button').disabled = true;
  try {
    const before = state;
    const saved = await app.patchData({ count: Number(before.count ?? 0) + 1 });
    if (state === before) receive(saved);
  }
  catch (error) { failed(error); $('button').disabled = false; }
};
connect();
`,
};

export function buildTemplate(template: MiniAppTemplate, name: string): {
  files: MiniAppFile[]; data: Record<string, unknown>; icon: string; description: string;
} {
  const spec = { blank, 'job-tracker': tracker, 'analytics-dashboard': analytics }[template];
  const title = name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <link rel="stylesheet" href="/sdk/conductor-ui.css">
  <link rel="stylesheet" href="styles.css">
  <script src="/sdk/conductor-app.js"></script>
  <script src="app.js" defer></script>
</head>
<body>
  <div class="c-app">
    <header class="c-header">
      <div class="c-header-left">
        <h1 class="c-screen-title">${title}</h1>
      </div>
      <div class="c-header-actions">${spec.actions}</div>
    </header>
    <div class="c-scroll">
      <main class="c-container">
        <p role="alert" class="c-alert" id="error"></p>
        ${spec.body}
      </main>
    </div>
  </div>
</body>
</html>`;
  return {
    icon: spec.icon,
    description: spec.description,
    data: template === 'analytics-dashboard' ? analyticsData() : structuredClone(template === 'job-tracker' ? tracker.data : blank.data),
    files: [
      { path: 'index.html', content: html },
      { path: 'styles.css', content: styles + spec.css },
      { path: 'app.js', content: common + spec.js },
    ],
  };
}
