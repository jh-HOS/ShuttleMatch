// 선수 명단(PRD 4.3) API 오류 코드 → 사용자 문구. 서버(handlers/players.js)와 브라우저(/shared/messages.js)가 같이 쓴다.
export const PLAYER_MESSAGES = {
  player_in_match: '교체 또는 경기 종료 후 삭제하세요', // 4.3.2
  player_attending: '귀가 처리 후 삭제하세요', // 4.3.2
  player_not_found: '이미 삭제됐거나 없는 선수입니다',
  club_not_found: '클럽을 찾을 수 없습니다. 다시 로그인하세요.',
  import_conflict: '그사이 명단이 바뀌어 반영하지 못했습니다. 명단을 새로 불러온 뒤 다시 올리세요.',
  invalid_request_id: '요청 ID가 올바르지 않습니다.',
  invalid_rows: 'CSV 행 형식이 올바르지 않습니다.',
  too_many_rows: '한 번에 올릴 수 있는 행 수를 넘었습니다.',
  invalid_player_id: '선수 ID가 올바르지 않습니다.',
  invalid_player: '입력한 선수 정보가 올바르지 않습니다.', // 4.3.6 직접 등록·수정 (항목별 사유는 errors)
  same_profile_exists: '같은 정보의 선수가 있습니다', // 4.3.6 안내 (후보는 candidates)
  name_taken: '같은 표시 이름의 선수가 이미 있습니다. 다른 이름을 입력하세요.',
  suffix_exhausted: 'A~Z 알파벳을 모두 사용 중이라 등록할 수 없습니다',
};

export const PLAYER_GENERIC_MESSAGE = '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.';

export function playerMessage(code) {
  return Object.hasOwn(PLAYER_MESSAGES, code) ? PLAYER_MESSAGES[code] : PLAYER_GENERIC_MESSAGE;
}

// 삭제 확인 창 문구 (4.3.2: soft delete, 명단·검색에서 빠짐).
export const deleteConfirmMessage = (displayName) => `${displayName} 선수를 삭제할까요? 명단과 검색에서 빠집니다.`;
