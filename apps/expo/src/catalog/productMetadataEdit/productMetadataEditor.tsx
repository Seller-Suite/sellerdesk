import {
  editProductMetadataInputSchema,
  PRODUCT_METADATA_LIMITS,
  type EditProductMetadataInput,
  type EditProductMetadataResponse,
} from '@repo/contracts';
import { Button } from '@repo/ui';
import { useRef, useState, useLayoutEffect } from 'react';
import { Text, TextInput, View } from 'react-native';

type Product = EditProductMetadataResponse['product'];
export type ProductMetadataEditPhase =
  'ready' | 'saving' | 'conflict' | 'uncertain' | 'refused' | 'saved';

export type ProductMetadataEditorProps = {
  product: Product;
  actor: EditProductMetadataResponse['actor'];
  phase: ProductMetadataEditPhase;
  /** Host must check current member/user/workspace/client, fresh capability and exact visit at dispatch. */
  isCurrent: () => boolean;
  /** Host owns in-flight/uncertain outcome across remounts. No automatic retry. */
  onSubmit: (input: EditProductMetadataInput) => void;
  /** A fresh authorized read; never treat equality with the requested draft as proof of success. */
  onReload: () => void;
  onCancel: () => void;
};

const phaseMessages: Partial<Record<ProductMetadataEditPhase, string>> = {
  saving: 'Saving product details…',
  conflict: 'This product changed. Reload its current details before editing again.',
  uncertain:
    'The outcome could not be verified. Reload current details; this edit will not be retried.',
  refused: 'Editing is no longer available.',
  saved: 'Product details saved.',
};

/** Controlled, metadata-only editor. Host is responsible for keyed visits and recovery; not mounted
 * by this module. No mutation hook, cached authorization or retry mechanism is created here. */
export function ProductMetadataEditor(props: ProductMetadataEditorProps) {
  const { product, phase, actor } = props;
  const [name, setName] = useState(product.name);
  const [description, setDescription] = useState(product.description ?? '');
  const [category, setCategory] = useState(product.category ?? '');
  const [review, setReview] = useState<EditProductMetadataInput | null>(null);
  const [retiredVisit, setRetiredVisit] = useState(false);
  const latest = useRef(props);
  const generation = useRef(0);
  const activeReview = useRef<EditProductMetadataInput | null>(null);
  const renderGeneration = generation.current;
  const scopeKey = JSON.stringify([
    product.id,
    product.version,
    actor.workspaceId,
    actor.memberId,
    actor.userId,
  ]);
  const [initialScope] = useState(scopeKey);
  const dispatched = useRef(false);
  const retired = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    latest.current = props;
  });
  useLayoutEffect(() => {
    if (scopeKey !== initialScope && !retired.current) {
      retired.current = true;
      generation.current += 1;
      setRetiredVisit(true);
    }
    if ((retired.current || phase !== 'ready') && activeReview.current) {
      generation.current += 1;
      activeReview.current = null;
      setReview(null);
    }
  }, [phase, scopeKey, initialScope]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const scopeRetired = retiredVisit || scopeKey !== initialScope;
  const ready = !scopeRetired && phase === 'ready';
  const parsed = editProductMetadataInputSchema.safeParse({
    expectedMemberId: actor.memberId,
    expectedUserId: actor.userId,
    expectedVersion: product.version,
    name,
    description: description.trim() ? description : null,
    category: category.trim() ? category : null,
  });
  const changed =
    parsed.success &&
    (parsed.data.name !== product.name ||
      parsed.data.description !== product.description ||
      parsed.data.category !== product.category);

  function submit() {
    const current = latest.current;
    if (
      !mounted.current ||
      retired.current ||
      dispatched.current ||
      !review ||
      activeReview.current !== review ||
      generation.current !== renderGeneration ||
      current.phase !== 'ready' ||
      current.product.id !== product.id ||
      current.product.version !== review.expectedVersion ||
      current.actor.memberId !== review.expectedMemberId ||
      current.actor.userId !== review.expectedUserId ||
      current.actor.workspaceId !== actor.workspaceId ||
      !current.isCurrent()
    )
      return;
    dispatched.current = true;
    current.onSubmit(review);
  }
  function updateDraft(set: (value: string) => void, value: string, previous: string) {
    if (
      !mounted.current ||
      retired.current ||
      activeReview.current ||
      value === previous ||
      generation.current !== renderGeneration ||
      latest.current.phase !== 'ready' ||
      !latest.current.isCurrent()
    )
      return;
    generation.current += 1;
    set(value);
  }
  function backToEdit() {
    if (
      !mounted.current ||
      retired.current ||
      activeReview.current !== review ||
      generation.current !== renderGeneration ||
      dispatched.current
    )
      return;
    generation.current += 1;
    activeReview.current = null;
    setReview(null);
  }
  function reload() {
    if (mounted.current && !retired.current && latest.current.isCurrent())
      latest.current.onReload();
  }
  function cancel() {
    if (mounted.current && !retired.current && latest.current.isCurrent())
      latest.current.onCancel();
  }

  if (scopeRetired) {
    return (
      <View className="gap-4 px-4 py-4">
        <Text accessibilityLiveRegion="polite" className="text-foreground">
          Product editing session ended. Open fresh details to continue.
        </Text>
      </View>
    );
  }

  return (
    <View className="gap-4 px-4 py-4">
      <Text className="text-xl font-semibold text-foreground">Edit product details</Text>
      <Text className="text-sm text-muted-foreground">
        Only name, description and category can be changed here.
      </Text>
      {phaseMessages[phase] ? (
        <Text accessibilityLiveRegion="polite" className="text-foreground">
          {phaseMessages[phase]}
        </Text>
      ) : null}
      {ready && !review ? (
        <>
          <Text className="text-foreground">Name</Text>
          <TextInput
            accessibilityLabel="Product name"
            value={name}
            onChangeText={(value) => updateDraft(setName, value, name)}
            maxLength={PRODUCT_METADATA_LIMITS.name}
            className="rounded-md border border-border px-3 py-2 text-foreground"
          />
          <Text className="text-foreground">Description</Text>
          <TextInput
            accessibilityLabel="Product description"
            value={description}
            onChangeText={(value) => updateDraft(setDescription, value, description)}
            multiline
            maxLength={PRODUCT_METADATA_LIMITS.description}
            className="rounded-md border border-border px-3 py-2 text-foreground"
          />
          <Text className="text-foreground">Category</Text>
          <TextInput
            accessibilityLabel="Product category"
            value={category}
            onChangeText={(value) => updateDraft(setCategory, value, category)}
            maxLength={PRODUCT_METADATA_LIMITS.category}
            className="rounded-md border border-border px-3 py-2 text-foreground"
          />
          {!parsed.success ? (
            <Text accessibilityLiveRegion="polite" className="text-foreground">
              Check the product name, description and category.
            </Text>
          ) : null}
          <Button
            label="Review changes"
            disabled={!changed}
            onPress={() => {
              if (
                parsed.success &&
                changed &&
                mounted.current &&
                !retired.current &&
                latest.current.isCurrent() &&
                latest.current.phase === 'ready' &&
                generation.current === renderGeneration &&
                activeReview.current === null &&
                !dispatched.current
              ) {
                generation.current += 1;
                activeReview.current = parsed.data;
                setReview(parsed.data);
              }
            }}
          />
        </>
      ) : null}
      {ready && review ? (
        <View className="gap-3">
          <Text className="font-semibold text-foreground">Review changes</Text>
          <Text className="text-foreground">Name: {review.name}</Text>
          <Text className="text-foreground">Description: {review.description ?? 'None'}</Text>
          <Text className="text-foreground">Category: {review.category ?? 'None'}</Text>
          <Button label="Save details" onPress={submit} />
          <Button label="Back to edit" variant="secondary" onPress={backToEdit} />
        </View>
      ) : null}
      {phase === 'conflict' || phase === 'uncertain' ? (
        <Button label="Reload current details" variant="secondary" onPress={reload} />
      ) : null}
      {phase !== 'saving' ? <Button label="Close" variant="secondary" onPress={cancel} /> : null}
    </View>
  );
}
