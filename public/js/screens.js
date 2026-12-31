// Pure, DOM-free screen decisions (PRD 4.1, 4.1.1, 4.1.2). Shared by app.js and unit tests.

// GET /api/bootstrap body (or null when not signed in / request failed) -> screen id.
export function screenForBootstrap(response) {
  if (!response || response.ok !== true) return 'login';
  if (response.state === 'first_login') return 'first_login';
  if (response.state === 'club' && response.club) return 'club';
  return 'login';
}

const MESSAGES = {
  identity_already_exists: '이 로그인 수단은 이미 다른 클럽에 연결돼 있습니다',
  ticket_invalid: '합치기 코드가 유효하지 않거나 만료됐거나 이미 사용됐습니다. 처음부터 다시 진행하세요.',
  ticket_same_user: '합칠 다른 계정으로 로그인한 뒤 계속하세요.',
  club_exists: '이 계정에는 이미 클럽이 있습니다.',
  invalid_name: '클럽명은 앞뒤 공백을 제외하고 1~20자로 입력하세요.',
  no_active_session: '모임을 시작한 뒤 공유 링크를 만드세요.',
  name_mismatch: '입력한 클럽명이 버릴 클럽의 이름과 다릅니다.',
};

export const GENERIC_ERROR_MESSAGE = '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.';

// API / auth error code -> user-facing Korean message.
export function screenForErrorCode(code) {
  return Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : GENERIC_ERROR_MESSAGE;
}

// Supabase Auth puts redirect errors (e.g. linkIdentity -> identity_already_exists)
// in the query string or the hash fragment. Returns the error_code or null.
export function authErrorCodeFromUrl(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const fromQuery = url.searchParams.get('error_code');
  if (fromQuery) return fromQuery;
  const fromHash = new URLSearchParams(url.hash.replace(/^#/, '')).get('error_code');
  return fromHash || null;
}
