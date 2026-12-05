import { SELECT_PANEL_GAP, SELECT_VIEWPORT_INSET } from './constants';

// Uses the space below first, then opens above if the list will fit better there.
export function getSelectPanelPlacement(
  anchor: Pick<DOMRect, 'top' | 'bottom'>,
  viewportHeight: number,
  panelHeight: number
) {
  const clearance = SELECT_PANEL_GAP + SELECT_VIEWPORT_INSET;
  const below = viewportHeight - anchor.bottom - clearance;
  const above = anchor.top - clearance;
  const opensAbove = below < panelHeight && above > below;

  return { opensAbove, maxHeight: Math.max(0, opensAbove ? above : below) };
}

// Keeps the active row visible without scrolling the form or moving keyboard focus.
export function revealSelectRow(list: HTMLElement | null, row: HTMLElement | null) {
  if (
    typeof list?.getBoundingClientRect !== 'function' ||
    typeof row?.getBoundingClientRect !== 'function'
  )
    return;
  const listRect = list.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  if (rowRect.top < listRect.top) list.scrollTop += rowRect.top - listRect.top;
  else if (rowRect.bottom > listRect.bottom) list.scrollTop += rowRect.bottom - listRect.bottom;
}
