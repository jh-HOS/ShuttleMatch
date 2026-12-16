// Session command queue (PRD 4.2.3 steps 1-5, 4.2.4; plan P5). DOM-free: every side effect is injected.
//   - enqueue: optimistic next state via the same applyCommand the server runs (same seed), then queue
//   - strictly serial sends; base_version = version of the last successful response
//   - 409 version_conflict: drop the rest of the queue, adopt the server state, report N, re-fetch
//   - network error / 5xx: resend the same payload (same request_id) up to maxAttempts
//   - offline: refuse enqueue, drop the queue (report N); on reconnect mutations stay blocked until
//     the injected bootstrap snapshot resolves (needsResync)

export const conflictMessage = (count) => `다른 화면에서 변경됨 — 최근 조작 ${count}건이 반영되지 않았습니다`;
export const offlineMessage = (count) => (count > 0 ? `오프라인 — 최근 조작 ${count}건이 반영되지 않았습니다` : '오프라인');
export const failedMessage = (count) => `전송하지 못했습니다 — 최근 조작 ${count}건이 반영되지 않았습니다`;
const REJECTED_MESSAGE = '조작이 반영되지 않았습니다.';
const RESYNC_FAILED_MESSAGE = '모임 상태를 다시 불러오지 못했습니다.';

// options:
//   transport(payload) -> Promise<{ status, body }>; rejects on a network failure
//   applyCommand(state, command, seed) -> next state (shared/session-commands.js)
//   newRequestId() -> uuid; newSeed() -> uint32
//   bootstrap() -> Promise<{ state, version }> (fresh server snapshot)
//   onChange(snapshot), onNotice({ type, message, discarded })
export function createCommandQueue({
  transport,
  applyCommand,
  newRequestId,
  newSeed,
  bootstrap,
  onChange = () => {},
  onNotice = () => {},
  state = null,
  version = 0,
  online = true,
  maxAttempts = 2,
  retryDelayMs = 500,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let serverState = state;
  let lastAcknowledgedVersion = version;
  let optimisticState = state;
  let pending = []; // [{ request_id, command, args, seed }]; pending[0] is the one being sent
  let isOnline = online;
  let needsResync = false;
  let epoch = 0; // bumped whenever the queue is dropped from outside a send; stale sends are ignored
  let drainEpoch = -1;
  let drainPromise = null;
  let resyncToken = 0;
  let resyncPromise = null;

  const toCommand = (item) => ({ ...item.args, action: item.command });

  function snapshot() {
    return {
      state: optimisticState,
      serverState,
      version: lastAcknowledgedVersion,
      pending: pending.length,
      isOnline,
      needsResync,
      canMutate: isOnline && !needsResync,
    };
  }

  const emit = () => onChange(snapshot());

  // Optimistic state = server state + every still-pending command, replayed with its own seed.
  function recompute() {
    let next = serverState;
    for (const item of pending) {
      try {
        next = applyCommand(next, toCommand(item), item.seed);
      } catch {
        // The server will reject it too; its response decides what happens next.
      }
    }
    optimisticState = next;
  }

  function dropAll() {
    const discarded = pending.length;
    pending = [];
    recompute();
    return discarded;
  }

  function adopt(nextState, nextVersion) {
    serverState = nextState;
    lastAcknowledgedVersion = nextVersion;
  }

  async function sendWithRetry(item, myEpoch) {
    const payload = {
      request_id: item.request_id,
      base_version: lastAcknowledgedVersion,
      command: item.command,
      args: item.args,
      seed: item.seed,
    };
    for (let attempt = 1; ; attempt += 1) {
      let response = null;
      try {
        response = await transport(payload);
      } catch {
        response = null;
      }
      if (epoch !== myEpoch) return { stale: true };
      if (response && response.status < 500) return { response };
      if (attempt >= maxAttempts) return { failed: true };
      await sleep(retryDelayMs);
      if (epoch !== myEpoch) return { stale: true };
    }
  }

  // Returns true when the queue should keep sending.
  function handle(item, { response, failed }) {
    if (failed) {
      const discarded = dropAll();
      onNotice({ type: 'failed', message: failedMessage(discarded), discarded });
      resync();
      return false;
    }
    const { status, body } = response;
    if (status === 200 && body?.ok) {
      adopt(body.state, body.version);
      pending.shift();
      recompute();
      emit();
      return true;
    }
    if (status === 409) {
      if (body && 'state' in body && Number.isSafeInteger(body.version)) adopt(body.state, body.version);
      const discarded = dropAll();
      onNotice({ type: 'conflict', message: conflictMessage(discarded), discarded });
      resync();
      return false;
    }
    if (status === 422 && body?.refresh_required) {
      const discarded = dropAll();
      onNotice({ type: 'rejected', message: body.message ?? REJECTED_MESSAGE, discarded });
      resync();
      return false;
    }
    // 422 without refresh, or any other 4xx: this command alone is dropped.
    pending.shift();
    recompute();
    emit();
    onNotice({
      type: status === 422 ? 'rejected' : 'failed',
      message: body?.message ?? REJECTED_MESSAGE,
      code: body?.code ?? null,
      discarded: 1,
    });
    return true;
  }

  async function drain(myEpoch) {
    while (epoch === myEpoch && pending.length > 0 && isOnline && !needsResync) {
      const item = pending[0];
      const outcome = await sendWithRetry(item, myEpoch);
      if (outcome.stale || epoch !== myEpoch) return;
      if (!handle(item, outcome)) return;
    }
  }

  function pump() {
    if (drainPromise && drainEpoch === epoch) return;
    const myEpoch = epoch;
    drainEpoch = myEpoch;
    const promise = drain(myEpoch).finally(() => {
      if (drainPromise === promise) drainPromise = null;
    });
    drainPromise = promise;
  }

  // Blocks mutations until a fresh server snapshot is adopted. Resolves true on success.
  function resync() {
    needsResync = true;
    epoch += 1;
    emit();
    const token = ++resyncToken;
    const promise = (async () => {
      let snap;
      try {
        snap = await bootstrap();
      } catch {
        if (token === resyncToken) onNotice({ type: 'resync_failed', message: RESYNC_FAILED_MESSAGE, discarded: 0 });
        return false;
      }
      if (token !== resyncToken || !isOnline) return false;
      adopt(snap?.state ?? null, snap?.version ?? 0);
      needsResync = false;
      recompute();
      emit();
      return true;
    })().finally(() => {
      if (resyncPromise === promise) resyncPromise = null;
    });
    resyncPromise = promise;
    return promise;
  }

  function enqueue(command, args = {}) {
    if (!isOnline) return { status: 'refused', reason: 'offline' };
    if (needsResync) return { status: 'refused', reason: 'resync' };
    const seed = newSeed();
    let next;
    try {
      next = applyCommand(optimisticState, { ...args, action: command }, seed);
    } catch (err) {
      return { status: 'rejected', message: err?.message ?? REJECTED_MESSAGE, refreshRequired: Boolean(err?.refreshRequired) };
    }
    const item = { request_id: newRequestId(), command, args, seed };
    pending.push(item);
    optimisticState = next;
    emit();
    pump();
    return { status: 'queued', request_id: item.request_id };
  }

  // Fed by navigator.onLine and the window online/offline events.
  function setOnline(value) {
    if (value === isOnline) return Promise.resolve(true);
    isOnline = value;
    if (!value) {
      epoch += 1;
      resyncToken += 1; // a snapshot that arrives while offline is not trusted
      needsResync = true;
      const discarded = dropAll();
      onNotice({ type: 'offline', message: offlineMessage(discarded), discarded });
      emit();
      return Promise.resolve(false);
    }
    return resync();
  }

  // Resolves once no send or resync is in flight (tests, page unload checks).
  async function whenIdle() {
    while (drainPromise || resyncPromise) {
      await Promise.all([drainPromise, resyncPromise]);
    }
  }

  return {
    enqueue,
    setOnline,
    resync,
    whenIdle,
    snapshot,
    get state() { return optimisticState; },
    get version() { return lastAcknowledgedVersion; },
    get isOnline() { return isOnline; },
    get needsResync() { return needsResync; },
    get canMutate() { return isOnline && !needsResync; },
  };
}

// Disables every [data-mutation] control under root while mutations are blocked (4.2.4).
export function syncMutationControls(root, canMutate) {
  for (const element of root.querySelectorAll('[data-mutation]')) element.disabled = !canMutate;
}

// Reconnect (4.2.4): keep [data-mutation] disabled until refetch() resolves truthy; a failure or
// rejection leaves them disabled. Resolves whether mutations were re-enabled.
export async function restoreMutationsAfterReconnect(root, refetch) {
  syncMutationControls(root, false);
  let ok = false;
  try {
    ok = Boolean(await refetch());
  } catch {
    ok = false;
  }
  syncMutationControls(root, ok);
  return ok;
}
