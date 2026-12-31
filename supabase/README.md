# MintonMatch v2 — Supabase 마이그레이션

PRD: `docs/prd/MintonMatch_PRD_v2.3.md` (4.1.1, 4.1.3, 4.2, 4.3.2, 4.3.7) · 계획: `.omc/plans/mintonmatch-v2-impl-plan.md` P3

| 파일 | 내용 |
|---|---|
| `migrations/20261216000001_schema.sql` | 테이블 5개(`clubs`, `players`, `club_sessions`, `processed_requests`, `merge_tickets`), 제약, 인덱스 |
| `migrations/20261216000002_rls.sql` | 모든 테이블 RLS 켜기, 역할별 GRANT, 소유자 정책 (`merge_tickets`는 정책 없음) |
| `migrations/20261216000003_rpc.sql` | `commit_session`, `apply_player_ops`, `delete_player`, `issue_merge_ticket`, `inspect_merge_ticket` |
| `migrations/20261217000004_share_links.sql` | 읽기 전용 공유 링크 테이블·함수 |
| `migrations/20261231000005_share_links_session.sql` | 공유 링크를 모임 마감 때까지(최대 24시간) 유효하게 변경 |
| `rollback/down.sql` | 위 파일들을 역순으로 삭제 (**모든 데이터 삭제**) |

## 적용 방법 (Dashboard SQL Editor)

1. **테스트 프로젝트에 먼저** 적용한다. 운영 프로젝트는 테스트 통과 뒤에만 적용한다.
2. Dashboard → SQL Editor → New query에서 파일 내용을 붙여 넣고 실행한다. 순서를 지킨다.
   1. `20261216000001_schema.sql`
   2. `20261216000002_rls.sql`
   3. `20261216000003_rpc.sql`
   4. `20261217000004_share_links.sql`
   5. `20261231000005_share_links_session.sql`
3. 각 파일은 한 번만 실행한다 (`create table`은 재실행하면 실패한다).
4. 확인:
   - Table Editor에서 5개 테이블 모두 "RLS enabled" 표시
   - `select proname, prosecdef from pg_proc where proname in ('commit_session','apply_player_ops','delete_player','issue_merge_ticket','inspect_merge_ticket');` → `private.*` 두 개만 `prosecdef = true`
   - Advisors(Security) 경고 확인
5. 되돌리기: `rollback/down.sql` 실행 → 0001부터 다시 적용. 운영 DB는 빈 상태로 시작하므로(PRD 7) 출시 전에는 drop 후 재적용 가능.

`private` 스키마는 Data API에 노출하지 않는다 (Settings → API → Exposed schemas에 추가하지 말 것).

## 서버 사용 규칙

- 모든 RPC는 **사용자 JWT 클라이언트**로 호출한다 (`security invoker`라서 RLS가 적용됨). 예외: `consume_merge_ticket`은 service role 전용.
- 합치기 폐기(4.1.1-6) 순서: `inspect_merge_ticket`(B JWT)로 미리보기 → 이름 재확인 → `consume_merge_ticket(hash, B uid)`(service role)이 소유자 id를 돌려줄 때만 `auth.admin.deleteUser`. 동시 폐기 2건 중 1건만 non-null을 받는다. 클럽·선수·모임·요청 기록·티켓은 FK `on delete cascade`로 함께 지워진다.
- 토큰 원문은 DB에 넣지 않는다. **`token_hash`는 서버 비밀키로 계산한 HMAC(예: HMAC-SHA256 hex)** 으로 만든다. 단순 해시보다 DB 유출 시 토큰 역추적·위조에 강하다. 32자 이상이어야 한다.
- `delete_player` 성공 시 모임 행이 있으면 `club_sessions.version`이 1 오른다. 클라이언트는 응답의 `version`을 다음 요청의 기준 버전으로 써야 한다(그렇지 않으면 자기 다음 요청이 `version_conflict`가 된다).

### 반환 형식 요약

| 함수 | 성공 | 실패 (반환) | 실패 (예외 → 전체 롤백) |
|---|---|---|---|
| `commit_session` | `p_response` + `{ok:true, version}` (같은 요청 ID면 저장된 값) | `{ok:false, code:'version_conflict', version, state}`, `{ok:false, code:'club_not_found'}` | 인자 오류, 체크 제약 위반 |
| `apply_player_ops(p_request_id, p_ops)` | `{ok:true, results:[{index, row, op, id, ref?}], refs:{ref: id}}` | `club_not_found` | 유니크 위반(23505), `player_not_found`(P0002), `invalid_op`(22023) |
| `delete_player(p_request_id, p_player_id)` | `{ok:true, id, version}` | `player_not_found`, `player_in_match`, `player_attending`, `club_not_found` (첫 결과를 저장·재전송 시 반환) | 인자 오류 |
| `issue_merge_ticket` | `{ok:true, expires_at}` | `club_not_found` | 미로그인, 해시 길이 |
| `inspect_merge_ticket` | `{ok:true, owner_club:{id,name,player_count,has_active_session}}` (owner_id는 반환하지 않음) | `ticket_invalid`(없음·만료·사용됨), `ticket_same_user` | 미로그인 |
| `consume_merge_ticket(p_token_hash, p_caller)` (service role) | 티켓 소유자 uuid | `null` (없음·만료·사용됨·본인 티켓) | — |

`apply_player_ops`의 `p_ops`는 `shared/csv-plan.js` `planCsvImport()`의 `ops` 형식이 정본이다 (`20261216000003_rpc.sql` 주석 참고).

## 로컬 검증 (`tests/integration/sql-local.test.js`)

외부 DB 없이 임시 로컬 Postgres에 마이그레이션을 적용해 검증한다. Supabase auth는 스텁(roles `anon`/`authenticated`/`service_role`(bypassrls), `auth.users(id)`, `auth.uid()` = `request.jwt.claim.sub`)으로 대신한다. `PGHOST`가 없으면 건너뛴다.

```sh
T=<임시 디렉터리, C:/... 형식>
initdb -D "$T/db" -U postgres -A trust -E UTF8 --locale=C
printf "listen_addresses = ''\nunix_socket_directories = '%s'\n" "$T" >> "$T/db/postgresql.conf"
pg_ctl -D "$T/db" -l "$T/pg.log" start      # 백그라운드로 실행
PGHOST="$T" PGUSER=postgres npm run test:int
pg_ctl -D "$T/db" stop -m fast && rm -rf "$T"
```

검증 내용: 0001~0003 적용(0099 down 후 재적용도 수동 확인), 6-7 CSV 왕복 신규 0·수정 0, 6-12 급수 B→A 수정 1건·재전송 멱등, `apply_player_ops` 중간 유니크 위반 시 전체 롤백, 6-3 클럽 간 격리·`merge_tickets` 직접 접근 거부·anon RPC 거부, `commit_session` 첫 모임·재전송·동시 2요청 중 1건 성공, `delete_player` 거절 코드·version+1·멱등·이후 오래된 요청 충돌, 티켓 inspect의 owner_id 미노출·consume service_role 전용·동시 2건 중 1건, auth 사용자 삭제 cascade 0행. (로컬 Postgres 18.1에서 8/8 통과)

## 남은 위험 / 아직 검증하지 않은 것

1. **테이블 직접 쓰기 우회 (P5 결정 사항)** — `authenticated`가 `players`·`club_sessions`에 UPDATE 권한을 가지므로 REST로 `players.deleted_at`(삭제 검사 우회·복원)이나 `club_sessions.version`/`state`(버전 잠금·멱등 우회)를 직접 바꿀 수 있다. 자기 클럽 데이터만 해당되어 다른 클럽 침해는 아니다. 해결안(P5에서 결정): 쓰기 GRANT를 회수하고 모든 쓰기를 RPC로 일원화(이 경우 RPC를 security definer로 바꾸고 소유 확인 필요), 또는 컬럼 단위 GRANT/트리거로 제한.
2. **실제 Supabase에서 실행** — 로컬은 Postgres 18 + auth 스텁이다. Supabase(15/17)의 실제 roles·default privileges·`auth.uid()`에서 테스트 프로젝트 적용으로 다시 확인해야 한다 (`\dp public.*`, `\df+`, Advisors).
3. **PostgREST `rpc()` 1회 = 1트랜잭션** (계획 R-7) — 로컬 테스트는 psql로 함수를 직접 호출했으므로 함수 내부 원자성만 확인됐다. PostgREST 경유 확인은 테스트 프로젝트에서 필요.
4. **삭제된 사용자의 남은 access token** — RPC 호출 시 `club_not_found`/0행이 나오는지 (4.1.1-9). 실제 Auth 필요.
5. **모임 행이 없을 때** `delete_player`와 첫 `start_session`의 경합 — 관리자 1명이라 낮은 위험으로 보고 잠그지 않았다.
6. **R-3 (Architect 검토 미실시)** — 티켓 발급·조회를 `security definer`(private 스키마)로 처리하는 것이 PRD 4.1.3 "service role은 폐기에만" 문구와 맞는지.
