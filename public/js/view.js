// Public read-only board (share link, valid until the session is closed). No login:
// GET /api/share/:token every few seconds, or at once with the refresh button.
import { courtModel, participantModel, nextMatchPlayers } from './court-view.js';
import { courtCssVars } from './layout.js';
import { diffBoard } from './board-diff.js';
import { flashChange } from './flash.js';

const POLL_MS = 5000;
const COURT_LINES = ['back-l', 'back-r', 'short-l', 'short-r', 'side-t', 'side-b', 'centre-l', 'centre-r', 'net'];
const $ = (sel) => document.querySelector(sel);
const token = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('t') ?? '';
let lastVersion = null;
let lastState = null;
let timer = null;
let loading = false;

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
  card.dataset.courtNumber = court.court_number;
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
      const node = plate(name, playersById.get(ids[index][slot])?.gender);
      node.dataset.playerId = ids[index][slot];
      li.append(node);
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
  $('#share-info').textContent = `${new Date().toLocaleTimeString('ko-KR')} 기준`;
  $('#refresh').hidden = false;
  if (data.version === lastVersion) return;
  lastVersion = data.version;

  const participants = state?.participants ?? [];
  const playersById = new Map(participants.map((p) => [p.player_id, p]));
  const courtsEl = $('#courts');
  for (const [name, value] of Object.entries(courtCssVars(300))) courtsEl.style.setProperty(name, value);
  courtsEl.replaceChildren(...(state?.courts ?? []).map((court) => drawCourt(court, playersById)));

  const queue = state?.queue ?? [];
  const next = new Set(nextMatchPlayers(state));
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
    if (next.has(p.player_id)) tail.append(el('span', 'participant-next', '다음 경기'));
    tail.append(el('span', 'participant-status', model.statusLabel));
    li.append(el('span', 'participant-order', String(order.get(p.player_id) ?? '')), dot,
      el('span', 'participant-name', model.name), tail);
    return li;
  }));
  $('#message').textContent = '';
  if (lastState) flashDifferences(state);
  lastState = state;
}

// Same glow as the admin board: changed courts blink, changed players' name plates fade.
function flashDifferences(state) {
  const diff = diffBoard(lastState, state);
  const players = new Set(diff.participants);
  const courts = new Set(diff.courts);
  for (const court of state.courts) {
    if (court.match?.selection_order.some((id) => players.has(id))) courts.add(court.court_number);
  }
  for (const card of $('#courts').children) {
    if (courts.has(Number(card.dataset.courtNumber))) flashChange(card, 'flash-blink');
    for (const node of card.querySelectorAll('.court-name')) {
      if (players.has(node.dataset.playerId)) flashChange(node);
    }
  }
}

function stop(message) {
  clearTimeout(timer);
  $('#courts').replaceChildren();
  $('#participant-list').replaceChildren();
  $('#share-info').textContent = '';
  $('#refresh').hidden = true;
  $('#message').textContent = message;
}

async function poll() {
  if (loading) return;
  loading = true;
  clearTimeout(timer);
  try {
    const response = await fetch(`/api/share/${encodeURIComponent(token)}`, { cache: 'no-store' });
    if (response.status === 404) return stop('모임이 끝났거나 공유가 중지된 링크입니다.');
    if (response.ok) render(await response.json());
  } catch {
    // network blip: keep the last board and retry
  } finally {
    loading = false;
  }
  timer = setTimeout(poll, POLL_MS);
}

$('#refresh').addEventListener('click', poll);
if (token) poll();
else stop('공유 링크가 올바르지 않습니다.');
