import {
  createCustomerNotesClient,
  createCustomerProfileEditClient,
  createCustomerTagsClient,
  createScopedApiClient,
  readCustomerNotes,
  useApiClient,
} from '@repo/api-client';
import { Button, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from 'react';
import { Platform, View } from 'react-native';

import { asRootSessionAtom } from '@/auth/rootSessionAuthority';
import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { createInboxOpeningGeneration } from '@/inbox/received/actionOpening';
import { createInboxAppVisibilityProof } from '@/inbox/lifecycle/appVisibility';
import { createStockAdjustmentConnectionProof } from '@/inventory/stockAdjustmentMount/utils';
import { authClient } from '@/lib/authClient';
import { resolveApiUrl } from '@/lib/apiUrl';
import { captureRegisteredSessionRecheck } from '@/lib/sessionRecheck';
import type { PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { CustomerFeatureWriteAdmission } from './customerFeatureWriteAdmission';
import { createCustomerFeaturesAuthority } from './customerFeaturesAuthority';
import { CustomerFeaturesSection } from './customerFeaturesSection';
import { CustomerErasureReview } from './customerErasureReview';
import { CUSTOMER_ERASURE_REVIEW_PERMISSION } from './constants';
import type { CustomerNotesReader } from './customerNotes/types';
import type { CustomerDirectoryScope } from './types';
import type { CustomerDirectoryFeatureActor } from './utils';

const unavailable = () => null;
const inactive = () => false;
const noSubscription = () => () => undefined;

let nextRegistrationId = 0;

/** One lifecycle registration per exact proof and profile opening, including reload of identical data. */
class Registration {
  readonly id = ++nextRegistrationId;
  private active = false;
  private denied = false;
  private readonly listeners = new Set<() => void>();
  readonly controller = new AbortController();

  get isActive() {
    return this.active && !this.controller.signal.aborted && !this.denied;
  }
  get refused() {
    return this.denied;
  }
  activate() {
    this.active = true;
    this.listeners.forEach((listener) => listener());
  }
  getSnapshot = () => this.isActive;
  retire() {
    if (!this.active) return;
    this.active = false;
    this.controller.abort();
    this.listeners.forEach((listener) => listener());
  }
  refuse() {
    if (this.denied) return;
    this.denied = true;
    if (this.active) this.retire();
    else this.listeners.forEach((listener) => listener());
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

type Props = {
  scope: CustomerDirectoryScope;
  customerId: string;
  /** From the directory's actual current profile, not a persisted or reconstructed row. */
  isProfileCurrent: () => boolean;
  visit: PrivateReadVisit;
  actorBinding: CustomerDirectoryFeatureActor;
  /** Exact positive native read connection from the route or an explicitly injected synthetic proof. */
  connectionOverride?: CapabilityConnectionProof;
  isErasureVisitCurrent?: () => boolean;
  onReloadProfile?: () => void;
};

/**
 * The actual directory's selected profile uses the existing controlled feature section, with a
 * root-owned actor and exact read connection. Writes require a separately injected staged admission;
 * the existing production route never supplies it.
 */
export function CustomerDirectoryFeaturesHost({
  scope,
  customerId,
  isProfileCurrent,
  visit,
  actorBinding,
  connectionOverride,
  isErasureVisitCurrent,
  onReloadProfile,
}: Props) {
  const root = useRootSessionDispatch();
  const writeAdmission = useContext(CustomerFeatureWriteAdmission);
  const admissionGeneration = useSyncExternalStore(
    writeAdmission?.subscribe ?? noSubscription,
    writeAdmission?.getSnapshot ?? unavailable,
    unavailable
  );
  const writeForeground = useMemo(
    () => (writeAdmission ? createInboxOpeningGeneration(createInboxAppVisibilityProof()) : null),
    [writeAdmission]
  );
  const foregroundGeneration = useSyncExternalStore(
    writeForeground?.subscribe ?? noSubscription,
    writeForeground?.getSnapshot ?? unavailable,
    unavailable
  );
  const writeAdmitted = admissionGeneration !== null && foregroundGeneration !== null;
  const stagedWriteCurrent = () =>
    writeAdmitted &&
    writeAdmission?.getSnapshot() === admissionGeneration &&
    writeForeground?.getSnapshot() === foregroundGeneration;
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const client = useApiClient();
  const cache = useQueryClient();
  const profileVisit = useId();
  const [browserConnection] = useState(createStockAdjustmentConnectionProof);
  const mayErase = scope.permissions.includes(CUSTOMER_ERASURE_REVIEW_PERMISSION);
  const erasureForeground = useMemo(
    () => (mayErase ? createInboxOpeningGeneration(createInboxAppVisibilityProof()) : null),
    [mayErase]
  );
  const erasureForegroundGeneration = useSyncExternalStore(
    erasureForeground?.subscribe ?? noSubscription,
    erasureForeground?.getSnapshot ?? unavailable,
    unavailable
  );
  const connection = connectionOverride ?? browserConnection;
  const generation = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
    unavailable
  );
  const receipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  const original = root?.proof;
  const authority = original?.authority;
  const fingerprint = [...scope.permissions].sort().join(',');
  const mayRead =
    scope.permissions.includes('inbox.read') && scope.permissions.includes('customers.write');

  /** Re-check the exact root, selection receipt and actual session's client, never an old workspace row. */
  function selectionCurrent() {
    return Boolean(
      original &&
      root?.isCurrent(original) &&
      original.access?.canUseWorkspace &&
      authority?.kind === 'signed-in' &&
      authority.userId === scope.userId &&
      authority.sessionId === scope.sessionId &&
      scope.sessionUserId === scope.userId &&
      isSelectionReady &&
      selectedWorkspace?.id === scope.workspaceId &&
      selectedWorkspace.permissions.slice().sort().join(',') === fingerprint &&
      receipt &&
      selectionProof?.getSnapshot() === receipt &&
      receipt.workspaceId === scope.workspaceId &&
      receipt.permissionFingerprint === fingerprint &&
      receipt.authority?.client === client &&
      receipt.authority?.userId === scope.userId &&
      receipt.authority?.sessionId === scope.sessionId
    );
  }
  const eligible = mayRead && selectionCurrent() && generation !== null && !visit.refused;
  const [, recheckRoot] = useReducer((value: number) => value + 1, 0);
  useLayoutEffect(() => {
    if (!original || eligible) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active && mayRead && selectionCurrent() && connection.getSnapshot() !== null)
        recheckRoot();
    });
    return () => {
      active = false;
    };
    // The root may commit its actual dispatch registration after this child's first layout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [original, receipt, eligible, generation]);

  const capabilities = useWorkspaceWriteCapabilities({
    enabled: eligible,
    visitId: profileVisit,
    connection,
    onAccessRefused: visit.refuse,
  });
  const { capability, error } = capabilities;
  const proposal = useMemo(() => {
    if (
      !eligible ||
      !capability ||
      error ||
      capability.workspaceId !== scope.workspaceId ||
      capability.permissions.slice().sort().join(',') !== fingerprint
    )
      return null;
    return {};
    // Every exact proof or profile replacement retires the previous registration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    eligible,
    capability,
    error,
    scope.workspaceId,
    fingerprint,
    original,
    receipt,
    generation,
    customerId,
    isProfileCurrent,
    connection,
    actorBinding,
    writeAdmission,
    admissionGeneration,
    writeForeground,
    foregroundGeneration,
  ]);
  const [committedRegistration, setCommittedRegistration] = useState<{
    proposal: object;
    registration: Registration;
  } | null>(null);
  const registration =
    proposal && committedRegistration?.proposal === proposal
      ? committedRegistration.registration
      : null;
  const committed = useSyncExternalStore(
    registration?.subscribe ?? noSubscription,
    registration?.getSnapshot ?? inactive,
    inactive
  );
  const retryToken = {};
  const retryRegistration = useRef<object | null>(null);
  useLayoutEffect(() => {
    retryRegistration.current = retryToken;
    return () => {
      if (retryRegistration.current === retryToken) retryRegistration.current = null;
    };
  });

  /** Every dispatch and accepted response belongs to this exact committed profile and capability. */
  function currentFor(candidate: Registration | null) {
    return Boolean(
      candidate?.isActive &&
      (!writeAdmitted || stagedWriteCurrent()) &&
      visit.isCurrent() &&
      isProfileCurrent() &&
      selectionCurrent() &&
      generation !== null &&
      connection.getSnapshot() === generation &&
      capability &&
      actorBinding.isBound(capability.memberId) &&
      capabilities.isCurrent(capability)
    );
  }

  const current = () => currentFor(registration);

  useLayoutEffect(() => {
    if (!proposal || !capability) return;
    // A committed effect owns a fresh registration, even when StrictMode replays the same proposal.
    const candidate = new Registration();
    if (!actorBinding.bind(capability.memberId)) {
      visit.refuse();
      return;
    }
    candidate.activate();
    const check = () => {
      if (!currentFor(candidate)) candidate.retire();
    };
    const atom = asRootSessionAtom(authClient.$store?.atoms?.session);
    const stopRoot = atom?.listen(check);
    const stopSelection = selectionProof?.subscribe(check);
    const stopConnection = connection.subscribe(check);
    const stopWriteAdmission = writeAdmission?.subscribe(check);
    const stopWriteForeground = writeForeground?.subscribe(check);
    // Query construction and observer registration can happen during render, so only settled cache mutations invalidate an opening here.
    const stopCapability = cache.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' || event.type === 'removed') check();
    });
    check();
    // Commit-phase gate: never render an opening until its fresh external registration is installed.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCommittedRegistration({ proposal, registration: candidate });
    return () => {
      candidate.retire();
      stopRoot?.();
      stopSelection?.();
      stopConnection();
      stopWriteAdmission?.();
      stopWriteForeground?.();
      stopCapability();
    };
    // Exactly the registration's captured actor, selection, connection and profile inputs own this check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposal, capability, actorBinding, selectionProof, connection, cache]);

  const opening = useMemo<ComponentProps<typeof CustomerFeaturesSection>['opening'] | null>(() => {
    if (!registration || !capability || !original) return null;
    // These contract-backed SDK clients share the root's real credential and session-recheck transport.
    // They capture the exact current root proof, and their guarded fetch additionally checks the profile.
    const options = {
      auth: {
        usesBrowserCookies: Platform.OS === 'web',
        getCookie: () => authClient.getCookie(),
        captureRequestCurrent: () => () => current(),
        captureUnauthorized: () => (current() ? captureRegisteredSessionRecheck() : undefined),
      },
    };
    const baseUrl = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__);
    const profileClient = createCustomerProfileEditClient(baseUrl, options);
    const tagsClient = createCustomerTagsClient(baseUrl, options);
    const notesClient = createCustomerNotesClient(baseUrl, options);
    const actor = Object.freeze({
      workspaceId: scope.workspaceId,
      userId: scope.userId,
      sessionId: scope.sessionId,
      memberId: capability.memberId,
      customerId,
    });
    const id = `${profileVisit}:${registration.id}`;
    const access = {
      isCurrent: current,
      readStatus: () =>
        registration.refused
          ? ('denied' as const)
          : current()
            ? ('ready' as const)
            : ('unavailable' as const),
      subscribe: registration.subscribe,
      refuse: () => {
        registration.refuse();
        // The directory visit owns the sticky real-denial latch even after this profile retires.
        visit.refuse();
      },
    };
    const noteAttempt = Object.freeze({ ...actor, client: notesClient });
    const read: CustomerNotesReader = (requested, control) => {
      if (requested !== actor) throw new Error('Customer notes opening changed.');
      return readCustomerNotes(notesClient, noteAttempt, () => current() && control.isCurrent(), {
        cursor: control.cursor,
        signal: control.signal,
      });
    };
    return Object.freeze({
      id,
      profile: Object.freeze({ ...actor, client: profileClient }),
      tags: Object.freeze({ ...actor, client: tagsClient }),
      notes: Object.freeze({
        scope: actor,
        openingId: id,
        access,
        read,
      }),
      authority: createCustomerFeaturesAuthority(current),
      isCurrent: current,
      ...(writeAdmitted && onReloadProfile
        ? { committedAuthorityLifetime: true as const }
        : { readOnlyLifetime: true as const }),
      canWrite: () => Boolean(onReloadProfile && current() && stagedWriteCurrent()),
      onReload: () => {
        if (!current()) return;
        registration.retire();
        if (writeAdmitted && onReloadProfile) {
          // The directory owns a new selected-profile opening and authoritative list/detail reads.
          // Never replay the previous patch or tag review, even if its response was lost.
          onReloadProfile();
        } else {
          void capabilities.refresh();
        }
      },
    });
    // Every new registration creates new immutable clients/openings; never retarget a retained one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registration, capability, original, profileVisit, customerId, receipt, generation]);

  const erasure = useMemo(() => {
    if (
      !registration ||
      !capability ||
      !isErasureVisitCurrent ||
      !erasureForeground ||
      erasureForegroundGeneration === null ||
      !mayErase
    )
      return null;
    const erasureCurrent = () =>
      current() &&
      isErasureVisitCurrent() &&
      erasureForeground.getSnapshot() === erasureForegroundGeneration;
    const scopedClient = createScopedApiClient(client, erasureCurrent);
    if (!scopedClient) return null;
    return Object.freeze({
      client: scopedClient,
      proof: Object.freeze({
        memberId: capability.memberId,
        epoch: registration.id,
        isCurrent: erasureCurrent,
        subscribe(notify: () => void) {
          const stopRegistration = registration.subscribe(notify);
          const stopForeground = erasureForeground.subscribe(notify);
          return () => {
            stopRegistration();
            stopForeground();
          };
        },
      }),
    });
    // This exact registration owns the captured original profile and refusal visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    registration,
    capability,
    client,
    isErasureVisitCurrent,
    erasureForegroundGeneration,
    erasureForeground,
    mayErase,
  ]);
  if (!mayRead) return null;
  if (opening && committed && registration) {
    return (
      <>
        {erasure && isErasureVisitCurrent ? (
          <CustomerErasureReview
            key={JSON.stringify([registration.id, erasureForegroundGeneration])}
            scope={scope}
            customerId={customerId}
            actorProof={erasure.proof}
            client={erasure.client}
            visit={visit}
            isErasureVisitCurrent={isErasureVisitCurrent}
          />
        ) : null}
        <View
          testID="customer-directory-features"
          className="mt-3 gap-3 rounded-lg border border-border bg-card p-4"
        >
          <CustomerFeaturesSection opening={opening} />
        </View>
      </>
    );
  }
  if (generation === null)
    return <Text>Additional customer details require a verified connection.</Text>;
  if (error || visit.refused)
    return (
      <View className="gap-2">
        <Text>Additional customer details unavailable.</Text>
        {!visit.refused ? (
          <Button
            label="Retry customer details"
            onPress={() => {
              if (
                retryRegistration.current === retryToken &&
                visit.isCurrent() &&
                isProfileCurrent() &&
                selectionCurrent() &&
                connection.getSnapshot() === generation
              )
                void capabilities.refresh();
            }}
          />
        ) : null}
      </View>
    );
  return <Text accessibilityRole="progressbar">Checking customer details access…</Text>;
}
