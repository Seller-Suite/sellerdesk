import {
  catalogVariantDetailsSchema,
  normalizeCatalogOption,
  type CatalogOptionSelection,
  type CatalogVariantDetails,
} from '@repo/contracts';
import {
  catalogOptionNames,
  catalogOptionValues,
  catalogVariantDetails,
  catalogVariantOptions,
  type Database,
} from '@repo/database';
import { and, asc, eq, inArray, or } from 'drizzle-orm';

import { salePriceForVariant, sortedOptionInputs, type CreateProductInput } from './schema';
import type { Tx } from './types';

type Reader = Tx | Database;

/**
 * Resolve the whole draft in bounded batches. Names and values are inserted in canonical order,
 * so concurrent products share dictionary entries without N+1 requests or reverse-order locks.
 */
async function resolveOptions(tx: Tx, workspaceId: string, input: CreateProductInput) {
  const requested = new Map<string, { name: string; values: Map<string, string> }>();
  for (const variant of input.variants) {
    for (const option of sortedOptionInputs(variant)) {
      const key = normalizeCatalogOption(option.name);
      const name = requested.get(key) ?? { name: option.name, values: new Map<string, string>() };
      const valueKey = normalizeCatalogOption(option.value);
      if (!name.values.has(valueKey)) name.values.set(valueKey, option.value);
      requested.set(key, name);
    }
  }
  const selections = new Map<string, Map<string, CatalogOptionSelection>>();
  if (!requested.size) return selections;

  const keys = [...requested.keys()].sort();
  await tx
    .insert(catalogOptionNames)
    .values(
      keys.map((key) => ({
        workspaceId,
        name: requested.get(key)!.name,
        normalizedName: key,
      }))
    )
    .onConflictDoNothing({
      target: [catalogOptionNames.workspaceId, catalogOptionNames.normalizedName],
    });
  const nameRows = await tx
    .select()
    .from(catalogOptionNames)
    .where(
      and(
        eq(catalogOptionNames.workspaceId, workspaceId),
        inArray(catalogOptionNames.normalizedName, keys)
      )
    );
  const names = new Map(nameRows.map((row) => [row.normalizedName, row]));
  if (names.size !== requested.size) throw new Error('Catalog option names not resolved.');

  const valueRows = keys.flatMap((key) => {
    const name = names.get(key)!;
    const values = requested.get(key)!.values;
    return [...values.keys()].sort().map((normalizedValue) => ({
      workspaceId,
      optionNameId: name.id,
      value: values.get(normalizedValue)!,
      normalizedValue,
    }));
  });
  await tx
    .insert(catalogOptionValues)
    .values(valueRows)
    .onConflictDoNothing({
      target: [
        catalogOptionValues.workspaceId,
        catalogOptionValues.optionNameId,
        catalogOptionValues.normalizedValue,
      ],
    });
  // Fetch only the requested values, not every existing value for these names.
  const values = await tx
    .select()
    .from(catalogOptionValues)
    .where(
      and(
        eq(catalogOptionValues.workspaceId, workspaceId),
        or(
          ...keys.map((key) =>
            and(
              eq(catalogOptionValues.optionNameId, names.get(key)!.id),
              inArray(catalogOptionValues.normalizedValue, [...requested.get(key)!.values.keys()])
            )
          )
        )
      )
    );
  if (values.length !== valueRows.length) throw new Error('Catalog option values not resolved.');
  const nameById = new Map(nameRows.map((row) => [row.id, row]));
  for (const value of values) {
    const name = nameById.get(value.optionNameId)!;
    const byValue =
      selections.get(name.normalizedName) ?? new Map<string, CatalogOptionSelection>();
    byValue.set(value.normalizedValue, {
      nameId: name.id,
      valueId: value.id,
      name: name.name,
      value: value.value,
    });
    selections.set(name.normalizedName, byValue);
  }
  return selections;
}

/** Sort by UUID rather than locale so the database's canonical combination check matches the service. */
function sortSelections(options: CatalogOptionSelection[]) {
  return options.sort((a, b) => (a.nameId < b.nameId ? -1 : a.nameId > b.nameId ? 1 : 0));
}

/** Writes optional variant metadata and selections within the existing product/idempotency transaction. */
export async function writeVariantDetails(
  tx: Tx,
  workspaceId: string,
  productId: string,
  variantIds: readonly string[],
  input: CreateProductInput
): Promise<Map<string, CatalogVariantDetails>> {
  const dictionary = await resolveOptions(tx, workspaceId, input);
  const result = new Map<string, CatalogVariantDetails>();
  const detailRows: (typeof catalogVariantDetails.$inferInsert)[] = [];
  const optionRows: (typeof catalogVariantOptions.$inferInsert)[] = [];
  for (const [index, variant] of input.variants.entries()) {
    if (variant.regularPriceMinor === undefined && variant.options === undefined) continue;
    const variantId = variantIds[index]!;
    const options = sortSelections(
      sortedOptionInputs(variant).map((option) =>
        dictionary
          .get(normalizeCatalogOption(option.name))!
          .get(normalizeCatalogOption(option.value))!
      )
    );
    const regularPriceMinor = variant.regularPriceMinor ?? salePriceForVariant(variant);
    const discount = variant.discount ?? null;
    const discountValue =
      discount === null
        ? null
        : discount.kind === 'flat'
          ? discount.amountMinor
          : discount.basisPoints;
    const combinationKey = options.length
      ? options.map((option) => option.nameId + ':' + option.valueId).join('|')
      : null;
    detailRows.push({
      workspaceId,
      productId,
      variantId,
      regularPriceMinor,
      discountKind: discount?.kind ?? null,
      discountValue,
      salePriceMinor: salePriceForVariant(variant),
      combinationKey,
    });
    optionRows.push(
      ...options.map((option) => ({
        workspaceId,
        variantId,
        optionNameId: option.nameId,
        optionValueId: option.valueId,
      }))
    );
    result.set(
      variantId,
      catalogVariantDetailsSchema.parse({ regularPriceMinor, discount, options })
    );
  }
  if (detailRows.length) await tx.insert(catalogVariantDetails).values(detailRows);
  if (optionRows.length) await tx.insert(catalogVariantOptions).values(optionRows);
  return result;
}

/** Reads optional enrichment for a bounded set of tenant variants, including product-create replays. */
export async function readVariantDetails(
  db: Reader,
  workspaceId: string,
  variantIds: readonly string[]
): Promise<Map<string, CatalogVariantDetails>> {
  if (!variantIds.length) return new Map();
  const details = await db
    .select()
    .from(catalogVariantDetails)
    .where(
      and(
        eq(catalogVariantDetails.workspaceId, workspaceId),
        inArray(catalogVariantDetails.variantId, [...variantIds])
      )
    );
  if (!details.length) return new Map();
  const selections = await db
    .select({
      variantId: catalogVariantOptions.variantId,
      nameId: catalogOptionNames.id,
      valueId: catalogOptionValues.id,
      name: catalogOptionNames.name,
      value: catalogOptionValues.value,
    })
    .from(catalogVariantOptions)
    .innerJoin(
      catalogOptionNames,
      and(
        eq(catalogOptionNames.workspaceId, catalogVariantOptions.workspaceId),
        eq(catalogOptionNames.id, catalogVariantOptions.optionNameId)
      )
    )
    .innerJoin(
      catalogOptionValues,
      and(
        eq(catalogOptionValues.workspaceId, catalogVariantOptions.workspaceId),
        eq(catalogOptionValues.optionNameId, catalogVariantOptions.optionNameId),
        eq(catalogOptionValues.id, catalogVariantOptions.optionValueId)
      )
    )
    .where(
      and(
        eq(catalogVariantOptions.workspaceId, workspaceId),
        inArray(
          catalogVariantOptions.variantId,
          details.map((row) => row.variantId)
        )
      )
    )
    .orderBy(asc(catalogVariantOptions.optionNameId));
  const byVariant = new Map<string, CatalogOptionSelection[]>();
  for (const { variantId, ...option } of selections) {
    const list = byVariant.get(variantId) ?? [];
    list.push(option);
    byVariant.set(variantId, list);
  }
  return new Map(
    details.map((row) => [
      row.variantId,
      catalogVariantDetailsSchema.parse({
        regularPriceMinor: row.regularPriceMinor,
        discount:
          row.discountKind === 'flat'
            ? { kind: 'flat', amountMinor: row.discountValue }
            : row.discountKind === 'percent'
              ? { kind: 'percent', basisPoints: row.discountValue }
              : null,
        options: byVariant.get(row.variantId) ?? [],
      }),
    ])
  );
}
