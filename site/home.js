const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(selected) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
  }
}

tabs.forEach((tab, index) => {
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

// Keep links to the original feature sections working.
function openLinkedView() {
  const tab = tabs.find(item => item.getAttribute('aria-controls') === location.hash.slice(1));
  if (tab) {
    selectTab(tab);
    document.getElementById('product').scrollIntoView();
  }
}
window.addEventListener('hashchange', openLinkedView);
openLinkedView();

const dialog = document.querySelector('dialog');
const preview = dialog.querySelector('img');
document.querySelectorAll('.screen').forEach(button => {
  button.addEventListener('click', () => {
    const image = button.querySelector('img');
    preview.src = image.currentSrc;
    preview.alt = image.alt;
    dialog.showModal();
    dialog.scrollLeft = (dialog.scrollWidth - dialog.clientWidth) / 2;
  });
});
dialog.addEventListener('click', event => {
  if (event.target !== preview) dialog.close();
});

const copy = document.querySelector('.copy');
copy.addEventListener('click', async () => {
  const code = document.querySelector('.snippet code');
  try {
    await navigator.clipboard.writeText(code.textContent);
    copy.textContent = 'Copied';
  } catch {
    window.getSelection().selectAllChildren(code);
    copy.textContent = 'Text selected';
  }
  setTimeout(() => { copy.textContent = 'Copy'; }, 1800);
});
