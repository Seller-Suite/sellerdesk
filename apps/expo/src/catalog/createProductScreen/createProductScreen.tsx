import { orderCurrencySchema, type CurrencyCode, type OrderCurrency } from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import {
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { ProductDraftForm } from '../createProductDraft/createProductDraft';
import type { createProductSubmission } from '../createProductSubmission/createProductSubmission';
import type { SubmissionContext, SubmissionResult } from '../createProductSubmission/types';
import { createEmptyProductDraft, productDraftReducer } from '../productDraft/draftModel';
import type { ProductDraftAction } from '../productDraft/types';
import { evaluateProductDraft } from '../productDraft/validation';

/** The host must bind each server read to the authenticated scope that issued it. */
export type ProductWriteProof = SubmissionContext & {
  memberId: string;
  currency: CurrencyCode | null;
  canCreateProduct: boolean;
  recoveryOnly?: boolean;
};

/** A stable verifier belongs to one visit. Its initial proof cannot authorize a press. */
export type ProductScreenContext = ProductWriteProof & {
  isRecoveryCurrent?: () => boolean;
  verifier: {
    initial: ProductWriteProof;
    refresh: (purpose?: 'dispatch' | 'resolve') => Promise<ProductWriteProof | null>;
    isCurrent: (proof: ProductWriteProof) => boolean;
  };
};

/** Capture immutable identity values before awaiting a fresh server read. */
export function scopeKey(scope: ProductWriteProof) {
  return JSON.stringify([
    scope.openId,
    scope.sessionId,
    scope.userId,
    scope.workspaceId,
    scope.memberId,
    scope.currency,
    scope.canCreateProduct,
    scope.active,
    scope.writeEnabled,
    scope.recoveryOnly,
    [...scope.permissions].sort(),
  ]);
}

type Props = {
  /** The host retains one coordinator across opens until any uncertain write has been reconciled. */
  owner: ReturnType<typeof createProductSubmission>;
  context: ProductScreenContext | null;
};
type Handle = NonNullable<ReturnType<Props['owner']['sync']>>;

/** Any submission owner that binds one authorized scope at a time, such as the recoverable owner. */
export type OwnerLike<H extends { close: () => void }> = {
  sync: (context: ProductScreenContext | null) => H | undefined;
};

// Bind the coordinator only while React subscribes to this committed scope.
// A replacement starts without a handle so the old form cannot survive a tenant switch.
export function createBinding<H extends { close: () => void }>(
  { owner, context }: { owner: OwnerLike<H>; context: ProductScreenContext | null },
  identity: string | null
) {
  let handle: H | null | undefined;
  let liveProof: ProductWriteProof | null = null;
  const client = context?.client;
  const verifier = context?.verifier;
  const seen = new WeakSet<ProductWriteProof>();

  // Require a live proof of the same membership, price currency and exact write scope.
  function matches(proof: ProductWriteProof | null): proof is ProductWriteProof {
    return Boolean(
      proof &&
      verifier &&
      proof.client === client &&
      proof.active === true &&
      ((proof.writeEnabled === true && proof.canCreateProduct === true) ||
        (proof.recoveryOnly === true &&
          proof.writeEnabled === false &&
          proof.canCreateProduct === false)) &&
      proof.memberId?.trim() &&
      orderCurrencySchema.safeParse(proof.currency).success &&
      proof.permissions.includes('products.write') &&
      scopeKey(proof) === identity &&
      verifier.isCurrent(proof) === true
    );
  }

  return {
    owner,
    client,
    verifier,
    // Keep the final current check synchronous with the call to the submission coordinator.
    refresh(purpose?: 'dispatch' | 'resolve') {
      return verifier?.refresh(purpose) ?? null;
    },
    accept(proof: ProductWriteProof | null) {
      if (!proof || seen.has(proof) || !matches(proof)) return false;
      seen.add(proof);
      liveProof = proof;
      return true;
    },
    identity,
    snapshot: () => handle,
    subscribe: (notify: () => void) => {
      const initial = verifier?.initial;
      if (initial) seen.add(initial);
      liveProof = initial && matches(initial) ? initial : null;
      handle =
        owner.sync(
          context && liveProof ? { ...context, isRecoveryCurrent: () => matches(liveProof) } : null
        ) ?? null;
      notify();
      return () => {
        liveProof = null;
        handle?.close();
        handle = undefined;
      };
    },
  };
}

/** Mount an editor only after the coordinator verifies the active context and explicit write gate. */
export function CreateProductScreen({ owner, context }: Props) {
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
  if (!handle || !currency.success)
    return (
      <Text accessibilityRole="alert">Product creation is unavailable for this workspace.</Text>
    );
  return (
    <AuthorizedForm
      currency={currency.data}
      binding={binding}
      handle={handle}
      unresolved={owner.needsReconciliation()}
    />
  );
}

/** Freeze an uncertain request so only its original validated payload can be replayed. */
function AuthorizedForm({
  currency,
  binding,
  handle,
  unresolved,
}: {
  currency: OrderCurrency;
  binding: ReturnType<typeof createBinding<Handle>>;
  handle: Handle;
  unresolved: boolean;
}) {
  const [draft, dispatch] = useReducer(productDraftReducer, undefined, createEmptyProductDraft);
  const [checked, setChecked] = useState(false);
  const [result, setResult] = useState<SubmissionResult | undefined>(() =>
    unresolved ? { status: 'reconcile' } : undefined
  );
  const [pending, setPending] = useState(false);
  const evaluation = useMemo(() => evaluateProductDraft(draft), [draft]);
  const retry = result?.status === 'ambiguous';
  const locked = useRef(false);
  const active = useRef(false);
  const latest = useRef({ draft, result });
  useLayoutEffect(() => {
    active.current = true;
    latest.current = { draft, result };
    locked.current = pending;
    return () => {
      active.current = false;
    };
  }, [draft, result, pending]);

  // Ignore late native edits while submitting or awaiting confirmation of a previous write.
  function edit(action: ProductDraftAction) {
    if (
      !active.current ||
      locked.current ||
      latest.current.draft !== draft ||
      latest.current.result !== result ||
      retry
    )
      return;
    setResult(undefined);
    dispatch(action);
  }

  // A press is the only entry to either write path. Retired buttons cannot reuse old form values.
  async function submit() {
    if (
      !active.current ||
      locked.current ||
      latest.current.draft !== draft ||
      latest.current.result !== result
    )
      return;
    setChecked(true);
    if (!evaluation.body) return;
    locked.current = true;
    setPending(true);
    let allowed = false;
    try {
      const proof = await binding.refresh();
      if (!active.current || binding.snapshot() !== handle) return;
      allowed = binding.accept(proof);
    } catch {
      // A failed check cannot establish whether a previous ambiguous write committed.
    }
    if (!active.current || binding.snapshot() !== handle) return;
    if (!allowed) {
      handle.close();
      setPending(false);
      setResult({ status: retry ? 'reconcile' : 'denied' });
      return;
    }
    const response = await (retry ? handle.retry : handle.submit)(evaluation.body);
    if (!active.current) return;
    setPending(false);
    setResult(response);
  }

  if (result?.status === 'confirmed')
    return (
      <Text accessibilityRole="header">
        {result.outcome.replayed ? 'Previously saved' : 'Product created'} ·{' '}
        {result.outcome.product.name}
      </Text>
    );
  if (result?.status === 'reconcile')
    return (
      <Text accessibilityRole="alert">
        Check the catalog before creating another product. The previous request could not be
        confirmed.
      </Text>
    );
  if (
    result?.status === 'denied' ||
    result?.status === 'inactive' ||
    result?.status === 'completed'
  )
    return (
      <Text accessibilityRole="alert">Product creation is unavailable for this workspace.</Text>
    );

  return (
    <ProductDraftForm
      currency={currency}
      draft={draft}
      checked={checked}
      issues={evaluation.issues}
      dispatch={edit}
      disabled={pending || retry}
    >
      {result && !pending ? (
        <Text accessibilityRole="alert">
          {retry
            ? 'The product may already be saved. Retry the same request to confirm.'
            : result.status === 'skuConflict'
              ? 'This SKU is already in use. Choose another SKU.'
              : result.status === 'rejected'
                ? 'Check the product details and try again.'
                : 'Unable to start this request. Try again.'}
        </Text>
      ) : null}
      <Button
        label={retry ? 'Retry same request' : 'Create product'}
        disabled={pending}
        loading={pending}
        onPress={() => void submit()}
      />
    </ProductDraftForm>
  );
}
