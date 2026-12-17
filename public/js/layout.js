// Board layout rules (PRD 3, plan P7). Pure: no DOM.
//   - up to 4 courts: 'fixed-top' — club name, operating info, courts and notices stay in a fixed
//     top area; only the roster below scrolls.
//   - 5 or more courts: 'split' — fixed 50:50 split, each half scrolls on its own (overflow-y:auto).

export const FIXED_TOP_MAX_COURTS = 4;

// Real badminton court: 13.4 m long, 6.1 m wide (drawn lying on its long side).
export const COURT_LENGTH_M = 13.4;
export const COURT_WIDTH_M = 6.1;

export function layoutModeForCourts(courtCount) {
  return courtCount > FIXED_TOP_MAX_COURTS ? 'split' : 'fixed-top';
}

export function courtAspect() {
  return { width: COURT_LENGTH_M, height: COURT_WIDTH_M, ratio: COURT_LENGTH_M / COURT_WIDTH_M };
}

// CSS custom properties for a court drawn `widthPx` wide; the height follows the real ratio.
export function courtCssVars(widthPx) {
  const { width, height } = courtAspect();
  const heightPx = Math.round((widthPx * height / width) * 100) / 100;
  return {
    '--court-aspect': `${width} / ${height}`,
    '--court-width': `${widthPx}px`,
    '--court-height': `${heightPx}px`,
  };
}
