import {
  addCustomerTagInputSchema,
  removeCustomerTagInputSchema,
  type CustomerTag,
} from '@repo/contracts';
import { Button } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';

import { TAG_EDITOR_MESSAGES } from './constants';
import type { CustomerTagAction, CustomerTagsEditorProps } from './types';

/** A staged metadata-only tag editor. No direct API call, mount, cache, implicit retry or global tag deletion.
 * The host owns authoritative reads, current scope, post-write reconciliation and a fresh visit after reload. */
export function CustomerTagsEditor(props: CustomerTagsEditorProps) {
  const { actor, customerId, customerVersion, visitId, phase, canWrite, assigned, suggestions } =
    props;
  const scope = JSON.stringify([
    actor.workspaceId,
    actor.memberId,
    actor.userId,
    customerId,
    customerVersion,
    visitId,
  ]);
  const [initialScope] = useState(scope);
  const [retiredVisit, setRetiredVisit] = useState(false);
  const [name, setName] = useState('');
  const [review, setReview] = useState<CustomerTagAction | null>(null);
  const activeReview = useRef<CustomerTagAction | null>(null);
  const latest = useRef(props);
  const generation = useRef(0);
  const [, refreshGeneration] = useState(0);
  const renderGeneration = generation.current;
  const dispatched = useRef(false);
  const retired = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    latest.current = props;
    const pending = activeReview.current;
    if (!pending) return;
    const existingTagId =
      pending.kind === 'add' && pending.input.tag.kind === 'existing'
        ? pending.input.tag.tagId
        : null;
    const selected =
      pending.kind === 'remove'
        ? assigned.some((item) => item.id === pending.tagId && item.name === pending.label)
        : pending.input.tag.kind === 'existing'
          ? suggestions.some((item) => item.id === existingTagId && item.name === pending.label) &&
            !assigned.some((item) => item.id === existingTagId)
          : true;
    if (!selected) {
      activeReview.current = null;
      setReview(null);
    }
  }, [props, assigned, suggestions]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeReview.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (scope !== initialScope && !retired.current) {
      retired.current = true;
      generation.current += 1;
      refreshGeneration((value) => value + 1);
      setRetiredVisit(true);
    }
    if (retired.current || phase !== 'ready' || !canWrite) {
      generation.current += 1;
      refreshGeneration((value) => value + 1);
      if (activeReview.current) {
        activeReview.current = null;
        setReview(null);
      }
    }
  }, [scope, initialScope, phase, canWrite]);

  const scopeRetired = retiredVisit || scope !== initialScope;
  const ready = !scopeRetired && phase === 'ready' && props.isCurrent();
  const parsedName = addCustomerTagInputSchema.safeParse({
    expectedCustomerVersion: customerVersion,
    tag: { kind: 'name', name },
  });
  const available = suggestions.filter(
    (suggestion) => !assigned.some((tag) => tag.id === suggestion.id)
  );

  /** Retained callbacks must match the exact current visit, actor, customer version and host authority. */
  function isActive(write: boolean, requireReady = true) {
    const current = latest.current;
    const currentScope = JSON.stringify([
      current.actor.workspaceId,
      current.actor.memberId,
      current.actor.userId,
      current.customerId,
      current.customerVersion,
      current.visitId,
    ]);
    return (
      currentScope === scope &&
      scope === initialScope &&
      mounted.current &&
      !retired.current &&
      generation.current === renderGeneration &&
      current.visitId === visitId &&
      current.customerId === customerId &&
      current.customerVersion === customerVersion &&
      current.actor.workspaceId === actor.workspaceId &&
      current.actor.memberId === actor.memberId &&
      current.actor.userId === actor.userId &&
      (!requireReady || current.phase === 'ready') &&
      (!write || (current.canWrite && !dispatched.current)) &&
      current.isCurrent()
    );
  }
  /** Open one review; the stored object identity prevents an older same-version callback reviving it. */
  function openReview(action: CustomerTagAction) {
    if (!isActive(true) || activeReview.current) return;
    activeReview.current = action;
    setReview(action);
  }
  /** Review an available workspace suggestion; it must still be the exact present tag. */
  function reviewExisting(tag: CustomerTag) {
    if (
      !latest.current.suggestions.some((item) => item.id === tag.id && item.name === tag.name) ||
      latest.current.assigned.some((item) => item.id === tag.id)
    )
      return;
    const input = addCustomerTagInputSchema.safeParse({
      expectedCustomerVersion: customerVersion,
      tag: { kind: 'existing', tagId: tag.id },
    });
    if (input.success) openReview({ kind: 'add', input: input.data, label: tag.name });
  }
  /** Review a seller-entered canonical tag name; no provider or other identity can create it. */
  function reviewNew() {
    if (parsedName.success)
      openReview({
        kind: 'add',
        input: parsedName.data,
        label: parsedName.data.tag.kind === 'name' ? parsedName.data.tag.name : '',
      });
  }
  /** Removing a tag removes only the association visible in this exact current customer's page. */
  function reviewRemove(tag: CustomerTag) {
    if (!latest.current.assigned.some((item) => item.id === tag.id && item.name === tag.name))
      return;
    const input = removeCustomerTagInputSchema.safeParse({
      expectedCustomerVersion: customerVersion,
    });
    if (input.success)
      openReview({ kind: 'remove', tagId: tag.id, input: input.data, label: tag.name });
  }
  /** Cancel only the current undispatched review. */
  function cancelReview() {
    if (!isActive(true) || !review || activeReview.current !== review) return;
    activeReview.current = null;
    setReview(null);
  }
  /** Dispatch exactly one explicit review, never from a retained confirmation or stale page. */
  function submit() {
    if (!isActive(true) || !review || activeReview.current !== review) return;
    const current = latest.current;
    if (
      review.kind === 'remove' &&
      !current.assigned.some((tag) => tag.id === review.tagId && tag.name === review.label)
    )
      return;
    if (review.kind === 'add' && review.input.tag.kind === 'existing') {
      const tagId = review.input.tag.tagId;
      if (
        !current.suggestions.some((tag) => tag.id === tagId && tag.name === review.label) ||
        current.assigned.some((tag) => tag.id === tagId)
      )
        return;
    }
    dispatched.current = true;
    current.onSubmit(review);
  }
  /** Load more only within the exact ready opening, not a retired customer's retained handler. */
  function loadMore(kind: 'assigned' | 'suggestions') {
    if (!isActive(false)) return;
    const current = latest.current;
    if (kind === 'assigned' && current.assignedHasMore) current.onLoadMoreAssigned();
    if (kind === 'suggestions' && current.suggestionsHasMore) current.onLoadMoreSuggestions();
  }
  /** Explicit recovery asks the host for fresh authorization; it cannot repeat the write. */
  function reload() {
    if (isActive(false, false) && ['conflict', 'uncertain', 'saved'].includes(latest.current.phase))
      latest.current.onReload();
  }

  if (scopeRetired || !props.isCurrent() || phase === 'refused') {
    return (
      <View>
        <Text accessibilityRole="alert">{TAG_EDITOR_MESSAGES.refused}</Text>
      </View>
    );
  }
  if (!ready) {
    return (
      <View className="gap-2">
        <Text accessibilityLiveRegion="polite">
          {TAG_EDITOR_MESSAGES[phase === 'ready' ? 'loading' : phase]}
        </Text>
        {['conflict', 'uncertain', 'saved'].includes(phase) ? (
          <Button label="Reload current tags" onPress={reload} variant="secondary" />
        ) : null}
      </View>
    );
  }

  return (
    <View className="gap-3">
      <Text accessibilityRole="header" className="text-base font-semibold">
        Customer tags
      </Text>
      {assigned.length === 0 ? <Text>No tags yet.</Text> : null}
      {assigned.map((tag) => (
        <View key={tag.id} className="flex-row items-center justify-between gap-2">
          <Text>{tag.name}</Text>
          {canWrite && !review ? (
            <Button
              label={`Remove tag ${tag.name}`}
              onPress={() => reviewRemove(tag)}
              variant="ghost"
            />
          ) : null}
        </View>
      ))}
      {props.assignedHasMore && !review ? (
        <Button
          label="More assigned tags"
          onPress={() => loadMore('assigned')}
          variant="secondary"
        />
      ) : null}
      {canWrite && !review ? (
        <View className="gap-2">
          <Text accessibilityRole="header">Add tag</Text>
          {available.map((tag) => (
            <Button
              key={tag.id}
              label={`Add existing tag ${tag.name}`}
              onPress={() => reviewExisting(tag)}
              variant="secondary"
            />
          ))}
          {props.suggestionsHasMore ? (
            <Button
              label="More tag suggestions"
              onPress={() => loadMore('suggestions')}
              variant="ghost"
            />
          ) : null}
          <TextInput
            accessibilityLabel="Tag name"
            className="rounded border p-2"
            value={name}
            onChangeText={(value) => {
              if (isActive(true)) setName(value);
            }}
          />
          <Button label="Review new tag" disabled={!parsedName.success} onPress={reviewNew} />
        </View>
      ) : null}
      {review ? (
        <View className="gap-2">
          <Text accessibilityRole="header">
            {review.kind === 'add' ? 'Review add tag' : 'Review remove tag'}
          </Text>
          <Text>{review.label}</Text>
          {review.kind === 'remove' ? (
            <Text>Removes it only from this customer, not your workspace.</Text>
          ) : null}
          <Button label="Back to tags" onPress={cancelReview} variant="ghost" />
          <Button
            label={review.kind === 'add' ? 'Confirm add tag' : 'Confirm remove tag'}
            onPress={submit}
          />
        </View>
      ) : null}
    </View>
  );
}
