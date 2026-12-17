# P7 manual checklist — board layout, court drawing, partial rendering

Unit tests (`tests/unit/board.test.js`) cover the pure parts: layout mode per court count
(1/4/5/8), court ratio 13.4 × 6.1 and its CSS variables, `diffBoard`, `courtModel`, and the
generated version label. The items below need a real browser: the repo has no DOM library, so
DOM partial rendering and CSS layout are **not** covered by automated tests.

Open `app.html` (Preview deploy or local), log in to a test club, start a session with the
court counts below. Use browser devtools device mode for each viewport.

## Screenshots to capture

| Viewport  | 4 courts | 5 courts | 8 courts |
|-----------|----------|----------|----------|
| 360×640   | [ ]      | [ ]      | [ ]      |
| 768×1024  | [ ]      | [ ]      | [ ]      |
| 1280×800  | [ ]      | [ ]      | [ ]      |

For each screenshot check:

- [ ] Title and header read **MintonMatch**.
- [ ] 4 courts: club name, operating info, courts, notices stay fixed at the top (notices at the
      bottom of that area); scrolling moves only the roster below.
- [ ] 5 and 8 courts: screen is split 50:50 with a thick divider; each half scrolls on its own;
      no drag handle.
- [ ] Each court is a floor-coloured rectangle with white lines and a centre net, in the
      13.4 : 6.1 ratio; on 360×640 margins and the drawing shrink first and player names stay readable.
- [ ] Footer bottom-right shows `Ver 2.0.0` (from package.json via `public/shared/version.js`).
- [ ] The last roster button (로그아웃) is reachable and not covered by the footer.

## Partial rendering (no automated DOM test)

Today `renderBoard(state)` runs on every bootstrap fetch (login and each offline→online
recovery). The session command queue is not wired to the screen yet; when it is, its `onChange`
should call `renderBoard`. To trigger an update now: change the session from another tab, then
toggle devtools Network offline → online on this tab.

- [ ] Type a name in 이름 검색, then trigger a session update (another tab or a command): the
      search value and the filtered list stay as typed.
- [ ] Scroll the roster (and, in split mode, the board half) partway, trigger an update: both
      scroll positions stay put.
- [ ] In devtools Elements, an update flashes only the changed court / participant / notice nodes.
- [ ] Completing a match replaces its notice; at most two notices are shown (6-6).
