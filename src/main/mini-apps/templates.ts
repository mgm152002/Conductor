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
:root {
  color-scheme: light dark;
  --paper:#f4f6f8; --surface:#fff; --ink:#172637; --muted:#586979;
  --rule:#d7dfe6; --accent:#115c59; --positive:#087254; --negative:#ac3c45;
}
@media(prefers-color-scheme:dark) {
  :root {
    --paper:#141b23; --surface:#1e2832; --ink:#eef4f9; --muted:#afbfce;
    --rule:#354454; --accent:#88d7cc; --positive:#70d5a3; --negative:#ffa3a9;
  }
}
* { box-sizing:border-box }
body { margin:0; background:var(--paper); color:var(--ink); font:15px/1.5 "Avenir Next",system-ui,sans-serif; font-variant-numeric:tabular-nums }
main { width:min(1440px,94%); margin:clamp(18px,4vw,60px) auto }
header,nav,.row { display:flex; gap:12px; align-items:center; justify-content:space-between; flex-wrap:wrap }
h1,h2,p { margin:0 }
h1 { font-size:clamp(28px,4vw,44px); letter-spacing:-.045em; overflow-wrap:anywhere }
h2 { font-size:17px; letter-spacing:-.02em }
small,th,label,.muted { font-size:13px; color:var(--muted); font-weight:500 }
button,input,select,textarea { font:inherit; font-size:14px; color:inherit; background:var(--surface); border:1px solid var(--rule); border-radius:7px; padding:8px 12px; max-width:100% }
button,select { cursor:pointer; font-weight:600 }
button:hover,select:hover { border-color:var(--accent) }
:focus-visible { outline:3px solid var(--accent); outline-offset:2px }
.primary,[aria-pressed=true] { background:var(--accent); color:var(--surface); border-color:transparent }
button:disabled { opacity:.6; cursor:wait }
[role=alert] { color:var(--negative) }
.stats { display:grid; grid-template-columns:repeat(4,1fr); margin:24px 0; background:var(--surface); border-block:1px solid var(--rule) }
.stats div { padding:16px clamp(12px,2vw,32px); border-inline-start:1px solid var(--rule) }
.stats div:first-child { border:0 }
.stats strong { display:block; font-size:clamp(24px,3vw,38px); letter-spacing:-.04em }
.panel { padding:20px; background:var(--surface); border:1px solid var(--rule); border-radius:12px; min-width:0 }
.scroll { overflow:auto }
table { width:100%; border-collapse:collapse; text-align:left }
td,th { padding:14px 12px; border-bottom:1px solid var(--rule) }
@media(max-width:680px) { .stats { grid-template-columns:1fr 1fr } .stats div:nth-child(3) { border:0 } }
`;

const common = `
'use strict';
const app = window.conductorApp;
const $ = selector => document.querySelector(selector);
const format = value => Number(value).toLocaleString('en-US');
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
  actions: '<button class="primary" id="add" disabled>+ Add application</button>',
  body: `<section class="stats"></section>
<nav>
  <div id="filters" class="row"></div>
  <div class="row">
    <input type="search" id="search" placeholder="Search roles, companies…" aria-label="Search applications">
    <div id="views">
      <button aria-pressed="true">Kanban</button>
      <button aria-pressed="false">Table</button>
    </div>
  </div>
</nav>
<section id="results" class="scroll"></section>
<dialog>
  <form>
    <h2>Add application</h2>
    <label>Company<input name="company" required autofocus></label>
    <label>Role<input name="role" required></label>
    <label>Stage<select name="stage"></select></label>
    <label>Compensation<input name="compensation" placeholder="$140–170k + equity"></label>
    <label>Notes<textarea name="notes" rows="3"></textarea></label>
    <div class="row"><button type="button" id="cancel">Cancel</button><button class="primary">Add application</button></div>
    <p role="alert"></p>
  </form>
</dialog>`,
  css: `
h1,.stats strong { font-family:Charter,Georgia,serif; font-weight:500 }
#filters { gap:5px }
#filters button { border-radius:24px; font-size:13px; padding:7px 11px }
#results { margin-top:24px; padding-bottom:12px }
.board { display:grid; grid-auto-flow:column; grid-auto-columns:minmax(220px,1fr); gap:14px }
.lane { border-top:3px solid var(--stage); padding-top:10px }
.lane h2 { margin:0 4px 16px }
article { margin-bottom:12px; overflow-wrap:anywhere }
article strong { font-size:18px }
article p { margin:12px 0 }
article .muted { min-height:40px }
select { border-radius:20px; font-size:13px; padding:6px; background:color-mix(in srgb,var(--stage) 14%,var(--surface)) }
.remove { background:none; color:var(--muted); border:0; padding:4px; font-size:12px }
.remove:hover { color:var(--negative) }
table { background:var(--surface) }
td:nth-child(5) { min-width:180px; max-width:400px; overflow-wrap:anywhere }
dialog { background:var(--surface); color:inherit; border:none; border-radius:14px; padding:28px; width:min(420px,94vw) }
dialog::backdrop { background:#101c3080 }
form,label { display:grid; gap:6px }
form { gap:14px }
label>* { color:var(--ink); border-radius:6px }
`,
  js: `
const stages = ['Saved','Applied','Interview','Offer','Rejected'];
const colors = ['#8694a6','#467bce','#bc852c','#309573','#ce7178'];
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
  const metrics = {Total:jobs.length, 'Active Interviews':count('Interview'), Offers:count('Offer'), 'Response Rate':rate + '%'};
  $('.stats').innerHTML = Object.entries(metrics).map(([k,v]) => '<div><small>'+k+'</small><strong>'+v+'</strong></div>').join('');
  $('#filters').innerHTML = ['All',...stages].map(s => '<button data-stage="'+s+'" aria-pressed="'+(s===filter)+'">'+s+' '+(s==='All'?jobs.length:count(s))+'</button>').join('');
  const term = $('#search').value.trim().toLowerCase();
  const visible = jobs.map((job,index) => ({...job,index})).filter(job =>
    (filter==='All' || filter===job.stage) && [job.company,job.role,job.notes].join(' ').toLowerCase().includes(term));
  function item(job) {
    const [company,role,pay,notes] = [job.company,job.role,job.compensation,job.notes].map(escapeText);
    const selector = '<select aria-label="Stage" data-index="'+job.index+'" style="--stage:'+colors[stages.indexOf(job.stage)]+'">'+options(job.stage)+'</select>';
    const remove = '<button class="remove" data-index="'+job.index+'">Delete</button>';
    if (view==='Table') return '<tr><td>'+[company,role,selector,pay,notes,remove].join('</td><td>')+'</td></tr>';
    return '<article class="panel"><strong>'+company+'</strong><div>'+role+'</div><p>'+pay+'</p><p class="muted">'+notes+'</p><div class="row">'+selector+remove+'</div></article>';
  }
  const lanes = stages.filter(s => filter==='All' || filter===s).map(s => {
    const list = visible.filter(job => job.stage===s);
    return '<section class="lane" style="--stage:'+colors[stages.indexOf(s)]+'"><h2 class="row">'+s+'<small>'+list.length+'</small></h2>'+list.map(item).join('')+'</section>';
  });
  $('#results').innerHTML = !visible.length ? '<p>No applications here. Clear filters or add an application.</p>' :
    view==='Kanban' ? '<div class="board">'+lanes.join('')+'</div>' :
    '<table><thead><tr><th>Company</th><th>Role</th><th>Stage</th><th>Compensation</th><th>Notes</th><th></th></tr></thead><tbody>'+visible.map(item).join('')+'</tbody></table>';
  $('#add').disabled = saving;
  document.querySelectorAll('#results select').forEach(el => el.value = jobs[el.dataset.index].stage);
  document.querySelectorAll('#results select,#results button,form .primary').forEach(el => el.disabled = saving);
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
    $('form [role=alert]').textContent = error.message;
    return false;
  } finally { saving = false; render(); }
}
$('#add').onclick = () => { $('form [role=alert]').textContent = ''; dialog.showModal(); };
$('#cancel').onclick = () => dialog.close();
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
  if (target.dataset.stage) { filter = target.dataset.stage; render(); }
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
  actions: '<nav aria-label="Timeframe"><button>7d</button><button aria-pressed="true">30d</button><button>90d</button></nav>',
  body: `<section class="stats"></section>
<div class="grid">
  <section class="panel"><h2>Daily visitors</h2><div id="traffic"></div></section>
  <section class="panel"><h2>Daily revenue</h2><div id="revenue"></div></section>
  <section class="panel scroll"><h2>Acquisition</h2>
    <table><thead><tr><th>Channel</th><th>Visitors</th><th>Share</th></tr></thead><tbody></tbody></table>
  </section>
  <section class="panel"><h2>Live activity</h2><div aria-live="polite" id="feed"></div></section>
</div>`,
  css: `
:root { --accent:#345abe; --bar:#168579 }
@media(prefers-color-scheme:dark) { :root { --accent:#9ebaff; --bar:#64c7b9 } }
.grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:18px }
.stats div { border:1px solid var(--rule); border-radius:10px; background:var(--surface) }
.stats { background:none; gap:12px; border:none }
.up { color:var(--positive) }
.down { color:var(--negative) }
svg { width:100%; display:block; overflow:visible }
svg text { fill:var(--muted); font:12px system-ui }
svg .hit { cursor:crosshair; fill:transparent }
svg .hit.selected { fill:var(--accent); opacity:.14 }
output { display:block; margin:8px 0; color:var(--muted); font-weight:600 }
th,td { text-align:right; padding-inline:5px }
th:first-child,td:first-child { text-align:left }
meter { display:block; width:100%; accent-color:var(--accent) }
#feed .row { padding:12px 0; border-bottom:1px solid var(--rule) }
#feed small { display:block }
@media(max-width:800px) { .grid { grid-template-columns:1fr } }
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
  const grid = [0,.5,1].map(t => '<path d="M50 '+y(max*t)+'h424" stroke="var(--rule)"/><text x="44" y="'+(y(max*t)+4)+'" text-anchor="end">'+display(Math.round(max*t))+'</text>').join('');
  const marks = bars
    ? values.map((n,i) => '<rect x="'+(x(i)-width*.38)+'" y="'+y(n)+'" width="'+width*.76+'" height="'+(184-y(n))+'" fill="var(--bar)"/>').join('')
    : '<polyline fill="none" stroke="var(--accent)" stroke-width="3" stroke-linejoin="round" points="'+values.map((n,i) => x(i)+','+y(n)).join(' ')+'"/>';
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
  $('.stats').innerHTML = Object.entries(current).map(([label,value]) => {
    const delta = previous[label] && daily.length>=days*2 ? 100*(value/previous[label]-1) : null;
    const shown = label==='Revenue' ? money(value) : label==='Conversion' ? value.toFixed(2)+'%' : format(value);
    const change = delta===null ? 'No comparison' : (delta>0?'+':'')+delta.toFixed(1)+'% vs prior '+days+'d';
    return '<div><small>'+label+'</small><strong>'+shown+'</strong><small class="'+(delta<0?'down':'up')+'">'+change+'</small></div>';
  }).join('');
  const sources = new Map();
  for (const row of rows) {
    for (const [source,n] of Object.entries(row.channels ?? {})) sources.set(source,(sources.get(source)||0)+Number(n));
  }
  $('tbody').innerHTML = [...sources].sort((a,b) => b[1]-a[1]).map(([source,n]) => {
    const share = (100*n/(current.Visitors||1)).toFixed(1);
    return '<tr><td>'+escapeText(source)+'</td><td>'+format(n)+'</td><td>'+share+'%<meter max="100" value="'+share+'"></meter></td></tr>';
  }).join('');
  $('#feed').innerHTML = (state.activity ?? []).map(item => '<div class="row"><div>'+escapeText(item.title)+'<small>'+escapeText(item.detail)+'</small></div><small>'+escapeText(item.time)+'</small></div>').join('');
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
  body: '<section class="panel row"><output aria-live="polite">…</output><button class="primary" disabled>+ Increment</button></section>',
  css: 'main { max-width:520px } section { margin-top:20px } output { font-size:36px }',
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
  <link rel="stylesheet" href="styles.css">
  <script src="/sdk/conductor-app.js"></script>
  <script src="app.js" defer></script>
</head>
<body>
  <main>
    <header><h1>${title}</h1>${spec.actions}</header>
    <p role="alert" id="error"></p>
    ${spec.body}
  </main>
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
