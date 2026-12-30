import type { CatalogOptionInput, CreateProductInput, CreateVariantInput } from '@repo/contracts';

export type DiscountKind = 'none' | 'flat' | 'percent';

/** What a seller typed for one variant, kept as text so partial input is never rewritten. */
export type VariantRowFields = {
  sku: string;
  regularPrice: string;
  discountKind: DiscountKind;
  discountValue: string;
  /** Independent draft values avoid reinterpreting amounts as percentages when switching kind. */
  discountEntries?: Partial<Record<Exclude<DiscountKind, 'none'>, string>>;
};

export type OptionValueDraft = { id: string; text: string };

export type ProductOptionDraft = { id: string; name: string; values: OptionValueDraft[] };

export type RemovedValueDraft = { optionId: string; value: OptionValueDraft };

/**
 * The whole editable product. Option and value ids are local and stable across renames, so a variant's
 * entered fields follow the combination of value ids rather than its current text.
 */
export type ProductDraft = {
  name: string;
  description: string;
  category: string;
  options: ProductOptionDraft[];
  /** Entered fields by row key. Entries are kept when their combination disappears so a restore brings them back. */
  rowFields: Record<string, VariantRowFields>;
  removedOptions: ProductOptionDraft[];
  removedValues: RemovedValueDraft[];
  nextId: number;
};

export type ProductDraftAction =
  | { type: 'setProductField'; field: 'name' | 'description' | 'category'; value: string }
  | { type: 'addOption' }
  | { type: 'renameOption'; optionId: string; name: string }
  | { type: 'removeOption'; optionId: string }
  | { type: 'restoreOption'; optionId: string }
  | { type: 'addValue'; optionId: string }
  | { type: 'setValueText'; optionId: string; valueId: string; text: string }
  | { type: 'removeValue'; optionId: string; valueId: string }
  | { type: 'restoreValue'; optionId: string; valueId: string }
  | {
      type: 'setRowFields';
      rowKey: string;
      patch: Partial<Omit<VariantRowFields, 'discountEntries'>>;
      expectedDiscountKind?: DiscountKind;
    };

/** One option that is complete enough to take part in variant combinations. */
export type ActiveOption = {
  optionId: string;
  name: string;
  values: { id: string; text: string }[];
};

/** One row of the variant grid: a simple product's default row or one option-value combination. */
export type VariantRow = {
  key: string;
  /** The values in option order, for display. */
  displayLabel: string;
  /** Option names with their values, for assistive technology. */
  accessibleLabel: string;
  /** The label the server derives from the options: sorted by normalized name, for validation only. */
  serverLabel: string;
  options: CatalogOptionInput[];
};

export type ResolvedVariants = {
  active: ActiveOption[];
  rows: VariantRow[];
  /** True when the options would make more variants than allowed; no rows are generated then. */
  overLimit: boolean;
};

/** An entry the editor can show next to a field. `immediate` issues show while typing; the rest wait for a submit attempt. */
export type DraftIssue = {
  target: string;
  message: string;
  immediate: boolean;
};

/** The draft sends only its editable subset of the shared create contract. */
export type CreateVariantBody = Pick<CreateVariantInput, 'sku' | 'discount' | 'options'> & {
  regularPriceMinor: number;
};
export type CreateProductBody = Pick<CreateProductInput, 'name' | 'description' | 'category'> & {
  variants: CreateVariantBody[];
};

export type DraftEvaluation = {
  issues: DraftIssue[];
  /** Present only when there are no issues. */
  body?: CreateProductBody;
};
