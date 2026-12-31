// v2 entry wiring (PRD 4.1, 4.1.1, 4.1.2). All user/server text goes through textContent.
import {
  createBrowserClient, loadSession, hasToken, signIn, signOut, linkIdentity, apiFetch, authorizedFetch, redirectUrl,
} from './auth.js';
import {
  filterRoster, playerLine, prepareImport, summarizeImport, deleteResultMessage, deleteConfirmMessage, exportFileName,
  sameProfileText, sameProfileNotice, pickExistingCandidate, playerFormErrorLines, playerFormValues, newPlayerFormValues, registeredOnOrToday,
} from './roster.js';
import { playerDisplayName } from '../shared/names.js';
import { NO_GRADE_LABEL } from '../shared/tags.js';
import { GRADES } from '../shared/csv-plan.js';
import { playerMessage } from '../shared/messages.js';
import { screenForBootstrap, screenForErrorCode, authErrorCodeFromUrl } from './screens.js';
import { storeTicketToken, readTicketToken, clearTicketToken } from './merge-session.js';
import {
  offlineMessage, syncMutationControls, createCommandQueue, restoreMutationsAfterReconnect,
} from './queue.js';
import { sendCommand, fetchSessionSnapshot } from './api.js';
import { visibleNotices, applyCommand } from '../shared/session-commands.js';
import { APP_VERSION } from '../shared/version.js';
import { layoutModeForCourts, courtCssVars } from './layout.js';
import { diffBoard } from './board-diff.js';
import { courtModel, participantModel } from './court-view.js';
import {
  screenForSession, rosterSessionAction, participantActions, courtActions, swapAction, manualTeamsAction, teamSwapAction,
  settingsAction, closeAction, dismissNoticeAction, startSessionArgs, MATCHING_MODE_OPTIONS,
  BADGE_MODE_OPTIONS, badgeText, initialBadgeMode,
} from './session-view.js';

const PROVIDERS = [['google', '구글'], ['kakao', '카카오']];
// Brand marks for the provider buttons (Stitch 03), decorative only.
const PROVIDER_ICONS = {
  kakao: '<svg class="provider-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#191919" d="M12 3C6.48 3 2 6.58 2 11c0 2.83 1.86 5.32 4.67 6.74-.2.74-.74 2.68-.85 3.1-.14.53.19.52.41.38.17-.11 2.68-1.82 3.77-2.56.65.09 1.32.14 2 .14 5.52 0 10-3.58 10-8s-4.48-8-10-8z"/></svg>',
  google: '<svg class="provider-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>',
};
const VIEWS = ['loading', 'login', 'first-login', 'club', 'merge-login', 'merge-preview', 'relink'];
const $ = (selector) => document.querySelector(selector);

function show(view) {
  for (const name of VIEWS) $(`#view-${name}`).hidden = name !== view;
  if (view !== 'club') delete document.body.dataset.layout;
  $('#club-pill').hidden = view !== 'club';
  $('#badge-mode').hidden = $('#club-pill').hidden;
}

// tone: 'error' (default) | 'ok' — only changes styling (data-tone), never the text.
function setMessage(text, tone = 'error') {
  const node = $('#message');
  node.textContent = text ?? '';
  node.dataset.tone = tone;
}

function showError(body) {
  setMessage(screenForErrorCode(body?.code));
}

function renderProviders(slot, label, onPick) {
  const container = $(`[data-providers="${slot}"]`);
  container.replaceChildren(...PROVIDERS.map(([provider, name]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.provider = provider;
    button.innerHTML = PROVIDER_ICONS[provider] ?? '';
    button.append(`${name} ${label}`);
    button.addEventListener('click', () => onPick(provider));
    return button;
  }));
}

async function reportAuthError(promise) {
  const { error } = await promise;
  if (error) setMessage(screenForErrorCode(error.code));
}

async function showLogin(hint = '') {
  $('#login-hint').textContent = hint;
  show('login');
}

async function routeByBootstrap() {
  const { status, body } = await apiFetch('/api/bootstrap');
  if (status !== 200) setMessage(status === 401 ? '' : screenForErrorCode(body?.code));
  const screen = screenForBootstrap(status === 200 ? body : null);
  if (screen === 'club') {
    $('#club-name-title').textContent = body.club.name;
    $('#club-pill-name').textContent = body.club.name;
    resetSessionQueue(body.session);
    renderBoard(sessionQueue.state);
    show('club');
    await loadRoster();
  } else if (screen === 'first_login') {
    show('first-login');
  } else {
    await showLogin();
  }
  return screen;
}

// --- board (PRD 3, 4.4; plan P7) ---
// One DOM node per court / participant / notice, keyed by id. Only the keys diffBoard reports are
// redrawn, so the roster search input and each area's scroll position survive a state update.

const COURT_WIDTH_PX = { 'fixed-top': 300, split: 220 };
let boardState = null;
const courtNodes = new Map();
const participantNodes = new Map();
const noticeNodes = new Map();
const noticeKey = (notice) => `${notice.match_id}@${notice.court_number}`;

function boardInfo(state) {
  if (!state) return '진행 중인 모임이 없습니다.';
  return `코트 ${state.target_court_count}면 · 참가 ${state.participants.length}명 · 대기 ${state.queue.length}명`
    + (state.status === 'closed' ? ' · 종료됨' : '');
}

// [data-mutation] button that runs one session command through the queue (confirm() first when asked).
function actionButton(action, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className || (action.danger ? 'btn-danger-ghost' : action.primary ? 'btn-primary' : '');
  button.textContent = action.label;
  button.dataset.mutation = '';
  button.disabled = !sessionQueue?.canMutate;
  button.addEventListener('click', () => runAction(action));
  return button;
}

function runAction(action) {
  if (!action) return;
  if (action.confirm && !window.confirm(action.confirm)) return;
  enqueueSessionCommand(action.command, action.args);
}

function fillSelect(select, options, value) {
  select.replaceChildren(...options.map(([optionValue, label]) => {
    const option = document.createElement('option');
    option.value = optionValue;
    option.textContent = label;
    return option;
  }));
  if (value !== undefined) select.value = value;
}

// Court controls. The card itself carries only [경기 종료] and a [조작] button; per-player
// [선수 조정] (swap with a waiting player / with an opposing player) and 팀 변경 (대기자 포함 랜덤,
// 팀 직접 조정, 대기자와 교체) live in one shared <dialog> (#court-dialog), so the fixed-top board
// never clips them.
let dialogCourt = null; // court_number shown in #court-dialog, or null when closed
let adjustPlayer = null; // player whose [선수 조정] chooser is open, or null

function drawCourtControls(node, court, state) {
  if (!court.match || state?.status !== 'active') return;
  const [complete] = courtActions(state, court);
  const row = document.createElement('div');
  row.className = 'court-actions';
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'btn-secondary court-more';
  more.textContent = '조작';
  more.setAttribute('aria-haspopup', 'dialog');
  more.setAttribute('aria-label', `${court.court_number}번 코트 조작 (선수 조정, 팀 변경)`);
  more.addEventListener('click', () => openCourtDialog(court.court_number));
  row.append(actionButton(complete), more);
  // Stitch 01: compact [경기 종료] / [조작] sit in the card head (phones move them below via CSS).
  (node.querySelector('.court-head') ?? node).append(row);
}

function openCourtDialog(courtNumber, focusPlayerId = null) {
  const dialog = $('#court-dialog');
  dialogCourt = courtNumber;
  adjustPlayer = focusPlayerId;
  renderCourtDialog();
  if (!dialog.open) dialog.showModal();
  const target = focusPlayerId && dialog.querySelector(`[data-player="${CSS.escape(focusPlayerId)}"]`);
  if (target) {
    target.scrollIntoView({ block: 'nearest' });
    (target.querySelector('.player-adjust select, .player-adjust button') ?? target.querySelector('button'))?.focus();
  }
}

function mutationButton(label, className, onClick, type = 'button') {
  const button = document.createElement('button');
  button.type = type;
  button.className = className;
  button.textContent = label;
  button.dataset.mutation = '';
  button.disabled = !sessionQueue?.canMutate;
  if (onClick) button.addEventListener('click', onClick);
  return button;
}

// Redrawn on every board render while open; closes itself when the court no longer has a match.
function renderCourtDialog() {
  const dialog = $('#court-dialog');
  if (dialogCourt === null) return;
  const state = boardState;
  const court = state?.courts.find((c) => c.court_number === dialogCourt);
  if (!court?.match || state.status !== 'active') {
    dialogCourt = null;
    adjustPlayer = null;
    if (dialog.open) dialog.close();
    return;
  }
  const playersById = new Map(state.participants.map((p) => [p.player_id, p]));
  const nameOf = (id) => playersById.get(id)?.name ?? id;
  const currentCourt = () => boardState.courts.find((c) => c.court_number === court.court_number);
  const { match } = court;
  if (adjustPlayer && !match.selection_order.includes(adjustPlayer)) adjustPlayer = null;
  $('#court-dialog-title').textContent = `${court.court_number}번 코트 조작`;
  const body = $('#court-dialog-body');

  const section = (title) => {
    const wrap = document.createElement('section');
    wrap.className = 'sheet-section';
    const h = document.createElement('h4');
    h.textContent = title;
    wrap.append(h);
    return wrap;
  };
  const selectField = (parent, label, id, options, value) => {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const select = document.createElement('select');
    select.id = id;
    const text = document.createElement('label');
    text.htmlFor = id;
    text.textContent = label;
    fillSelect(select, options, value);
    wrap.append(text, select);
    parent.append(wrap);
    return select;
  };
  const waitingOptions = state.queue.map((id, index) => [id, `${index + 1}. ${nameOf(id)}`]);

  // 선수: one [선수 조정] per player; the chooser opens inline under the player.
  const playersSection = section('선수');
  const list = document.createElement('ul');
  list.className = 'sheet-players';
  for (const [teamIndex, team] of [match.team_a, match.team_b].entries()) {
    for (const id of team) {
      const participant = playersById.get(id);
      if (!participant) continue;
      const li = document.createElement('li');
      li.dataset.player = id;
      li.dataset.team = teamIndex === 0 ? 'a' : 'b';
      const name = document.createElement('span');
      name.className = 'sheet-player-name';
      name.textContent = participant.name;
      if (participant.pending_status) {
        const pending = document.createElement('span');
        pending.className = 'pending';
        pending.textContent = participant.pending_status === 'left' ? '경기 후 귀가' : '경기 후 휴식';
        name.append(pending);
      }
      const open = adjustPlayer === id;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'btn-secondary';
      toggle.textContent = '선수 조정';
      toggle.setAttribute('aria-expanded', String(open));
      toggle.addEventListener('click', () => {
        adjustPlayer = adjustPlayer === id ? null : id;
        renderCourtDialog();
      });
      const actions = document.createElement('div');
      actions.className = 'player-actions';
      actions.append(toggle);
      li.append(name, actions);
      if (open) {
        const chooser = document.createElement('div');
        chooser.className = 'player-adjust';
        if (state.queue.length) {
          const form = document.createElement('form');
          form.className = 'player-adjust-row';
          const incoming = selectField(form, '대기자와 교체', `adjust-${court.court_number}-in`, waitingOptions);
          form.append(mutationButton('교체', 'btn-primary', null, 'submit'));
          form.addEventListener('submit', (event) => {
            event.preventDefault();
            runAction(swapAction(boardState, currentCourt(), id, incoming.value));
          });
          chooser.append(form);
        }
        const other = teamIndex === 0 ? match.team_b : match.team_a;
        const label = document.createElement('p');
        label.className = 'player-adjust-label';
        label.textContent = '상대 팀 선수와 맞바꾸기';
        const row = document.createElement('div');
        row.className = 'sheet-row';
        row.append(...other.map((otherId) => mutationButton(`↔ ${nameOf(otherId)}`, 'btn-secondary',
          () => runAction(teamSwapAction(boardState, currentCourt(), id, otherId)))));
        chooser.append(label, row);
        li.append(chooser);
      }
      list.append(li);
    }
  }
  playersSection.append(list);

  // 팀 변경: 대기자 포함 랜덤, 팀 직접 조정, 대기자와 교체.
  const teamSection = section('팀 변경');
  const teamRow = document.createElement('div');
  teamRow.className = 'sheet-row';
  teamRow.append(...courtActions(state, court).slice(1).map((action) => actionButton(action, 'btn-secondary')));
  teamSection.append(teamRow);

  const manualTitle = document.createElement('h5');
  manualTitle.textContent = '팀 직접 조정';
  const manual = document.createElement('form');
  manual.className = 'court-teams';
  const pickOptions = [...match.selection_order.map((id) => [id, nameOf(id)]),
    ...state.queue.map((id, index) => [id, `대기 ${index + 1}. ${nameOf(id)}`])];
  const current = [...match.team_a, ...match.team_b];
  const slots = ['A팀 1', 'A팀 2', 'B팀 1', 'B팀 2'].map((label, i) =>
    selectField(manual, label, `team-${court.court_number}-${i}`, pickOptions, current[i]));
  const manualError = document.createElement('p');
  manualError.className = 'form-errors';
  manualError.setAttribute('role', 'alert');
  manual.append(manualError, mutationButton('적용', 'btn-primary', null, 'submit'));
  manual.addEventListener('submit', (event) => {
    event.preventDefault();
    const result = manualTeamsAction(boardState, currentCourt(), slots.map((select) => select.value));
    manualError.textContent = result.ok ? '' : result.message;
    if (result.ok) runAction(result.action);
  });
  teamSection.append(manualTitle, manual);

  if (state.queue.length) {
    const swapTitle = document.createElement('h5');
    swapTitle.textContent = '대기자와 교체';
    const swap = document.createElement('form');
    swap.className = 'court-swap';
    const outgoing = selectField(swap, '나갈 선수', `swap-${court.court_number}-out`,
      match.selection_order.map((id) => [id, nameOf(id)]));
    const incoming = selectField(swap, '들어갈 대기자', `swap-${court.court_number}-in`, waitingOptions);
    swap.append(mutationButton('선수 교체', 'btn-primary', null, 'submit'));
    swap.addEventListener('submit', (event) => {
      event.preventDefault();
      runAction(swapAction(boardState, currentCourt(), outgoing.value, incoming.value));
    });
    teamSection.append(swapTitle, swap);
  }

  // Keep the admin's current picks across live redraws, unless the teams themselves changed.
  const teamsKey = current.join(',');
  const keep = body.dataset.teams === teamsKey
    ? [...body.querySelectorAll('select')].map((sel) => [sel.id, sel.value]) : [];
  body.dataset.teams = teamsKey;
  body.replaceChildren(playersSection, teamSection);
  for (const [id, value] of keep) {
    const sel = body.querySelector(`#${CSS.escape(id)}`);
    if (sel && [...sel.options].some((o) => o.value === value)) sel.value = value;
  }
}

// The court drawing: floor, white lines (outer, doubles long-service, short-service, singles
// sidelines, centre lines) and the net, all on a separate line layer. Each team's two names sit
// in its own half on opaque name plates above the lines, so a line never crosses a name.
const COURT_LINES = ['back-l', 'back-r', 'short-l', 'short-r', 'side-t', 'side-b', 'centre-l', 'centre-r', 'net'];

// Name plate (Stitch): gender dot · name · grade badge. Grade comes from the roster, which may load
// after the board, so the badge is filled by fillCourtGrades() rather than at draw time.
function courtPlate(name, id, gender) {
  const plate = document.createElement('span');
  plate.className = 'court-name';
  if (id) plate.dataset.playerId = id;
  const dot = document.createElement('i');
  dot.className = 'court-gender';
  if (gender) dot.dataset.gender = gender;
  dot.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'court-name-text';
  text.textContent = name;
  const grade = document.createElement('span');
  grade.className = 'court-grade';
  grade.hidden = true;
  plate.append(dot, text, grade);
  return plate;
}

function fillCourtGrades(root = document) {
  const players = new Map(roster.map((p) => [p.id, p]));
  for (const plate of root.querySelectorAll('.court-name[data-player-id], .participants li[data-player-id]')) {
    const text = badgeText(players.get(plate.dataset.playerId), badgeMode);
    const badge = plate.querySelector('.court-grade');
    badge.textContent = text;
    badge.dataset.grade = badgeMode === 'grade' ? text.charAt(0).toUpperCase() : '';
    badge.hidden = text === '';
  }
}

function drawCourt(node, model, match = null, active = false, playersById = null) {
  node.dataset.status = model.status;
  node.toggleAttribute('data-empty', model.empty);
  node.hidden = model.status === 'disabled';
  const title = document.createElement('span');
  title.textContent = model.title;
  const status = document.createElement('span');
  status.className = 'court-status';
  status.textContent = model.statusLabel;
  const titleGroup = document.createElement('div');
  titleGroup.className = 'court-title';
  titleGroup.append(title, status);
  const head = document.createElement('div');
  head.className = 'court-head';
  head.append(titleGroup);
  const court = document.createElement('div');
  court.className = 'court';
  court.setAttribute('role', 'group');
  court.setAttribute('aria-label', model.empty ? `${model.title} 비어 있음`
    : `${model.title}: ${model.teamA.join('·')} 대 ${model.teamB.join('·')}`);
  const lines = document.createElement('div');
  lines.className = 'court-lines';
  lines.setAttribute('aria-hidden', 'true');
  lines.append(...COURT_LINES.map((name) => {
    const line = document.createElement('i');
    line.className = `line-${name}`;
    return line;
  }));
  court.append(lines);
  const teamIds = match ? [match.team_a, match.team_b] : [[], []];
  const tappable = match && active;
  for (const [index, team] of [model.teamA, model.teamB].entries()) {
    const list = document.createElement('ul');
    list.className = `court-team court-team-${index === 0 ? 'a' : 'b'}`;
    list.append(...team.map((name, slot) => {
      const li = document.createElement('li');
      const id = teamIds[index][slot];
      const plate = courtPlate(name, id, playersById?.get(id)?.gender);
      if (tappable && id) {
        // The whole service box is the tap target; the plate is only the visible label.
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'court-hit';
        button.setAttribute('aria-label', `${name} 조작`);
        button.append(plate);
        button.addEventListener('click', () => openCourtDialog(model.courtNumber, id));
        li.append(button);
      } else {
        li.append(plate);
      }
      return li;
    }));
    court.append(list);
  }
  node.replaceChildren(head, court);
}

function drawParticipant(node, model, participant, state) {
  // Stitch 01 queue item: order number · gender dot · name · grade badge (grade from the roster).
  const order = document.createElement('span');
  order.className = 'participant-order';
  const dot = document.createElement('i');
  dot.className = 'court-gender';
  if (participant.gender) dot.dataset.gender = participant.gender;
  dot.setAttribute('aria-hidden', 'true');
  const grade = document.createElement('span');
  grade.className = 'court-grade';
  grade.hidden = true;
  node.dataset.playerId = participant.player_id;
  const name = document.createElement('span');
  name.textContent = model.name;
  const status = document.createElement('span');
  status.className = 'participant-status';
  status.textContent = model.statusLabel;
  node.dataset.status = participant.status;
  name.className = 'participant-name';
  // Badge + actions wrap together under name + grade on narrow cards.
  const tail = document.createElement('span');
  tail.className = 'participant-tail';
  tail.append(status, ...participantActions(state, participant).map((action) => actionButton(action)));
  node.replaceChildren(order, dot, name, grade, tail);
}

function flashChange(node, className = 'flash-change') {
  if (!node) return;
  node.classList.remove('flash-change', 'flash-blink', 'flash-notice');
  void node.offsetWidth; // restart the animation when the same node changes again
  node.classList.add(className);
  // animationend bubbles: ignore a child's (e.g. a name plate's) animation ending first.
  const done = (event) => {
    if (event.target !== node) return;
    node.classList.remove(className);
    node.removeEventListener('animationend', done);
  };
  node.addEventListener('animationend', done);
}

// Redraws only `changedKeys`; creates/removes nodes as items appear/disappear; reorders on insert.
function syncKeyed(container, nodes, changedKeys, items, keyOf, tag, draw) {
  const byKey = new Map(items.map((item) => [keyOf(item), item]));
  let inserted = false;
  for (const key of changedKeys) {
    const item = byKey.get(key);
    let node = nodes.get(key);
    if (!item) {
      node?.remove();
      nodes.delete(key);
      continue;
    }
    if (!node) {
      node = document.createElement(tag);
      nodes.set(key, node);
      inserted = true;
    }
    draw(node, item);
  }
  if (inserted) container.append(...items.map((item) => nodes.get(keyOf(item))));
}

function renderBoard(state) {
  const diff = diffBoard(boardState, state);
  const courts = state?.courts ?? [];
  const participants = state?.participants ?? [];
  const playersById = new Map(participants.map((p) => [p.player_id, p]));

  const mode = layoutModeForCourts(courts.filter((court) => court.status !== 'disabled').length);
  // Entering split mode: a document scrolled in fixed-top mode would stay offset under the
  // locked viewport and hide the bottom of the roster half.
  if (mode === 'split' && document.body.dataset.layout !== 'split') window.scrollTo(0, 0);
  document.body.dataset.layout = mode;
  const courtsEl = $('#courts');
  const noticesEl = $('#notices');
  for (const [name, value] of Object.entries(courtCssVars(COURT_WIDTH_PX[mode]))) {
    courtsEl.style.setProperty(name, value);
  }
  $('#board-info').textContent = boardInfo(state);

  const screen = screenForSession(state);
  const screenChanged = screen !== screenForSession(boardState);
  $('#prep-form').hidden = screen !== 'prep';
  $('#session-bar').hidden = screen !== 'board';
  courtsEl.hidden = screen !== 'board';
  noticesEl.hidden = screen !== 'board';
  $('#participants-block').hidden = screen !== 'board';
  $('#tab-queue').hidden = screen !== 'board';
  $('#board-live-pill').hidden = screen !== 'board';
  if (screen === 'board' && (screenChanged || state.target_court_count !== boardState?.target_court_count
    || state.matching_mode !== boardState?.matching_mode)) {
    $('#set-courts').value = state.target_court_count;
    $('#set-mode').value = state.matching_mode;
  }

  // A court's player controls read participant state (pending_status), so redraw courts whose
  // players changed even when the court itself did not.
  const changedPlayers = new Set(diff.participants);
  const courtKeys = new Set(diff.courts);
  for (const court of courts) {
    if (court.match?.selection_order.some((id) => changedPlayers.has(id))) courtKeys.add(court.court_number);
  }
  syncKeyed(courtsEl, courtNodes, [...courtKeys], courts, (court) => court.court_number, 'div', (node, court) => {
    node.classList.add('court-card'); // keep a running flash-blink across redraws
    drawCourt(node, courtModel(court, playersById), court.match, state?.status === 'active', playersById);
    fillCourtGrades(node);
    drawCourtControls(node, court, state);
  });
  syncKeyed($('#participant-list'), participantNodes, diff.participants, participants, (p) => p.player_id, 'li',
    (node, participant) => drawParticipant(node, participantModel(participant), participant, state));
  // Queue order changes without the participant itself changing, so number every row here.
  const queuePos = new Map((state?.queue ?? []).map((id, index) => [id, index + 1]));
  for (const [id, node] of participantNodes) {
    const order = node.querySelector('.participant-order');
    if (order) order.textContent = queuePos.get(id) ?? '';
  }
  fillCourtGrades($('#participant-list'));
  // Glow what changed (not on first paint), fading over 1s.
  if (boardState) {
    for (const key of courtKeys) flashChange(courtNodes.get(key), 'flash-blink');
    for (const id of changedPlayers) {
      for (const plate of courtsEl.querySelectorAll(`.court-name[data-player-id="${CSS.escape(id)}"]`)) flashChange(plate);
    }
  }

  for (const notice of diff.notices.removed) {
    noticeNodes.get(noticeKey(notice))?.remove();
    noticeNodes.delete(noticeKey(notice));
  }
  for (const notice of diff.notices.added) {
    const model = courtModel(courts.find((court) => court.court_number === notice.court_number)
      ?? { court_number: notice.court_number, status: 'enabled', match: null }, playersById);
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = `${model.title} 배정 — ${model.teamA.join('·')} vs ${model.teamB.join('·')}`;
    const close = actionButton({ label: '닫기', ...dismissNoticeAction(state, notice) }, 'btn-ghost');
    close.setAttribute('aria-label', `${model.title} 공지 닫기`);
    li.append(text, close);
    noticeNodes.set(noticeKey(notice), li);
    if (boardState) flashChange(li, 'flash-notice');
  }
  if (diff.notices.added.length) {
    noticesEl.append(...(state?.notices ?? []).map((notice) => noticeNodes.get(noticeKey(notice))));
  }
  const shown = new Set(visibleNotices(state).map(noticeKey));
  for (const [key, node] of noticeNodes) node.hidden = !shown.has(key);
  $('#notices-box').hidden = screen !== 'board' || shown.size === 0;

  const rosterChanged = screenChanged || diff.participants.length > 0;
  boardState = state;
  renderCourtDialog();
  if (rosterChanged) renderRoster();
}

// --- session command queue (4.2.3, 4.2.4; US-10) ---
// Session mutations go through the queue; each emitted snapshot is a partial board render
// (diffBoard), never a full bootstrap. 409 / refresh-required -> the queue's own resync.

let sessionQueue = null;

function resetSessionQueue(session) {
  sessionQueue = createCommandQueue({
    transport: sendCommand,
    applyCommand,
    newRequestId: () => crypto.randomUUID(),
    newSeed: () => crypto.getRandomValues(new Uint32Array(1))[0],
    bootstrap: fetchSessionSnapshot,
    onChange: (snap) => {
      renderBoard(snap.state);
      syncMutationControls(document, snap.canMutate);
    },
    onNotice: ({ message }) => setMessage(message),
    state: session?.state ?? null,
    version: session?.version ?? 0,
    online: navigator.onLine,
  });
}

// Entry point for session mutation controls: optimistic apply + serial send via the queue.
function enqueueSessionCommand(command, args) {
  if (!sessionQueue) return { status: 'refused', reason: 'no_session' };
  const result = sessionQueue.enqueue(command, args);
  if (result.status === 'rejected') setMessage(result.message);
  else if (result.status === 'refused') {
    setMessage(result.reason === 'offline' ? offlineMessage(1) : '서버와 다시 맞추는 중입니다. 잠시 후 다시 시도하세요.');
  }
  return result;
}

// --- roster + CSV (4.3) ---

let roster = [];
let badgeMode = 'grade'; // what the badge next to a name shows (BADGE_MODE_OPTIONS)

function renderRoster() {
  const prep = screenForSession(boardState) === 'prep';
  const items = filterRoster(roster, $('#roster-search').value).map((p) => {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.className = 'roster-name';
    // Stitch 02: bold name, then a muted "성별 · 급수" meta line.
    const nameEl = document.createElement('strong');
    nameEl.className = 'roster-player';
    nameEl.textContent = playerDisplayName(p);
    const meta = document.createElement('span');
    meta.className = 'roster-meta';
    meta.textContent = `${p.gender} · ${p.grade ?? NO_GRADE_LABEL}`;
    text.append(nameEl, meta);
    text.title = playerLine(p);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn-ghost btn-compact';
    del.dataset.mutation = '';
    del.disabled = !navigator.onLine;
    del.textContent = '삭제';
    del.setAttribute('aria-label', `${playerDisplayName(p)} 삭제`);
    del.addEventListener('click', () => removePlayer(p));
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn-ghost btn-compact';
    edit.dataset.mutation = '';
    edit.disabled = !navigator.onLine;
    edit.textContent = '수정';
    edit.setAttribute('aria-label', `${playerDisplayName(p)} 수정`);
    edit.addEventListener('click', () => openPlayerForm(p));
    const tools = document.createElement('span');
    tools.className = 'roster-tools';
    tools.append(edit, del);
    if (prep) {
      // The whole name is the "오늘 참가" toggle; the chip states what checking means.
      const label = document.createElement('label');
      label.className = 'attend';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = attendance.has(p.id);
      li.toggleAttribute('data-attending', check.checked);
      check.addEventListener('change', () => {
        if (check.checked) attendance.add(p.id);
        else attendance.delete(p.id);
        li.toggleAttribute('data-attending', check.checked);
        renderPrepCount();
      });
      const chip = document.createElement('span');
      chip.className = 'attend-chip';
      chip.textContent = '오늘 참가';
      label.append(check, chip, text);
      li.append(label, tools);
    } else {
      li.append(text);
      const join = rosterSessionAction(boardState, p);
      if (join) tools.prepend(actionButton(join, 'btn-primary btn-compact'));
      li.append(tools);
    }
    return li;
  });
  $('#roster-list').replaceChildren(...items);
  renderPrepCount();
}

// --- 모임 준비 / 운영 설정 / 모임 마감 (PRD 2, 4.2.1; v1 renderStart / renderSettings) ---

const attendance = new Set();

function renderPrepCount() {
  const count = roster.filter((p) => attendance.has(p.id)).length;
  $('#prep-count').textContent = `선택 ${count}명`;
}

function submitPrep(event) {
  event.preventDefault();
  const result = startSessionArgs({
    sessionId: crypto.randomUUID(),
    roster,
    attendance,
    courtCount: $('#prep-courts').valueAsNumber,
    mode: $('#prep-mode').value,
  });
  if (!result.ok) return setMessage(result.message);
  if (enqueueSessionCommand('start_session', result.args).status === 'queued') {
    attendance.clear();
    setMessage('');
  }
}

function submitSettings(event) {
  event.preventDefault();
  if (screenForSession(boardState) !== 'board') return;
  const { command, args } = settingsAction(boardState, $('#set-courts').valueAsNumber, $('#set-mode').value);
  enqueueSessionCommand(command, args);
}

function closeSession() {
  if (screenForSession(boardState) !== 'board') return;
  runAction(closeAction(boardState));
}

async function loadRoster() {
  const { status, body } = await apiFetch('/api/players');
  if (status !== 200 || !body?.ok) return setMessage(playerMessage(body?.code));
  roster = body.players;
  renderRoster();
  fillCourtGrades();
}

async function removePlayer(player) {
  if (!window.confirm(deleteConfirmMessage(playerDisplayName(player)))) return;
  const { status, body } = await apiFetch(`/api/players/${encodeURIComponent(player.id)}`, {
    method: 'DELETE',
    body: JSON.stringify({ request_id: crypto.randomUUID() }),
  });
  setMessage(deleteResultMessage(status, body));
  if (status === 200 && body?.ok) await loadRoster();
}

// --- direct register / edit (4.3.6) ---
// The form is for one player at a time. editingId is set when editing; candidates/pending hold a
// same-profile choice (409 same_profile_exists) until the admin picks one of the three buttons.
const playerForm = { editingId: null, pending: null, candidates: [] };

function readPlayerForm() {
  return {
    name: $('#pf-name').value,
    gender: $('#pf-gender').value,
    years: $('#pf-years').value,
    months: $('#pf-months').value,
    grade: $('#pf-grade').value,
    registered_on: registeredOnOrToday($('#pf-date').value),
  };
}

function fillPlayerForm(values) {
  $('#pf-name').value = values.name;
  $('#pf-gender').value = values.gender;
  $('#pf-years').value = values.years;
  $('#pf-months').value = values.months;
  $('#pf-grade').value = values.grade;
  $('#pf-date').value = values.registered_on;
}

function openPlayerForm(player = null) {
  playerForm.editingId = player?.id ?? null;
  playerForm.pending = null;
  playerForm.candidates = [];
  $('#player-form-title').textContent = player ? '선수 수정' : '선수 직접 등록';
  fillPlayerForm(player ? playerFormValues(player) : newPlayerFormValues());
  $('#pf-errors').textContent = '';
  $('#pf-duplicate').hidden = true;
  $('#player-form').hidden = false;
  $('#pf-name').focus();
}

function closePlayerForm() {
  playerForm.editingId = null;
  playerForm.pending = null;
  playerForm.candidates = [];
  $('#pf-duplicate').hidden = true;
  $('#player-form').hidden = true;
}

function showSameProfileChoice(input, candidates) {
  playerForm.pending = input;
  playerForm.candidates = candidates;
  $('#pf-duplicate-text').textContent = sameProfileText(candidates);
  // Several candidates: the admin must pick one (no default) before [기존 선수 선택].
  $('#pf-candidates').replaceChildren(...(candidates.length > 1 ? candidates.map((p) => {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'pf-candidate';
    radio.value = String(p.id);
    label.append(radio, ` ${playerLine(p)}`);
    return label;
  }) : []));
  $('#pf-duplicate').hidden = false;
}

// [기존 선수 선택]: keep the existing player, no request. The roster is filtered to that name.
function useExistingPlayer() {
  const selectedId = document.querySelector('input[name="pf-candidate"]:checked')?.value;
  const existing = pickExistingCandidate(playerForm.candidates, selectedId);
  if (!existing) {
    $('#pf-errors').textContent = '기존 선수를 목록에서 하나 고르세요.';
    return;
  }
  closePlayerForm();
  $('#roster-search').value = playerDisplayName(existing);
  renderRoster();
  setMessage(`기존 선수를 선택했습니다: ${playerLine(existing)}`, 'ok');
}

async function submitPlayerForm(event) {
  event.preventDefault();
  await sendPlayerForm(readPlayerForm(), false);
}

// POST (new) or PATCH (edit). forceNew is true only after [다른 선수로 등록].
async function sendPlayerForm(input, forceNew) {
  const requestId = crypto.randomUUID();
  const editingId = playerForm.editingId;
  const { status, body } = editingId
    ? await apiFetch(`/api/players/${encodeURIComponent(editingId)}`, {
      method: 'PATCH', body: JSON.stringify({ request_id: requestId, ...input }),
    })
    : await apiFetch('/api/players', {
      method: 'POST', body: JSON.stringify({ request_id: requestId, ...input, force_new: forceNew }),
    });

  if (status === 409 && body?.code === 'same_profile_exists') {
    $('#pf-errors').textContent = '';
    return showSameProfileChoice(input, body.candidates ?? []);
  }
  if (status !== 200 || !body?.ok) {
    $('#pf-duplicate').hidden = true;
    $('#pf-errors').replaceChildren(...playerFormErrorLines(body).map((line) => {
      const p = document.createElement('p');
      p.textContent = line;
      return p;
    }));
    return;
  }

  closePlayerForm();
  if (editingId) {
    setMessage(body.unchanged ? '변경 없음' : `${body.displayName} 수정했습니다.`, 'ok');
  } else {
    const notes = [`${body.displayName} 등록했습니다.`];
    if (body.autoAssigned) notes.push('같은 이름이 있어 알파벳을 자동 배정했습니다.');
    if (body.sameProfile?.length) notes.push(sameProfileNotice(body.sameProfile));
    setMessage(notes.join(' '), 'ok');
  }
  await loadRoster();
}

function showImportResult({ headline, lines }) {
  $('#csv-result-headline').textContent = headline;
  $('#csv-result-lines').replaceChildren(...lines.map((line) => {
    const li = document.createElement('li');
    li.textContent = line;
    return li;
  }));
  $('#csv-result').hidden = false;
}

async function uploadCsv(event) {
  const input = event.target;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const prepared = prepareImport(await file.arrayBuffer(), crypto.randomUUID());
  if (!prepared.ok) return showImportResult({ headline: prepared.message, lines: [] });
  const { body } = await apiFetch('/api/players/import', { method: 'POST', body: JSON.stringify(prepared.body) });
  showImportResult(summarizeImport(body));
  await loadRoster();
}

async function downloadCsv() {
  const response = await authorizedFetch('/api/players/export');
  if (!response.ok) return setMessage(playerMessage(null));
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = exportFileName();
  link.click();
  URL.revokeObjectURL(url);
}

// --- merge (4.1.1) ---

async function startMerge() {
  const { status, body } = await apiFetch('/api/merge/ticket', { method: 'POST', body: '{}' });
  if (status !== 200 || !body?.token) return showError(body);
  storeTicketToken(sessionStorage, body.token);
  setMessage('');
  show('merge-login');
}

async function cancelMerge() {
  clearTicketToken(sessionStorage);
  setMessage('');
  if (hasToken()) await routeByBootstrap();
  else await showLogin();
}

function clubCard(side, club) {
  const label = document.createElement('label');
  label.className = 'club-card';
  const radio = document.createElement('input');
  radio.type = 'radio';
  radio.name = 'keep';
  radio.value = side;
  radio.disabled = !club;
  const text = document.createElement('span');
  text.textContent = club
    ? ` ${side === 'A' ? '처음 계정' : '지금 계정'}: ${club.name} · 선수 ${club.player_count ?? 0}명`
      + (club.has_active_session ? ' · 진행 중인 모임 있음' : '')
    : ` ${side === 'A' ? '처음 계정' : '지금 계정'}: 클럽 없음`;
  label.append(radio, text);
  return label;
}

let previewClubs = null;

async function runPreview(token) {
  const { status, body } = await apiFetch('/api/merge/preview', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  if (status === 200 && body?.ok) {
    previewClubs = { A: body.owner_club, B: body.my_club };
    $('#merge-clubs').replaceChildren(clubCard('A', body.owner_club), clubCard('B', body.my_club));
    $('#discard-name').value = '';
    show('merge-preview');
    return;
  }
  showError(body);
  if (body?.code === 'ticket_same_user') {
    show('merge-login');
    return;
  }
  clearTicketToken(sessionStorage);
  await routeByBootstrap();
}

async function submitDiscard(event) {
  event.preventDefault();
  const token = readTicketToken(sessionStorage);
  const keep = document.querySelector('input[name="keep"]:checked')?.value;
  if (!token) return cancelMerge();
  if (!keep) return setMessage('남길 클럽을 고르세요.');
  const discarded = previewClubs?.[keep === 'A' ? 'B' : 'A'];
  if (!discarded) return setMessage('삭제할 클럽이 없습니다.');

  const { status, body } = await apiFetch('/api/merge/discard', {
    method: 'POST',
    body: JSON.stringify({ token, keep, discard_name: $('#discard-name').value }),
  });
  if (status !== 200 || !body?.ok) {
    showError(body);
    if (body?.code === 'ticket_invalid') await cancelMerge();
    return;
  }

  clearTicketToken(sessionStorage);
  setMessage('');
  // 4.1.1 steps 5-6: link the discarded side's login method to the kept account.
  if (body.relink?.sign_out_first) {
    // The current account (B) was deleted; log in as A, then link from settings.
    await signOut();
    $('#relink-text').textContent = `"${body.discarded_club.name}" 클럽을 삭제했습니다. `
      + '남긴 클럽의 계정으로 로그인한 뒤, 설정에서 방금 쓰던 로그인 수단을 연결하세요.';
    renderProviders('relink', '로그인', (provider) => reportAuthError(signIn(provider)));
  } else {
    $('#relink-text').textContent = `"${body.discarded_club.name}" 클럽을 삭제했습니다. `
      + '삭제한 쪽에서 쓰던 로그인 수단을 지금 연결하세요.';
    renderProviders('relink', '연결', (provider) => reportAuthError(linkIdentity(provider)));
  }
  show('relink');
}

// --- first login (4.1.2) ---

async function submitClub(event) {
  event.preventDefault();
  const { status, body } = await apiFetch('/api/club', {
    method: 'POST',
    body: JSON.stringify({ name: $('#club-name').value }),
  });
  if (status !== 201) return showError(body);
  setMessage('');
  await routeByBootstrap();
}

// --- withdrawal (4.6): typed club name -> DELETE /api/club -> sign out ---

function toggleWithdraw(open) {
  $('#withdraw-form').hidden = !open;
  $('#withdraw-name').value = '';
}

async function submitWithdraw(event) {
  event.preventDefault();
  const { status, body } = await apiFetch('/api/club', {
    method: 'DELETE',
    body: JSON.stringify({ name: $('#withdraw-name').value }),
  });
  if (status !== 200 || !body?.ok) {
    if (body?.code === 'name_mismatch') return setMessage('입력한 클럽명이 현재 클럽 이름과 다릅니다.');
    return showError(body);
  }
  toggleWithdraw(false);
  await signOut();
  await showLogin();
  setMessage('클럽과 계정을 모두 삭제했습니다. 이용해 주셔서 감사합니다.', 'ok');
}

// --- offline (4.2.4): block [data-mutation] while offline; re-enable only after bootstrap re-fetch ---

function wireConnectivity() {
  const goOffline = () => {
    sessionQueue?.setOnline(false);
    syncMutationControls(document, false);
    setMessage(offlineMessage(0));
  };
  window.addEventListener('offline', goOffline);
  window.addEventListener('online', async () => {
    setMessage('');
    // Re-enable only when the bootstrap re-fetch succeeds (it also rebuilds the session queue).
    await restoreMutationsAfterReconnect(document, async () => (
      navigator.onLine && hasToken() && (await routeByBootstrap()) !== 'login'
    ));
  });
  if (!navigator.onLine) goOffline();
}

function wire() {
  wireConnectivity();
  renderProviders('sign-in', '로그인', (provider) => reportAuthError(signIn(provider)));
  renderProviders('link', '연결', (provider) => reportAuthError(linkIdentity(provider)));
  renderProviders('merge-sign-in', '로그인', async (provider) => {
    await signOut();
    await reportAuthError(signIn(provider));
  });
  $('#club-form').addEventListener('submit', submitClub);
  fillSelect($('#prep-mode'), MATCHING_MODE_OPTIONS);
  fillSelect($('#set-mode'), MATCHING_MODE_OPTIONS);
  $('#prep-form').addEventListener('submit', submitPrep);
  $('#settings-form').addEventListener('submit', submitSettings);
  $('#session-close').addEventListener('click', closeSession);
  $('#court-dialog').addEventListener('close', () => { dialogCourt = null; });
  $('#roster-search').addEventListener('input', renderRoster);
  $('#pf-grade').replaceChildren(new Option('급수없음', ''), ...GRADES.map((g) => new Option(g, g)));
  $('#player-new').addEventListener('click', () => openPlayerForm());
  $('#player-form').addEventListener('submit', submitPlayerForm);
  // Editing the form after a same-profile prompt drops that prompt: its stored input is stale.
  // Picking a candidate radio (inside #pf-duplicate) is part of the prompt, not a form edit.
  $('#player-form').addEventListener('input', (event) => {
    if (event.target.closest('#pf-duplicate')) {
      $('#pf-errors').textContent = '';
      return;
    }
    playerForm.pending = null;
    playerForm.candidates = [];
    $('#pf-duplicate').hidden = true;
  });
  $('#pf-cancel').addEventListener('click', closePlayerForm);
  $('#pf-use-existing').addEventListener('click', useExistingPlayer);
  // Enter on a candidate radio means "use this player", not a form resubmit that would reset the pick.
  $('#pf-candidates').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    useExistingPlayer();
  });
  $('#pf-force-new').addEventListener('click', () => {
    $('#pf-duplicate').hidden = true;
    sendPlayerForm(playerForm.pending, true);
  });
  $('#pf-dup-cancel').addEventListener('click', () => { $('#pf-duplicate').hidden = true; });
  $('#csv-file').addEventListener('change', uploadCsv);
  $('#csv-download').addEventListener('click', downloadCsv);
  $('#discard-form').addEventListener('submit', submitDiscard);
  $('#merge-start').addEventListener('click', startMerge);
  for (const button of document.querySelectorAll('[data-merge-cancel]')) {
    button.addEventListener('click', cancelMerge);
  }
  $('#other-login').addEventListener('click', async () => {
    await signOut();
    await showLogin();
  });
  $('#withdraw-start').addEventListener('click', () => toggleWithdraw(true));
  $('#withdraw-cancel').addEventListener('click', () => toggleWithdraw(false));
  $('#withdraw-form').addEventListener('submit', submitWithdraw);
  $('#sign-out').addEventListener('click', async () => {
    await signOut();
    await showLogin();
  });
}

async function main() {
  $('#app-version').textContent = `Ver ${APP_VERSION}`;
  const config = window.__MM_CONFIG__ ?? {};
  if (!config.supabaseUrl || !config.publishableKey) {
    show('loading');
    setMessage('서비스 설정이 비어 있습니다. 배포 설정을 확인하세요.');
    return;
  }
  createBrowserClient(config.supabaseUrl, config.publishableKey);
  wire();

  const errorCode = authErrorCodeFromUrl(window.location.href);
  await loadSession(); // also consumes OAuth redirect params
  if (errorCode) window.history.replaceState(window.history.state, '', redirectUrl());

  const ticket = readTicketToken(sessionStorage);
  if (!hasToken()) {
    await showLogin(ticket ? '합칠 다른 계정으로 로그인하세요.' : '');
  } else if (ticket) {
    await runPreview(ticket);
  } else {
    const screen = await routeByBootstrap();
    if (errorCode === 'identity_already_exists' && screen === 'club') $('#merge-entry').hidden = false;
  }
  if (errorCode) setMessage(screenForErrorCode(errorCode));
}

main().catch(() => setMessage(screenForErrorCode(null)));

// Badge next to each name: 급수 / 구력 / 숨김, remembered per device.
(() => {
  const select = document.getElementById('badge-mode');
  if (!select) return;
  const KEY = 'shuttlematch.badgeMode';
  select.replaceChildren(...BADGE_MODE_OPTIONS.map(([value, label]) => new Option(label, value)));
  try {
    badgeMode = initialBadgeMode(localStorage.getItem(KEY), localStorage.getItem('shuttlematch.hideGrades'));
  } catch {}
  select.value = badgeMode;
  fillCourtGrades();
  select.addEventListener('change', () => {
    badgeMode = select.value;
    fillCourtGrades();
    try { localStorage.setItem(KEY, badgeMode); } catch {}
  });
})();

// Read-only share link (1 hour): anyone with the link sees the live board without logging in.
(() => {
  const btn = document.getElementById('share-link');
  const revoke = document.getElementById('share-revoke');
  if (!btn || !revoke) return;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const { status, body } = await apiFetch('/api/share', { method: 'POST' });
      if (status !== 201 || !body?.token) return setMessage(screenForErrorCode(body?.code));
      const url = `${window.location.origin}/view.html#t=${body.token}`;
      const until = new Date(body.expires_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
      let copied = false;
      try { await navigator.clipboard.writeText(url); copied = true; } catch {}
      if (!copied) window.prompt('공유 링크를 복사하세요', url);
      setMessage(`읽기 전용 공유 링크${copied ? '를 복사했습니다' : ''} · ${until}까지 유효`, 'ok');
      revoke.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });
  revoke.addEventListener('click', async () => {
    const { status } = await apiFetch('/api/share', { method: 'DELETE' });
    if (status !== 200) return setMessage(screenForErrorCode(null));
    revoke.hidden = true;
    setMessage('공유 링크를 모두 중지했습니다', 'ok');
  });
})();
