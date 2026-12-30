import { resolveVariants } from './combinations';
import { OPTION_VALUES_MAX, PRODUCT_OPTIONS_MAX, ROW_KEY_SEPARATOR } from './constants';
import type {
  ProductDraft,
  ProductDraftAction,
  ProductOptionDraft,
  VariantRowFields,
} from './types';
import { getRowFields, hasEnteredRowFields, isBlank } from './utils';

/** A new draft is a simple product: no options, so one default variant. */
export function createEmptyProductDraft(): ProductDraft {
  return {
    name: '',
    description: '',
    category: '',
    options: [],
    rowFields: {},
    removedOptions: [],
    removedValues: [],
    nextId: 1,
  };
}

/** Another option fits while the product is under the option limit. */
export function canAddOption(draft: ProductDraft): boolean {
  return draft.options.length < PRODUCT_OPTIONS_MAX;
}

/** Another value fits while the option is under the per-option draft limit. */
export function canAddValue(draft: ProductDraft, optionId: string): boolean {
  const option = draft.options.find((candidate) => candidate.id === optionId);
  return option !== undefined && option.values.length < OPTION_VALUES_MAX;
}

/** Tells whether an option holds anything worth offering back after it is removed. */
function hasEnteredContent(option: ProductOptionDraft): boolean {
  return !isBlank(option.name) || option.values.some((value) => !isBlank(value.text));
}

/** Replaces one option by id, leaving every other option untouched. */
function updateOption(
  draft: ProductDraft,
  optionId: string,
  update: (option: ProductOptionDraft) => ProductOptionDraft
): ProductDraft {
  const option = draft.options.find((candidate) => candidate.id === optionId);
  if (!option) return draft;
  const updated = update(option);
  if (updated === option) return draft;
  return {
    ...draft,
    options: draft.options.map((candidate) => (candidate.id === optionId ? updated : candidate)),
  };
}

/** IDs are monotonically assigned by the reducer, so undo restores the same display and request order. */
function restoreInCreationOrder<T extends { id: string }>(active: T[], restored: T): T[] {
  return [...active, restored].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

/** Even a cleared value can still own a hidden row with seller-entered details. */
function valueHasRowDetails(draft: ProductDraft, valueId: string): boolean {
  return Object.entries(draft.rowFields).some(
    ([key, fields]) => key.split(ROW_KEY_SEPARATOR).includes(valueId) && hasEnteredRowFields(fields)
  );
}

/** Save a value in the units it was entered, not the next discount type's units. */
function mergeRowFields(
  fields: VariantRowFields,
  patch: Partial<Omit<VariantRowFields, 'discountEntries'>>
): VariantRowFields {
  if (patch.discountKind === undefined || patch.discountKind === fields.discountKind) {
    return { ...fields, ...patch };
  }
  const entries = { ...fields.discountEntries };
  if (fields.discountKind !== 'none') entries[fields.discountKind] = fields.discountValue;
  const next = patch.discountKind;
  return {
    ...fields,
    ...patch,
    discountEntries: entries,
    discountValue: patch.discountValue ?? (next === 'none' ? '' : (entries[next] ?? '')),
  };
}

/**
 * Applies one editor action. Removals only set content aside: option, value and row entries stay in the draft
 * so a restore brings back exactly what was typed. Actions that would break a limit return the draft unchanged.
 */
export function productDraftReducer(draft: ProductDraft, action: ProductDraftAction): ProductDraft {
  switch (action.type) {
    case 'setProductField':
      return { ...draft, [action.field]: action.value };

    case 'addOption': {
      if (!canAddOption(draft)) return draft;
      const option: ProductOptionDraft = {
        id: `o${draft.nextId}`,
        name: '',
        values: [{ id: `v${draft.nextId + 1}`, text: '' }],
      };
      return { ...draft, options: [...draft.options, option], nextId: draft.nextId + 2 };
    }

    case 'renameOption':
      return updateOption(draft, action.optionId, (option) => ({ ...option, name: action.name }));

    case 'removeOption': {
      const option = draft.options.find((candidate) => candidate.id === action.optionId);
      if (!option) return draft;
      return {
        ...draft,
        options: draft.options.filter((candidate) => candidate.id !== action.optionId),
        removedOptions:
          hasEnteredContent(option) ||
          option.values.some((value) => valueHasRowDetails(draft, value.id)) ||
          draft.removedValues.some((removed) => removed.optionId === option.id)
            ? [...draft.removedOptions, option]
            : draft.removedOptions,
      };
    }

    case 'restoreOption': {
      const option = draft.removedOptions.find((candidate) => candidate.id === action.optionId);
      if (!option || !canAddOption(draft)) return draft;
      return {
        ...draft,
        options: restoreInCreationOrder(draft.options, option),
        removedOptions: draft.removedOptions.filter(
          (candidate) => candidate.id !== action.optionId
        ),
      };
    }

    case 'addValue': {
      if (!canAddValue(draft, action.optionId)) return draft;
      return {
        ...updateOption(draft, action.optionId, (option) => ({
          ...option,
          values: [...option.values, { id: `v${draft.nextId}`, text: '' }],
        })),
        nextId: draft.nextId + 1,
      };
    }

    case 'setValueText':
      return updateOption(draft, action.optionId, (option) => {
        if (!option.values.some((value) => value.id === action.valueId)) return option;
        return {
          ...option,
          values: option.values.map((value) =>
            value.id === action.valueId ? { ...value, text: action.text } : value
          ),
        };
      });

    case 'removeValue': {
      const option = draft.options.find((candidate) => candidate.id === action.optionId);
      const value = option?.values.find((candidate) => candidate.id === action.valueId);
      if (!option || !value) return draft;
      return {
        ...updateOption(draft, action.optionId, (current) => ({
          ...current,
          values: current.values.filter((candidate) => candidate.id !== action.valueId),
        })),
        removedValues:
          isBlank(value.text) && !valueHasRowDetails(draft, value.id)
            ? draft.removedValues
            : [...draft.removedValues, { optionId: action.optionId, value }],
      };
    }

    case 'restoreValue': {
      const removed = draft.removedValues.find(
        (candidate) =>
          candidate.optionId === action.optionId && candidate.value.id === action.valueId
      );
      if (!removed || !canAddValue(draft, action.optionId)) return draft;
      return {
        ...updateOption(draft, action.optionId, (option) => ({
          ...option,
          values: restoreInCreationOrder(option.values, removed.value),
        })),
        removedValues: draft.removedValues.filter((candidate) => candidate !== removed),
      };
    }

    case 'setRowFields': {
      // A callback from a removed/hidden row must not overwrite preserved details.
      if (!resolveVariants(draft).rows.some((row) => row.key === action.rowKey)) return draft;
      const fields = getRowFields(draft, action.rowKey);
      if (
        action.expectedDiscountKind !== undefined &&
        action.expectedDiscountKind !== fields.discountKind
      )
        return draft;
      return {
        ...draft,
        rowFields: {
          ...draft.rowFields,
          [action.rowKey]: mergeRowFields(fields, action.patch),
        },
      };
    }
  }
}
