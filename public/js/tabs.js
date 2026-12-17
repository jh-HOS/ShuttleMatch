// Club screen tabs (Stitch layout): 코트 현황 / 대기 명단 / 회원 관리.
// Purely presentational: panels keep every element app.js renders into, so switching tabs only
// toggles visibility. The chosen tab survives reloads via sessionStorage (never the URL hash:
// Supabase auth redirects carry tokens and error codes there).

const TABS = ['courts', 'queue', 'members'];
const $ = (selector) => document.querySelector(selector);

function select(tab, { focus = false } = {}) {
  if (!TABS.includes(tab)) tab = TABS[0];
  for (const button of document.querySelectorAll('[data-tab]')) {
    const active = button.dataset.tab === tab;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    if (active && focus) button.focus();
  }
  for (const panel of document.querySelectorAll('[data-tab-panel]')) {
    panel.hidden = panel.dataset.tabPanel !== tab;
  }
  try { sessionStorage.setItem('mm-tab', tab); } catch { /* storage blocked: tab just resets */ }
}

function syncChrome() {
  const inClub = !$('#view-club').hidden;
  $('#club-tabs').hidden = !inClub;
  $('#club-chip').hidden = !inClub;
  $('#club-chip-name').textContent = $('#club-name-title').textContent;
}

document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-tab], [data-tab-go]');
  if (target) select(target.dataset.tab ?? target.dataset.tabGo);
});

// Arrow keys move between tabs (WAI-ARIA tabs pattern).
$('#club-tabs').addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  const current = TABS.indexOf(document.activeElement?.dataset.tab);
  if (current < 0) return;
  const step = event.key === 'ArrowRight' ? 1 : -1;
  select(TABS[(current + step + TABS.length) % TABS.length], { focus: true });
  event.preventDefault();
});

new MutationObserver(syncChrome).observe($('#view-club'), { attributes: true, attributeFilter: ['hidden'] });
new MutationObserver(syncChrome).observe($('#club-name-title'), { childList: true, characterData: true, subtree: true });

let saved = null;
try { saved = sessionStorage.getItem('mm-tab'); } catch { /* ignore */ }
select(saved);
syncChrome();
