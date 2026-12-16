// Minimal in-memory stand-in for a supabase-js client (no network).
//   tables: { [table]: [result, result, ...] }  — each awaited query takes the next result
//   rpc:    { [fn]: result | (args) => result }
//   user:   auth.getUser() user, or null
// Every call is recorded in client.calls as [kind, ...details].
export function stubClient({ tables = {}, rpc = {}, user = null, deleteError = null } = {}) {
  const calls = [];
  const queues = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, [...v]]));

  function from(table) {
    const ops = [];
    const builder = new Proxy({}, {
      get(_, prop) {
        if (prop === 'then') {
          calls.push(['from', table, ops]);
          const queue = queues[table];
          if (!queue?.length) throw new Error(`stub: unexpected query on ${table}`);
          const result = { data: null, error: null, status: 200, ...queue.shift() };
          return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
        }
        return (...args) => { ops.push([prop, ...args]); return builder; };
      },
    });
    return builder;
  }

  return {
    calls,
    from,
    async rpc(name, args) {
      calls.push(['rpc', name, args]);
      if (!(name in rpc)) throw new Error(`stub: unexpected rpc ${name}`);
      const r = typeof rpc[name] === 'function' ? rpc[name](args) : rpc[name];
      return { data: null, error: null, status: 200, ...r };
    },
    auth: {
      async getUser(jwt) {
        calls.push(['getUser', jwt]);
        return user
          ? { data: { user }, error: null }
          : { data: { user: null }, error: { message: 'invalid jwt' } };
      },
      admin: {
        async deleteUser(id) {
          calls.push(['deleteUser', id]);
          return { data: {}, error: deleteError };
        },
      },
    },
  };
}

export const authed = (path, body, method = 'POST', jwt = 'jwt-b') =>
  new Request(`http://localhost${path}`, {
    method,
    headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
