import type { CatalogVariantsPage } from '@repo/api-client';

import type { OrderWorkspaceScope } from '../../types';

/** A validated variant from the active, tenant-scoped catalog result, including actual available stock. */
export type ProductPickerVariant = CatalogVariantsPage['items'][number];

/** The chosen variant's real ID and the server-provided snapshot; the draft owner handles quantities. */
export type ProductPickerSelection = {
  variantId: string;
  variant: ProductPickerVariant;
};

export type ManualOrderProductPickerProps = {
  workspace: OrderWorkspaceScope;
  onSelect: (selection: ProductPickerSelection) => void;
  onAccessLost?: () => void;
};
