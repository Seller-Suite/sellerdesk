import {
  calculateCatalogSalePrice,
  catalogOptionInputSchema,
  createProductInputSchema,
  createVariantInputSchema,
  normalizeCatalogOption,
  ORDER_TEXT_MAX_LENGTH,
  type CatalogDiscount,
} from '@repo/contracts';

import { resolveVariants } from './combinations';
import { DRAFT_MESSAGES, PRODUCT_OPTIONS_MAX } from './constants';
import type {
  CreateProductBody,
  CreateVariantBody,
  DraftEvaluation,
  DraftIssue,
  ProductDraft,
  VariantRowFields,
} from './types';
import {
  getRowFields,
  ISSUE_TARGETS,
  isBlank,
  parseDiscount,
  parseMajorUnitsToMinor,
} from './utils';

const optionNameSchema = catalogOptionInputSchema.shape.name;
const optionValueSchema = catalogOptionInputSchema.shape.value;

type TextValidator = {
  safeParse: (value: string) => { success: true; data: string } | { success: false };
};

type IssueSink = (target: string, message: string, immediate: boolean) => void;

/** Checks a required single-line product text; returns the trimmed text when it is usable. */
function checkProductText(
  text: string,
  schema: TextValidator,
  required: boolean,
  target: string,
  messages: { required?: string; invalid: string },
  report: IssueSink
): string | undefined {
  const trimmed = text.trim();
  if (trimmed === '') {
    if (required && messages.required) report(target, messages.required, false);
    return undefined;
  }
  const parsed = schema.safeParse(trimmed);
  if (!parsed.success) {
    report(target, messages.invalid, true);
    return undefined;
  }
  return parsed.data;
}

/** Reports problems with the option names and values the seller entered, mirroring the contract's rules. */
function checkOptions(draft: ProductDraft, report: IssueSink): void {
  if (draft.options.length > PRODUCT_OPTIONS_MAX) {
    report(ISSUE_TARGETS.options, DRAFT_MESSAGES.OPTIONS_TOO_MANY, true);
  }
  const seenNames = new Set<string>();
  for (const option of draft.options) {
    const nameTarget = ISSUE_TARGETS.optionName(option.id);
    if (isBlank(option.name)) {
      report(nameTarget, DRAFT_MESSAGES.OPTION_NAME_REQUIRED, false);
    } else {
      const name = optionNameSchema.safeParse(option.name);
      if (!name.success) {
        report(nameTarget, DRAFT_MESSAGES.OPTION_NAME_INVALID, true);
      } else {
        const normalized = normalizeCatalogOption(name.data);
        if (seenNames.has(normalized)) {
          report(nameTarget, DRAFT_MESSAGES.OPTION_NAME_DUPLICATE, true);
        }
        seenNames.add(normalized);
      }
    }

    if (option.values.length === 0) {
      report(ISSUE_TARGETS.optionValues(option.id), DRAFT_MESSAGES.OPTION_VALUES_REQUIRED, false);
    }
    const seenValues = new Set<string>();
    for (const value of option.values) {
      const valueTarget = ISSUE_TARGETS.value(value.id);
      if (isBlank(value.text)) {
        report(valueTarget, DRAFT_MESSAGES.VALUE_REQUIRED, false);
        continue;
      }
      const parsed = optionValueSchema.safeParse(value.text);
      if (!parsed.success) {
        report(valueTarget, DRAFT_MESSAGES.VALUE_INVALID, true);
        continue;
      }
      const normalized = normalizeCatalogOption(parsed.data);
      if (seenValues.has(normalized)) report(valueTarget, DRAFT_MESSAGES.VALUE_DUPLICATE, true);
      seenValues.add(normalized);
    }
  }
}

/** Reads a row's discount into the contract shape; reports and returns undefined when it cannot be used. */
function checkDiscount(
  fields: VariantRowFields,
  regularPriceMinor: number | undefined,
  target: string,
  report: IssueSink
): { discount?: CatalogDiscount; valid: boolean } {
  if (fields.discountKind === 'none') return { valid: true };
  if (isBlank(fields.discountValue)) {
    report(target, DRAFT_MESSAGES.DISCOUNT_REQUIRED, false);
    return { valid: false };
  }
  const discount = parseDiscount(fields);
  if (discount === undefined) {
    const message =
      fields.discountKind === 'flat'
        ? DRAFT_MESSAGES.DISCOUNT_FLAT_INVALID
        : DRAFT_MESSAGES.DISCOUNT_PERCENT_INVALID;
    report(target, message, true);
    return { valid: false };
  }
  if (regularPriceMinor !== undefined) {
    try {
      calculateCatalogSalePrice(regularPriceMinor, discount);
    } catch {
      report(target, DRAFT_MESSAGES.DISCOUNT_TOO_LARGE, true);
      return { valid: false };
    }
  }
  return { discount, valid: true };
}

/**
 * Checks the whole draft against the shared catalog limits and the create-product rules, and builds the
 * strict request body when nothing is wrong. Prices are only parsed here; the server computes the real ones.
 */
export function evaluateProductDraft(draft: ProductDraft): DraftEvaluation {
  const issues: DraftIssue[] = [];
  const report: IssueSink = (target, message, immediate) => {
    issues.push({ target, message, immediate });
  };

  const name = checkProductText(
    draft.name,
    createProductInputSchema.shape.name,
    true,
    ISSUE_TARGETS.productField('name'),
    { required: DRAFT_MESSAGES.NAME_REQUIRED, invalid: DRAFT_MESSAGES.NAME_INVALID },
    report
  );
  const description = checkProductText(
    draft.description,
    createProductInputSchema.shape.description.unwrap(),
    false,
    ISSUE_TARGETS.productField('description'),
    { invalid: DRAFT_MESSAGES.DESCRIPTION_INVALID },
    report
  );
  const category = checkProductText(
    draft.category,
    createProductInputSchema.shape.category.unwrap(),
    false,
    ISSUE_TARGETS.productField('category'),
    { invalid: DRAFT_MESSAGES.CATEGORY_INVALID },
    report
  );

  checkOptions(draft, report);
  const resolved = resolveVariants(draft);
  if (resolved.overLimit) report(ISSUE_TARGETS.variants, DRAFT_MESSAGES.VARIANTS_TOO_MANY, true);

  const variants: CreateVariantBody[] = [];
  const seenSkus = new Set<string>();
  const seenLabels = new Set<string>();
  for (const row of resolved.rows) {
    const fields = getRowFields(draft, row.key);

    const sku = fields.sku.trim();
    let skuForBody: string | undefined;
    if (sku !== '') {
      const skuTarget = ISSUE_TARGETS.rowField(row.key, 'sku');
      if (!createVariantInputSchema.shape.sku.unwrap().safeParse(sku).success) {
        report(skuTarget, DRAFT_MESSAGES.SKU_INVALID, true);
      } else if (seenSkus.has(sku)) {
        report(skuTarget, DRAFT_MESSAGES.SKU_DUPLICATE, true);
      } else {
        skuForBody = sku;
      }
      seenSkus.add(sku);
    }

    const priceTarget = ISSUE_TARGETS.rowField(row.key, 'regularPrice');
    let regularPriceMinor: number | undefined;
    if (isBlank(fields.regularPrice)) {
      report(priceTarget, DRAFT_MESSAGES.PRICE_REQUIRED, false);
    } else {
      regularPriceMinor = parseMajorUnitsToMinor(fields.regularPrice);
      if (regularPriceMinor === undefined) {
        report(priceTarget, DRAFT_MESSAGES.PRICE_INVALID, true);
      }
    }

    const { discount, valid: discountValid } = checkDiscount(
      fields,
      regularPriceMinor,
      ISSUE_TARGETS.rowField(row.key, 'discount'),
      report
    );

    if (row.options.length > 0) {
      const labelTarget = ISSUE_TARGETS.rowField(row.key, 'label');
      const labelKey = row.serverLabel.toLowerCase();
      if (row.serverLabel.length > ORDER_TEXT_MAX_LENGTH) {
        report(labelTarget, DRAFT_MESSAGES.LABEL_TOO_LONG, true);
      } else if (resolved.rows.length > 1 && seenLabels.has(labelKey)) {
        report(labelTarget, DRAFT_MESSAGES.LABEL_DUPLICATE, true);
      }
      seenLabels.add(labelKey);
    }

    if (regularPriceMinor !== undefined && discountValid) {
      variants.push({
        ...(skuForBody === undefined ? {} : { sku: skuForBody }),
        regularPriceMinor,
        ...(discount === undefined ? {} : { discount }),
        ...(row.options.length === 0 ? {} : { options: row.options }),
      });
    }
  }

  if (issues.length > 0 || name === undefined) return { issues };
  const body: CreateProductBody = {
    name,
    ...(description === undefined ? {} : { description }),
    ...(category === undefined ? {} : { category }),
    variants,
  };
  // UI issues are helpful and field-specific, but the actual create contract is the final authority.
  if (!createProductInputSchema.safeParse(body).success) {
    report(ISSUE_TARGETS.variants, DRAFT_MESSAGES.CONTRACT_INVALID, true);
    return { issues };
  }
  return { issues, body };
}
