import { Box, Button, FormField, Text, TextInput } from '@repo/ui';
import type { ReturnPositionLine } from '@repo/contracts';
import { useLayoutEffect, useRef, useState } from 'react';

import { RESTOCK_FORM_STRINGS } from '../constants';
import type { RestockMutation } from '../hooks/useRestockReturn';
import type { OrderDetailView } from '../types';
import { listRestockableLines, type ReviewedRestockLine } from '../utils';

/** What the owner did with a confirmed review: sent it, or why it did not. Only `sent` wrote anything. */
export type RestockConfirmOutcome = 'sent' | 'proofFailed' | 'changed' | 'retired' | 'busy';

/**
 * A review the seller confirmed: the lines with the caps they saw, bound to the generation they were reviewed
 * in. `isLive` is read at the moment of use and is false as soon as the review was replaced, left with Back,
 * edited around, outdated by a changed line or cap, or the form went away, so a copy of it kept anywhere is
 * worthless.
 */
export type ReviewedRestock = {
  generation: string;
  lines: ReviewedRestockLine[];
  isLive: () => boolean;
};

export type RestockReturnFormProps = {
  order: OrderDetailView;
  /** The restock mutation, owned by the record so its outcome outlives this form. */
  restock: RestockMutation;
  /** The server's stock record for this order's lines; only lines with shipped units and no restock are offered. */
  lines: readonly ReturnPositionLine[];
  /** False when the signed-in role may not restock; the server checks it again. */
  permitted: boolean;
  /** True while the stock record is refreshing, failed to refresh or does not match the order: the form shows no figure, line, cap or review and nothing can be sent. */
  locked: boolean;
  /** Names the order version, return status and permission the review was made in; a review never outlives its generation. */
  generation: string;
  /** Verifies the stock record afresh and sends the review, or says why it did not. The owner decides; this form never calls the API itself. */
  onConfirm: (reviewed: ReviewedRestock) => Promise<RestockConfirmOutcome>;
};

/** The name a line is shown under, from the order's own items. */
function lineName(order: OrderDetailView, orderItemId: string): string {
  return order.items.find((item) => item.lineId === orderItemId)?.productName ?? 'Order line';
}

/** Turns the typed quantities into reviewed lines, returning a message for each line that is not a whole number within its shipped quantity. */
function buildReviewedLines(
  lines: readonly ReturnPositionLine[],
  quantities: Record<string, string>
): { reviewed: ReviewedRestockLine[]; lineErrors: Record<string, string> } {
  const reviewed: ReviewedRestockLine[] = [];
  const lineErrors: Record<string, string> = {};
  for (const line of lines) {
    const text = (quantities[line.orderItemId] ?? '').trim();
    if (text === '') {
      continue;
    }
    const quantity = Number(text);
    if (!/^\d+$/.test(text) || quantity < 1 || quantity > line.deductedQuantity) {
      lineErrors[line.orderItemId] = `Enter a whole number from 1 to ${line.deductedQuantity}.`;
      continue;
    }
    reviewed.push({ orderItemId: line.orderItemId, quantity, cap: line.deductedQuantity });
  }
  return { reviewed, lineErrors };
}

/** True when every reviewed line is still open with the cap it was reviewed under, so the review still describes the record. */
function isReviewCurrent(
  reviewed: ReviewedRestock,
  generation: string,
  openLines: readonly ReturnPositionLine[]
): boolean {
  return (
    reviewed.generation === generation &&
    reviewed.lines.every((line) =>
      openLines.some(
        (open) => open.orderItemId === line.orderItemId && open.deductedQuantity === line.cap
      )
    )
  );
}

/**
 * Restocks inspected goods of a received return, a quantity per line, once per line. Only lines the server
 * says shipped units and have no restock are offered, each checked against its shipped quantity before it is
 * reviewed. The committed review lives in a ref as a live token: it is retired synchronously by Back, by any
 * edit, by a new review, by a changed generation, line or cap, and when the form goes away, so a Confirm
 * handler kept from an earlier render cannot send an old review. Confirming asks the owner to verify the
 * record afresh first; a second press while that runs, or while the request is pending, does nothing. While
 * the record is locked the form shows no line, cap, hint or review at all.
 */
export function RestockReturnForm({
  order,
  restock,
  lines,
  permitted,
  locked,
  generation,
  onConfirm,
}: RestockReturnFormProps) {
  const openLines = listRestockableLines(lines);
  const liveReview = useRef<ReviewedRestock | null>(null);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState<ReviewedRestock | null>(null);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const status = restock.status;

  // The review token dies with the form, as soon as it is no longer the review on screen, and as soon as a
  // render shows its generation, line or cap changed.
  useLayoutEffect(
    () => () => {
      liveReview.current = null;
    },
    []
  );
  useLayoutEffect(() => {
    const token = liveReview.current;
    if (token && (token !== reviewed || !isReviewCurrent(token, generation, openLines))) {
      liveReview.current = null;
    }
  });

  /** Retires the committed review at once, before any state update, so no kept handler can still send it. */
  function retireReview() {
    liveReview.current = null;
    setReviewed(null);
  }

  // A confirmed restock clears the form; a refused one returns to the lines with the quantities kept.
  const [seenStatus, setSeenStatus] = useState(status);
  if (status !== seenStatus) {
    setSeenStatus(status);
    if (status === 'success') {
      setQuantities({});
      setReviewed(null);
    } else if (status === 'error') {
      setReviewed(null);
    }
  }

  // A review that no longer matches the record, the order or the permission is dropped, never sent.
  const reviewIsCurrent = reviewed !== null && isReviewCurrent(reviewed, generation, openLines);
  if (reviewed && !reviewIsCurrent && !checking && !restock.isPending) {
    setReviewed(null);
    setNotice(RESTOCK_FORM_STRINGS.changed);
  }

  const busy = locked || checking || restock.isPending;

  /** Checks every typed line, then commits a fresh live review of the lines that have a quantity. */
  function review() {
    retireReview();
    const { reviewed: reviewedLines, lineErrors: nextLineErrors } = buildReviewedLines(
      openLines,
      quantities
    );
    setLineErrors(nextLineErrors);
    setFormError(null);
    setNotice(null);
    restock.reset();
    if (Object.keys(nextLineErrors).length > 0) {
      return;
    }
    if (reviewedLines.length === 0) {
      setFormError('Enter a quantity for at least one line.');
      return;
    }
    const token: ReviewedRestock = {
      generation,
      lines: reviewedLines,
      isLive: () => liveReview.current === token,
    };
    liveReview.current = token;
    setReviewed(token);
  }

  /** Hands the review this press was made for to the owner for a fresh verification and send; a replaced or retired review stops here. */
  async function confirm() {
    if (!reviewed || busy || !reviewIsCurrent || !reviewed.isLive()) {
      return;
    }
    setChecking(true);
    setNotice(null);
    try {
      const outcome = await onConfirm(reviewed);
      if (outcome === 'proofFailed') {
        retireReview();
        setNotice(RESTOCK_FORM_STRINGS.proofFailed);
      }
      if (outcome === 'changed') {
        retireReview();
        setNotice(RESTOCK_FORM_STRINGS.changed);
      }
    } finally {
      setChecking(false);
    }
  }

  return (
    <Box className="gap-3 border-t border-border pt-3" testID="restock-form">
      <Text accessibilityRole="header" variant="label">
        {RESTOCK_FORM_STRINGS.title}
      </Text>
      {notice ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-muted-foreground"
          testID="restock-notice"
          variant="caption"
        >
          {notice}
        </Text>
      ) : null}
      {locked ? (
        <Text className="text-muted-foreground" testID="restock-hidden" variant="caption">
          {RESTOCK_FORM_STRINGS.hiddenWhileRefreshing}
        </Text>
      ) : (
        <>
          <Text className="text-muted-foreground" variant="caption">
            {RESTOCK_FORM_STRINGS.body}
          </Text>
          {formError ? (
            <Text className="text-destructive" role="alert" variant="caption">
              {formError}
            </Text>
          ) : null}
          {openLines.length === 0 ? (
            <Text className="text-muted-foreground" testID="restock-none-left" variant="caption">
              {RESTOCK_FORM_STRINGS.noLinesToRestock}
            </Text>
          ) : reviewed && reviewIsCurrent ? (
            <Box className="gap-2" testID="restock-review">
              <Text accessibilityRole="header" variant="label">
                {RESTOCK_FORM_STRINGS.confirmTitle}
              </Text>
              <Text className="text-muted-foreground" variant="caption">
                {RESTOCK_FORM_STRINGS.confirmBody}
              </Text>
              {reviewed.lines.map((line) => (
                <Text key={line.orderItemId} variant="body">
                  {lineName(order, line.orderItemId)}: {line.quantity}
                </Text>
              ))}
              {checking ? (
                <Text className="text-muted-foreground" testID="restock-checking" variant="caption">
                  {RESTOCK_FORM_STRINGS.checking}
                </Text>
              ) : null}
              <Box className="flex-row flex-wrap gap-2">
                <Button
                  disabled={busy}
                  label={RESTOCK_FORM_STRINGS.back}
                  onPress={retireReview}
                  size="sm"
                  testID="restock-back"
                  variant="secondary"
                />
                <Button
                  disabled={!permitted || busy}
                  label={RESTOCK_FORM_STRINGS.confirm}
                  loading={checking || restock.isPending}
                  onPress={() => void confirm()}
                  size="sm"
                  testID="restock-confirm"
                />
              </Box>
            </Box>
          ) : (
            <>
              {openLines.map((line) => (
                <FormField
                  error={lineErrors[line.orderItemId]}
                  hint={`Shipped ${line.deductedQuantity}`}
                  key={line.orderItemId}
                  label={`Restock: ${lineName(order, line.orderItemId)}`}
                >
                  <TextInput
                    accessibilityLabel={`Restock quantity for ${lineName(order, line.orderItemId)}`}
                    editable={permitted && !busy}
                    invalid={Boolean(lineErrors[line.orderItemId])}
                    keyboardType="number-pad"
                    onChangeText={(value) => {
                      liveReview.current = null;
                      setQuantities((current) => ({ ...current, [line.orderItemId]: value }));
                    }}
                    testID={`restock-quantity-${line.orderItemId}`}
                    value={quantities[line.orderItemId] ?? ''}
                  />
                </FormField>
              ))}
              <Button
                disabled={!permitted || busy}
                label={RESTOCK_FORM_STRINGS.review}
                onPress={review}
                testID="restock-submit"
              />
            </>
          )}
        </>
      )}
    </Box>
  );
}
