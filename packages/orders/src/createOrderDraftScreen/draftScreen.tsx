import { useApiClient } from '@repo/api-client';
import { ORDER_NOTES_MAX_LENGTH, orderCurrencySchema } from '@repo/contracts';
import { Box, Button, Card, FormField, Screen, Text, TextInput } from '@repo/ui';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { captureDraftOwner, composeManualOrder } from '../createOrderDraftComposition';
import type { DraftScope } from '../createOrderDraftComposition/types';
import { FULFILMENT_METHOD_LABELS } from '../createOrderFulfilment/constants';
import { FulfilmentSection } from '../createOrderFulfilment/fulfilmentSection';
import type { FulfilmentDraft } from '../createOrderFulfilment/types';
import { createFulfilmentDraft, validateFulfilmentDraft } from '../createOrderFulfilment/utils';
import { CustomerPicker, type CustomerPickerSelection } from '../manualOrder';
import { ManualOrderLinesEditor } from '../manualOrder/orderLines/orderLinesEditor';
import { ManualOrderLinesSession } from '../manualOrder/orderLines/orderLinesSession';
import type { DraftOrderLinesController } from '../manualOrder/orderLines/types';
import { ManualOrderProductPicker } from '../manualOrder/productPicker/productPicker';
import { canUseCustomerPicker } from '../manualOrder/utils';
import { formatMinorAmount } from '../utils';
import { OFFLINE_DRAFT_NOTICE } from './constants';
import { readShippingMinor } from './utils';

import { SubmissionStatus } from './submissionStatus';
import type { OrderWriteCapability, ScreenScope, VerifyOrderWrite } from './types';
import { useSubmission, visitKey } from './useSubmission';

export type CreateOrderDraftScreenProps = {
  scope: ScreenScope;
  // Keep the verifier stable for this opening. A replacement retires the current visit.
  verifyWrite?: VerifyOrderWrite | undefined;
  capability?: OrderWriteCapability | undefined;
  open: boolean;
  onAccessLost: () => void;
  // False while the host has no live connection proof: the draft is kept but cannot be sent.
  online?: boolean;
};

// Remount the entire editor before another account, workspace or opening can see private state.
export function CreateOrderDraftScreen({ open, ...props }: CreateOrderDraftScreenProps) {
  if (!open) return null;
  return <DraftVisit key={visitKey(props.scope)} {...props} />;
}

// Keep a refusal terminal for this visit even if the parent has not closed the screen yet.
function DraftVisit({
  scope,
  onAccessLost,
  capability,
  verifyWrite,
  online,
}: Omit<CreateOrderDraftScreenProps, 'open'>) {
  const [closed, setClosed] = useState(false);
  const notified = useRef(false);
  const client = useApiClient();
  const [initial] = useState(() => ({
    client,
    coordinator: capability?.coordinator,
    memberId: capability?.memberId,
    verifyWrite,
    enabled: capability?.orderWritesEnabled === true,
  }));
  const allowed =
    initial.client === client &&
    initial.verifyWrite === verifyWrite &&
    initial.memberId === capability?.memberId &&
    initial.coordinator === capability?.coordinator &&
    initial.enabled === (capability?.orderWritesEnabled === true) &&
    (!capability ||
      (capability.client === client && visitKey(capability.scope) === visitKey(scope))) &&
    canUseCustomerPicker(scope) &&
    scope.permissions.includes('products.read') &&
    [scope.sessionId, scope.userId, scope.workspaceId, scope.openId].every((id) => id.trim());
  const refuse = useCallback(() => {
    if (notified.current) return;
    notified.current = true;
    setClosed(true);
    onAccessLost();
  }, [onAccessLost]);
  useEffect(() => {
    if (!allowed) refuse();
  }, [allowed, refuse]);
  if (!allowed || closed) return null;
  if (!orderCurrencySchema.safeParse(scope.currency).success || scope.currency !== 'INR') {
    return (
      <Text accessibilityRole="alert" variant="body">
        A supported workspace currency is required to prepare an order.
      </Text>
    );
  }
  return (
    <CustomerVisit
      verifyWrite={verifyWrite}
      capability={
        capability?.orderWritesEnabled === true &&
        capability.memberId?.trim() &&
        typeof verifyWrite === 'function'
          ? capability
          : undefined
      }
      scope={scope}
      onAccessLost={refuse}
      online={online}
    />
  );
}

// A fresh selection owns all editable fields, including when the seller returns to the same customer.
function CustomerVisit({
  scope,
  onAccessLost,
  capability,
  verifyWrite,
  online = true,
}: Omit<CreateOrderDraftScreenProps, 'open'>) {
  const { state, run, choice, choose, checking } = useSubmission(
    scope,
    capability,
    onAccessLost,
    verifyWrite,
    online
  );
  // Accept only a saved customer supplied by the scoped picker.
  function select(selection: CustomerPickerSelection | null) {
    const customerId = selection?.kind === 'customer' ? selection.customer.customerId : null;
    choose(customerId);
  }
  const current = { ...scope, customerId: choice.customerId, selectionId: String(choice.visit) };

  if (checking)
    return (
      <Screen>
        <Text variant="body" accessibilityLiveRegion="polite">
          Checking order access…
        </Text>
      </Screen>
    );
  if (state && !['ready', 'invalid', 'keyUnavailable'].includes(state.status)) {
    return (
      <Screen>
        <SubmissionStatus
          state={state}
          retry={() => void run()}
          online={online}
          registeredRecovery={capability?.registeredRecovery}
        />
      </Screen>
    );
  }
  return (
    <Screen testID="manual-order-draft">
      <Box className="mx-auto w-full max-w-3xl gap-4">
        <Box className="gap-1">
          <Text accessibilityRole="header" variant="title">
            Manual order draft
          </Text>
          <Text variant="body" className="text-muted-foreground">
            This draft stays on this screen. Closing it or changing customers clears your entries.
          </Text>
        </Box>
        <Card className="gap-3 p-4">
          <CustomerPicker
            scope={scope}
            allowGuest={false}
            onAccessLost={onAccessLost}
            onSelectionChange={select}
          />
        </Card>
        {choice.customerId ? (
          <ManualOrderLinesSession key={choice.visit} workspace={scope} open>
            {(controller) => (
              <DraftFields
                online={online}
                submit={state ? run : undefined}
                scope={current}
                controller={controller}
                onAccessLost={onAccessLost}
              />
            )}
          </ManualOrderLinesSession>
        ) : (
          <Text variant="body">Select a saved customer to add items.</Text>
        )}
        {state?.status === 'keyUnavailable' || state?.status === 'invalid' ? (
          <Text variant="body" accessibilityRole="alert">
            The request could not be prepared. Review the fields and try again.
          </Text>
        ) : null}
        {!capability ? (
          <>
            <Text variant="body" className="text-muted-foreground">
              Order creation is unavailable. No order will be sent or stock reserved.
            </Text>
            <Button label="Create order" disabled testID="draft-create" />
          </>
        ) : null}
      </Box>
    </Screen>
  );
}

// Derive the review from the current validated fields only. Never store a second copy of the body.
function DraftFields({
  scope,
  controller,
  submit,
  onAccessLost,
  online,
}: {
  scope: DraftScope;
  controller: DraftOrderLinesController;
  submit: ReturnType<typeof useSubmission>['run'] | undefined;
  onAccessLost: () => void;
  online: boolean;
}) {
  const [owner] = useState(() => captureDraftOwner(scope));
  const fulfilmentScope = {
    ...scope,
    draftSessionKey: JSON.stringify([scope.openId, scope.selectionId]),
  };
  const [fulfilment, setFulfilment] = useState(() => createFulfilmentDraft(fulfilmentScope));
  const [notes, setNotes] = useState('');
  const [charge, setCharge] = useState('');
  const [review, setReview] = useState(false);
  const shippingMinor = readShippingMinor(charge);
  const delivery = validateFulfilmentDraft(fulfilment, fulfilmentScope);
  const { projection } = controller;
  const composition =
    review && projection.ok && delivery.ok
      ? composeManualOrder(scope, {
          owner,
          lines: projection.lines,
          ...delivery.value,
          shippingMinor,
          notes,
        })
      : null;
  // A queued event from a previously rendered review must never submit old quantities or notes.
  const token = {};
  const live = useRef<object | null>(null);
  useLayoutEffect(() => {
    live.current = token;
    return () => {
      live.current = null;
    };
  });
  const invalidNotes = notes.trim().length > ORDER_NOTES_MAX_LENGTH;

  // A charge for one method must never silently carry over to a different one.
  function changeFulfilment(next: FulfilmentDraft) {
    if (next.method !== fulfilment.method) setCharge('');
    setFulfilment(next);
  }

  return (
    <>
      <ManualOrderProductPicker
        workspace={scope}
        onSelect={controller.select}
        onAccessLost={onAccessLost}
      />
      <ManualOrderLinesEditor
        state={controller.state}
        changeQuantity={controller.changeQuantity}
        remove={controller.remove}
      />
      <FulfilmentSection
        scope={fulfilmentScope}
        draft={fulfilment}
        onDraftChange={changeFulfilment}
        showErrors={review}
      />
      <Card className="gap-4 p-4">
        <FormField
          label={`Shipping charge (${scope.currency})`}
          required
          hint="Enter 0 if there is no charge."
          error={
            review && shippingMinor === null
              ? 'Enter a non-negative amount with up to two decimal places.'
              : undefined
          }
        >
          <TextInput
            keyboardType="decimal-pad"
            value={charge}
            onChangeText={setCharge}
            testID="draft-shipping"
          />
        </FormField>
        <FormField
          label="Private notes"
          hint="Optional"
          error={invalidNotes ? `Use at most ${ORDER_NOTES_MAX_LENGTH} characters.` : undefined}
        >
          <TextInput
            multiline
            autoComplete="off"
            importantForAutofill="no"
            value={notes}
            onChangeText={setNotes}
            testID="draft-notes"
          />
        </FormField>
        <Button
          label="Review draft"
          variant="secondary"
          onPress={() => setReview(true)}
          testID="draft-review"
        />
        {review ? (
          composition?.ok ? (
            <Box className="gap-1" testID="draft-summary" accessibilityLiveRegion="polite">
              <Text variant="title" accessibilityRole="header">
                Draft summary
              </Text>
              <Text variant="body">
                Quantity: {composition.input.lines.reduce((sum, line) => sum + line.quantity, 0)}
              </Text>
              <Text variant="body">{FULFILMENT_METHOD_LABELS[fulfilment.method]}</Text>
              <Text variant="body">
                Shipping: {formatMinorAmount(composition.input.shippingMinor)}{' '}
                {composition.input.currency}
              </Text>
              <Text variant="body" className="text-muted-foreground">
                Catalog prices can change. The server applies current prices and taxes when it
                creates the order.
              </Text>
              {!online ? (
                <Text variant="body" accessibilityLiveRegion="polite" testID="draft-offline">
                  {OFFLINE_DRAFT_NOTICE}
                </Text>
              ) : null}
              {submit ? (
                <Button
                  testID="draft-create"
                  label="Create order at current prices"
                  disabled={!online}
                  onPress={() => {
                    if (live.current === token) void submit(composition.input);
                  }}
                />
              ) : null}
            </Box>
          ) : (
            <Text variant="body" accessibilityLiveRegion="polite" className="text-destructive">
              {!projection.ok
                ? 'Add a product and check all quantities.'
                : !delivery.ok
                  ? 'Check the delivery address.'
                  : 'Check the draft fields before reviewing.'}
            </Text>
          )
        ) : null}
      </Card>
    </>
  );
}
