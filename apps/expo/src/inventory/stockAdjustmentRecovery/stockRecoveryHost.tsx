import { Banner, Button, Modal, ModalBody, ModalFooter, Text } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  StockAdjustmentDraftForm,
  createStockAdjustmentDraftKey,
  createStockAdjustmentPermissionKey,
  type StockAdjustmentDraftResult,
} from '../stockAdjustmentDraft';
import { readStockLevel } from '../stockAdjustmentDraft/utils';
import type {
  createStockRecovery,
  StockRecoveryContext,
  StockRecoveryStatus,
} from './stockRecovery';

function safeCurrent(context: StockRecoveryContext) {
  try {
    return context.isCurrent();
  } catch {
    return false;
  }
}

function safeDispatch(context: StockRecoveryContext) {
  try {
    return safeCurrent(context) && context.isDispatchCurrent?.() === true;
  } catch {
    return false;
  }
}

type Owner = ReturnType<typeof createStockRecovery>;
type Actions = NonNullable<ReturnType<Owner['open']>>;
type Props = {
  /** Injected only by a separately verified registered-flow owner. No default adapter or route. */
  owner: Owner;
  context: StockRecoveryContext;
  onClose: () => void;
  onRefreshStock: () => void;
};

/**
 * Staged actual stock form and recovery controls. The current root supplies a captured context;
 * replacing it retires all prior callbacks. A previous receipt may be unrelated to this variant,
 * so the UI never claims that a specific movement was applied or invents a result.
 */
export function StockRecoveryHost(props: Props) {
  const [opening, setOpening] = useState({ owner: props.owner, context: props.context, serial: 0 });
  if (opening.context !== props.context || opening.owner !== props.owner) {
    setOpening({ owner: props.owner, context: props.context, serial: opening.serial + 1 });
    return null;
  }
  return <StockRecoveryBody key={opening.serial} {...props} />;
}

function StockRecoveryBody({ owner, context, onClose, onRefreshStock }: Props) {
  const [status, setStatus] = useState<StockRecoveryStatus | 'checking'>('checking');
  const [draft, setDraft] = useState<StockAdjustmentDraftResult>();
  const registered = useRef<{ actions: Actions; context: StockRecoveryContext } | null>(null);
  const pending = useRef(false);
  const visible = useRef<StockRecoveryContext | null>(null);
  const latestDraft = useRef<StockAdjustmentDraftResult | undefined>(undefined);
  const committedRender = useRef<object | null>(null);
  const renderLease = {};

  useLayoutEffect(() => {
    committedRender.current = renderLease;
    return () => {
      if (committedRender.current === renderLease) committedRender.current = null;
    };
  });

  function reportDraft(result: StockAdjustmentDraftResult) {
    // The form reports edits during its layout commit. Retire the old draft synchronously,
    // even before React has committed the parent render containing the new button callback.
    if (visible.current !== context) return;
    latestDraft.current = result;
    setDraft(result);
  }

  useLayoutEffect(() => {
    visible.current = context;
    const actions = owner.open(context);
    if (!actions) {
      void Promise.resolve().then(() => {
        if (visible.current === context) setStatus('blocked');
      });
      return () => {
        visible.current = null;
      };
    }
    const entry = { actions, context };
    registered.current = entry;
    void actions.inspect().then((result) => {
      if (registered.current === entry && safeCurrent(context)) setStatus(result);
    });
    return () => {
      registered.current = null;
      visible.current = null;
      actions.close();
    };
  }, [owner, context]);

  async function run(mode: 'submit' | 'resolve') {
    const entry = registered.current;
    if (
      !entry ||
      entry.context !== context ||
      !safeCurrent(context) ||
      committedRender.current !== renderLease ||
      pending.current ||
      (mode === 'submit' &&
        (status !== 'clear' ||
          !draft?.input ||
          latestDraft.current !== draft ||
          !safeDispatch(context))) ||
      (mode === 'resolve' && status !== 'pending' && status !== 'blocked' && status !== 'busy')
    )
      return;
    pending.current = true;
    setStatus('checking');
    try {
      const result = await (mode === 'submit'
        ? entry.actions.submit(draft!)
        : entry.actions.resolve());
      if (registered.current !== entry || !safeCurrent(context)) return;
      setStatus(result);
      if (result === 'committed' || result === 'definitive_not_committed') onRefreshStock();
    } finally {
      pending.current = false;
    }
  }

  function close() {
    const entry = registered.current;
    if (
      committedRender.current !== renderLease ||
      visible.current !== context ||
      (entry && entry.context !== context)
    )
      return;
    visible.current = null;
    registered.current = null;
    entry?.actions.close();
    onClose();
  }

  const currentAuthority = safeCurrent(context);
  const editing =
    status === 'clear' &&
    currentAuthority &&
    safeDispatch(context) &&
    context.capability?.enabled === true &&
    context.capability.permissionKey === createStockAdjustmentPermissionKey(context.permissions) &&
    createStockAdjustmentDraftKey(context.capability, context.permissions) ===
      createStockAdjustmentDraftKey(context.scope, context.permissions) &&
    Boolean(
      readStockLevel(
        context.stock,
        context.scope,
        createStockAdjustmentPermissionKey(context.permissions)
      )
    );
  return (
    <Modal isOpen={context.active} title="Adjust stock" onClose={close}>
      <ModalBody>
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
              onDraftChange={reportDraft}
              notice="Submit once. If the response is lost, check recovery status instead of retrying."
            />
          </>
        ) : (
          <Banner tone="info">
            {!currentAuthority
              ? 'Recovery is unresolved or unavailable. Do not retry or start another adjustment.'
              : status === 'committed'
                ? 'The server confirmed a recovered operation. Stock was refreshed; reopen to make a new adjustment.'
                : status === 'definitive_not_committed'
                  ? 'The server confirmed an operation did not commit. Reopen after reviewing current stock.'
                  : status === 'checking'
                    ? 'Checking operation recovery…'
                    : 'Recovery is unresolved or unavailable. Do not retry or start another adjustment.'}
          </Banner>
        )}
      </ModalBody>
      <ModalFooter>
        <Button label="Close" variant="secondary" onPress={close} />
        {editing ? (
          <Button
            label="Adjust stock"
            disabled={!draft?.input}
            onPress={() => void run('submit')}
          />
        ) : null}
        {currentAuthority && (status === 'pending' || status === 'blocked' || status === 'busy') ? (
          <Button label="Check recovery status" onPress={() => void run('resolve')} />
        ) : null}
      </ModalFooter>
    </Modal>
  );
}
