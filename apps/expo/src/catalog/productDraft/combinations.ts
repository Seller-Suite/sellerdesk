import { catalogOptionInputSchema, labelForVariant, normalizeCatalogOption } from '@repo/contracts';

import {
  DEFAULT_ROW_KEY,
  PRODUCT_OPTIONS_MAX,
  PRODUCT_VARIANTS_MAX,
  ROW_KEY_SEPARATOR,
} from './constants';
import type { ActiveOption, ProductDraft, ResolvedVariants, VariantRow } from './types';

const optionNameSchema = catalogOptionInputSchema.shape.name;
const optionValueSchema = catalogOptionInputSchema.shape.value;

/**
 * Keeps the options that can make variants: a valid unique name and at least one valid unique value.
 * Duplicates keep their first occurrence; the validator reports the rest.
 */
export function getActiveOptions(draft: ProductDraft): ActiveOption[] {
  const seenNames = new Set<string>();
  const active: ActiveOption[] = [];
  for (const option of draft.options.slice(0, PRODUCT_OPTIONS_MAX)) {
    const name = optionNameSchema.safeParse(option.name);
    if (!name.success) continue;
    const normalizedName = normalizeCatalogOption(name.data);
    if (seenNames.has(normalizedName)) continue;
    seenNames.add(normalizedName);

    const seenValues = new Set<string>();
    const values: ActiveOption['values'] = [];
    for (const value of option.values) {
      const parsed = optionValueSchema.safeParse(value.text);
      if (!parsed.success) continue;
      const normalizedValue = normalizeCatalogOption(parsed.data);
      if (seenValues.has(normalizedValue)) continue;
      seenValues.add(normalizedValue);
      values.push({ id: value.id, text: parsed.data });
    }
    if (values.length > 0) active.push({ optionId: option.id, name: name.data, values });
  }
  return active;
}

/** Counts the combinations, stopping as soon as the limit is passed so a huge product never gets enumerated. */
function countCombinationsWithinLimit(active: ActiveOption[]): number | undefined {
  let count = 1;
  for (const option of active) {
    count *= option.values.length;
    if (count > PRODUCT_VARIANTS_MAX) return undefined;
  }
  return count;
}

/** Builds one row from a chosen value for every active option. */
function buildRow(active: ActiveOption[], valueIndexes: number[]): VariantRow {
  const selections = active.map((option, position) => {
    const value = option.values[valueIndexes[position]!]!;
    return { optionId: option.optionId, name: option.name, valueId: value.id, text: value.text };
  });
  const options = selections.map((selection) => ({ name: selection.name, value: selection.text }));
  return {
    key: selections
      .map((selection) => selection.valueId)
      .sort()
      .join(ROW_KEY_SEPARATOR),
    displayLabel: selections.map((selection) => selection.text).join(' / '),
    accessibleLabel: selections
      .map((selection) => `${selection.name}: ${selection.text}`)
      .join(', '),
    serverLabel: labelForVariant({ options })!,
    options,
  };
}

/**
 * Resolves the draft into the variant rows it describes: one default row for a simple product, otherwise
 * every combination of the active options. A row's key is its set of value ids, so it survives renames.
 */
export function resolveVariants(draft: ProductDraft): ResolvedVariants {
  const active = getActiveOptions(draft);
  if (active.length === 0) {
    const defaultRow: VariantRow = {
      key: DEFAULT_ROW_KEY,
      displayLabel: 'Default variant',
      accessibleLabel: 'Default variant',
      serverLabel: '',
      options: [],
    };
    return { active, rows: [defaultRow], overLimit: false };
  }
  const count = countCombinationsWithinLimit(active);
  if (count === undefined) return { active, rows: [], overLimit: true };

  const rows: VariantRow[] = [];
  const valueIndexes = active.map(() => 0);
  for (let produced = 0; produced < count; produced += 1) {
    rows.push(buildRow(active, valueIndexes));
    // Advance like an odometer, last option fastest, so rows read in the order the seller entered them.
    for (let position = active.length - 1; position >= 0; position -= 1) {
      valueIndexes[position] = valueIndexes[position]! + 1;
      if (valueIndexes[position]! < active[position]!.values.length) break;
      valueIndexes[position] = 0;
    }
  }
  return { active, rows, overLimit: false };
}
