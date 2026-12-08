import type { ReactNode } from 'react';

import { Box } from '../box';
import { useIsWideLayout } from '../screen';

import {
  PANE_ASIDE_WIDTH_CLASSES,
  PANE_DETAIL_CLASSES,
  PANE_LIST_WIDTH_CLASSES,
  PANE_NARROW_ROOT_CLASSES,
  PANE_WIDE_ROOT_CLASSES,
} from './constants';
import type { PaneLayoutMobilePane } from './types';

export type PaneLayoutProps = {
  /** Customer aside, drawn to the right of the detail pane on wide layouts while isAsideOpen is true. */
  aside?: ReactNode;
  detail: ReactNode;
  /** Controls the aside on wide layouts only; the detail pane keeps its mount when this changes. */
  isAsideOpen?: boolean;
  list: ReactNode;
  /** The single pane shown on narrow layouts. */
  mobilePane: PaneLayoutMobilePane;
};

// Lays out the list, detail and optional aside side by side on wide layouts, and shows only mobilePane on narrow ones.
// The layout is chosen in JavaScript, so only one tree is mounted; the aside is never mounted on narrow layouts, where the caller shows a full-screen profile.
export function PaneLayout({
  aside,
  detail,
  isAsideOpen = false,
  list,
  mobilePane,
}: PaneLayoutProps) {
  const isWide = useIsWideLayout();

  if (!isWide) {
    return <Box className={PANE_NARROW_ROOT_CLASSES}>{mobilePane === 'list' ? list : detail}</Box>;
  }

  // The aside is the last child, so opening or closing it leaves the list and detail panes in place.
  return (
    <Box className={PANE_WIDE_ROOT_CLASSES}>
      <Box className={PANE_LIST_WIDTH_CLASSES}>{list}</Box>
      <Box className={PANE_DETAIL_CLASSES}>{detail}</Box>
      {isAsideOpen && aside != null ? (
        <Box className={PANE_ASIDE_WIDTH_CLASSES}>{aside}</Box>
      ) : null}
    </Box>
  );
}
