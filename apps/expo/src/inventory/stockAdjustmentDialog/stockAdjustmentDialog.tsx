import { createIdempotencyKey } from '@repo/api-client';
import { Banner, Button, Modal, ModalBody, ModalFooter, Text } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import {
  StockAdjustmentDraftForm,
  canAdjustStock,
  createStockAdjustmentDraftKey,
  createStockAdjustmentPermissionKey,
  type StockAdjustmentDraftResult,
  type StockAdjustmentStock,
} from '../stockAdjustmentDraft';
import { STOCK_ADJUSTMENT_COPY } from '../stockAdjustmentDraft/constants';
import { readStockLevel } from '../stockAdjustmentDraft/utils';
import type { createStockAdjustmentSubmission } from '../stockAdjustmentSubmission/stockAdjustmentSubmission';
import type {
  StockAdjustmentCapability,
  StockAdjustmentSubmissionContext,
  StockAdjustmentSubmissionResult,
} from '../stockAdjustmentSubmission/types';

type Owner = ReturnType<typeof createStockAdjustmentSubmission>;
type Actions = NonNullable<ReturnType<Owner['sync']>>;
type Status = StockAdjustmentSubmissionResult['status'] | 'ready' | 'sending';
export type StockAdjustmentDialogProps = {
  /** Keep the coordinator outside this dialog until any uncertain movement is reconciled. */
  owner: Owner;
  context: StockAdjustmentSubmissionContext | null;
  /**
   * Immediately before every send or retry the host must obtain a fresh authoritative proof for exactly this
   * capability and stock snapshot (same scope, member, client, currency, permissions and unchanged stock). It
   * returns the proven capability, or null to refuse; the dialog sends nothing on null, a throw or a rejection.
   */
  refreshCapability: (
    capability: StockAdjustmentCapability,
    stock: StockAdjustmentStock
  ) => Promise<StockAdjustmentCapability | null>;
  /** The host must still hold that proof as current, synchronously, at the moment of the write. */
  isCapabilityCurrent: (capability: StockAdjustmentCapability) => boolean;
  onClose: () => void;
  onConfirmed: (
    outcome: Extract<StockAdjustmentSubmissionResult, { status: 'confirmed' }>['outcome']
  ) => void;
};

function hasScopedInput(context: StockAdjustmentSubmissionContext) {
  const { active, scope, permissions, capability, stock } = context;
  const permissionKey = createStockAdjustmentPermissionKey(permissions);
  return (
    active &&
    canAdjustStock(permissions) &&
    capability?.enabled === true &&
    capability.permissionKey === permissionKey &&
    createStockAdjustmentDraftKey(capability, permissions) ===
      createStockAdjustmentDraftKey(scope, permissions) &&
    Boolean(readStockLevel(stock, scope, permissionKey))
  );
}

const messages: Partial<Record<Status, string>> = {
  denied: 'Stock adjustment is unavailable for this session. Reopen after access is verified.',
  stockConflict:
    'The server could not apply this adjustment to its current stock. Stock was refreshed; reopen to try again.',
  rejected: 'The server rejected the adjustment. Refresh stock and reopen.',
  ambiguous:
    'We could not confirm whether the adjustment saved. Retry this same adjustment only; do not create another.',
  reconcile:
    'An earlier adjustment may have saved. Verify the movement before starting another adjustment.',
  confirmed: 'Stock adjustment confirmed.',
  completed: 'This adjustment is already complete.',
  inactive: 'This adjustment is no longer available.',
  invalid: 'Check the current stock and both fields before submitting.',
  invalidKey: 'Could not prepare the adjustment. Try again.',
  busy: 'An adjustment is already being processed.',
};

function DialogBody({
  owner,
  context,
  onClose,
  onConfirmed,
  isCapabilityCurrent,
  refreshCapability,
}: Omit<StockAdjustmentDialogProps, 'context'> & { context: StockAdjustmentSubmissionContext }) {
  const [draft, setDraft] = useState<StockAdjustmentDraftResult>();
  const [status, setStatus] = useState<Status>(() =>
    owner.needsReconciliation(context.scope) ? 'reconcile' : 'ready'
  );
  const [proofFailed, setProofFailed] = useState(false);
  const registration = useRef<{ token: object; actions?: Actions } | null>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  const token = {};
  const eligible = hasScopedInput(context);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      owner.sync(null);
    };
  }, [owner]);
  useLayoutEffect(() => {
    const actions = owner.sync(eligible ? context : null);
    registration.current = { token, actions };
    return () => {
      registration.current = null;
    };
  });

  function close() {
    if (registration.current?.token !== token) return;
    owner.sync(null);
    registration.current = null;
    onClose();
  }

  async function submit(retry: boolean) {
    const current = registration.current;
    if (!current || current.token !== token || !current.actions || !eligible || pending.current)
      return;
    if (
      retry
        ? status !== 'ambiguous'
        : !draft?.input || !['ready', 'invalid', 'invalidKey'].includes(status)
    )
      return;
    if (!retry && owner.needsReconciliation(context.scope)) {
      setStatus('reconcile');
      return;
    }
    // Lock before the first await so a second press cannot start another proof or write.
    pending.current = true;
    const previous = status;
    setStatus('sending');
    setProofFailed(false);
    try {
      const { capability, stock } = context;
      let proven: StockAdjustmentCapability | null = null;
      try {
        proven = capability && stock ? await refreshCapability(capability, stock) : null;
      } catch {
        /* Fail closed. */
      }
      if (!mounted.current || !registration.current) return;
      let allowed = false;
      try {
        allowed = Boolean(proven && isCapabilityCurrent(proven));
      } catch {
        /* Fail closed. */
      }
      if (!allowed) {
        // Nothing was sent. A held retry attempt stays exactly as it was.
        setProofFailed(true);
        setStatus(previous);
        return;
      }
      let key: string | undefined;
      if (!retry) {
        try {
          key = createIdempotencyKey();
        } catch {
          if (mounted.current) setStatus('invalidKey');
          return;
        }
      }
      const result = retry
        ? await current.actions.retry()
        : await current.actions.submit(draft!, key!);
      if (!mounted.current || !registration.current) return;
      setStatus(result.status);
      if (result.status === 'confirmed') onConfirmed(result.outcome);
    } finally {
      pending.current = false;
    }
  }

  const visibleStatus =
    status === 'ready' && owner.needsReconciliation(context.scope) ? 'reconcile' : status;
  const editing = eligible && ['ready', 'invalid', 'invalidKey'].includes(visibleStatus);
  return (
    <Modal isOpen={context.active} onClose={close} title="Adjust stock">
      <ModalBody>
        <View className="gap-4">
          {!eligible ? (
            <Banner tone="info">Current stock or permission to adjust is unavailable.</Banner>
          ) : null}
          {editing ? (
            <>
              <Text variant="bodyCompact">
                Review this signed change. The preview is an estimate; the server applies the
                adjustment to its current stock.
              </Text>
              <StockAdjustmentDraftForm
                scope={context.scope}
                permissions={context.permissions}
                stock={context.stock}
                onDraftChange={setDraft}
                notice={STOCK_ADJUSTMENT_COPY.SUBMIT_NOTICE}
              />
            </>
          ) : null}
          {messages[visibleStatus] ? (
            <Banner tone={visibleStatus === 'confirmed' ? 'success' : 'info'}>
              {messages[visibleStatus]}
            </Banner>
          ) : null}
          {proofFailed ? (
            <Banner tone="info">
              Could not verify your current access and stock, so nothing was sent. Try again.
            </Banner>
          ) : null}
          {status === 'sending' ? (
            <Text accessibilityLiveRegion="polite">
              Confirming adjustment… Closing now may leave the outcome unknown.
            </Text>
          ) : null}
        </View>
      </ModalBody>
      <ModalFooter>
        <Button
          label={status === 'confirmed' ? 'Done' : 'Close'}
          variant="secondary"
          onPress={close}
        />
        {status === 'ambiguous' && eligible ? (
          <Button label="Retry same adjustment" onPress={() => void submit(true)} />
        ) : null}
        {editing || status === 'sending' ? (
          <Button
            label="Adjust stock"
            disabled={!editing || !draft?.input}
            loading={status === 'sending'}
            onPress={() => void submit(false)}
          />
        ) : null}
      </ModalFooter>
    </Modal>
  );
}

/** Reusable guarded dialog. The host owns the route, capability proof, coordinator and query refresh; nothing here sends automatically. */
export function StockAdjustmentDialog(props: StockAdjustmentDialogProps) {
  const { context: supplied, owner } = props;
  const scopeKey = supplied
    ? createStockAdjustmentDraftKey(supplied.scope, supplied.permissions)
    : '';
  const level =
    supplied &&
    readStockLevel(
      supplied.stock,
      supplied.scope,
      createStockAdjustmentPermissionKey(supplied.permissions)
    );
  const snapshot =
    level && supplied?.stock
      ? { version: supplied.stock.version, onHand: level.onHand, reserved: level.reserved }
      : undefined;
  const [watermark, setWatermark] = useState({
    scopeKey,
    client: supplied?.client,
    owner,
    snapshot,
  });
  const sameScope =
    watermark.scopeKey === scopeKey &&
    watermark.client === supplied?.client &&
    watermark.owner === owner;
  const latest = sameScope ? watermark.snapshot : undefined;
  if (!sameScope || (snapshot && (!latest || snapshot.version > latest.version))) {
    setWatermark({ scopeKey, client: supplied?.client, owner, snapshot });
  }
  const stale =
    snapshot &&
    latest &&
    (snapshot.version < latest.version ||
      (snapshot.version === latest.version &&
        (snapshot.onHand !== latest.onHand || snapshot.reserved !== latest.reserved)));
  const context = supplied && stale ? { ...supplied, stock: undefined } : supplied;
  const signature = context
    ? JSON.stringify([
        createStockAdjustmentDraftKey(context.scope, context.permissions),
        context.active,
        hasScopedInput(context),
        context.stock?.version,
        context.stock?.onHand,
        context.stock?.reserved,
        context.stock?.available,
      ])
    : '';
  const [opening, setOpening] = useState({ signature, client: context?.client, owner, serial: 0 });
  if (
    opening.signature !== signature ||
    opening.client !== context?.client ||
    opening.owner !== owner
  ) {
    setOpening({ signature, client: context?.client, owner, serial: opening.serial + 1 });
  }
  return context?.active ? <DialogBody {...props} context={context} key={opening.serial} /> : null;
}
