import {
  ApiError,
  createScopedApiClient,
  editProductMetadata,
  getProductMetadataReadiness,
  useApiClient,
} from '@repo/api-client';
import {
  editProductMetadataResponseSchema,
  type EditProductMetadataInput,
  type EditProductMetadataScope,
  type ProductMetadataReadiness,
} from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';

import { useInboxActionOpening, type InboxActionOpening } from '@/inbox/received/actionOpening';

import { ProductMetadataEditor, type ProductMetadataEditPhase } from './productMetadataEditor';

export const PRODUCT_METADATA_ENTRY_MOUNTED = false;

/** Retire the immutable canonical child receipt synchronously whenever the catalog's
 * applied filter, selected row, product revision or membership proof changes. */
export type ProductMetadataSelection = Readonly<{
  scope: Readonly<EditProductMetadataScope>;
  sessionId: string;
  permissionFingerprint: string;
  productVersion: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
}>;

type WriteRecord = Readonly<{ token: object; pending: boolean }>;

/** Canonical catalog parent retains this owner across child re-openings. Only identity
 * and operation state are retained, never metadata. An unknown outcome is not a receipt. */
export class ProductMetadataVisitOwner {
  private readonly work = new Map<string, WriteRecord>();
  private key(scope: EditProductMetadataScope) {
    return JSON.stringify(
      [scope.workspaceId, scope.memberId, scope.userId, scope.productId].map((id) =>
        id.toLowerCase()
      )
    );
  }
  snapshot(scope: EditProductMetadataScope) {
    return this.work.get(this.key(scope));
  }
  begin(scope: EditProductMetadataScope) {
    const key = this.key(scope);
    if (this.work.has(key)) return null;
    const token = {};
    this.work.set(key, { token, pending: true });
    return token;
  }
  settle(scope: EditProductMetadataScope, token: object, confirmed: boolean) {
    const key = this.key(scope);
    const entry = this.work.get(key);
    if (entry?.token !== token) return;
    if (confirmed) this.work.delete(key);
    else this.work.set(key, { token, pending: false });
  }
  acknowledgeFreshRead(scope: EditProductMetadataScope, expected: WriteRecord | undefined) {
    const key = this.key(scope);
    // Never clear a newer operation's uncertainty using an earlier read.
    if (expected?.pending || this.work.get(key) !== expected) return false;
    this.work.delete(key);
    return true;
  }
}

type Props = {
  selection: ProductMetadataSelection;
  owner: ProductMetadataVisitOwner;
  onClose: () => void;
  /** Must latch at the original canonical catalog visit only, even on retired 401/403/404. */
  onRefusal: (error: ApiError) => void;
  enabled?: boolean;
  /** Explicitly injected in a staged selected-details composition; production supplies neither. */
  writer?: typeof editProductMetadata;
  requireInjectedWriter?: boolean;
};

/** The actual catalog route is unchanged. A synthetic enabled mount can exercise
 * the existing editor; default-off renders nothing and admits no requests. */
export function StagedProductMetadataEntry({
  enabled = PRODUCT_METADATA_ENTRY_MOUNTED,
  writer,
  requireInjectedWriter = false,
  ...props
}: Props) {
  return enabled && (!requireInjectedWriter || writer) ? (
    <EnabledProductMetadataEntry {...props} writer={writer ?? editProductMetadata} />
  ) : null;
}

type Attempt = {
  selection: ProductMetadataSelection;
  opening: InboxActionOpening;
  signal: AbortSignal;
  isCurrent: () => boolean;
  client: NonNullable<ReturnType<typeof createScopedApiClient>>;
  retire: () => void;
};
type ReadState = {
  attempt: Attempt;
  value?: ProductMetadataReadiness;
  phase: ProductMetadataEditPhase | 'loading' | 'unavailable' | 'reload';
};

function EnabledProductMetadataEntry({
  selection,
  owner,
  onClose,
  onRefusal,
  writer,
}: Omit<Props, 'enabled' | 'writer' | 'requireInjectedWriter'> & {
  writer: typeof editProductMetadata;
}) {
  const client = useApiClient();
  const { scope, sessionId, permissionFingerprint } = selection;
  const { opening } = useInboxActionOpening(client, {
    userId: scope.userId,
    sessionId,
    workspaceId: scope.workspaceId,
    permissionFingerprint,
  });
  const [reloadRequest, setReloadRequest] = useState<{
    selection: ProductMetadataSelection;
    opening: InboxActionOpening;
    serial: number;
  } | null>(null);
  const reload =
    reloadRequest?.selection === selection && reloadRequest.opening === opening
      ? reloadRequest.serial
      : 0;
  const [state, setState] = useState<ReadState | null>(null);
  const registered = useRef<Attempt | null>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    let attempt: Attempt;
    const isCurrent = () =>
      registered.current === attempt &&
      !controller.signal.aborted &&
      opening.isCurrent() &&
      !selection.signal.aborted &&
      selection.isCurrent();
    const scopedClient = createScopedApiClient(client, isCurrent);
    if (!scopedClient) {
      setState(null);
      return;
    }
    const retire = () => {
      controller.abort();
      if (registered.current === attempt) {
        registered.current = null;
        setState(null);
      }
    };
    attempt = {
      selection,
      opening,
      signal: controller.signal,
      isCurrent,
      client: scopedClient,
      retire,
    };
    registered.current = attempt;
    opening.signal.addEventListener('abort', retire, { once: true });
    selection.signal.addEventListener('abort', retire, { once: true });
    const prior = owner.snapshot(scope);
    if (isCurrent()) {
      if (prior?.pending || (prior && reload === 0)) {
        setState({ attempt, phase: 'reload' });
      } else {
        setState({ attempt, phase: 'loading' });
        void getProductMetadataReadiness(scopedClient, scope, controller.signal).then(
          (value) => {
            if (!isCurrent()) return;
            if (
              (reload > 0 && !owner.acknowledgeFreshRead(scope, prior)) ||
              owner.snapshot(scope)
            ) {
              setState({ attempt, phase: 'reload' });
              return;
            }
            setState({
              attempt,
              value,
              phase: !value.canEditMetadata
                ? 'unavailable'
                : reload === 0 && selection.productVersion !== value.product.version
                  ? 'conflict'
                  : 'ready',
            });
          },
          (error: unknown) => {
            if (error instanceof ApiError && [401, 403, 404].includes(error.status))
              onRefusal(error);
            if (isCurrent()) setState({ attempt, phase: 'unavailable' });
          }
        );
      }
    } else setState(null);
    return () => {
      controller.abort();
      if (registered.current === attempt) registered.current = null;
      opening.signal.removeEventListener('abort', retire);
      selection.signal.removeEventListener('abort', retire);
    };
  }, [client, opening, selection, scope, owner, reload, onRefusal, writer]);

  if (
    !state ||
    state.attempt.selection !== selection ||
    state.attempt.opening !== opening ||
    !state.attempt.isCurrent()
  )
    return null;
  const { value, phase, attempt } = state;
  const { isCurrent } = attempt;
  const reloadCurrent = () => {
    if (!isCurrent()) return;
    attempt.retire();
    setReloadRequest({ selection, opening, serial: reload + 1 });
  };
  const close = () => {
    if (!isCurrent()) return;
    attempt.retire();
    onClose();
  };
  function submit(input: EditProductMetadataInput) {
    if (
      !isCurrent() ||
      phase !== 'ready' ||
      !value?.canEditMetadata ||
      input.expectedVersion !== value.product.version
    )
      return;
    const token = owner.begin(scope);
    if (!token) return;
    setState({ attempt, value, phase: 'saving' });
    void Promise.resolve()
      .then(() => {
        if (!isCurrent()) throw new Error('Product edit opening retired.');
        return writer(attempt.client, scope, input, attempt.signal);
      })
      .then(
        (result) => {
          // Retired successes never attribute a saved status to the successor opening.
          const current = isCurrent();
          const parsed = editProductMetadataResponseSchema.safeParse(result);
          const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
          const confirmed =
            parsed.success &&
            sameId(parsed.data.actor.workspaceId, scope.workspaceId) &&
            sameId(parsed.data.actor.userId, scope.userId) &&
            sameId(parsed.data.actor.memberId, scope.memberId) &&
            sameId(parsed.data.product.id, scope.productId) &&
            parsed.data.product.version === input.expectedVersion + 1 &&
            parsed.data.product.name === input.name &&
            parsed.data.product.description === input.description &&
            parsed.data.product.category === input.category;
          owner.settle(scope, token, current && confirmed);
          if (current) setState({ attempt, value, phase: confirmed ? 'saved' : 'uncertain' });
        },
        (error: unknown) => {
          owner.settle(scope, token, false);
          const refused = error instanceof ApiError && [401, 403, 404].includes(error.status);
          if (refused) onRefusal(error);
          if (isCurrent())
            setState({
              attempt,
              value,
              phase: refused
                ? 'refused'
                : error instanceof ApiError &&
                    error.status === 409 &&
                    error.code === 'product_version_conflict'
                  ? 'conflict'
                  : 'uncertain',
            });
        }
      );
  }

  if (phase === 'loading') return <Text>Loading current product details…</Text>;
  if (phase === 'reload')
    return (
      <>
        <Text>
          The previous update has no verified outcome. Reload current details; it will not be
          retried.
        </Text>
        <Button label="Reload current details" onPress={reloadCurrent} />
        <Button label="Close" onPress={close} />
      </>
    );
  if (phase === 'unavailable' || !value)
    return (
      <>
        <Text>Product editing is not available.</Text>
        <Button label="Close" onPress={close} />
      </>
    );
  return (
    <ProductMetadataEditor
      key={reload}
      actor={value.actor}
      product={value.product}
      phase={phase}
      isCurrent={isCurrent}
      onSubmit={submit}
      onReload={reloadCurrent}
      onCancel={close}
    />
  );
}
