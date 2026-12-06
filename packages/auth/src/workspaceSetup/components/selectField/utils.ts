import { SELECT_MIN_BELOW_HEIGHT, SELECT_PANEL_GAP, SELECT_VIEWPORT_INSET } from './constants';

// Prefers opening below when there is room for search and a usable number of rows.
export function getSelectPanelPlacement(
  anchor: Pick<DOMRect, 'top' | 'bottom'>,
  viewportHeight: number,
  panelHeight: number
) {
  const clearance = SELECT_PANEL_GAP + SELECT_VIEWPORT_INSET;
  const below = viewportHeight - anchor.bottom - clearance;
  const above = anchor.top - clearance;
  const opensAbove = below < Math.min(panelHeight, SELECT_MIN_BELOW_HEIGHT) && above > below;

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

// Listens before controls can stop propagation, and keeps clicks and focus inside the select open.
export function subscribeToSelectDismissal(anchor: HTMLElement, onDismiss: () => void) {
  const document = anchor.ownerDocument;

  // Checks the event path so clicks on nested input and option elements count as inside.
  function dismissOutside(event: Event) {
    if (!event.composedPath().includes(anchor)) onDismiss();
  }

  document.addEventListener('pointerdown', dismissOutside, true);
  document.addEventListener('focusin', dismissOutside, true);
  return () => {
    document.removeEventListener('pointerdown', dismissOutside, true);
    document.removeEventListener('focusin', dismissOutside, true);
  };
}
