import type { CatalogVariantsPage } from '@repo/api-client';
import type { CreateManualOrderInput } from '@repo/contracts';
import type { ReactNode } from 'react';

import type { OrderWorkspaceScope } from '../../types';

/** A validated active catalog variant, with the server's reported stock, price and version. */
export type DraftCatalogVariant = CatalogVariantsPage['items'][number];

/** Structurally matches the product picker's selection, without coupling the independent slices. */
export type DraftVariantSelection = { variantId: string; variant: DraftCatalogVariant };

/** Text is editable (including an incomplete value); only a validated number enters line inputs. */
export type DraftOrderLine = {
  variantId: string;
  variant: DraftCatalogVariant;
  quantityText: string;
};

export type DraftOrderLinesState = {
  lines: readonly DraftOrderLine[];
  notice: string | null;
};

export type DraftOrderLinesAction =
  | { type: 'select'; selection: unknown }
  | { type: 'refresh'; selection: unknown }
  | { type: 'quantity'; variantId: string; text: string }
  | { type: 'remove'; variantId: string }
  | { type: 'reset' };

/** Last-known stock warnings are advisory; they are not a reservation or a server stock check. */
export type DraftStockWarning = { variantId: string; quantity: number; available: number };

export type DraftLineProjection =
  | { ok: true; lines: CreateManualOrderInput['lines']; stockWarnings: DraftStockWarning[] }
  | { ok: false; errors: Record<string, string>; stockWarnings: DraftStockWarning[] };

export type DraftOrderLinesController = {
  state: DraftOrderLinesState;
  projection: DraftLineProjection;
  select: (selection: DraftVariantSelection) => void;
  refresh: (selection: DraftVariantSelection) => void;
  changeQuantity: (variantId: string, text: string) => void;
  remove: (variantId: string) => void;
  reset: () => void;
};

export type ManualOrderLinesSessionProps = {
  workspace: OrderWorkspaceScope;
  open: boolean;
  children: (controller: DraftOrderLinesController) => ReactNode;
};
