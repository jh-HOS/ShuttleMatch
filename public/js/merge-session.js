// Merge ticket token kept across the A -> B login redirect (PRD 4.1.1 step 2).
// Callers pass window.sessionStorage; tests pass a fake with the same interface.
export const TICKET_KEY = 'mm.mergeTicket';

export function storeTicketToken(storage, token) {
  if (typeof token !== 'string' || token.length === 0) throw new TypeError('token must be a non-empty string');
  storage.setItem(TICKET_KEY, token);
}

export function readTicketToken(storage) {
  const token = storage.getItem(TICKET_KEY);
  return typeof token === 'string' && token.length > 0 ? token : null;
}

export function clearTicketToken(storage) {
  storage.removeItem(TICKET_KEY);
}
