const PLAYER_HEADERS_ = ['player_id', 'name', 'experience_months', 'gender', 'is_active'];
const SESSION_HEADERS_ = ['session_id', 'updated_at', 'state_json'];
const SESSION_JSON_LIMIT_ = 40000;
const LOCK_WAIT_MS_ = 5000;
const VIEW_TOKEN_KEY_ = 'current_view_token';
const SESSION_ROW_CACHE_SECONDS_ = 21600;

class CommandError_ extends Error {
  constructor(message, refreshRequired = false) {
    super(message);
    this.refreshRequired = refreshRequired;
  }
}

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('ShuttleMatch')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getSnapshot() {
  return withScriptLock_(properties => {
    const viewToken = Utilities.getUuid();
    properties.setProperty(VIEW_TOKEN_KEY_, viewToken);
    const sheetId = properties.getProperty('SPREADSHEET_ID');
    const store = loadStore_(sheetId);
    cacheSessionRow_(sessionCacheKey_(sheetId, viewToken), store);
    return snapshot_(store, viewToken);
  });
}

function applyCommand(command) {
  return withScriptLock_(properties => {
    if (!command || typeof command.action !== 'string') {
      throw new CommandError_('변경 요청을 확인해 주세요.');
    }
    const config = properties.getProperties();
    const viewToken = config[VIEW_TOKEN_KEY_];
    if (!viewToken || command.view_token !== viewToken) {
      throw new CommandError_('화면이 만료됐습니다. 최신 상태를 불러와 주세요.', true);
    }

    const rosterAction = ['register_player', 'update_player', 'deactivate_player'].includes(command.action);
    const starting = command.action === 'start_session';
    const compact = command.compact === true;
    const needsRoster = !compact || rosterAction || starting || command.action === 'join';
    const cacheKey = sessionCacheKey_(config.SPREADSHEET_ID, viewToken);
    const store = loadStore_(config.SPREADSHEET_ID, needsRoster, compact && !starting ? cacheKey : null);
    const currentId = store.current ? store.current.sessionId : null;
    if (command.session_id !== currentId) {
      throw new CommandError_('모임 상태가 바뀌었습니다. 최신 상태를 불러와 주세요.', true);
    }

    let changedPlayer;
    if (rosterAction) {
      if (store.current && store.current.state.status === 'closing') {
        throw new CommandError_('종료 정리 중에는 진행 경기만 정리할 수 있습니다.', true);
      }
      changedPlayer = savePlayerCommand_(store, command);
    } else {
      saveSessionCommand_(store, command);
    }
    SpreadsheetApp.flush();
    if (compact) cacheSessionRow_(cacheKey, store);

    const response = compact ? {
      ok: true,
      view_token: viewToken,
      session_id: store.current ? store.current.sessionId : null,
      ...(rosterAction ? { player: changedPlayer } : { state: boardState_(store.current.state) })
    } : snapshot_(store, viewToken);
    response.saved = true;
    if (command.action === 'register_player') response.registered_player_id = changedPlayer.player_id;
    return response;
  });
}

function withScriptLock_(work) {
  try {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(LOCK_WAIT_MS_)) {
      throw new CommandError_('저장소가 처리 중입니다. 최신 상태를 다시 확인해 주세요.', true);
    }
    try {
      return work(PropertiesService.getScriptProperties());
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    // Keep sheet contents, credentials and raw service errors out of RPC responses and logs.
    if (error instanceof CommandError_) {
      return {
        ok: false,
        uncertain: false,
        refresh_required: error.refreshRequired,
        message: error.message
      };
    }
    return {
      ok: false,
      uncertain: true,
      refresh_required: true,
      message: '저장소 상태를 확인하지 못했습니다. 시트 연결과 데이터를 확인한 뒤 최신 상태를 불러와 주세요.'
    };
  }
}

function readLiteralRows_(sheet, firstRow, count, width) {
  const range = sheet.getRange(firstRow, 1, count, width);
  const values = range.getValues();
  if (range.getFormulas().some(row => row.some(Boolean))) throw new Error('Invalid table');
  return values;
}

function readTable_(sheet, lastRow, headers) {
  if (lastRow < 1) throw new Error('Missing table');
  const [header, ...rows] = readLiteralRows_(sheet, 1, lastRow, headers.length);
  if (!headers.every((name, index) => header[index] === name)) throw new Error('Invalid table');
  return { sheet, rows, nextRow: lastRow + 1 };
}

function loadStore_(sheetId, needsRoster = true, cacheKey = null) {
  if (!sheetId) throw new Error('Sheet ID is missing');
  const file = SpreadsheetApp.openById(sheetId);
  const store = loadSessions_(file.getSheetByName('Sessions'), cacheKey);
  if (!needsRoster) return store;

  const sheet = file.getSheetByName('Players');
  const playerTable = readTable_(sheet, sheet.getLastRow(), PLAYER_HEADERS_);
  const players = new Map();

  playerTable.rows.forEach((values, index) => {
    if (values.every(value => value === '')) return;
    const [playerId, storedName, experience, gender, active] = values;
    if (typeof playerId !== 'string' || !playerId.trim() || players.has(playerId) ||
        typeof storedName !== 'string' || !Number.isSafeInteger(experience) || experience < 0 ||
        !['male', 'female'].includes(gender) || typeof active !== 'boolean') {
      throw new Error('Invalid roster row');
    }
    const name = JSON.parse(storedName);
    if (typeof name !== 'string' || !name.trim()) throw new Error('Invalid roster name');
    const player = { player_id: playerId, name, experience_months: experience, gender, is_active: active };
    players.set(playerId, { row: index + 2, player });
  });

  return { ...store, playerTable, players };
}

function readSession_(values, row) {
  const [sessionId, updatedAt, json] = values;
  if (typeof sessionId !== 'string' || !sessionId.trim() ||
      typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)) ||
      new Date(updatedAt).toISOString() !== updatedAt ||
      typeof json !== 'string' || json.length > SESSION_JSON_LIMIT_) {
    throw new Error('Invalid session row');
  }
  const state = JSON.parse(json);
  validateSession_(sessionId, state);
  delete state.completed_match_count; // Remove the retired field the next time this row is saved.
  return { row, sessionId, state };
}

function loadSessions_(sheet, cacheKey) {
  const lastRow = sheet.getLastRow();
  if (cacheKey && lastRow > 1) {
    const hint = sessionRowHint_(cacheKey);
    if (hint?.lastRow === lastRow && Number.isInteger(hint.row) && hint.row > 1 && hint.row <= lastRow) {
      const [values] = readLiteralRows_(sheet, hint.row, 1, SESSION_HEADERS_.length);
      if (values[0] === hint.sessionId) {
        const current = readSession_(values, hint.row);
        // An older open session can close and give way to a newer archived row.
        if (current.state.status !== 'closed' || current.row === lastRow) {
          return { sessionTable: { sheet, nextRow: lastRow + 1 }, current };
        }
      }
    }
  }

  const sessionTable = readTable_(sheet, lastRow, SESSION_HEADERS_);
  const sessions = new Set();
  let openSession = null;
  let lastSession = null;
  sessionTable.rows.forEach((values, index) => {
    if (values.every(value => value === '')) return;
    const session = readSession_(values, index + 2);
    if (sessions.has(session.sessionId)) throw new Error('Duplicate session ID');
    sessions.add(session.sessionId);
    if (session.state.status !== 'closed') {
      if (openSession) throw new Error('Multiple open sessions');
      openSession = session;
    }
    lastSession = session;
  });

  return { sessionTable, sessions, current: openSession || lastSession };
}

function sessionCacheKey_(sheetId, viewToken) {
  return 'session-row:' + sheetId + ':' + viewToken;
}

function sessionRowHint_(cacheKey) {
  try {
    return JSON.parse(CacheService.getScriptCache().get(cacheKey));
  } catch {
    return null;
  }
}

function cacheSessionRow_(cacheKey, store) {
  // Cache only the row identified by a full scan. During operation, only this app edits Sheets.
  if (!store.sessions || !store.current) return;
  const { row, sessionId } = store.current;
  try {
    CacheService.getScriptCache().put(cacheKey,
      JSON.stringify({ lastRow: store.sessionTable.nextRow - 1, row, sessionId }), SESSION_ROW_CACHE_SECONDS_);
  } catch {
    // Cache availability must not affect a confirmed sheet save.
  }
}

function snapshot_(store, viewToken) {
  const current = store.current;
  return {
    ok: true,
    view_token: viewToken,
    players: Array.from(store.players.values(), entry => entry.player),
    session_id: current ? current.sessionId : null,
    state: current ? boardState_(current.state) : null
  };
}

function boardState_(state) {
  return {
    status: state.status,
    target_court_count: state.target_court_count,
    matching_mode: state.matching_mode,
    queue: state.queue,
    participants: state.participants.map(({ player_id, name, status, pending_status }) =>
      ({ player_id, name, status, pending_status })),
    courts: state.courts.map(({ court_number, status, match }) => ({
      court_number,
      status,
      match: match ? {
        match_id: match.match_id,
        selection_order: match.selection_order,
        team_a: match.team_a,
        team_b: match.team_b
      } : null
    }))
  };
}

function newId_(existing) {
  let id;
  do {
    id = Utilities.getUuid();
  } while (existing.has(id));
  return id;
}

function rosterFields_(command) {
  const { name, years, months, gender } = command;
  if (typeof name !== 'string' || !name.trim() ||
      !Number.isSafeInteger(years) || years < 0 ||
      !Number.isInteger(months) || months < 0 || months > 11 ||
      !['male', 'female'].includes(gender)) {
    throw new CommandError_('이름, 구력(년·개월), 성별을 확인해 주세요.');
  }
  const experience = years * 12 + months;
  if (!Number.isSafeInteger(experience)) throw new CommandError_('구력 입력 범위를 확인해 주세요.');
  return { name, experience_months: experience, gender };
}

function savePlayerCommand_(store, command) {
  const registering = command.action === 'register_player';
  const id = registering ? newId_(store.players) : command.player_id;
  const entry = store.players.get(id);
  if (!registering && (!entry || !entry.player.is_active || !command.expected ||
      !PLAYER_HEADERS_.every(field => command.expected[field] === entry.player[field]))) {
    throw new CommandError_('명단이 변경됐습니다. 최신 상태를 불러와 주세요.', true);
  }
  const active = command.action !== 'deactivate_player';
  const fields = active ? rosterFields_(command) : entry.player;
  const player = { ...fields, player_id: id, is_active: active };
  const row = entry ? entry.row : store.playerTable.nextRow;
  writeRow_(store.playerTable.sheet, row,
    [id, JSON.stringify(player.name), player.experience_months, player.gender, active], registering);
  store.players.set(id, { row, player });
  return player;
}

function saveSessionCommand_(store, command) {
  let session;
  if (command.action === 'start_session') {
    if (store.current && store.current.state.status !== 'closed') {
      throw new CommandError_('아직 종료되지 않은 모임이 있습니다.', true);
    }
    if (!Array.isArray(command.attendance) || command.attendance.length > 40) {
      throw new CommandError_('출석 명단은 최대 40명입니다.');
    }
    const selected = new Set();
    const attendees = command.attendance.map(item => {
      const entry = item && store.players.get(item.player_id);
      if (!entry || !entry.player.is_active || selected.has(item.player_id) ||
          !['waiting', 'resting'].includes(item.status)) {
        throw new CommandError_('출석 명단과 초기 상태를 확인해 주세요.', true);
      }
      selected.add(item.player_id);
      return { ...entry.player, status: item.status };
    });
    const sessionId = newId_(store.sessions);
    const state = startSession_(sessionId, attendees, command.court_count, command.mode);
    session = { row: store.sessionTable.nextRow, sessionId, state };
  } else {
    session = store.current;
    if (!session || session.state.status === 'closed') {
      throw new CommandError_('조작할 진행 중인 모임이 없습니다.', true);
    }
    const rosterPlayer = store.players?.get(command.player_id)?.player;
    changeSession_(session.sessionId, session.state, command, rosterPlayer);
  }

  validateSession_(session.sessionId, session.state);
  const json = JSON.stringify(session.state);
  if (json.length > SESSION_JSON_LIMIT_) {
    throw new CommandError_('모임 데이터가 저장 한도를 초과했습니다. 변경은 저장되지 않았습니다.');
  }
  const starting = command.action === 'start_session';
  writeRow_(store.sessionTable.sheet, session.row, [session.sessionId, new Date().toISOString(), json], starting);
  if (starting) store.sessionTable.nextRow++;
  store.current = session;
}

function writeRow_(sheet, row, values, appending) {
  if (appending) {
    const maxRows = sheet.getMaxRows();
    if (row > maxRows) sheet.insertRowsAfter(maxRows, row - maxRows);
  }
  sheet.getRange(row, 1, 1, values.length).setValues([values]);
}
