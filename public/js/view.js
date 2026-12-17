// Public read-only board (share link, 1 hour). No login: GET /api/share/:token every few seconds.
import { courtModel, participantModel } from './court-view.js';
import { courtCssVars } from './layout.js';

const POLL_MS = 5000;
const COURT_LINES = ['back-l', 'back-r', 'short-l', 'short-r', 'side-t', 'side-b', 'centre-l', 'centre-r', 'net'];
const $ = (sel) => document.querySelector(sel);
const token = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('t') ?? '';
let lastVersion = null;
let timer = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function plate(name, gender) {
  const node = el('span', 'court-name');
  const dot = el('i', 'court-gender');
  if (gender) dot.dataset.gender = gender;
  node.append(dot, el('span', 'court-name-text', name));
  return node;
}

function drawCourt(court, playersById) {
  const model = courtModel(court, playersById);
  const card = el('div', 'court-card');
  card.dataset.status = model.status;
  card.toggleAttribute('data-empty', model.empty);
  card.hidden = model.status === 'disabled';
  const title = el('div', 'court-title');
  title.append(el('span', '', model.title), el('span', 'court-status', model.statusLabel));
  const head = el('div', 'court-head');
  head.append(title);
  const body = el('div', 'court');
  const lines = el('div', 'court-lines');
  lines.append(...COURT_LINES.map((name) => el('i', `line-${name}`)));
  body.append(lines);
  const ids = court.match ? [court.match.team_a, court.match.team_b] : [[], []];
  [model.teamA, model.teamB].forEach((team, index) => {
    const list = el('ul', `court-team court-team-${index ? 'b' : 'a'}`);
    list.append(...team.map((name, slot) => {
      const li = el('li');
      li.append(plate(name, playersById.get(ids[index][slot])?.gender));
      return li;
    }));
    body.append(list);
  });
  card.append(head, body);
  return card;
}

function render(data) {
  const state = data.state;
  $('#club-name').textContent = data.club_name;
  document.title = `${data.club_name} · 코트 현황`;
  const until = new Date(data.expires_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  $('#share-info').textContent = `읽기 전용 · ${until}까지`;
  if (data.version === lastVersion) return;
  lastVersion = data.version;

  const participants = state?.participants ?? [];
  const playersById = new Map(participants.map((p) => [p.player_id, p]));
  const courtsEl = $('#courts');
  for (const [name, value] of Object.entries(courtCssVars(300))) courtsEl.style.setProperty(name, value);
  courtsEl.replaceChildren(...(state?.courts ?? []).map((court) => drawCourt(court, playersById)));

  const queue = state?.queue ?? [];
  const order = new Map(queue.map((id, i) => [id, i + 1]));
  const sorted = [...participants].filter((p) => p.status !== 'left')
    .sort((a, b) => (order.get(a.player_id) ?? 1e9) - (order.get(b.player_id) ?? 1e9));
  $('#participant-list').replaceChildren(...sorted.map((p) => {
    const model = participantModel(p);
    const li = el('li');
    li.dataset.status = p.status;
    const dot = el('i', 'court-gender');
    if (p.gender) dot.dataset.gender = p.gender;
    const tail = el('span', 'participant-tail');
    tail.append(el('span', 'participant-status', model.statusLabel));
    li.append(el('span', 'participant-order', String(order.get(p.player_id) ?? '')), dot,
      el('span', 'participant-name', model.name), tail);
    return li;
  }));
  $('#message').textContent = state ? '' : '아직 시작된 모임이 없습니다.';
}

function stop(message) {
  clearTimeout(timer);
  $('#courts').replaceChildren();
  $('#participant-list').replaceChildren();
  $('#share-info').textContent = '';
  $('#message').textContent = message;
}

async function poll() {
  try {
    const response = await fetch(`/api/share/${encodeURIComponent(token)}`, { cache: 'no-store' });
    if (response.status === 404) return stop('만료되었거나 중지된 공유 링크입니다.');
    if (response.ok) render(await response.json());
  } catch {
    // network blip: keep the last board and retry
  }
  timer = setTimeout(poll, POLL_MS);
}

if (token) poll();
else stop('공유 링크가 올바르지 않습니다.');
