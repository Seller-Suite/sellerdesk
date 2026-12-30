import { Box, Text } from '@repo/ui';
import type { FulfilmentMethod } from '@repo/contracts';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { AddressFields } from './addressFields';
import { FULFILMENT_STRINGS, FULFILMENT_TEST_IDS } from './constants';
import { FulfilmentMethodOptions } from './fulfilmentMethodOptions';
import type {
  AddressFieldName,
  FulfilmentDraft,
  FulfilmentFieldErrors,
  FulfilmentScope,
} from './types';
import {
  buildFulfilmentScopeKey,
  canEditFulfilmentScope,
  reconcileFulfilmentDraft,
  selectFulfilmentMethod,
  setFulfilmentAddressField,
  validateFulfilmentDraft,
} from './utils';

export type FulfilmentSectionProps = {
  scope: FulfilmentScope;
  draft: FulfilmentDraft;
  onDraftChange: (draft: FulfilmentDraft) => void;
  /** True once the seller has tried to review or confirm, so every error shows, not only those of fields already visited. */
  showErrors?: boolean;
  disabled?: boolean;
};

/** Remounts local handlers and visited fields when access, customer or the form visit changes. */
export function FulfilmentSection(props: FulfilmentSectionProps) {
  return <ScopedFulfilmentSection key={buildFulfilmentScopeKey(props.scope)} {...props} />;
}

/** Controlled local address editor: no IO; old handlers cannot write into a newer scope or method. */
function ScopedFulfilmentSection({
  scope,
  draft,
  onDraftChange,
  showErrors = false,
  disabled = false,
}: FulfilmentSectionProps) {
  const current = reconcileFulfilmentDraft(draft, scope);
  const permitted = canEditFulfilmentScope(scope);
  const locked = disabled || !permitted;
  const method = current.method;
  const token = useMemo(() => ({ method, locked }), [method, locked]);
  const live = useRef<{
    token: typeof token;
    draft: FulfilmentDraft;
    publish: FulfilmentSectionProps['onDraftChange'];
  } | null>(null);
  const [visited, setVisited] = useState<readonly AddressFieldName[]>([]);
  // Update after each committed render, and immediately invalidate retained handlers on unmount.
  useLayoutEffect(() => {
    live.current = { token, draft: current, publish: onDraftChange };
    return () => {
      live.current = null;
    };
  });
  // A scope change must clear the parent before an event can reuse old private address text.
  useLayoutEffect(() => {
    if (draft !== current) onDraftChange(current);
  }, [draft, current, onDraftChange]);

  const validation = validateFulfilmentDraft(current, scope);
  const allErrors: FulfilmentFieldErrors = validation.ok ? {} : validation.errors;
  const shownErrors: FulfilmentFieldErrors = showErrors
    ? allErrors
    : Object.fromEntries(
        Object.entries(allErrors).filter(([field]) => visited.includes(field as AddressFieldName))
      );

  /** Rejects callbacks from earlier visits, lock states, or discarded address methods. */
  function activeDraft() {
    const active = live.current;
    return !locked && active?.token === token && active.draft.method === method ? active : null;
  }

  /** Retains multiple edits in one render batch before the parent commits its controlled value. */
  function publish(active: NonNullable<typeof live.current>, next: FulfilmentDraft) {
    active.draft = next;
    active.publish(next);
  }

  /** Applies the chosen method, discarding addresses and field marks for in-person methods. */
  function handleMethodChange(nextMethod: FulfilmentMethod) {
    const active = activeDraft();
    if (!active) return;
    const next = selectFulfilmentMethod(active.draft, scope, nextMethod);
    if (next.address === null) setVisited([]);
    publish(active, next);
  }

  /** Applies an edit to the live draft rather than a stale render snapshot. */
  function handleFieldChange(field: AddressFieldName, value: string) {
    const active = activeDraft();
    if (!active) return;
    publish(active, setFulfilmentAddressField(active.draft, scope, field, value));
  }

  /** Marks a current field visited, combining events batched before the next render. */
  function handleFieldBlur(field: AddressFieldName) {
    if (!activeDraft()) return;
    setVisited((fields) => (fields.includes(field) ? fields : [...fields, field]));
  }

  if (!permitted)
    return (
      <Text accessibilityRole="alert" variant="body">
        {FULFILMENT_STRINGS.forbidden}
      </Text>
    );

  return (
    <Box className="gap-4" testID={FULFILMENT_TEST_IDS.section}>
      <FulfilmentMethodOptions
        disabled={locked}
        onChange={handleMethodChange}
        value={current.method}
      />
      {current.address === null ? (
        <Text
          className="text-muted-foreground"
          testID={FULFILMENT_TEST_IDS.noAddress}
          variant="body"
        >
          {FULFILMENT_STRINGS.noAddressNote}
        </Text>
      ) : (
        <Box className="gap-3" testID={FULFILMENT_TEST_IDS.addressGroup}>
          <Text accessibilityRole="header" variant="label">
            {FULFILMENT_STRINGS.addressTitle}
          </Text>
          <Text className="text-muted-foreground" variant="body">
            {FULFILMENT_STRINGS.addressNote}
          </Text>
          <AddressFields
            address={current.address}
            disabled={locked}
            errors={shownErrors}
            onFieldBlur={handleFieldBlur}
            onFieldChange={handleFieldChange}
          />
        </Box>
      )}
    </Box>
  );
}
