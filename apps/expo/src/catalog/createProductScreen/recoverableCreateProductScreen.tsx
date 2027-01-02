import { orderCurrencySchema, type OrderCurrency } from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { View } from 'react-native';

import { ProductDraftForm } from '../createProductDraft/createProductDraft';
import { PRODUCT_RECOVERY_MESSAGES } from '../createProductRecovery/constants';
import type {
  RecoverableProductHandle,
  RecoverableProductOwner,
} from '../createProductRecovery/createRecoverableProductSubmission';
import type { RecoverableResolveResult } from '../createProductRecovery/types';
import { createEmptyProductDraft, productDraftReducer } from '../productDraft/draftModel';
import type { CreateProductBody, ProductDraftAction } from '../productDraft/types';
import { evaluateProductDraft } from '../productDraft/validation';
import { PRODUCT_RECOVERY_LABELS, PRODUCT_REVIEW_LABELS } from './constants';
import { createBinding, scopeKey, type ProductScreenContext } from './createProductScreen';
import { ProductReview } from './productReview';

type Stage = 'gate' | 'recover' | 'edit' | 'review' | 'done' | 'unavailable';
type Props = { owner: RecoverableProductOwner; context: ProductScreenContext | null };

/** Mount the guarded form only for a verified scope; a retired scope never keeps its old draft. */
export function RecoverableCreateProductScreen({ owner, context }: Props) {
  const identity = context && scopeKey(context);
  const [binding, setBinding] = useState(() => createBinding({ owner, context }, identity));
  const handle = useSyncExternalStore(binding.subscribe, binding.snapshot, () => undefined);
  if (
    binding.owner !== owner ||
    binding.client !== context?.client ||
    binding.verifier !== context?.verifier ||
    binding.identity !== identity
  ) {
    setBinding(createBinding({ owner, context }, identity));
    return null;
  }
  if (handle === undefined) return null;
  const currency = orderCurrencySchema.safeParse(context?.currency);
  if (!handle || !currency.success || !owner.isSupported())
    return <Text accessibilityRole="alert">{PRODUCT_RECOVERY_MESSAGES.unavailable}</Text>;
  return (
    <RecoverableFlow
      currency={currency.data}
      binding={binding}
      handle={handle}
      recoveryOnly={context?.recoveryOnly === true}
    />
  );
}

/** Walks recovery gate, edit, review and the single guarded write for one authorized open. */
function RecoverableFlow({
  currency,
  binding,
  handle,
  recoveryOnly,
}: {
  currency: OrderCurrency;
  binding: ReturnType<typeof createBinding<RecoverableProductHandle>>;
  handle: RecoverableProductHandle;
  recoveryOnly: boolean;
}) {
  const [draft, dispatch] = useReducer(productDraftReducer, undefined, createEmptyProductDraft);
  const [stage, setStage] = useState<Stage>('gate');
  const [notice, setNotice] = useState<string | undefined>();
  const [checked, setChecked] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [released, setReleased] = useState(false);
  const [createdName, setCreatedName] = useState('');
  const evaluation = useMemo(() => evaluateProductDraft(draft), [draft]);
  const active = useRef(false);
  const locked = useRef(false);
  const registration = useRef<object | null>(null);
  const renderToken = {};
  useLayoutEffect(() => {
    registration.current = renderToken;
    return () => {
      if (registration.current === renderToken) registration.current = null;
    };
  });
  function canPress(expectedStage: Stage) {
    return (
      active.current &&
      registration.current === renderToken &&
      stage === expectedStage &&
      !locked.current &&
      binding.snapshot() === handle
    );
  }
  function retirePress() {
    registration.current = null;
  }
  useLayoutEffect(() => {
    active.current = true;
    locked.current = pending;
    return () => {
      active.current = false;
    };
  }, [pending]);

  // Learn from the encrypted device slot whether an earlier request is still unconfirmed.
  useEffect(() => {
    // Effect replay can leave active.current true for a different subscription.
    // A captured, cancelled inspection cannot update either the new handle or the same
    // handle's later effect generation.
    let inspecting = true;
    const isCurrent = () => inspecting && active.current && binding.snapshot() === handle;
    void handle
      .inspect()
      .then((slot) => {
        if (!isCurrent()) return;
        if (slot.status === 'pending') {
          setNotice(PRODUCT_RECOVERY_MESSAGES.unconfirmed);
          setStage('recover');
        } else if (slot.status === 'completed') {
          setStage('done');
        } else setStage(slot.status === 'clear' && !recoveryOnly ? 'edit' : 'unavailable');
      })
      .catch(() => {
        if (isCurrent()) setStage('unavailable');
      });
    return () => {
      inspecting = false;
    };
  }, [binding, handle, recoveryOnly]);

  // Ignore late native edits while a write is in flight.
  function edit(action: ProductDraftAction) {
    if (!canPress('edit')) return;
    setNotice(undefined);
    dispatch(action);
  }

  // Open the read-only review only for a draft that already passes every shared rule.
  function review() {
    if (!canPress('edit')) return;
    setChecked(true);
    if (evaluation.body) {
      retirePress();
      setStage('review');
    }
  }

  // Show what the server authoritatively said about the earlier request.
  function showRecovery(result: RecoverableResolveResult) {
    setPending(false);
    setConfirmingCancel(false);
    if (result.status === 'committed' && result.originatingOpen === true) {
      // This draft is the one that created the product, even if its first response was lost.
      // Never return to editing it; a subsequent Add Product must be a genuinely new opening.
      setReleased(false);
      setNotice(undefined);
      setStage('done');
      return;
    }
    if (
      result.status === 'clear' ||
      result.status === 'committed' ||
      result.status === 'discarded'
    ) {
      setNotice(
        result.status === 'committed'
          ? PRODUCT_RECOVERY_MESSAGES.committed
          : result.status === 'discarded'
            ? PRODUCT_RECOVERY_MESSAGES.discarded
            : undefined
      );
      setStage(result.status === 'clear' ? (recoveryOnly ? 'unavailable' : 'edit') : 'recover');
      if (result.status !== 'clear') setReleased(true);
      return;
    }
    setNotice(
      result.status === 'pending'
        ? PRODUCT_RECOVERY_MESSAGES.pending
        : result.status === 'unknown'
          ? PRODUCT_RECOVERY_MESSAGES.unknown
          : PRODUCT_RECOVERY_MESSAGES.unavailable
    );
  }
  // Ask the server about the exact stored pair; only a terminal answer frees the device slot.
  async function checkStatus() {
    if (!canPress('recover') || released || confirmingCancel) return;
    retirePress();
    locked.current = true;
    setPending(true);
    const result = (await verify('resolve'))
      ? await handle.resolve()
      : { status: 'unavailable' as const };
    if (active.current && binding.snapshot() === handle) showRecovery(result);
  }

  // Ask the server to refuse the stored pair, then trust only the following authoritative status.
  async function cancelRequest() {
    if (!canPress('recover') || released || !confirmingCancel) return;
    retirePress();
    locked.current = true;
    setPending(true);
    const result = (await verify('resolve'))
      ? await handle.discard()
      : { status: 'unavailable' as const };
    if (active.current && binding.snapshot() === handle) showRecovery(result);
  }

  async function verify(purpose: 'dispatch' | 'resolve') {
    try {
      const proof = await binding.refresh(purpose);
      return active.current && binding.snapshot() === handle && binding.accept(proof);
    } catch {
      return false;
    }
  }

  // A retained review callback cannot dispatch after an edit, reopening, or another review.
  async function confirm(body: CreateProductBody) {
    if (recoveryOnly || !canPress('review') || evaluation.body !== body) return;
    retirePress();
    locked.current = true;
    setPending(true);
    const allowed = await verify('dispatch');
    if (!active.current || binding.snapshot() !== handle) return;
    if (!allowed) {
      handle.close();
      setPending(false);
      setStage('unavailable');
      return;
    }
    const result = await handle.submit(body);
    if (!active.current || binding.snapshot() !== handle) return;
    setPending(false);
    if (result.status === 'confirmed') {
      setCreatedName(body.name);
      setStage('done');
    } else if (
      result.status === 'skuConflict' ||
      result.status === 'rejected' ||
      result.status === 'invalid'
    ) {
      setNotice(
        result.status === 'skuConflict'
          ? PRODUCT_RECOVERY_MESSAGES.skuConflict
          : PRODUCT_RECOVERY_MESSAGES.rejected
      );
      setStage('edit');
    } else if (result.status === 'ambiguous' || result.status === 'reconcile') {
      setNotice(PRODUCT_RECOVERY_MESSAGES.unconfirmed);
      setStage('recover');
    } else if (result.status !== 'busy') setStage('unavailable');
  }

  if (stage === 'gate')
    return <Text accessibilityLiveRegion="polite">{PRODUCT_RECOVERY_LABELS.checking}</Text>;
  if (stage === 'unavailable')
    return <Text accessibilityRole="alert">{PRODUCT_RECOVERY_MESSAGES.unavailable}</Text>;
  if (stage === 'done')
    return (
      <Text accessibilityRole="header">
        {createdName
          ? `${PRODUCT_RECOVERY_LABELS.created} · ${createdName}`
          : PRODUCT_RECOVERY_MESSAGES.committed}
      </Text>
    );
  if (stage === 'recover')
    return (
      <View className="gap-3 p-4 lg:p-6">
        {notice ? <Text accessibilityRole="alert">{notice}</Text> : null}
        {released ? (
          recoveryOnly ? null : (
            <Button
              label={PRODUCT_RECOVERY_LABELS.continue}
              onPress={() => {
                if (!canPress('recover') || !released) return;
                retirePress();
                setReleased(false);
                setNotice(undefined);
                setStage(recoveryOnly ? 'unavailable' : 'edit');
              }}
            />
          )
        ) : confirmingCancel ? (
          <>
            <Text>{PRODUCT_RECOVERY_LABELS.cancelWarning}</Text>
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={PRODUCT_RECOVERY_LABELS.confirmCancel}
                disabled={pending}
                loading={pending}
                onPress={() => void cancelRequest()}
              />
              <Button
                label={PRODUCT_RECOVERY_LABELS.keepWaiting}
                variant="secondary"
                disabled={pending}
                onPress={() => {
                  if (canPress('recover') && confirmingCancel) {
                    retirePress();
                    setConfirmingCancel(false);
                  }
                }}
              />
            </View>
          </>
        ) : (
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={PRODUCT_RECOVERY_LABELS.checkStatus}
              disabled={pending}
              loading={pending}
              onPress={() => void checkStatus()}
            />
            <Button
              label={PRODUCT_RECOVERY_LABELS.cancelRequest}
              variant="secondary"
              disabled={pending}
              onPress={() => {
                if (canPress('recover') && !confirmingCancel) {
                  retirePress();
                  setConfirmingCancel(true);
                }
              }}
            />
          </View>
        )}
      </View>
    );
  if (stage === 'review' && evaluation.body)
    return (
      <View className="p-4 lg:p-6">
        <ProductReview
          body={evaluation.body}
          currency={currency}
          disabled={pending}
          onEdit={() => {
            if (canPress('review')) {
              retirePress();
              setStage('edit');
            }
          }}
          onConfirm={() => void confirm(evaluation.body!)}
        />
      </View>
    );
  return (
    <ProductDraftForm
      currency={currency}
      draft={draft}
      checked={checked}
      issues={evaluation.issues}
      dispatch={edit}
      disabled={pending}
    >
      {notice ? <Text accessibilityRole="alert">{notice}</Text> : null}
      <Button label={PRODUCT_REVIEW_LABELS.review} onPress={review} />
    </ProductDraftForm>
  );
}
