import {
  addCustomerTagLink,
  ApiError,
  readCustomerProfileOpening,
  readCustomerTagPage,
  readWorkspaceTagPage,
  removeCustomerTagLink,
  type CustomerProfileEditAttempt,
  type CustomerProfileReadOpening,
  type CustomerTagOpening,
} from '@repo/api-client';
import type {
  CustomerProfileEditSnapshot,
  CustomerTagPage,
  WorkspaceTagPage,
} from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';

import { CustomerNotesSection } from './customerNotes/customerNotesSection';
import type { CustomerNotesOpening } from './customerNotes/types';
import { createCustomerProfileEditSaveGate, CustomerProfileEditForm } from './customerProfileEdit';
import { CustomerTagsEditor } from './customerTags/customerTagsEditor';
import type { CustomerTagAction } from './customerTags/types';
import {
  createCustomerFeaturesAuthority,
  type CustomerFeaturesAuthority,
} from './customerFeaturesAuthority';

type Opening = Readonly<{
  id: string;
  profile: CustomerProfileReadOpening;
  tags: CustomerTagOpening;
  notes: CustomerNotesOpening;
  authority: CustomerFeaturesAuthority;
  /** Irreversible read-only host declaration: a fresh effect may never acquire a write gate. */
  readOnlyLifetime?: true;
  /** The real staged route supplies a new exact committed lifetime for every mount. */
  committedAuthorityLifetime?: true;
  // Actual route must provide fresh permission and actor/selection/connection proof at dispatch.
  isCurrent: () => boolean;
  canWrite: () => boolean;
  onReload: () => void;
}>;

let nextReadLifetimeId = 0;

type Pages = {
  profile: CustomerProfileEditSnapshot;
  assigned: CustomerTagPage;
  suggestions: WorkspaceTagPage | null;
};

function sameActor(opening: Opening) {
  const { profile, tags, notes } = opening;
  return (
    Boolean(opening.id && profile.sessionId) &&
    [tags, notes.scope].every(
      (scope) =>
        scope.workspaceId === profile.workspaceId &&
        scope.customerId === profile.customerId &&
        scope.memberId === profile.memberId &&
        scope.userId === profile.userId &&
        scope.sessionId === profile.sessionId
    )
  );
}
function refused(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

function OpeningSection({ opening }: { opening: Opening }) {
  const [original] = useState(opening);
  const [pages, setPages] = useState<Pages | null>(null);
  const [failed, setFailed] = useState(false);
  const [busyPage, setBusyPage] = useState(false);
  const [formGate] = useState(createCustomerProfileEditSaveGate);
  type Lifetime = { id: number; controller: AbortController; gate: CustomerFeaturesAuthority };
  const activeLifetime = useRef<Lifetime | null>(null);
  const [lifetime, setLifetime] = useState<Lifetime | null>(null);
  const paging = useRef(false);
  const gate = lifetime?.gate ?? opening.authority;
  const canWrite = () => opening.readOnlyLifetime !== true && opening.canWrite();
  const status = useSyncExternalStore(gate.subscribe, gate.getSnapshot, gate.getSnapshot);
  const access = opening.notes.access;
  const accessStatus = useSyncExternalStore(access.subscribe, access.readStatus, access.readStatus);

  const authorityCurrent = () =>
    opening === original &&
    sameActor(opening) &&
    opening.isCurrent() &&
    access.isCurrent() &&
    access.readStatus() === 'ready';
  const current = () =>
    lifetime !== null &&
    activeLifetime.current === lifetime &&
    !lifetime.controller.signal.aborted &&
    authorityCurrent();
  const onRefused = () => {
    gate.refuse();
    access.refuse();
  };
  const authorizedNow =
    opening === original &&
    accessStatus === 'ready' &&
    opening.isCurrent() &&
    access.isCurrent() &&
    sameActor(opening);
  useLayoutEffect(() => {
    if (!authorizedNow) gate.retire();
  }, [authorizedNow, gate]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    // Real route openings can be replayed by StrictMode. Each committed effect owns a fresh
    // authority; generic consumers without a committed lifetime retain their external gate.
    const ownLifetime =
      opening.readOnlyLifetime === true || opening.committedAuthorityLifetime === true;
    const captured: Lifetime = {
      id: ++nextReadLifetimeId,
      controller,
      gate: ownLifetime
        ? createCustomerFeaturesAuthority(() => lifetimeCurrent())
        : opening.authority,
    };
    function lifetimeCurrent() {
      return (
        activeLifetime.current === captured && !controller.signal.aborted && authorityCurrent()
      );
    }
    const live = () => lifetimeCurrent() && captured.gate.canRead();
    const refuse = () => {
      captured.gate.refuse();
      access.refuse();
    };
    // A genuine late refusal still belongs to the original visit, even after effect retirement.
    const capture = <T,>(request: Promise<T>): Promise<T> =>
      request.catch((error) => {
        if (refused(error)) refuse();
        throw error;
      });
    activeLifetime.current = captured;
    setLifetime(captured);
    setPages(null);
    setFailed(false);
    setBusyPage(false);
    paging.current = false;
    if (live()) {
      // Read-only hosts must not request the workspace's write-only suggestion roster.
      const suggestions = canWrite()
        ? capture(
            readWorkspaceTagPage(
              opening.tags.client,
              opening.tags,
              () => live() && canWrite(),
              undefined,
              controller.signal
            )
          )
        : Promise.resolve(null);
      void Promise.all([
        capture(
          readCustomerProfileOpening(opening.profile.client, opening.profile, live, {
            signal: controller.signal,
          })
        ),
        capture(
          readCustomerTagPage(opening.tags.client, opening.tags, live, undefined, controller.signal)
        ),
        suggestions,
      ])
        .then(([profile, assigned, suggestions]) => {
          if (!live()) return;
          if (profile.version !== assigned.customerVersion) {
            captured.gate.retire();
            setFailed(true);
            return;
          }
          setPages({ profile, assigned, suggestions });
        })
        .catch((error) => {
          if (refused(error)) return;
          if (live()) {
            captured.gate.retire();
            setFailed(true);
          }
        });
    }
    return () => {
      if (activeLifetime.current === captured) activeLifetime.current = null;
      controller.abort();
      captured.gate.retire();
    };
    // A new exact opening must be a new keyed component. Never refresh an old immutable visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening]);
  const snapshot = pages?.profile;
  const attempt = useMemo<CustomerProfileEditAttempt | null>(
    () =>
      snapshot ? Object.freeze({ ...opening.profile, expectedVersion: snapshot.version }) : null,
    [opening.profile, snapshot]
  );

  async function paginate(kind: 'assigned' | 'suggestions') {
    if (!current() || !gate.canRead() || gate.getSnapshot() !== 'ready' || !pages || paging.current)
      return;
    if (kind === 'suggestions' && !canWrite()) return;
    const cursor = pages[kind]?.nextCursor;
    if (!cursor) return;
    paging.current = true;
    setBusyPage(true);
    const live = () =>
      current() && gate.getSnapshot() === 'ready' && (kind !== 'suggestions' || canWrite());
    try {
      if (kind === 'assigned') {
        const next = await readCustomerTagPage(opening.tags.client, opening.tags, live, cursor);
        if (!live()) return;
        if (next.customerVersion !== pages.profile.version || next.nextCursor === cursor) {
          gate.retire();
          setFailed(true);
          return;
        }
        setPages({
          ...pages,
          assigned: { ...next, items: [...pages.assigned.items, ...next.items] },
        });
      } else {
        const next = await readWorkspaceTagPage(opening.tags.client, opening.tags, live, cursor);
        if (!live()) return;
        if (next.nextCursor === cursor) {
          gate.retire();
          setFailed(true);
          return;
        }
        if (!pages.suggestions) return;
        setPages({
          ...pages,
          suggestions: { ...next, items: [...pages.suggestions.items, ...next.items] },
        });
      }
    } catch (error) {
      if (refused(error)) onRefused();
      else if (live()) {
        gate.retire();
        setFailed(true);
      }
    } finally {
      if (current()) {
        paging.current = false;
        setBusyPage(false);
      }
    }
  }
  async function submit(action: CustomerTagAction) {
    if (
      !current() ||
      !canWrite() ||
      !pages ||
      paging.current ||
      action.input.expectedCustomerVersion !== pages.profile.version
    )
      return;
    const token = gate.claim();
    if (!token) return;
    const live = () => current() && canWrite() && gate.getSnapshot() === 'saving';
    try {
      if (action.kind === 'add')
        await addCustomerTagLink(opening.tags.client, opening.tags, live, action.input);
      else
        await removeCustomerTagLink(
          opening.tags.client,
          opening.tags,
          live,
          action.tagId,
          action.input
        );
    } catch (error) {
      if (refused(error)) onRefused();
    } finally {
      // Even an explicit no-op or malformed/unknown response needs a fresh authoritative opening.
      gate.finish(token, 'reload');
    }
  }
  function reload() {
    if (current() && (gate.canReload() || gate.getSnapshot() === 'retired' || failed))
      opening.onReload();
  }
  if (!authorizedNow || status === 'refused') return <Text>Customer details unavailable.</Text>;
  if (failed || status === 'reload' || status === 'retired')
    return (
      <View>
        <Text>Reload the current customer before continuing.</Text>
        <Button label="Reload customer details" onPress={reload} />
      </View>
    );
  if (!lifetime || !pages || !attempt)
    return <Text accessibilityRole="progressbar">Loading customer details…</Text>;
  return (
    <View className="gap-3">
      {canWrite() ? (
        <CustomerProfileEditForm
          profile={pages.profile}
          attempt={attempt}
          gate={formGate}
          isCurrent={(captured) => current() && canWrite() && captured === attempt}
          onSaved={() => undefined}
          onRefused={onRefused}
          onReload={reload}
          sharedDisabled={busyPage || status !== 'ready'}
          claimShared={() => (current() && !paging.current && canWrite() ? gate.claim() : null)}
          finishShared={gate.finish}
        />
      ) : (
        <View
          className="gap-1"
          accessible
          accessibilityLabel={`Location: ${pages.profile.locationLabel ?? 'Not provided'}`}
        >
          <Text variant="caption" className="text-muted-foreground">
            Location
          </Text>
          <Text>{pages.profile.locationLabel ?? 'Not provided'}</Text>
        </View>
      )}
      <CustomerTagsEditor
        key={`tags:${opening.readOnlyLifetime || opening.committedAuthorityLifetime ? lifetime.id : opening.id}`}
        actor={pages.assigned.actor}
        customerId={opening.tags.customerId}
        customerVersion={pages.profile.version}
        visitId={
          opening.readOnlyLifetime || opening.committedAuthorityLifetime
            ? `${opening.id}:${lifetime.id}`
            : opening.id
        }
        assigned={pages.assigned.items}
        suggestions={pages.suggestions?.items ?? []}
        assignedHasMore={Boolean(pages.assigned.nextCursor)}
        suggestionsHasMore={Boolean(pages.suggestions?.nextCursor)}
        phase={status === 'saving' ? 'saving' : 'ready'}
        canWrite={canWrite() && !busyPage && status === 'ready'}
        isCurrent={current}
        onSubmit={(action) => {
          void submit(action);
        }}
        onReload={reload}
        onLoadMoreAssigned={() => {
          void paginate('assigned');
        }}
        onLoadMoreSuggestions={() => {
          void paginate('suggestions');
        }}
      />
      <CustomerNotesSection
        key={`notes:${opening.readOnlyLifetime ? lifetime.id : opening.id}`}
        opening={opening.notes}
      />
    </View>
  );
}

/** Controlled staged composition; no actual directory mount until root owns coherent current actor proof. */
export function CustomerFeaturesSection({ opening }: { opening: Opening }) {
  return <OpeningSection key={opening.id} opening={opening} />;
}
