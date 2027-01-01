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
import type { CustomerFeaturesAuthority } from './customerFeaturesAuthority';

type Opening = Readonly<{
  id: string;
  profile: CustomerProfileReadOpening;
  tags: CustomerTagOpening;
  notes: CustomerNotesOpening;
  authority: CustomerFeaturesAuthority;
  // Actual route must provide fresh permission and actor/selection/connection proof at dispatch.
  isCurrent: () => boolean;
  canWrite: () => boolean;
  onReload: () => void;
}>;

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
  const mounted = useRef(false);
  const paging = useRef(false);
  const gate = opening.authority;
  const status = useSyncExternalStore(gate.subscribe, gate.getSnapshot, gate.getSnapshot);
  const access = opening.notes.access;
  const accessStatus = useSyncExternalStore(access.subscribe, access.readStatus, access.readStatus);

  const current = () =>
    mounted.current &&
    opening === original &&
    sameActor(opening) &&
    opening.isCurrent() &&
    access.isCurrent() &&
    access.readStatus() === 'ready';
  const onRefused = () => {
    gate.refuse();
    access.refuse();
  };
  // Each request owns its actual late refusal, even if another sibling rejects Promise.all first.
  function capture<T>(request: Promise<T>): Promise<T> {
    return request.catch((error) => {
      if (refused(error)) onRefused();
      throw error;
    });
  }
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
    mounted.current = true;
    const live = () => current() && gate.canRead() && !controller.signal.aborted;
    if (live()) {
      // Read-only hosts must not request the workspace's write-only suggestion roster.
      const suggestions = opening.canWrite()
        ? capture(
            readWorkspaceTagPage(
              opening.tags.client,
              opening.tags,
              live,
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
            gate.retire();
            setFailed(true);
            return;
          }
          setPages({ profile, assigned, suggestions });
        })
        .catch((error) => {
          if (refused(error)) return;
          if (live()) {
            gate.retire();
            setFailed(true);
          }
        });
    }
    return () => {
      mounted.current = false;
      controller.abort();
      gate.retire();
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
    if (kind === 'suggestions' && !opening.canWrite()) return;
    const cursor = pages[kind]?.nextCursor;
    if (!cursor) return;
    paging.current = true;
    setBusyPage(true);
    const live = () => current() && gate.getSnapshot() === 'ready';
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
      paging.current = false;
      if (current()) setBusyPage(false);
    }
  }
  async function submit(action: CustomerTagAction) {
    if (
      !current() ||
      !opening.canWrite() ||
      !pages ||
      paging.current ||
      action.input.expectedCustomerVersion !== pages.profile.version
    )
      return;
    const token = gate.claim();
    if (!token) return;
    const live = () => current() && opening.canWrite() && gate.getSnapshot() === 'saving';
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
  if (!pages || !attempt)
    return <Text accessibilityRole="progressbar">Loading customer details…</Text>;
  return (
    <View className="gap-3">
      {opening.canWrite() ? (
        <CustomerProfileEditForm
          profile={pages.profile}
          attempt={attempt}
          gate={formGate}
          isCurrent={(captured) => current() && opening.canWrite() && captured === attempt}
          onSaved={() => undefined}
          onRefused={onRefused}
          onReload={reload}
          sharedDisabled={busyPage || status !== 'ready'}
          claimShared={() =>
            current() && !paging.current && opening.canWrite() ? gate.claim() : null
          }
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
        actor={pages.assigned.actor}
        customerId={opening.tags.customerId}
        customerVersion={pages.profile.version}
        visitId={opening.id}
        assigned={pages.assigned.items}
        suggestions={pages.suggestions?.items ?? []}
        assignedHasMore={Boolean(pages.assigned.nextCursor)}
        suggestionsHasMore={Boolean(pages.suggestions?.nextCursor)}
        phase={status === 'saving' ? 'saving' : 'ready'}
        canWrite={opening.canWrite() && !busyPage && status === 'ready'}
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
      <CustomerNotesSection opening={opening.notes} />
    </View>
  );
}

/** Controlled staged composition; no actual directory mount until root owns coherent current actor proof. */
export function CustomerFeaturesSection({ opening }: { opening: Opening }) {
  return <OpeningSection key={opening.id} opening={opening} />;
}
