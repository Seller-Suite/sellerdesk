import {
  ApiError,
  createScopedApiClient,
  getProductMetadataReadiness,
  useApiClient,
  type ApiClient,
  type editProductMetadata,
} from '@repo/api-client';
import {
  editProductMetadataScopeSchema,
  type EditProductMetadataScope,
  type ProductMetadataReadiness,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';

import type { InboxActionOpening } from '@/inbox/received/actionOpening';
import type { PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { Product } from '../catalogRows';
import {
  StagedProductMetadataEntry,
  type ProductMetadataSelection,
  type ProductMetadataVisitOwner,
} from './stagedProductMetadataEntry';

export type ProductMetadataActor = Readonly<{
  workspaceId: string;
  userId: string;
  sessionId: string;
  permissionFingerprint: string;
}>;
type StagedWriter = Readonly<{
  writer: typeof editProductMetadata;
  isCurrent: () => boolean;
}>;
type Props = {
  product: Product;
  actor: ProductMetadataActor;
  opening: InboxActionOpening;
  /** Exact selection in the canonical catalog visit, retired synchronously on Back/filter/actor change. */
  isSelectedCurrent: () => boolean;
  visit: PrivateReadVisit;
  owner: ProductMetadataVisitOwner;
  /** Not supplied by the actual route. No implicit writer or create-product gate. */
  stagedEdit?: StagedWriter;
};
type Selection = {
  product: Product;
  productId: string;
  productVersion: number;
  actor: ProductMetadataActor;
  opening: InboxActionOpening;
  controller: AbortController;
  isCurrent: () => boolean;
};

function sameActor(a: ProductMetadataActor, b: ProductMetadataActor) {
  return (
    a.workspaceId === b.workspaceId &&
    a.userId === b.userId &&
    a.sessionId === b.sessionId &&
    a.permissionFingerprint === b.permissionFingerprint
  );
}
function current(check: () => boolean) {
  try {
    return check() === true;
  } catch {
    return false;
  }
}
function isRefusal(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

/** Explicit bounded details entry on the existing selected-product variant page. No requests or
 * extra member proof before the seller opens details. No production edit action. */
export function SelectedProductMetadataDetails(props: Props) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const active = useRef<Selection | null>(null);
  const committed = useRef<{ props: Props; lease: object } | null>(null);
  const lease = {};
  useLayoutEffect(() => {
    committed.current = { props, lease };
    const previous = active.current;
    if (
      previous &&
      (previous.product !== props.product ||
        previous.productId !== props.product.id ||
        previous.productVersion !== props.product.version ||
        previous.opening !== props.opening ||
        !sameActor(previous.actor, props.actor))
    ) {
      previous.controller.abort();
      active.current = null;
    }
  });
  useLayoutEffect(
    () => () => {
      committed.current = null;
      active.current?.controller.abort();
      active.current = null;
    },
    []
  );

  function open() {
    if (
      committed.current?.lease !== lease ||
      !current(props.isSelectedCurrent) ||
      !props.opening.isCurrent() ||
      !props.visit.isCurrent()
    )
      return;
    active.current?.controller.abort();
    const controller = new AbortController();
    const actor = Object.freeze({ ...props.actor });
    const entry: Selection = {
      product: props.product,
      productId: props.product.id,
      productVersion: props.product.version,
      actor,
      opening: props.opening,
      controller,
      isCurrent: () => {
        const latest = committed.current?.props;
        return (
          active.current === entry &&
          !controller.signal.aborted &&
          latest?.product === entry.product &&
          latest.product.id === entry.productId &&
          latest.product.version === entry.productVersion &&
          latest.opening === entry.opening &&
          sameActor(latest.actor, entry.actor) &&
          current(props.isSelectedCurrent) &&
          current(latest.isSelectedCurrent) &&
          entry.opening.isCurrent() &&
          props.visit.isCurrent()
        );
      },
    };
    active.current = entry;
    setSelection(entry);
  }
  function close(entry: Selection) {
    if (active.current !== entry) return;
    active.current = null;
    entry.controller.abort();
    setSelection(null);
  }

  const matching =
    selection?.product === props.product &&
    selection.productId === props.product.id &&
    selection.productVersion === props.product.version &&
    selection.opening === props.opening &&
    sameActor(selection.actor, props.actor) &&
    selection.isCurrent();
  return matching && selection ? (
    <DetailsPanel
      selection={selection}
      owner={props.owner}
      visit={props.visit}
      stagedEdit={props.stagedEdit}
      onClose={() => close(selection)}
    />
  ) : (
    <Button label="View product details" variant="secondary" onPress={open} />
  );
}

type Attempt = {
  scope: EditProductMetadataScope;
  capability: WorkspaceWriteCapabilities;
  selection: Selection;
  controller: AbortController;
  client: ApiClient;
  isCurrent: () => boolean;
  retire: () => void;
};
type ReadState = {
  attempt: Attempt;
  phase: 'loading' | 'unavailable' | 'ready';
  value?: ProductMetadataReadiness;
};

function DetailsPanel({
  selection,
  owner,
  visit,
  stagedEdit,
  onClose,
}: {
  selection: Selection;
  owner: ProductMetadataVisitOwner;
  visit: PrivateReadVisit;
  stagedEdit?: StagedWriter;
  onClose: () => void;
}) {
  const client = useApiClient();
  const connection = useMemo(
    () => ({
      // This immutable target wraps the *already* root/member/selection/focus/foreground/native
      // admitted catalog opening. It never makes an unavailable native connection positive.
      getSnapshot: () => (selection.isCurrent() ? 1 : null),
      subscribe(notify: () => void) {
        const signals = [selection.controller.signal, selection.opening.signal];
        signals.forEach((signal) => signal.addEventListener('abort', notify, { once: true }));
        return () => signals.forEach((signal) => signal.removeEventListener('abort', notify));
      },
    }),
    [selection]
  );
  const capabilities = useWorkspaceWriteCapabilities({
    enabled: true,
    visitId: selection.productId,
    connection,
    onAccessRefused: () => visit.refuse(),
  });
  const proof = capabilities.capability;
  const [reload, setReload] = useState(0);
  const [read, setRead] = useState<ReadState | null>(null);
  const [edit, setEdit] = useState<{
    attempt: Attempt;
    selection: ProductMetadataSelection;
    staged: StagedWriter;
  } | null>(null);
  const registered = useRef<Attempt | null>(null);
  const rendered = useRef<object | null>(null);
  const committedStaged = useRef<StagedWriter | undefined>(undefined);
  const lease = {};
  useLayoutEffect(() => {
    rendered.current = lease;
    return () => {
      rendered.current = null;
    };
  });
  useLayoutEffect(() => {
    committedStaged.current = stagedEdit;
    return () => {
      if (committedStaged.current === stagedEdit) committedStaged.current = undefined;
    };
  }, [stagedEdit]);

  useLayoutEffect(() => {
    if (
      !proof ||
      !selection.isCurrent() ||
      !capabilities.isCurrent(proof) ||
      proof.workspaceId !== selection.actor.workspaceId ||
      [...proof.permissions].sort().join(',') !== selection.actor.permissionFingerprint ||
      !proof.permissions.includes('products.read')
    )
      return;
    const parsed = editProductMetadataScopeSchema.safeParse({
      productId: selection.productId,
      workspaceId: selection.actor.workspaceId,
      userId: selection.actor.userId,
      memberId: proof.memberId,
    });
    if (!parsed.success) return;
    const controller = new AbortController();
    let attempt: Attempt;
    const isCurrent = () =>
      registered.current === attempt &&
      !controller.signal.aborted &&
      selection.isCurrent() &&
      capabilities.isCurrent(proof);
    const scoped = createScopedApiClient(client, isCurrent);
    if (!scoped) return;
    const retire = () => {
      controller.abort();
      if (registered.current === attempt) registered.current = null;
    };
    attempt = {
      scope: Object.freeze(parsed.data),
      capability: proof,
      selection,
      controller,
      client: scoped,
      isCurrent,
      retire,
    };
    registered.current = attempt;
    const signals = [selection.controller.signal, selection.opening.signal];
    signals.forEach((signal) => signal.addEventListener('abort', retire, { once: true }));
    void Promise.resolve().then(async () => {
      if (!isCurrent()) return;
      setRead({ attempt, phase: 'loading' });
      try {
        const value = await getProductMetadataReadiness(scoped, attempt.scope, controller.signal);
        if (isCurrent()) setRead({ attempt, phase: 'ready', value });
      } catch (error) {
        // Same canonical visit refusal survives a closed/changed child, never another visit.
        if (isRefusal(error)) visit.refuse();
        if (isCurrent()) setRead({ attempt, phase: 'unavailable' });
      }
    });
    return () => {
      retire();
      signals.forEach((signal) => signal.removeEventListener('abort', retire));
    };
    // The returned proof callback is bound to its exact canonical read/attempt; comparing
    // proof identity in the dependency list avoids rerunning on unrelated state renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proof, selection, client, reload, visit.refuse]);

  const state =
    selection.isCurrent() &&
    read?.attempt.capability === proof &&
    read.attempt.selection === selection &&
    read.attempt.isCurrent()
      ? read
      : null;
  const value = state?.phase === 'ready' ? state.value : undefined;
  const canStage =
    !!value &&
    value.canEditMetadata &&
    value.product.version === selection.productVersion &&
    proof?.permissions.includes('products.write') &&
    !!stagedEdit?.writer &&
    current(stagedEdit.isCurrent);
  function retry() {
    if (rendered.current !== lease || !selection.isCurrent()) return;
    registered.current?.retire();
    setEdit(null);
    if (!proof || !capabilities.isCurrent(proof)) void capabilities.refresh();
    else setReload((n) => n + 1);
  }
  function beginEdit() {
    if (
      rendered.current !== lease ||
      !state ||
      !value ||
      !canStage ||
      !stagedEdit ||
      !state.attempt.isCurrent() ||
      !current(stagedEdit.isCurrent)
    )
      return;
    const attempt = state.attempt;
    const entry = Object.freeze({
      scope: attempt.scope,
      sessionId: selection.actor.sessionId,
      permissionFingerprint: selection.actor.permissionFingerprint,
      productVersion: value.product.version,
      signal: attempt.controller.signal,
      isCurrent: () =>
        attempt.isCurrent() &&
        committedStaged.current === stagedEdit &&
        current(stagedEdit.isCurrent),
    });
    setEdit({ attempt, selection: entry, staged: stagedEdit });
  }
  const editing =
    edit &&
    edit.attempt === state?.attempt &&
    edit.staged === stagedEdit &&
    canStage &&
    edit.selection.isCurrent();

  return (
    <View className="my-3 gap-3 rounded-lg border border-border bg-card p-3">
      <Text accessibilityRole="header" variant="title">
        Product details
      </Text>
      {value ? (
        <>
          <Text variant="label">Name</Text>
          <Text>{value.product.name}</Text>
          <Text variant="label">Description</Text>
          <Text>{value.product.description ?? 'None'}</Text>
          <Text variant="label">Category</Text>
          <Text>{value.product.category ?? 'None'}</Text>
          {value.product.version !== selection.productVersion ? (
            <Text className="text-muted-foreground">
              Details changed since the catalog was loaded. Return to products before editing.
            </Text>
          ) : null}
          {canStage && !editing ? (
            <Button label="Edit product details" onPress={beginEdit} />
          ) : null}
          {editing ? (
            <StagedProductMetadataEntry
              enabled
              requireInjectedWriter
              writer={edit.staged.writer}
              owner={owner}
              selection={edit.selection}
              onRefusal={visit.refuse}
              onClose={() => {
                if (!edit.selection.isCurrent() || registered.current !== edit.attempt) return;
                // A saved (or canceled) editor may have changed the authoritative metadata.
                // Retire this exact outer read before showing any details, and re-read; never
                // let a retained old editor callback retire or overwrite a successor attempt.
                edit.attempt.retire();
                setRead(null);
                setEdit(null);
                setReload((n) => n + 1);
              }}
            />
          ) : null}
        </>
      ) : state?.phase === 'loading' ||
        capabilities.isPending ||
        (!proof && !capabilities.error) ? (
        <Text accessibilityLiveRegion="polite">Loading current product details…</Text>
      ) : (
        <>
          <Text>Could not verify current product details.</Text>
          <Button label="Reload product details" variant="secondary" onPress={retry} />
        </>
      )}
      <Button label="Close product details" variant="secondary" onPress={onClose} />
    </View>
  );
}
