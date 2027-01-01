import {
  ApiError,
  useApiClient,
  type ApiClient,
  type TemplateChooserFilters,
} from '@repo/api-client';
import {
  templatePreviewResponseSchema,
  type ApprovedTemplate,
  type Permission,
  type TemplatePreviewResponse,
} from '@repo/contracts';
import { Banner, Box, Button, Chip, Modal, ModalBody, ModalFooter, SearchInput } from '@repo/ui';
import { skipToken, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import type { RootSessionProof } from '@/auth/rootSessionAuthority';
import type { WorkspaceSelectionReceipt } from '@/shell/selectionProof';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { TEMPLATE_PAGE_SIZE } from './constants';
import { templateChooserStrings as copy } from './strings';
import { TemplateList } from './templateList';
import { TemplatePreview } from './templatePreview';
import { describeLoadError, formatSyncedAt } from './utils';

const DEFAULT_ENABLED = false;
const queryRoot = 'actor-bound-template-preview';
const inactiveQueryKey = ['actor-bound-template-preview-inactive'] as const;
const ids = new WeakMap<object, number>();
let nextId = 0;
function id(object: object) {
  if (!ids.has(object)) ids.set(object, ++nextId);
  return ids.get(object)!;
}

/** The future #227 thread host must issue one immutable, synchronous, never-reviving opening
 * after actual capability/member, selected conversation/channel, root, focus, visibility and connection proof.
 * A rendered session or channel id alone is not authority. No default live host exists. */
export type TemplatePreviewOpening = Readonly<{
  client: ApiClient;
  rootProof: RootSessionProof;
  selection: WorkspaceSelectionReceipt;
  workspaceId: string;
  userId: string;
  sessionId: string;
  memberId: string;
  conversationId: string;
  channel: Readonly<{ id: string; type: 'whatsapp' | 'instagram' }>;
  permissions: readonly Permission[];
  signal: AbortSignal;
  isCurrent: () => boolean;
}>;
export type TemplatePreviewPort = Readonly<{
  read: (
    opening: TemplatePreviewOpening,
    filters: TemplateChooserFilters,
    request: Readonly<{ signal: AbortSignal; isCurrent: () => boolean }>
  ) => Promise<TemplatePreviewResponse>;
}>;
export type TemplatePreviewOnlyChooserProps = {
  isOpen: boolean;
  onClose: () => void;
  opening?: TemplatePreviewOpening;
  port?: TemplatePreviewPort | null;
  enabled?: boolean;
  topInset?: number;
  bottomInset?: number;
};

type Lifetime = Readonly<{ id: number; controller: AbortController }>;
type FilterLease = Readonly<{
  id: number;
  draft: string;
  language: string | undefined;
  controller: AbortController;
}>;
function createFilterLease(draft = '', language?: string): FilterLease {
  return Object.freeze({ id: ++nextId, draft, language, controller: new AbortController() });
}
function createLifetimeOwner() {
  let current: Lifetime | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: Lifetime | null) => {
    current = next;
    [...listeners].forEach((listener) => listener());
  };
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    activate() {
      current?.controller.abort();
      const next = Object.freeze({ id: ++nextId, controller: new AbortController() });
      publish(next);
      return next;
    },
    retire(lifetime: Lifetime) {
      lifetime.controller.abort();
      if (current === lifetime) publish(null);
    },
    isCurrent(lifetime: Lifetime) {
      return current === lifetime && !lifetime.controller.signal.aborted;
    },
  };
}
const noLifetime = () => null;
function createRefusal() {
  let status: ApiError | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refuse(error: ApiError) {
      if (status) return;
      status = new ApiError(error.status, error.code, 'Template preview refused.');
      [...listeners].forEach((listener) => listener());
    },
  };
}
const refusals = new WeakMap<TemplatePreviewOpening, ReturnType<typeof createRefusal>>();
function refusalFor(opening: TemplatePreviewOpening) {
  if (!refusals.has(opening)) refusals.set(opening, createRefusal());
  return refusals.get(opening)!;
}
const fingerprint = (permissions: readonly Permission[]) => [...permissions].sort().join(',');
class RetiredPreview extends Error {
  constructor() {
    super('Template preview retired.');
  }
}

function Gate({
  opening,
  port,
  onClose,
}: {
  opening: TemplatePreviewOpening;
  port: TemplatePreviewPort;
  onClose: () => void;
}) {
  const root = useRootSessionDispatch();
  const client = useApiClient();
  const { selectionProof } = useWorkspaceContext();
  const [scope] = useState(() => ({
    ...opening,
    channelId: opening.channel.id,
    channelType: opening.channel.type,
    permissionsFingerprint: fingerprint(opening.permissions),
  }));
  const selection = scope.selection;
  const actor = scope.rootProof.authority;
  const isCurrent = () =>
    Boolean(
      opening.client === scope.client &&
      opening.rootProof === scope.rootProof &&
      opening.selection === scope.selection &&
      opening.workspaceId === scope.workspaceId &&
      opening.userId === scope.userId &&
      opening.sessionId === scope.sessionId &&
      opening.memberId === scope.memberId &&
      opening.conversationId === scope.conversationId &&
      opening.channel.id === scope.channelId &&
      opening.channel.type === scope.channelType &&
      fingerprint(opening.permissions) === scope.permissionsFingerprint &&
      opening.signal === scope.signal &&
      opening.isCurrent === scope.isCurrent &&
      !opening.signal.aborted &&
      opening.isCurrent() &&
      client === opening.client &&
      root?.proof === opening.rootProof &&
      root.isCurrent(opening.rootProof) &&
      opening.rootProof.access?.canUseWorkspace &&
      actor.kind === 'signed-in' &&
      actor.userId === opening.userId &&
      actor.sessionId === opening.sessionId &&
      selectionProof?.getSnapshot() === selection &&
      selection.workspaceId === opening.workspaceId &&
      selection.authority?.client === client &&
      selection.authority.userId === opening.userId &&
      selection.authority.sessionId === opening.sessionId &&
      selection.permissionFingerprint === fingerprint(opening.permissions) &&
      opening.permissions.includes('inbox.read') &&
      opening.memberId &&
      opening.conversationId &&
      opening.channel.id
    );
  const ready = useSyncExternalStore(
    (notify) => {
      const stop = selectionProof?.subscribe(notify);
      opening.signal.addEventListener('abort', notify);
      return () => {
        stop?.();
        opening.signal.removeEventListener('abort', notify);
      };
    },
    isCurrent,
    () => false
  );
  if (!ready)
    return (
      <ModalBody>
        <Banner tone="info">{copy.checkingAccess}</Banner>
      </ModalBody>
    );
  if (opening.channel.type !== 'whatsapp')
    return (
      <ModalBody>
        <Banner tone="info">{copy.instagramUnsupported}</Banner>
      </ModalBody>
    );
  return (
    <Reader
      opening={opening}
      port={port}
      isOpeningCurrent={isCurrent}
      key={`${id(opening)}:${id(port)}`}
      onClose={onClose}
    />
  );
}

/** One strictly registered lifetime owns the list, filters, selected preview and private query cache. */
function Reader({
  opening,
  port,
  isOpeningCurrent,
  onClose,
}: {
  opening: TemplatePreviewOpening;
  port: TemplatePreviewPort;
  isOpeningCurrent: () => boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [owner] = useState(createLifetimeOwner);
  const life = useSyncExternalStore(owner.subscribe, owner.getSnapshot, noLifetime);
  const [latch] = useState(() => refusalFor(opening));
  const refused = useSyncExternalStore(latch.subscribe, latch.getSnapshot, noLifetime);
  const [filter, setFilter] = useState(() => createFilterLease());
  const activeFilter = useRef(filter);
  const { draft, language } = filter;
  const [picked, setPicked] = useState<{ template: ApprovedTemplate; snapshot: object } | null>(
    null
  );
  const registration = useRef<object | null>(null);
  useLayoutEffect(() => {
    const lifetime = owner.activate();
    const key = [queryRoot, id(opening), lifetime.id];
    const retire = () => {
      owner.retire(lifetime);
      queryClient.removeQueries({ queryKey: key });
    };
    opening.signal.addEventListener('abort', retire, { once: true });
    if (opening.signal.aborted) retire();
    return () => {
      opening.signal.removeEventListener('abort', retire);
      retire();
    };
  }, [opening, owner, queryClient]);
  const active = Boolean(life && owner.isCurrent(life) && !refused && isOpeningCurrent());
  const current = () =>
    Boolean(
      life &&
      owner.isCurrent(life) &&
      !latch.getSnapshot() &&
      isOpeningCurrent() &&
      activeFilter.current === filter &&
      !filter.controller.signal.aborted
    );
  // No search, language or actor metadata in an inactive cache key. Even active filters are opaque leases.
  const key = active && life ? [queryRoot, id(opening), life.id, filter.id] : inactiveQueryKey;
  const query = useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as string | undefined,
    enabled: active,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    staleTime: 0,
    structuralSharing: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: active
      ? async ({ pageParam, signal }) => {
          if (!life || !current()) throw new RetiredPreview();
          const controller = new AbortController();
          const abort = () => controller.abort();
          for (const source of [
            signal,
            life.controller.signal,
            opening.signal,
            filter.controller.signal,
          ]) {
            source.addEventListener('abort', abort, { once: true });
            if (source.aborted) abort();
          }
          const live = () => !controller.signal.aborted && current();
          try {
            if (!live()) throw new RetiredPreview();
            const raw = await port.read(
              opening,
              {
                q: draft.trim() || undefined,
                language,
                limit: TEMPLATE_PAGE_SIZE,
                cursor: pageParam,
              },
              { signal: controller.signal, isCurrent: live }
            );
            if (!live()) throw new RetiredPreview();
            const page = templatePreviewResponseSchema.parse(raw);
            if (!live()) throw new RetiredPreview();
            if (
              page.workspaceId !== opening.workspaceId ||
              page.userId !== opening.userId ||
              page.sessionId !== opening.sessionId ||
              page.memberId !== opening.memberId ||
              page.conversationId !== opening.conversationId ||
              page.channel.id !== opening.channel.id ||
              fingerprint(page.permissions) !== fingerprint(opening.permissions) ||
              page.items.length > TEMPLATE_PAGE_SIZE ||
              new Set(page.items.map((item) => item.id)).size !== page.items.length ||
              (page.cursor !== null && page.cursor === pageParam)
            )
              throw new Error('Template preview response mismatch.');
            return page;
          } catch (error) {
            if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
              latch.refuse(error);
              queryClient.removeQueries({ queryKey: [queryRoot, id(opening)] });
            }
            throw error;
          } finally {
            for (const source of [
              signal,
              life.controller.signal,
              opening.signal,
              filter.controller.signal,
            ])
              source.removeEventListener('abort', abort);
          }
        }
      : skipToken,
    getNextPageParam: (page) => page.cursor ?? undefined,
  });
  const snapshot =
    active && query.isSuccess && query.fetchStatus === 'idle' ? query.data : undefined;
  const items = snapshot?.pages.flatMap((page) => page.items) ?? [];
  const first = snapshot?.pages[0];
  useLayoutEffect(() => {
    registration.current = snapshot ?? null;
    return () => {
      registration.current = null;
    };
  }, [snapshot]);
  const viewCurrent = () =>
    Boolean(
      snapshot &&
      registration.current === snapshot &&
      current() &&
      queryClient.getQueryState(key)?.fetchStatus === 'idle' &&
      !queryClient.getQueryState(key)?.isInvalidated &&
      queryClient.getQueryData(key) === snapshot
    );
  const preview =
    picked &&
    picked.snapshot === snapshot &&
    items.find(
      (entry) => entry.id === picked.template.id && entry.revision === picked.template.revision
    );
  function retireView() {
    registration.current = null;
    setPicked(null);
  }
  // An event retires its filter/read lease synchronously, before React commits any replacement.
  // Old callbacks and a native credential await cannot dispatch against a successor, even A→B→A.
  function replaceFilter(nextDraft: string, nextLanguage?: string) {
    if (!current() || !life) return;
    filter.controller.abort();
    retireView();
    const next = createFilterLease(nextDraft, nextLanguage);
    activeFilter.current = next;
    setFilter(next);
    queryClient.removeQueries({ queryKey: [queryRoot, id(opening), life.id, filter.id] });
  }
  if (refused)
    return (
      <ModalBody>
        <Banner tone="error">{describeLoadError(refused).message}</Banner>
      </ModalBody>
    );
  if (!active)
    return (
      <ModalBody>
        <Banner tone="info">{copy.checkingAccess}</Banner>
      </ModalBody>
    );
  if (preview)
    return (
      <>
        <ModalBody>
          <TemplatePreview template={preview} />
        </ModalBody>
        <ModalFooter>
          <Button
            label={copy.back}
            variant="secondary"
            onPress={() => {
              if (viewCurrent()) setPicked(null);
            }}
          />
          <Button
            label="Close preview"
            onPress={() => {
              if (viewCurrent()) onClose();
            }}
          />
        </ModalFooter>
      </>
    );
  const reset = () => {
    if (!current() || (!draft && language === undefined)) return;
    replaceFilter('', undefined);
  };
  return (
    <ModalBody>
      <Box className="gap-3">
        <SearchInput
          accessibilityLabel={copy.searchLabel}
          clearAccessibilityLabel={copy.searchClearLabel}
          placeholder={copy.searchLabel}
          value={draft}
          onChangeText={(value) => {
            if (value !== draft) replaceFilter(value, language);
          }}
        />
        {first && first.languages.length > 1 ? (
          <Box className="flex-row flex-wrap gap-2">
            <Chip
              label={copy.allLanguages}
              selected={language === undefined}
              onPress={() => {
                if (viewCurrent() && language !== undefined) replaceFilter(draft, undefined);
              }}
            />
            {first.languages.map((value) => (
              <Chip
                key={value}
                label={value}
                selected={language === value}
                onPress={() => {
                  if (viewCurrent() && language !== value) replaceFilter(draft, value);
                }}
              />
            ))}
          </Box>
        ) : null}
        <TemplateList
          items={items}
          pending={query.isPending || query.isFetching}
          failed={query.isError}
          error={query.error}
          hasFilters={Boolean(language || draft)}
          hasMore={Boolean(snapshot && query.hasNextPage)}
          loadingMore={query.isFetchingNextPage}
          lastSyncedLabel={
            first?.lastSyncedAt ? copy.lastSynced(formatSyncedAt(first.lastSyncedAt)) : undefined
          }
          onClearFilters={reset}
          onRetry={() => {
            if (current() && queryClient.getQueryState(key)?.status === 'error')
              replaceFilter(draft, language);
          }}
          onMore={() => {
            if (viewCurrent()) {
              retireView();
              void query.fetchNextPage();
            }
          }}
          onPick={(template) => {
            if (viewCurrent() && snapshot && items.includes(template))
              setPicked({ template, snapshot });
          }}
        />
      </Box>
    </ModalBody>
  );
}

/** Staged responsive read-only adapter. Hard off unless an exact host proof and authoritative
 * typed read port are explicitly injected. No legacy request, selection callback, interpolation or send. */
export function TemplatePreviewOnlyChooser({
  isOpen,
  onClose,
  opening,
  port,
  enabled = DEFAULT_ENABLED,
  topInset,
  bottomInset,
}: TemplatePreviewOnlyChooserProps) {
  if (!enabled || !opening || !port || !isOpen) return null;
  return (
    <Modal
      isOpen
      onClose={() => {
        if (!opening.signal.aborted && opening.isCurrent()) onClose();
      }}
      title={copy.title}
      topInset={topInset}
      bottomInset={bottomInset}
    >
      <Gate key={id(opening)} opening={opening} port={port} onClose={onClose} />
    </Modal>
  );
}
