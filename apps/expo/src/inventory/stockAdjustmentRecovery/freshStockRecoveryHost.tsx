import { useApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { Banner, Button, Modal, ModalBody, ModalFooter, Text } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useFreshRecoveryAction } from '@/operationRecovery/useFreshRecoveryAction';
import { useRootRecoveryCapture } from '@/operationRecovery/useRootRecoveryCapture';
import type { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import {
  StockAdjustmentDraftForm,
  canAdjustStock,
  createStockAdjustmentDraftKey,
  createStockAdjustmentPermissionKey,
  type StockAdjustmentDraftResult,
  type StockAdjustmentScope,
  type StockAdjustmentStock,
} from '../stockAdjustmentDraft';
import { readStockLevel } from '../stockAdjustmentDraft/utils';
import { createStockAdjustmentCapability } from '../stockAdjustmentMount/utils';
import { createStockRecoveryBridge } from './stockRecoveryBridge';
import type { createStockRecovery, StockRecoveryStatus } from './stockRecovery';

type SharedAdapter = NonNullable<ReturnType<typeof createSharedRootRecoveryAdapter>>;
type TestDependencies = Pick<
  Parameters<typeof createStockRecovery>[0],
  'hashRequest' | 'createToken'
>;
type Action = NonNullable<ReturnType<ReturnType<typeof useFreshRecoveryAction>>>;
type Bridge = NonNullable<ReturnType<typeof createStockRecoveryBridge>>;
type OwnerActions = NonNullable<ReturnType<Bridge['owner']['open']>>;
type Status = StockRecoveryStatus | 'checking' | 'sending';
type Props = {
  adapter: SharedAdapter | null;
  scope: StockAdjustmentScope;
  permissions: readonly string[];
  stock: StockAdjustmentStock | undefined;
  connection: CapabilityConnectionProof;
  /** Current monotonic feature target/focus/foreground lifetime. */
  isHostCurrent: () => boolean;
  /** Independent staged resolution and new registered write admission, never the legacy flag. */
  isStagedCurrent: () => boolean;
  isDispatchCurrent: () => boolean;
  /** Actual host's current authoritative variant read, tagged for this opening. */
  readFreshStock: () => Promise<StockAdjustmentStock | undefined>;
  onClose: () => void;
  onRefreshStock: () => void;
  testDependencies?: TestDependencies;
};

function safe(check: () => boolean) {
  try {
    return check() === true;
  } catch {
    return false;
  }
}
function stockKey(stock: StockAdjustmentStock | undefined) {
  return stock
    ? JSON.stringify([
        stock.userId,
        stock.sessionId,
        stock.workspaceId,
        stock.variantId,
        stock.openId,
        stock.permissionKey,
        stock.version,
        stock.onHand,
        stock.reserved,
        stock.available,
      ])
    : '';
}

/**
 * Staged actual stock draft provider. Draft/target lifetime is distinct from the capability
 * serial. A writer binding is constructed only after explicit submit and the real canonical
 * capability hook returns a fresh proof. Existing receipts use separate resolution bindings.
 * No production route mounts this component or supplies a default registered-route admission.
 */
export function FreshStockRecoveryHost(props: Props) {
  const client = useApiClient();
  const signature = createStockAdjustmentDraftKey(props.scope, props.permissions);
  const [opening, setOpening] = useState({ signature, client, adapter: props.adapter, serial: 0 });
  if (
    opening.signature !== signature ||
    opening.client !== client ||
    opening.adapter !== props.adapter
  ) {
    setOpening({ signature, client, adapter: props.adapter, serial: opening.serial + 1 });
    return null;
  }
  return <Body key={opening.serial} {...props} />;
}

function Body(props: Props) {
  const client = useApiClient();
  const root = useRootSessionDispatch();
  const capture = useRootRecoveryCapture();
  const begin = useFreshRecoveryAction();
  const capabilities = useWorkspaceWriteCapabilities({
    enabled: true,
    visitId: props.scope.openId,
    connection: props.connection,
  });
  const capability = capabilities.capability;
  const [status, setStatus] = useState<Status>('checking');
  const [inspectedProof, setInspectedProof] = useState<WorkspaceWriteCapabilities | null>(null);
  const [draft, setDraft] = useState<StockAdjustmentDraftResult>();
  const [activeAction, setActiveAction] = useState<Action | null>(null);
  const visible = useRef(false);
  const actionRef = useRef<Action | null>(null);
  const bindingRef = useRef<OwnerActions | null>(null);
  const busy = useRef(false);
  const touched = useRef(false);
  const latestDraft = useRef<StockAdjustmentDraftResult | undefined>(undefined);
  const committed = useRef<{
    render: object;
    props: Props;
    stockEpoch: number;
    stockKey: string;
    scopeKey: string;
  } | null>(null);
  const renderLease = {};

  useLayoutEffect(() => {
    visible.current = true;
    return () => {
      visible.current = false;
      actionRef.current?.retire();
      bindingRef.current?.close();
      actionRef.current = null;
      bindingRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const previous = committed.current;
    committed.current = {
      render: renderLease,
      props,
      stockKey: stockKey(props.stock),
      scopeKey: createStockAdjustmentDraftKey(props.scope, props.permissions),
      stockEpoch:
        (previous?.stockEpoch ?? 0) +
        (previous && previous.stockKey !== stockKey(props.stock) ? 1 : 0),
    };
  });

  function reportDraft(result: StockAdjustmentDraftResult) {
    if (!visible.current) return;
    latestDraft.current = result;
    setDraft(result);
  }

  function hostCurrent() {
    return (
      visible.current &&
      safe(() => root?.isCurrent(root.proof) === true) &&
      safe(props.isHostCurrent) &&
      safe(props.isStagedCurrent) &&
      safe(() => committed.current?.props.isHostCurrent() === true) &&
      safe(() => committed.current?.props.isStagedCurrent() === true) &&
      committed.current?.props.connection === props.connection
    );
  }

  function resolutionOpening(proof: WorkspaceWriteCapabilities) {
    return capture({
      kind: 'stock_adjustment',
      capability: proof,
      isCapabilityCurrent: capabilities.isCurrent,
      connection: props.connection,
      isOpeningCurrent: hostCurrent,
      isStagedCurrent: props.isStagedCurrent,
      isDispatchCurrent: () => false,
    });
  }

  function resolutionBridge(proof: WorkspaceWriteCapabilities) {
    try {
      return createStockRecoveryBridge({
        adapter: props.adapter,
        opening: resolutionOpening(proof),
        context: {
          active: true,
          client,
          scope: props.scope,
          permissions: props.permissions,
          stock: props.stock,
          refreshBeforeSubmit: async () => false,
        },
        testDependencies: props.testDependencies,
      });
    } catch {
      return null;
    }
  }

  // Before offering a new draft inspect the shared local slot, without a write grant or
  // automatic status/clear. A fresh writer action below rechecks that slot before reserve.
  useLayoutEffect(() => {
    if (!capability || busy.current || touched.current || !hostCurrent()) return;
    if (!capabilities.isCurrent(capability)) return;
    const bridge = resolutionBridge(capability);
    const actions = bridge?.owner.open(bridge.context);
    let active = true;
    if (!bridge || !actions) {
      void Promise.resolve().then(() => {
        if (active && !busy.current && !touched.current && hostCurrent()) setStatus('blocked');
      });
      return () => {
        active = false;
      };
    }
    void actions.inspect().then((result) => {
      if (
        active &&
        !busy.current &&
        !touched.current &&
        hostCurrent() &&
        capabilities.isCurrent(capability)
      ) {
        setInspectedProof(capability);
        setStatus(result);
      }
    });
    return () => {
      active = false;
      actions.close();
    };
    // Only a new settled proof or provider/connection replacement needs a new inspection.
    // The capture and committed host lifetime checks are used at the actual action boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capability, capture, client, props.adapter, props.connection]);

  async function submit() {
    const current = committed.current;
    const reviewed = latestDraft.current;
    const selectedStock = props.stock;
    const proof = capability;
    if (
      !current ||
      current.render !== renderLease ||
      !hostCurrent() ||
      busy.current ||
      touched.current ||
      status !== 'clear' ||
      !reviewed?.input ||
      reviewed !== draft ||
      !selectedStock ||
      !proof ||
      inspectedProof !== proof ||
      !capabilities.isCurrent(proof) ||
      !safe(props.isDispatchCurrent)
    )
      return;
    const reviewedScope = Object.freeze({ ...props.scope });
    const reviewedPermissions = Object.freeze([...props.permissions]);
    const reviewedScopeKey = createStockAdjustmentDraftKey(reviewedScope, reviewedPermissions);
    const reviewedStock = Object.freeze({ ...selectedStock });
    const reviewedStockKey = stockKey(reviewedStock);
    const lifetime = () =>
      hostCurrent() &&
      committed.current?.stockEpoch === current.stockEpoch &&
      stockKey(committed.current?.props.stock) === reviewedStockKey &&
      committed.current?.scopeKey === reviewedScopeKey &&
      createStockAdjustmentDraftKey(props.scope, props.permissions) === reviewedScopeKey &&
      latestDraft.current === reviewed;
    const action = begin({
      kind: 'stock_adjustment',
      capability: proof,
      isCapabilityCurrent: capabilities.isCurrent,
      refreshCapability: capabilities.refresh,
      connection: props.connection,
      isOpeningCurrent: lifetime,
      isStagedCurrent: props.isStagedCurrent,
      isDispatchCurrent: () =>
        safe(props.isDispatchCurrent) &&
        safe(() => committed.current?.props.isDispatchCurrent() === true),
    });
    if (!action) return;
    busy.current = true;
    touched.current = true;
    actionRef.current = action;
    setActiveAction(action);
    setStatus('sending');
    try {
      const fresh = await action.refresh();
      if (!fresh || !lifetime() || !fresh.canPrepare()) {
        if (hostCurrent()) setStatus('blocked');
        return;
      }
      // The old canonical serial was intentionally retired by refresh(). Construct the
      // only writer binding now; never refresh that canonical proof again after reserve.
      const bridge = createStockRecoveryBridge({
        adapter: props.adapter,
        opening: fresh,
        context: {
          active: true,
          client,
          scope: reviewedScope,
          permissions: reviewedPermissions,
          stock: reviewedStock,
          capability: createStockAdjustmentCapability(reviewedScope, reviewedPermissions),
          refreshBeforeSubmit: async () => {
            if (!lifetime() || !fresh.canPrepare()) return false;
            const next = await props.readFreshStock();
            return (
              lifetime() &&
              fresh.canPrepare() &&
              stockKey(next) === reviewedStockKey &&
              Boolean(
                readStockLevel(
                  next,
                  reviewedScope,
                  createStockAdjustmentPermissionKey(reviewedPermissions)
                )
              )
            );
          },
        },
        testDependencies: props.testDependencies,
      });
      const actions = bridge?.owner.open(bridge.context);
      if (!actions || !lifetime() || !fresh.canPrepare()) {
        actions?.close();
        if (hostCurrent()) setStatus('blocked');
        return;
      }
      bindingRef.current = actions;
      const result = await actions.submit(reviewed);
      if (lifetime() && fresh.isCurrent()) {
        setStatus(result);
        if (result === 'committed' || result === 'definitive_not_committed') props.onRefreshStock();
      } else if (hostCurrent()) setStatus('blocked');
    } catch {
      if (hostCurrent()) setStatus('blocked');
    } finally {
      bindingRef.current?.close();
      bindingRef.current = null;
      action.retire();
      actionRef.current = null;
      busy.current = false;
      if (visible.current) setActiveAction(null);
    }
  }

  async function resolve() {
    const proof = capability;
    if (
      committed.current?.render !== renderLease ||
      !hostCurrent() ||
      busy.current ||
      !proof ||
      !capabilities.isCurrent(proof) ||
      !['pending', 'blocked', 'busy', 'inactive'].includes(status)
    )
      return;
    busy.current = true;
    touched.current = true;
    setStatus('checking');
    try {
      const bridge = resolutionBridge(proof);
      const actions = bridge?.owner.open(bridge.context);
      if (!actions || !bridge) {
        if (hostCurrent()) setStatus('blocked');
        return;
      }
      bindingRef.current = actions;
      const result = await actions.resolve();
      if (hostCurrent() && bridge.context.isCurrent()) {
        setStatus(result === 'clear' ? 'blocked' : result);
        if (result === 'committed' || result === 'definitive_not_committed') props.onRefreshStock();
      } else if (hostCurrent()) setStatus('blocked');
    } catch {
      if (hostCurrent()) setStatus('blocked');
    } finally {
      bindingRef.current?.close();
      bindingRef.current = null;
      busy.current = false;
    }
  }

  function close() {
    if (committed.current?.render !== renderLease || !visible.current) return;
    visible.current = false;
    actionRef.current?.retire();
    bindingRef.current?.close();
    props.onClose();
  }

  const currentAuthority = Boolean(
    capability &&
    capabilities.isCurrent(capability) &&
    safe(props.isHostCurrent) &&
    safe(props.isStagedCurrent)
  );
  const canEdit =
    status === 'clear' &&
    currentAuthority &&
    capability === inspectedProof &&
    capability?.canAdjustStock &&
    safe(props.isDispatchCurrent) &&
    canAdjustStock(props.permissions) &&
    Boolean(
      readStockLevel(
        props.stock,
        props.scope,
        createStockAdjustmentPermissionKey(props.permissions)
      )
    );
  const showDraft =
    canEdit ||
    (status === 'sending' && safe(props.isDispatchCurrent) && activeAction?.isLifetimeCurrent());
  return (
    <Modal isOpen title="Adjust stock" onClose={close}>
      <ModalBody>
        {showDraft ? (
          <>
            <Text variant="bodyCompact">
              Review this signed change. The server applies it to current stock.
            </Text>
            <StockAdjustmentDraftForm
              scope={props.scope}
              permissions={props.permissions}
              stock={props.stock}
              onDraftChange={reportDraft}
              notice="Submit once. If the response is lost, check recovery status instead of retrying."
            />
          </>
        ) : (
          <Banner tone="info">
            {currentAuthority && status === 'committed'
              ? 'The server confirmed a recovered operation. Stock was refreshed; reopen to make a new adjustment.'
              : currentAuthority && status === 'definitive_not_committed'
                ? 'The server confirmed an operation did not commit. Reopen after reviewing current stock.'
                : status === 'checking' || status === 'sending'
                  ? 'Checking operation recovery…'
                  : 'Recovery is unresolved or unavailable. Do not retry or start another adjustment.'}
          </Banner>
        )}
      </ModalBody>
      <ModalFooter>
        <Button label="Close" variant="secondary" onPress={close} />
        {canEdit ? (
          <Button label="Adjust stock" disabled={!draft?.input} onPress={() => void submit()} />
        ) : null}
        {currentAuthority && ['pending', 'blocked', 'busy', 'inactive'].includes(status) ? (
          <Button label="Check recovery status" onPress={() => void resolve()} />
        ) : null}
      </ModalFooter>
    </Modal>
  );
}
