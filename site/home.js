const menu = document.querySelector('.menu-toggle');
const navigation = document.querySelector('.nav-links');
function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  navigation.classList.toggle('open', open);
}
menu.addEventListener('click', () => setMenu(!navigation.classList.contains('open')));
navigation.addEventListener('click', () => setMenu(false));

const heroImage = document.querySelector('#hero-shot');
const caption = document.querySelector('#hero-caption');
const captions = {
  work: caption.textContent,
  agents: 'Sandboxed browser agent delivering PDF artifacts locally, with live Watch and Cloud sandbox RAM controls in the sidebar.',
  flows: 'Visual multi-agent Flow DAG with weekday cron schedules, AgentMail/Slack reply checkpoints, and Cloud delegation.',
  cloud: 'Manage remote Linux and macOS Cloud hosts with one-click SSH provisioning, live CLI OAuth sign-in, MCP sync, and shared Mem0 memory.',
};
const tabs = Array.from(document.querySelectorAll('.sc-tab'));
function selectTab(tab) {
  for (const item of tabs) {
    item.setAttribute('aria-selected', String(item === tab));
    item.tabIndex = item === tab ? 0 : -1;
  }
  const key = tab.dataset.shot;
  const source = document.querySelector('.feature-media [data-shot="' + key + '"] img');
  heroImage.src = source.src;
  heroImage.alt = source.alt;
  caption.textContent = captions[key];
}
tabs.forEach((tab, index) => {
  tab.tabIndex = index === 0 ? 0 : -1;
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    const offsets = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: tabs.length - 1 - index };
    if (!(event.key in offsets)) return;
    event.preventDefault();
    const next = tabs[(index + offsets[event.key] + tabs.length) % tabs.length];
    selectTab(next);
    next.focus();
  });
});

const dialog = document.querySelector('#lightbox');
const preview = document.querySelector('#lightbox-img');
document.querySelectorAll('.shot-frame').forEach(frame => {
  frame.addEventListener('click', () => {
    const image = frame.querySelector('img');
    preview.src = image.src;
    preview.alt = image.alt;
    dialog.showModal();
  });
});
dialog.addEventListener('click', event => {
  if (event.target !== preview) dialog.close();
});

document.querySelectorAll('.copy-btn').forEach(button => {
  button.addEventListener('click', async () => {
    const code = document.querySelector('#cmd-' + button.dataset.copy);
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = 'Text selected';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1800);
  });
});
