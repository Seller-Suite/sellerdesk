import {
  ApiError,
  saveCustomerProfileEdit,
  type CustomerProfileEditAttempt,
} from '@repo/api-client';
import {
  customerProfileEditPatchSchema,
  CUSTOMER_PROFILE_VERSION_CONFLICT,
  type CustomerProfileEditSnapshot,
} from '@repo/contracts';
import { Button, Card, FormField, Text, TextInput } from '@repo/ui';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';

type SaveState = 'ready' | 'saving' | 'reload';

/** The host owns this gate for an exact authorization visit; remounting a form cannot replay an unknown save. */
export function createCustomerProfileEditSaveGate() {
  let state: SaveState = 'ready';
  let active: object | null = null;
  const listeners = new Set<() => void>();
  /** Publish the new immutable gate state to every form of this visit. */
  function publish(next: SaveState) {
    state = next;
    listeners.forEach((listener) => listener());
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    claim: () => {
      if (state !== 'ready') return null;
      const token = {};
      active = token;
      publish('saving');
      return token;
    },
    finish: (token: object, next: Exclude<SaveState, 'saving'>) => {
      if (active !== token) return;
      active = null;
      // A retired in-flight attempt has an unknown outcome even if its old callback settles later.
      if (state === 'reload') return;
      publish(next);
    },
    retire: () => {
      if (state === 'saving') publish('reload');
    },
  };
}
export type CustomerProfileEditSaveGate = ReturnType<typeof createCustomerProfileEditSaveGate>;

type Props = {
  profile: CustomerProfileEditSnapshot;
  attempt: CustomerProfileEditAttempt;
  /** Host-provided exact root/client/workspace/current member/connection proof, never assumed true. */
  isCurrent: (attempt: CustomerProfileEditAttempt) => boolean;
  gate: CustomerProfileEditSaveGate;
  /** A successful save requires an authoritative reload before a new attempt can be opened. */
  onSaved: (profile: CustomerProfileEditSnapshot) => void;
  /** The original enclosing authorization visit owns late HTTP refusals. */
  onRefused: () => void;
  onReload: () => void;
  /** Optional composition-level mutual exclusion shared with other customer mutations. */
  claimShared?: () => object | null;
  finishShared?: (token: object, outcome: 'ready' | 'reload') => void;
  sharedDisabled?: boolean;
};

const deny = (error: unknown): boolean =>
  error instanceof ApiError && [401, 403, 404].includes(error.status);
const knownInvalid = (error: unknown): boolean =>
  error instanceof ApiError && [400, 413, 422].includes(error.status);

/** A staged controlled editor. No route currently mounts it; the host must supply exact opening proof. */
export function CustomerProfileEditForm({
  profile,
  attempt,
  isCurrent,
  gate,
  onSaved,
  onRefused,
  onReload,
  claimShared,
  finishShared,
  sharedDisabled = false,
}: Props) {
  const [base] = useState(profile);
  const [originalAttempt] = useState(attempt);
  const [originalGate] = useState(gate);
  const [displayName, setDisplayName] = useState(base.displayName);
  const [location, setLocation] = useState(base.locationLabel ?? '');
  const [notice, setNotice] = useState<string>();
  const state = useSyncExternalStore(gate.subscribe, gate.getSnapshot, gate.getSnapshot);
  type Registration = {
    attempt: CustomerProfileEditAttempt;
    gate: CustomerProfileEditSaveGate;
    profile: CustomerProfileEditSnapshot;
  };
  const mounted = useRef<Registration | null>(null);
  const activeClaim = useRef<{ registration: Registration; token: object } | null>(null);
  const generation = {};
  const latest = useRef<object | null>(null);
  useLayoutEffect(() => {
    const registration = { attempt, gate, profile };
    mounted.current = registration;
    return () => {
      if (mounted.current === registration) mounted.current = null;
      if (activeClaim.current?.registration === registration) {
        gate.retire();
        activeClaim.current = null;
      }
    };
  }, [gate, attempt, profile]);
  useLayoutEffect(() => {
    latest.current = generation;
    return () => {
      latest.current = null;
    };
  });

  // A replacement proof must mount a new form; never carry private draft text into it.
  const sameOpening =
    attempt === originalAttempt &&
    gate === originalGate &&
    profile === base &&
    base.workspaceId === attempt.workspaceId &&
    base.customerId === attempt.customerId &&
    base.memberId === attempt.memberId &&
    base.userId === attempt.userId &&
    base.version === attempt.expectedVersion;
  /** Refuse old render callbacks and any opening without live host authority. */
  function canAct() {
    return (
      mounted.current?.attempt === attempt &&
      mounted.current.gate === gate &&
      mounted.current.profile === profile &&
      latest.current === generation &&
      sameOpening &&
      isCurrent(attempt)
    );
  }
  const dirty = displayName !== base.displayName || location !== (base.locationLabel ?? '');
  const disabled = state !== 'ready' || sharedDisabled;

  /** Save one explicit versioned patch; do not retry or replace a stale version. */
  async function save() {
    if (!canAct() || !dirty || gate.getSnapshot() !== 'ready') return;
    const checked = customerProfileEditPatchSchema.safeParse({
      ...(displayName !== base.displayName ? { displayName } : {}),
      ...(location !== (base.locationLabel ?? '')
        ? { locationLabel: location.trim() || null }
        : {}),
    });
    if (!checked.success) {
      setNotice('Enter a valid display name and location.');
      return;
    }
    const registration = mounted.current;
    if (!registration) return;
    if (sharedDisabled) return;
    const shared = claimShared?.();
    if (claimShared && !shared) return;
    const claim = gate.claim();
    if (!claim) {
      if (shared) finishShared?.(shared, 'ready');
      return;
    }
    activeClaim.current = { registration, token: claim };
    try {
      const saved = await saveCustomerProfileEdit(
        attempt.client,
        attempt,
        checked.data,
        (captured) => mounted.current === registration && sameOpening && isCurrent(captured)
      );
      gate.finish(claim, 'reload');
      if (shared) finishShared?.(shared, 'reload');
      if (mounted.current === registration && sameOpening && isCurrent(attempt)) {
        setNotice('Customer updated. Reload the current profile.');
        onSaved(saved);
      }
    } catch (error) {
      if (deny(error)) {
        // The old enclosing visit's latch owns its actual mount and scope lifetime.
        gate.finish(claim, 'reload');
        if (shared) finishShared?.(shared, 'reload');
        onRefused();
        return;
      }
      const next = knownInvalid(error) ? 'ready' : 'reload';
      gate.finish(claim, next);
      if (shared) finishShared?.(shared, next);
      if (mounted.current === registration && sameOpening && isCurrent(attempt)) {
        setNotice(
          knownInvalid(error)
            ? 'Check the profile fields and try again.'
            : error instanceof ApiError &&
                error.status === 409 &&
                error.code === CUSTOMER_PROFILE_VERSION_CONFLICT
              ? 'Customer changed. Reload before editing.'
              : 'Reload the current customer before editing again. The save may have completed.'
        );
      }
    } finally {
      if (activeClaim.current?.token === claim) activeClaim.current = null;
    }
  }

  if (!sameOpening || !isCurrent(attempt)) return null;
  return (
    <Card className="gap-3">
      <Text variant="title">Edit customer profile</Text>
      <FormField label="Display name">
        <TextInput
          accessibilityLabel="Display name"
          value={displayName}
          editable={!disabled}
          onChangeText={(value) => {
            if (!canAct() || gate.getSnapshot() !== 'ready') return;
            latest.current = null;
            setDisplayName(value);
            setNotice(undefined);
          }}
        />
      </FormField>
      <FormField label="Location label">
        <TextInput
          accessibilityLabel="Location label"
          value={location}
          editable={!disabled}
          onChangeText={(value) => {
            if (!canAct() || gate.getSnapshot() !== 'ready') return;
            latest.current = null;
            setLocation(value);
            setNotice(undefined);
          }}
        />
      </FormField>
      {notice ? <Text accessibilityLiveRegion="polite">{notice}</Text> : null}
      <View className="gap-2">
        <Button
          label="Save customer profile"
          disabled={disabled || !dirty}
          onPress={() => {
            void save();
          }}
        />
        {state === 'reload' ? (
          <Button
            label="Reload customer profile"
            variant="secondary"
            onPress={() => {
              if (canAct()) onReload();
            }}
          />
        ) : null}
      </View>
    </Card>
  );
}
