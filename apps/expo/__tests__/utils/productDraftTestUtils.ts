import { createEmptyProductDraft, productDraftReducer } from '@/catalog/productDraft/draftModel';
import type { ProductDraft, ProductDraftAction } from '@/catalog/productDraft/types';

/** Applies actions in order, starting from an empty simple-product draft unless one is given. */
export function applyDraftActions(
  actions: ProductDraftAction[],
  start: ProductDraft = createEmptyProductDraft()
): ProductDraft {
  return actions.reduce(productDraftReducer, start);
}

/** Builds a draft with the given options and values through the real reducer, so ids are the real ones. */
export function draftWithOptions(
  options: { name: string; values: string[] }[],
  start: ProductDraft = createEmptyProductDraft()
): ProductDraft {
  let draft = start;
  for (const option of options) {
    draft = productDraftReducer(draft, { type: 'addOption' });
    const created = draft.options.at(-1)!;
    draft = productDraftReducer(draft, {
      type: 'renameOption',
      optionId: created.id,
      name: option.name,
    });
    option.values.forEach((text, index) => {
      if (index > 0) draft = productDraftReducer(draft, { type: 'addValue', optionId: created.id });
      const current = draft.options.find((candidate) => candidate.id === created.id)!;
      draft = productDraftReducer(draft, {
        type: 'setValueText',
        optionId: created.id,
        valueId: current.values[index]!.id,
        text,
      });
    });
  }
  return draft;
}

/** Fills the product name so a draft can produce a request body. */
export function namedDraft(draft: ProductDraft, name = 'TEST-ONLY Product'): ProductDraft {
  return productDraftReducer(draft, { type: 'setProductField', field: 'name', value: name });
}
