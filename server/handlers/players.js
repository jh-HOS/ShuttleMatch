import { userClient as defaultUserClient, bearerToken } from '../supabase.js';
import { jsonError, readJson, unauthorized } from '../http.js';
import { isUuid } from '../../shared/session-commands.js';
import { planCsvImport, todaySeoul } from '../../shared/csv-plan.js';
import { planDirectCreate, planDirectUpdate } from '../../shared/direct-plan.js';
import { serializeCsv } from '../../shared/csv.js';
import { playerMessage } from '../../shared/messages.js';

// PRD 4.3 player roster API. Every DB call goes through the caller's JWT (RLS-scoped).

export const MAX_IMPORT_ROWS = 2000;
const ROW_FIELDS = ['id', 'name', 'gender', 'years', 'months', 'grade', 'registered_on'];
const PLAYER_COLUMNS = 'id, base_name, suffix, gender, experience_months, grade, registered_on, deleted_at';

const fail = (status, code) => jsonError(status, code, playerMessage(code));

// readCsvRows() rows: { row: positive integer, id..registered_on: string | undefined }.
// Returns normalized rows (all fields strings) or null when the shape is wrong.
export function normalizeImportRows(rows) {
  if (!Array.isArray(rows)) return null;
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    if (!Number.isSafeInteger(r.row) || r.row < 1) return null;
    const row = { row: r.row };
    for (const k of ROW_FIELDS) {
      if (r[k] !== undefined && r[k] !== null && typeof r[k] !== 'string') return null;
      row[k] = r[k] ?? '';
    }
    out.push(row);
  }
  return out;
}

// Replace `new:<row>` refs in plan results with the ids apply_player_ops created.
function resolveRefs(results, refs) {
  if (!refs) return results;
  return results.map((r) => (typeof r.playerId === 'string' && Object.hasOwn(refs, r.playerId)
    ? { ...r, playerId: refs[r.playerId] }
    : r));
}

// POST /api/players/import { request_id, rows } (4.3.3)
// One RLS-scoped roster read, planCsvImport, then ONE apply_player_ops RPC with the plan's ops.
// Body: the RPC result unchanged + summary { results (per row), counts }.
export function createImportPlayersHandler({ userClient = defaultUserClient, now = () => new Date() } = {}) {
  return async function importPlayers(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    const body = await readJson(request);
    if (!isUuid(body?.request_id)) return fail(400, 'invalid_request_id');
    const rows = normalizeImportRows(body.rows);
    if (!rows) return fail(400, 'invalid_rows');
    if (rows.length > MAX_IMPORT_ROWS) return fail(413, 'too_many_rows');

    const db = userClient(jwt);
    const at = now();
    const read = await readPlanningRoster(db);
    if (read.status === 401) return unauthorized();
    if (read.error) throw new Error(`players lookup: ${read.error.message}`);

    const plan = planCsvImport(read.data ?? [], rows, todaySeoul(at));

    const { data, error, status } = await db.rpc('apply_player_ops', {
      p_request_id: body.request_id,
      p_ops: plan.ops,
    });
    if (status === 401) return unauthorized();
    // Unique violation: the roster changed between the read and the RPC (whole call rolled back).
    if (error?.code === '23505') return fail(409, 'import_conflict');
    if (error) throw new Error(`apply_player_ops: ${error.message}`);
    if (data?.ok === false) return fail(data.code === 'club_not_found' ? 404 : 409, data.code);

    return Response.json({
      ...data,
      summary: { results: resolveRefs(plan.results, data?.refs), counts: plan.counts },
    });
  };
}

// Active players only: deleted players take no part in name/suffix decisions (4.3.4). RLS-scoped.
function readPlanningRoster(db) {
  return db.from('players').select(PLAYER_COLUMNS).is('deleted_at', null);
}

const DIRECT_FIELDS = ['name', 'gender', 'years', 'months', 'grade', 'registered_on'];
const PLAN_STATUS = { invalid_player: 400, player_not_found: 404 };

// Request body -> form values (strings; missing = ''). null when a value is not a string.
function normalizeDirectInput(body) {
  const out = {};
  for (const k of DIRECT_FIELDS) {
    const v = body?.[k];
    if (v === undefined || v === null) out[k] = '';
    else if (typeof v === 'string') out[k] = v;
    else return null;
  }
  return out;
}

const publicPlayer = (p) => ({ id: p.id, base_name: p.base_name, suffix: p.suffix, gender: p.gender, grade: p.grade });

// Plan rejection -> response. Candidates and field errors are passed through for the screen.
function planFailure(plan) {
  const extra = {};
  if (plan.errors) extra.errors = plan.errors;
  if (plan.candidates) extra.candidates = plan.candidates.map(publicPlayer);
  return Response.json(
    { ok: false, code: plan.code, message: playerMessage(plan.code), ...extra },
    { status: PLAN_STATUS[plan.code] ?? 409 },
  );
}

// One apply_player_ops call with a single direct op. resultFields(data) builds the success body.
async function applyDirectOp(db, requestId, op, resultFields) {
  const { data, error, status } = await db.rpc('apply_player_ops', { p_request_id: requestId, p_ops: [op] });
  if (status === 401) return unauthorized();
  // Unique violation: another player took this display name after the read (whole call rolled back).
  if (error?.code === '23505') return fail(409, 'name_taken');
  // Raised by apply_player_ops for an update whose player is gone.
  if (error?.code === 'P0002') return fail(404, 'player_not_found');
  if (error) throw new Error(`apply_player_ops: ${error.message}`);
  if (data?.ok === false) return fail(data.code === 'club_not_found' ? 404 : 409, data.code);
  return Response.json({ ok: true, ...resultFields(data) });
}

// POST /api/players { request_id, name, gender, years, months, grade, registered_on, force_new? } (4.3.6)
// Same profile as an active player -> 409 same_profile_exists with candidates, unless force_new.
export function createCreatePlayerHandler({ userClient = defaultUserClient, now = () => new Date() } = {}) {
  return async function createPlayer(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    const body = await readJson(request);
    if (!isUuid(body?.request_id)) return fail(400, 'invalid_request_id');
    const input = normalizeDirectInput(body);
    if (!input) return fail(400, 'invalid_player');

    const db = userClient(jwt);
    const at = now();
    const read = await readPlanningRoster(db);
    if (read.status === 401) return unauthorized();
    if (read.error) throw new Error(`players lookup: ${read.error.message}`);

    const plan = planDirectCreate(read.data ?? [], input, { forceNew: body.force_new === true }, at);
    if (!plan.ok) return planFailure(plan);
    return applyDirectOp(db, body.request_id, plan.op, (data) => ({
      id: data?.refs?.[plan.op.ref],
      displayName: plan.displayName,
      autoAssigned: plan.autoAssigned,
      sameProfile: plan.sameProfile.map(publicPlayer),
    }));
  };
}

// PATCH /api/players/:id { request_id, name, gender, years, months, grade, registered_on } (4.3.6 수정)
export function createUpdatePlayerHandler({ userClient = defaultUserClient, now = () => new Date() } = {}) {
  return async function updatePlayer(request, params = {}) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    if (!isUuid(params.id)) return fail(400, 'invalid_player_id');
    const body = await readJson(request);
    if (!isUuid(body?.request_id)) return fail(400, 'invalid_request_id');
    const input = normalizeDirectInput(body);
    if (!input) return fail(400, 'invalid_player');

    const db = userClient(jwt);
    const at = now();
    const read = await readPlanningRoster(db);
    if (read.status === 401) return unauthorized();
    if (read.error) throw new Error(`players lookup: ${read.error.message}`);

    const plan = planDirectUpdate(read.data ?? [], params.id, input, at);
    if (!plan.ok) return planFailure(plan);
    if (plan.unchanged) {
      return Response.json({ ok: true, id: params.id, unchanged: true, displayName: plan.displayName });
    }
    return applyDirectOp(db, body.request_id, plan.op, () => ({
      id: params.id, unchanged: false, displayName: plan.displayName,
    }));
  };
}

const DELETE_STATUS = { player_in_match: 409, player_attending: 409, player_not_found: 404, club_not_found: 404 };

// DELETE /api/players/:id { request_id } (4.3.2). delete_player RPC; rejection codes -> Korean message.
export function createDeletePlayerHandler({ userClient = defaultUserClient } = {}) {
  return async function deletePlayer(request, params = {}) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    if (!isUuid(params.id)) return fail(400, 'invalid_player_id');
    const body = await readJson(request);
    if (!isUuid(body?.request_id)) return fail(400, 'invalid_request_id');

    const { data, error, status } = await userClient(jwt).rpc('delete_player', {
      p_request_id: body.request_id,
      p_player_id: params.id,
    });
    if (status === 401) return unauthorized();
    if (error) throw new Error(`delete_player: ${error.message}`);
    if (data?.ok) return Response.json(data);
    return fail(DELETE_STATUS[data?.code] ?? 409, data?.code);
  };
}

function readActivePlayers(db) {
  return db.from('players').select(PLAYER_COLUMNS)
    .is('deleted_at', null)
    .order('base_name', { ascending: true })
    .order('suffix', { ascending: true });
}

// GET /api/players (4.3.1 명단 화면): active players only.
export function createListPlayersHandler({ userClient = defaultUserClient } = {}) {
  return async function listPlayers(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    const { data, error, status } = await readActivePlayers(userClient(jwt));
    if (status === 401) return unauthorized();
    if (error) throw new Error(`players list: ${error.message}`);
    return Response.json({ ok: true, players: data ?? [] });
  };
}

// GET /api/players/export (4.3.3 다운로드): active players only, UTF-8 BOM + CRLF, formula guard.
export function createExportPlayersHandler({ userClient = defaultUserClient } = {}) {
  return async function exportPlayers(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    const { data, error, status } = await readActivePlayers(userClient(jwt));
    if (status === 401) return unauthorized();
    if (error) throw new Error(`players export: ${error.message}`);

    return new Response(serializeCsv(data ?? []), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="players.csv"',
        'Cache-Control': 'no-store',
      },
    });
  };
}

export const listPlayers = createListPlayersHandler();
export const importPlayers = createImportPlayersHandler();
export const deletePlayer = createDeletePlayerHandler();
export const exportPlayers = createExportPlayersHandler();
export const createPlayer = createCreatePlayerHandler();
export const updatePlayer = createUpdatePlayerHandler();
