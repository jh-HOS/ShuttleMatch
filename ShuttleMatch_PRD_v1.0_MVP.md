# ShuttleMatch — PRD v1.0 MVP

- 작성일: 2026-12-11 (Asia/Seoul) · 기준: [PRD v0.3 Prototype](ShuttleMatch_PRD_v0.3_Prototype.md)
- 현장 MVP 개발 기준. 구현·리소스 생성·테스트·배포 미수행. 명시적 개발 승인 전 실행하지 않는다.

## 1. 프로젝트 개요

배드민턴 모임에서 관리자가 명단과 코트 수를 입력하면 복식 경기를 배정하고, 경기 종료와 상태 변경에 맞춰 대기 순서를 관리한다. 구력은 실제 실력이나 레이팅이 아닌 팀 편성의 참고값이다. 참가자는 관리자 공용 화면에서 이름과 배정 코트를 확인한다.

## 2. MVP 목표 및 범위

- 관리자 1명, 기기 1대, 브라우저 탭 1개, 활성 모임 1개. 관리자 계정으로 웹 링크에 접속한다.
- 참가자 최대 40명, 코트 1~8개, 코트마다 2대2. 당일 모임의 출석 기록 상한은 귀가자를 포함해 40명이다. 저장된 재사용 명단의 비활성 기록을 당일 인원으로 세지 않는다.
- 가상 데이터로 T1~T5를 통과한 뒤 실제 모임 1회에서 시작·매칭·상태 변경·종료 및 새로고침 복구를 운영자가 수행한다. 대기 공정성, 매칭 재미, 파트너 반복, 조작 부담을 기록하고 추가 기능은 피드백 이후 판단한다.

## 3. 기능적 요구사항

| 영역 | 필수 동작 |
|---|---|
| 명단 | 이름(텍스트), 구력(년·개월, 0년 0개월 허용, 개월 0~11), 성별(남성/여성, 등록만)은 모두 필수다. ID는 자동 생성하며 구력은 년×12+개월로 저장한다. 등록·수정·삭제(비활성화) 및 기존 명단 재사용. 동명이인은 ID와 필요한 표시 이름으로 구분한다. 운영 중 명단 수정은 당일 복사본을 변경하지 않는다. |
| 출석과 시작 | 새 모임마다 출석 체크를 초기화한다. 선택한 출석자 중 즉시 가능한 사람만 초기 큐에 넣고 배정한다. 목록에 없던 중도 합류자는 명단 등록 확인 후 당일 합류를 저장한다. 첫 저장만 성공하면 명단에만 남고 당일 출석·배정 성공으로 표시하지 않는다. |
| 코트 | 배정 즉시 앱에서 경기 중으로 표시하며 별도 시작 버튼은 없다. 정상 종료는 확인 후 완료 횟수를 1 증가시키며, 취소는 증가시키지 않는다. 종료·취소 후 빈 활성 코트를 자동 배정한다. |
| 수동 재매칭 | 실제 경기 시작 전 관리자 확인하에 해당 코트의 기존 4명만 재편성한다. 현재 모드로 다시 선택하거나 완전 랜덤 또는 직접 2대2 편성을 허용한다. 참가자·경기 ID·예정 상태·다른 코트는 유지한다. 랜덤 결과가 같을 수 있다. |
| 설정 | 모드 변경은 이후 자동 생성되는 경기부터 적용한다. 코트 추가 시 가능한 인원을 배정한다. 감소 시 빈 제거 대상은 즉시 비활성, 경기 중인 제거 대상은 종료·취소 후 비활성화한다. 감축 예정 코트에는 새 배정을 하지 않는다. |
| 모임 종료 | 확인 후 새 배정을 중단한다. 진행 중인 경기는 각각 완료 또는 취소할 수 있다. 마지막 경기 정리 후 종료됨으로 저장한다(남은 경기가 없으면 즉시). 정리 중인 모임을 새 모임으로 덮어쓰지 않는다. |

## 4. 비기능적 요구사항

- 화면은 서버 저장을 확인한 뒤 갱신한다. 응답을 확인하지 못하면 마지막 표시를 보존하되 최신으로 취급하지 않는다. 오프라인에서는 변경하지 않는다.
- 웹 앱, 스크립트, 시트는 관리자에게만 허용한다. 배포 접근 `MYSELF`(배포자 한정)와 실행 권한 `USER_DEPLOYING`(배포자 권한)을 함께 사용한다. 해당 계정에서 배포자 한정 접근을 설정할 수 없으면 공개 범위로 우회하지 않는다. [웹 앱 매니페스트](https://developers.google.com/apps-script/manifest/web-app-api-executable)
- 출생연도·생년월일·전화번호·이메일을 수집하지 않는다. 공개 링크·URL·소스 저장소·오류 로그에 명단, 구력, 성별, 인증정보를 싣지 않는다. 참가자가 보는 경기 현황에는 이름·코트·팀/대기 정보만 표시한다.
- 운영 중 시트를 직접 편집하거나 두 번째 프로젝트로 같은 운영 시트에 쓰지 않는다. 별도 앱 인증, 무중단 목표, 성능 SLA는 두지 않는다.

## 5. 사용자 운영 흐름

1. 관리자가 운영 링크를 열어 명단과 마지막 저장 상태를 불러온다. 진행 또는 종료 정리 중이면 이어서 운영한다.
2. 새 모임이면 출석을 체크하고 신규 참가자를 등록한 뒤 코트 수와 모드를 정해 시작한다.
3. 코트와 FIFO 순서를 안내한다. 휴식·복귀·귀가·합류를 조작하며, 경기 중에는 다음 경기부터 적용할지 즉시 이탈할지 구분한다.
4. 정상 종료 시 해당 경기와 코트를 확인한다. 종료·취소 처리가 완료되면 가용 참가자만 큐 뒤로 돌아가고 빈 코트를 채운다.
5. 모임 종료를 확인하고 남은 경기를 완료/취소한다. 상태 미확인 시 최신 상태를 읽은 뒤 미반영 조작만 다시 선택한다.

## 6. 참가자 상태 전이 및 대기열 규칙

| 전 상태 | 동작 | 저장 결과와 큐 처리 |
|---|---|---|
| 당일 미출석 | 출석 선택 / 중도 합류 | 시작 시 즉시 가능 인원은 대기(최초 셔플). 중도 합류는 당일 출석 등록 후 큐 뒤에 추가하고 배정. 중복 합류는 거절. |
| 대기 | 자동 배정 | FIFO 앞 4명을 큐에서 빼고 경기 중으로 전환. |
| 대기 | 휴식 / 귀가 | 즉시 해당 상태로 전환하고 큐에서 제거. 다른 대기자의 순서는 유지. |
| 휴식 | 복귀 / 귀가 | 복귀는 큐 끝에 추가하고 배정. 귀가는 큐에 추가하지 않음. |
| 경기 중 | 다음 경기부터 휴식 / 귀가 | 현재 경기와 상태 유지, 요청을 참가자별 `pending_status`로 저장·표시. |
| 경기 중 | 정상 종료 / 취소 | 4명 모두의 예정 상태를 적용하고 지움. 예정이 없는 사람만 기존 큐 뒤에 추가. 정상 종료만 완료 횟수 증가. |
| 경기 중 | 특정 참가자 즉시 이탈 | 해당 경기만 취소. 4명의 예정 상태를 반영하되 이탈자 본인은 관리자가 지정한 즉시 휴식·귀가가 우선. 가용 인원만 큐 끝에 추가. |
| 귀가 | 일반 복귀 / 중복 합류 | MVP 운영 기본값으로 당일 종료 상태로 처리(다시 뛸 예정이면 휴식 사용). 다음 모임 출석에는 영향 없음. v0.3은 당일 귀가 후 재합류 여부를 따로 규정하지 않으므로 실제 운영에서 확인한다. |

- 각 출석자는 대기, 한 코트의 경기 중, 휴식, 귀가 중 정확히 하나에 속한다. 큐의 ID 집합은 대기 상태 집합과 정확히 일치하고 중복이 없다. 코트 간 중복 없음, 경기마다 서로 다른 4명, 경기 중인 사람만 예정 상태 보유. 매칭 직전과 저장 직전에 확인하고 위반 시 후보 상태를 저장하지 않는다.
- 함께 대기로 돌아올 때는 해당 경기 최초 선발 순서를 사용한다(수동 팀 변경과 무관). 예: A 즉시 귀가, C 휴식 예정이면 B·D만 기존 대기자 뒤에 추가한다.
- 진행 중인 모임의 활성·배정 가능 상태인 빈 코트만 채운다. 대상 외 코트의 진행 경기 ID·팀·참가자·예정 상태는 변경하지 않는다. 다른 **빈** 코트는 자동 배정에 의해 채워질 수 있다.

## 7. 매칭 알고리즘

1. 시작 시 즉시 경기 가능한 출석자만 한 번 균등 셔플한다. 이후 큐를 섞지 않는다.
2. 배정 가능한 빈 코트의 번호 오름차순으로 큐 앞에서 4명을 선택한다. 4명 미만이면 비워 둔다. 구력·성별로 FIFO 순서를 바꾸지 않는다.
3. 네 명 A·B·C·D의 조합은 AB/CD, AC/BD, AD/BC 세 가지다. 균형 랜덤은 팀 구력 합계(개월)의 차이 절댓값이 최소인 조합을 선택하고 동률 후보 중 균등 선택한다. 완전 랜덤은 세 가지를 각각 1/3 확률로 선택한다. 7·5·3·1년이면 균형 모드는 7+1 대 5+3이다.
4. 시작, 경기 종료·취소, 합류·복귀, 코트 추가 후 같은 절차를 사용한다. 최적 조합이 유일하면 파트너가 반복될 수 있다. 단식은 배정하지 않는다.

## 8. 기술 아키텍처

- **브라우저:** HTML Service의 단일 IFRAME 페이지, HTML/CSS/Vanilla JS. 외부 의존 없이 시작한다. 외부 활성 콘텐츠는 HTTPS가 필요하며 로컬 파일로 연 페이지는 GAS RPC를 대체하지 않는다. [HTML Service](https://developers.google.com/apps-script/guides/html) · [HTML 제약](https://developers.google.com/apps-script/guides/html/restrictions)
- **서버:** 독립형 GAS V8 프로젝트. `doGet()`은 HTML을 반환한다. 브라우저 공개 함수는 초기/복구 조회와 허용된 변경 명령으로 한정한다. V8은 Node나 브라우저가 아니며 서버 ES 모듈은 사용하지 않는다. [Web Apps](https://developers.google.com/apps-script/guides/web) · [V8](https://developers.google.com/apps-script/guides/v8-runtime)
- **RPC:** `google.script.run`의 성공·실패 콜백을 모두 등록한다. 호출 순서가 보장되지 않으므로 화면에서 한 번에 변경 하나만 요청한다. 명령·대상 ID·필요한 적용 전 상태·화면 식별값을 전송하되 클라이언트 전체 상태를 저장하지 않는다. 요청·응답에는 Date 대신 ISO 문자열 등 JSON 호환 값을 사용한다. 성공 콜백도 응답에 명시적 저장 성공이 있어야 성공으로 처리한다. [통신 가이드](https://developers.google.com/apps-script/guides/html/communication) · [RPC 참조](https://developers.google.com/apps-script/guides/html/reference/run)
- **변경 처리:** 제한 시간의 ScriptLock 획득 → 화면 식별값 검사·최신 시트 읽기 → 대상과 적용 전 상태 확인 → 변경·자동 배정 계산 → 불변 조건·크기 검증 → 저장 및 잠금 안에서 `SpreadsheetApp.flush()` → 서버 스냅샷 반환. 잠금은 `finally`에서 해제한다. 잠금 획득 실패 시 쓰지 않는다. ScriptLock은 동일 프로젝트의 협조하는 호출만 직렬화하며, 웹 앱에서 DocumentLock은 대체 수단이 아니다. [LockService](https://developers.google.com/apps-script/reference/lock/lock-service) · [Lock](https://developers.google.com/apps-script/reference/lock/lock)

## 9. 데이터 저장 구조

| 시트 | 필드와 책임 |
|---|---|
| Players | `player_id`, `name`, `experience_months`, `gender`, `is_active`. ID는 서버 생성 후 중복 검사. 이름은 시트에서 수식이 아닌 텍스트로 보존한다. 한 행 쓰기를 유지하기 위해 이름만 따옴표를 포함한 JSON 문자열 리터럴로 저장하고 앱에서 해제한다. 원래 문자열 왕복과 수식 미생성은 T2에서 확인한다. |
| Sessions | `session_id`, `updated_at`, `state_json`. 모임마다 한 행을 생성하고 이후 같은 행을 연속 범위 쓰기 한 번으로 갱신한다. `updated_at`은 ISO 문자열이며 활성 여부는 모임 상태로 판정한다. |

- 서버 설정의 시트 ID로 `SpreadsheetApp.openById()`를 사용한다. `state_json`: 모임 상태(진행/종료 정리 중/종료), 목표 코트 수·모드, 출석자 복사본(ID·이름·구력·성별·현재/예정 상태), FIFO ID 배열, 코트별 상태·경기 ID·두 팀·선발 순서, 완료 횟수, 다음 경기 번호. 상세 경기 이력은 필수 아님.
- 새 경기 ID는 모임 ID와 당일 단조 증가 경기 번호를 조합한다. 종료·취소는 현재 세션·코트·경기 ID가 모두 일치할 때만 적용한다. 옛 경기 ID로 새 경기·큐·횟수를 바꾸지 않는다. 수동 팀 변경과 경기 중 상태 조작도 경기 ID를 검사한다.
- 저장 전 직렬화 문자열을 **최대 40,000 UTF-16 코드 단위**로 제한한다(제품 내부 상한). 공식 50,000자 안내는 Excel 변환 문맥이며 `Range.setValues()` 직접 쓰기의 수치나 계수 방식을 보증하지 않는다. 40인 실측·읽기 왕복은 T5에서 확인한다. 한계가 실제 발생할 때만 분리 저장을 검토한다.
- 행 쓰기와 `flush()`는 데이터베이스 트랜잭션이나 롤백이 아니다. 모임 변경은 명단에, 명단 편집은 모임에 쓰지 않는다. 유효한 미종료 모임을 복구하며 복수 미종료 행, 파싱 실패, 불변 조건 파손 시 임의 행을 고르거나 빈 상태로 덮어쓰지 않는다. [SpreadsheetApp](https://developers.google.com/apps-script/reference/spreadsheet/spreadsheet-app) · [Range](https://developers.google.com/apps-script/reference/spreadsheet/range) · [Drive 한도](https://support.google.com/drive/answer/37603?hl=en)

## 10. UI 구성

| 영역 | 표시와 조작 |
|---|---|
| 참가자 관리 | 이름·구력·성별 등록·수정, 비활성화, 명단 재사용과 당일 출석 체크. |
| 경기 현황 | 코트별 2팀 이름, 종료·취소, 해당 코트 수동 변경, FIFO 순서, 참가자 상태 변경, 예정 상태와 감축 예정 표시. 구력·성별은 표시하지 않음. |
| 운영 설정 | 코트 수 1~8, 균형/완전 랜덤, 시작·종료, 종료 정리 상태와 완료 횟수. |

상태에 맞는 조작만 허용한다. 경기 종료·모임 종료·수동 재매칭에는 대상이 드러나는 확인을 제공한다. 이름은 `textContent` 등으로 렌더링한다. 초기 조회·저장 중에는 변경 버튼을 잠그고 진행 상태를 표시한다. 저장 성공 시 반환된 서버 상태로 갱신하며, 미확인 상태에는 경고와 최신 상태 조회만 제공한다.

## 11. 예외 처리 및 복구

| 사례 | 동작 |
|---|---|
| 잘못된 입력, 잠금 실패, 오래된 경기·상태 | 명령 거절 및 무변경. 안내를 표시하고 최신 상태를 확인한다. 4인 미만은 정상적인 빈 코트다. |
| 저장 오류, 권한 오류, 응답 유실, 브라우저 시간초과 | 성공으로 표시하지 않는다. 마지막 화면에 미확인 표시, 변경 금지, 자동 재전송 금지. 시간초과는 호출 취소나 미저장 증거가 아니다. |
| 연결 복구/새로고침 | 같은 잠금 아래 화면 식별값을 교체하고 시트의 마지막 상태를 읽어 검증한다. 확인된 응답이 와야 변경 버튼을 활성화한다. 반영되지 않은 조작만 관리자가 재선택한다. |
| 손상된 데이터 또는 재조회 실패 | 오류·변경 금지 유지. 빈 모임 신규 생성, 자동 수정 및 롤백으로 우회하지 않는다. |

**늦은 저장 차단:** 첫 로딩·새로고침·미확인 복구 시 Script Properties의 현재 화면 식별값 하나를 새 값으로 교체하고 동일 ScriptLock 아래 최신 저장 상태를 읽어 반환한다. 모든 변경은 쓰기 전에 같은 잠금으로 요청 식별값과 현재 값을 비교한다. 옛 요청이 먼저 저장을 끝냈다면 복구에 반영되고, 복구가 먼저라면 옛 요청은 쓰기 전에 거절된다. 식별값 교체나 읽기에 실패하면 변경을 허용하지 않는다. 브라우저는 이미 폐기한 요청의 늦은 콜백을 무시한다. 늦은 복구 호출이 값을 다시 교체하더라도 다음 변경은 불일치로 거절되며 다시 조회하면 된다. 식별값은 인증 수단도, 저장마다 증가하는 전역 revision이나 요청 이력도 아니다. [Properties Service](https://developers.google.com/apps-script/guides/properties)

## 12. 최소 개발 환경 설정

- **기본:** 관리자 계정의 GAS 웹 편집기와 수동 배포. `Code.gs`(RPC·저장), `Matching.gs`(상태·매칭), `Index.html`(HTML·CSS·JS), `appsscript.json`(V8, Asia/Seoul)로 시작한다. 빌드 도구는 불필요하다.
- **로컬/GitHub 필요 시만 clasp:** 사용할 릴리스의 Node 요구사항을 확인한다(공식 v3.5.0은 Node ≥20). Apps Script API 사용자 설정과 권한을 확인한 뒤 `clasp login` → Script ID로 `clasp clone-script` 또는 연결된 디렉터리에서 `clasp pull` → 로컬에서 수정·GitHub로 코드를 버전 관리 → `clasp push`로 GAS HEAD 반영 → 웹 편집기에서 운영 버전 갱신. 가입/운영용 데이터가 아닌 개발 소스만 동기화한다.
- `clasp push`는 원격 프로젝트 전체 코드를 교체하므로 대상 Script ID와 변경 내용을 확인하고 동시 편집하지 않는다. GitHub push, GAS HEAD 업로드, 운영 배포는 별개다. 자격 증명·`.clasprc.json`·실제 Script ID 연결 파일·운영 시트 ID·명단을 저장소에 올리지 않는다. [clasp 가이드](https://developers.google.com/apps-script/guides/clasp) · [공식 저장소](https://github.com/google/clasp)

## 13. 단계별 개발 계획

| 순서 | 작업(후속 승인 후) | 완료 기준 |
|---|---|---|
| 1 | 개발 환경 및 프로젝트 구조 설정 | V8, 파일 경계, 관리자 계정과 가상 데이터 경로 확정. |
| 2 | 참가자 등록 및 Google Sheets 연결 | 가상 명단 등록·조회·수정·비활성화 및 ID 검사. |
| 3 | 대기열 및 매칭 알고리즘 | 초기 셔플, FIFO, 세 조합, 부족·최대 인원 확인. |
| 4 | 코트별 경기 관리 | 경기 ID, 종료·취소 구분, 수동 편성, 코트 증감, 다른 경기 보호. |
| 5 | 참가자 상태 변경 및 자동 재매칭 | 예정 상태·즉시 이탈·합류·복귀 및 모임 종료 정리. |
| 6 | 데이터 저장 및 복구 | 잠금·저장 결과·크기, 중복 종료, 미확인 및 새로고침 복구. |
| 7 | 관리자 UI 구성 | 가능한 조작만 표시, 확인창, 저장 잠금, 구력·성별 비노출. |
| 8 | GAS 테스트 배포 | 가상 데이터로 /dev에서 T1~T4 및 T5 저장·복구 확인. |
| 9 | 실제 웹 앱 배포 | 버전 /exec에서 가상 데이터로 T5 권한·링크 확인. 실패 시 실제 데이터 투입 금지. |
| 10 | 현장 테스트 | 실제 모임 1회 운영 후 운영자와 참가자 피드백 기록. |

## 14. 최소 인수 테스트

모두 향후 가상 데이터로 직접 확인한다. 별도 테스트 도구나 대규모 반복은 추가하지 않는다.

| ID | 확인 사항 | 기대 결과 |
|---|---|---|
| T1 | 15명/3코트, 3명 이하, 40명/8코트 | 각각 12명 경기·3명 대기, 빈 코트 유지, 32명 경기·8명 대기. 누락·중복 없음. |
| T2 | 7/5/3/1년의 균형 모드, 완전 랜덤, 참가자 등록·재사용 | 균형은 8년 대 8년, 랜덤은 유효한 2대2. 이름·구력·성별 왕복 및 동명이인 ID 분리. 보강: `=…`, 숫자형, 태그형 이름은 수식·마크업이 되지 않고 원래 텍스트로 표시. |
| T3 | 코트 종료 및 연속 클릭, 새 경기가 들어선 코트에 옛 종료 요청, 모임 종료 | 기존 대기자 우선, 확인창, 완료 횟수 한 번만 증가, 옛 ID가 새 경기에 영향 없음, 종료 정리 중/종료 후 새 배정 없음. |
| T4 | 합류·휴식·복귀·귀가, 긴급 취소, 수동 변경, 코트 증감 | 대기 상태만 큐에 남고 복귀는 끝에 추가. A 즉시 귀가·C 휴식 예정이면 B·D만 돌아오고 완료 횟수 불변. 4명 이상일 때만 배정, 감축 예정 코트 배정 금지, 다른 코트 진행 경기 보호. |
| T5 | 실제 /exec, 관리자·다른 계정/로그아웃, 새로고침, 쓰기 실패 또는 연결 유실 | 관리자만 접근, 마지막 저장 상태 복구, 미확인 상태에서는 변경 차단, 경기 화면 구력·성별 미표시. 보강: 40명/8코트에서 한글·따옴표 등 이름을 포함한 실제 JSON 길이와 왕복 확인, 상한 초과는 기존 값 미변경. 지연 요청에서 저장이 먼저인 경우 복구에 반영, 복구가 먼저인 경우 옛 쓰기 거절, 늦은 콜백은 화면 덮어쓰기 금지. |

## 15. 배포 방법

1. 관리자 계정과 가상 명단 전용 파일을 지정한다. /dev와 /exec는 데이터 격리 수단이 아니다. 한 프로젝트로 두 URL을 가상 데이터로 먼저 점검한 후 서버의 시트 ID를 운영 파일로 전환하고, 그 뒤로는 같은 프로젝트의 /dev에서 변경하지 않는다. 후속 변경 테스트는 운영 시트에 접근하지 않는 테스트 프로젝트·파일에서 수행한다.
2. 편집기 Test deployments의 Web app에서 /dev를 확인한다. 편집 권한 있는 계정만 접근하며 가장 최근 저장 코드를 실행한다.
3. New deployment → Web app에서 관리자 본인만 접근(`MYSELF`), 배포자 권한 실행(`USER_DEPLOYING`)으로 버전 배포한다. /exec에서 관리자 성공·다른 계정 및 로그아웃 거절을 확인한다. 운영 시트 ID로 전환한 뒤 실명 입력 전에 관리자가 /exec를 다시 열어 의도한 운영 파일의 Players·Sessions 헤더를 읽을 수 있는지 확인한다. 어느 검사든 실패하면 현장 운영을 보류한다.
4. 업데이트는 승인 후 새 버전을 만들고 기존 배포를 편집해 운영 URL을 유지한다. 실제 운영 중은 시트 대상·배포 버전을 바꾸지 않는다. [Web Apps](https://developers.google.com/apps-script/guides/web) · [버전 배포](https://developers.google.com/apps-script/concepts/deployments)

## 16. 제외 범위

React/Next.js 및 별도 프론트엔드 프레임워크, 별도 서버/DB, 회원가입·사용자별 인증, 참가자별 접속·스마트폰 연동·별도 공지 화면, 단식·성별 매칭, 레이팅·급수·승패·점수·전적·순위, 구력 허용 차이 설정·파트너/상대 반복 방지·경기 횟수 가중치·전체 코트 최적화, 대규모 동시 처리, 오프라인 동기화·자동 재시도 큐, 복잡한 요청 이력·전역 revision·Advanced Sheets Service·자동 롤백·별도 백업, CI/CD·별도 테스트 프레임워크·부하 테스트·1,000회 이상 무작위 검증.

## 17. 기술적 리스크

| 검증 항목 | v0.3 요구 | 가능 여부와 위험 | 최소 해결책 | 출처 | 수정 필요 |
|---|---|---|---|---|---|
| 1. 웹 앱 실행·배포 | `doGet`, /dev 테스트, /exec 운영 | 가능. 최신 저장 코드와 운영 버전 혼동, 데이터 공유 위험. | /dev 가상 데이터, /exec 버전 관리. | [Web Apps](https://developers.google.com/apps-script/guides/web) · [Deployments](https://developers.google.com/apps-script/concepts/deployments) | 예: 절차. |
| 2. HTML Service | 단일 웹 화면 | 가능. IFRAME·외부 활성 콘텐츠 HTTPS 제한. | 외부 의존 없는 HTML/CSS/JS. | [HTML 제약](https://developers.google.com/apps-script/guides/html/restrictions) | 예: 환경 제약. |
| 3. `google.script.run` | 저장 후 화면 갱신 | 가능. 호출 순서 미보장, Date/DOM 등 제약. | 변경 하나씩, 양 콜백, JSON 호환 응답. | [Communication](https://developers.google.com/apps-script/guides/html/communication) · [RPC](https://developers.google.com/apps-script/guides/html/reference/run) | 예: 전송 규약. |
| 4. Sheets JSON·셀 크기 | 세션 전체 JSON 저장·크기 확인 | 조건부 가능. Excel 변환 50,000자를 직접 쓰기 한도로 단정할 수 없음. | 40,000 UTF-16 내부 상한, 최대 규모 왕복 및 초과 거부. | [Drive 한도](https://support.google.com/drive/answer/37603?hl=en) · [Range](https://developers.google.com/apps-script/reference/spreadsheet/range) | 예: 상한과 검증. |
| 5. 저장·화면 불일치 | 저장 성공 후 UI 반영 | 가능. RPC 성공과 저장 성공을 혼동하거나 부분 실패를 단정할 위험. | 후보 검증, 한 행 저장·flush 후 스냅샷, 불명 시 조회. | [SpreadsheetApp](https://developers.google.com/apps-script/reference/spreadsheet/spreadsheet-app) · [RPC](https://developers.google.com/apps-script/guides/html/reference/run) | 예: 성공 조건. |
| 6. LockService | 간단한 ScriptLock | 가능. 잠금 대기 실패, 외부 쓰기는 잠금 무시. | 최신 읽기부터 flush까지 잠금, finally 해제, 외부 쓰기 금지. | [LockService](https://developers.google.com/apps-script/reference/lock/lock-service) · [Lock](https://developers.google.com/apps-script/reference/lock/lock) | 예: 임계 구역. |
| 7. 경기 ID | 중복 종료 불가 | 가능. 코트 번호만 검사하면 후속 경기 종료 위험. | 대상 세션·코트·경기 일치 조건 및 번호 미재사용, T3 확인. | [Lock](https://developers.google.com/apps-script/reference/lock/lock) (검사·쓰기 직렬화) | 예: 키와 거절 조건. |
| 8. 연결·응답 유실 | 미확인, 변경 차단, 재조회 | 조건부 가능. 새로고침이 요청을 취소하지 않고 콜백 실종 가능. | 잠금으로 화면 식별값 교체, 지연 콜백 폐기, 수동 재선택. | [Communication](https://developers.google.com/apps-script/guides/html/communication) · [Properties](https://developers.google.com/apps-script/guides/properties) | 예: 복구 경계. |
| 9. 권한·개인정보 | 관리자 본인만, 가상 명단, 최소 표시 | 조건부 가능. 계정 정책·공유·수식 해석 위험. | 관리자 한정 배포, 시트 비공유, /exec 허용·거절, 안전한 이름 처리. | [Manifest](https://developers.google.com/apps-script/manifest/web-app-api-executable) · [Range](https://developers.google.com/apps-script/reference/spreadsheet/range) | 예: 출시 조건. |
| 10. 로컬·GitHub·GAS | 작은 파일 구조와 GAS 배포 | 가능, 로컬은 선택. V8은 Node가 아니고 clasp push는 원격 전체 교체. | 편집기 기본, 필요 시 clasp로 코드만 동기화, 배포 별도. | [V8](https://developers.google.com/apps-script/guides/v8-runtime) · [clasp](https://github.com/google/clasp) | 예: 선택 경로. |

**현장 운영 전 결정:** 배포와 시트 소유에 사용할 Google 계정(개인/Workspace 정책 확인), 실제 명단 보관기간·정리 책임자, 로컬/GitHub 협업 필요 여부. 40인 실측, 두 복구 순서, 실제 계정 권한, 이름 왕복은 문서 단계에서 통과 처리하지 않는다.

## 18. 기존 PRD 대비 변경사항

- **유지:** 단일 관리자/기기/탭, 두 시트, 4인 FIFO, 두 매칭 모드, 명단 재사용, 예정 상태, 취소/수동 변경/코트 증감, 진행 경기 보호, 새로고침 복구, T1~T5 및 기존 제외 범위.
- **명확화:** 종료 정리 중 기존 경기 처리, 동시 대기 복귀 순서, 신규 합류의 명단/모임 저장 구분, 경기 ID 검사, JSON 상한과 배포 접근 검증. 늦은 요청 차단용 화면 식별값 한 개만 추가한다.
- **설계 선택:** 서버 저장을 기준으로 삼고, 현장에서 검증 가능한 가장 작은 구조를 택한다. 결정 기준은 운영 부담, FIFO·중복 방지, 복구 신뢰성이다. **세션 한 행**은 복구가 단순한 대신 셀 한도를 검증해야 한다. **정규화된 여러 행**은 크기·개별 조회에 유리하나 모임 변경이 여러 쓰기에 걸쳐 MVP에서는 보류한다. 단순 잠금+재조회는 늦은 변경을 막지 못해 화면 식별값을 채택한다.
- 이번 단계는 문서 검증만 완료한다. 개발 착수는 별도 승인 뒤에만 진행한다.

## 19. Context7 및 공식 문서 출처

조회일: 2026-12-11. 네이티브 연결이 설치되지 않아 설정을 변경하지 않고 [Upstash 호스팅 Context7 MCP](https://github.com/upstash/context7/blob/master/docs/clients/codex.mdx)에 읽기 전용으로 접속했다. `resolve-library-id`로 Google Apps Script와 clasp를 식별한 뒤 아래 세 라이브러리에 `query-docs`를 호출했다. 인덱스에서 답을 주지 않은 수치와 접근 범위는 1차 문서로 대조했다.

| Context7 ID | 확인 범위 | Google·upstream 대조 |
|---|---|---|
| `/websites/developers_google_apps-script` | HTML IFRAME, `doGet`, /dev, 버전 배포, RPC 콜백·순서·데이터 제약, V8·매니페스트 | [Web Apps](https://developers.google.com/apps-script/guides/web) · [HTML Service](https://developers.google.com/apps-script/guides/html) · [HTML 제약](https://developers.google.com/apps-script/guides/html/restrictions) · [RPC](https://developers.google.com/apps-script/guides/html/reference/run) · [V8](https://developers.google.com/apps-script/guides/v8-runtime) |
| `/websites/developers_google_apps-script_reference` | 스프레드시트 텍스트 API, 잠금·flush, Script Properties. 직접 쓰기 셀 상한은 미확인. | [SpreadsheetApp](https://developers.google.com/apps-script/reference/spreadsheet/spreadsheet-app) · [Range](https://developers.google.com/apps-script/reference/spreadsheet/range) · [Lock](https://developers.google.com/apps-script/reference/lock/lock) · [Properties](https://developers.google.com/apps-script/guides/properties) · [Excel 변환 한도](https://support.google.com/drive/answer/37603?hl=en) |
| `/google/clasp` | 로그인·복제, push의 전체 교체, 배포 개념 | [공식 저장소](https://github.com/google/clasp) · [v3.5.0 패키지 매니페스트](https://github.com/google/clasp/blob/v3.5.0/package.json) · [Apps Script API 사용 설정](https://developers.google.com/apps-script/api/how-tos/enable) |

운영 접근은 [웹 앱 매니페스트](https://developers.google.com/apps-script/manifest/web-app-api-executable), HEAD와 버전 차이는 [버전 배포 가이드](https://developers.google.com/apps-script/concepts/deployments)를 기준으로 했다. 서비스 제한은 [Apps Script 할당량](https://developers.google.com/apps-script/guides/services/quotas)을 참조하되 실제 계정 환경을 검증한 것으로 보지 않는다.
