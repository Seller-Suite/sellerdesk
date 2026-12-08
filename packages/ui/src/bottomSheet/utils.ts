import { BOTTOM_SHEET_MAX_HEIGHT_RATIO } from './constants';

// Returns the tallest the whole sheet may be for a window height: a share of the window, rounded to whole points.
export function resolveBottomSheetMaxHeight(windowHeight: number): number {
  return Math.round(windowHeight * BOTTOM_SHEET_MAX_HEIGHT_RATIO);
}
