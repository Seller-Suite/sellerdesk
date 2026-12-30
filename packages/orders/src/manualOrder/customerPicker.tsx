import { CUSTOMER_PICKER_QUERY_MAX } from '@repo/contracts';
import { Banner, Box, Button, FormField, ListRow, SearchInput, Text } from '@repo/ui';

import type { OrderWorkspaceScope } from '../types';

import {
  CUSTOMER_PICKER_SELECT_LABEL_PREFIX,
  CUSTOMER_PICKER_STRINGS as STRINGS,
} from './constants';
import type { CustomerPickerAccessRefusal, CustomerPickerSelection } from './types';
import { useCustomerPicker } from './useCustomerPicker';
import { describeCustomerSearchFailure, formatMaskedPhone } from './utils';

export type CustomerPickerProps = {
  /** The signed-in user, workspace and role the caller already resolved; the picker never reads them from anywhere else. */
  scope: OrderWorkspaceScope;
  /** Told when the chosen customer changes, including when a scope change or lost access clears it. */
  onSelectionChange?: (selection: CustomerPickerSelection | null) => void;
  /** Actual server 401/403/404 closes the entire draft, once per access-scope visit. */
  onAccessLost?: (reason: CustomerPickerAccessRefusal) => void;
  /** Local preview only. Real manual orders require a saved customer. Defaults to false. */
  allowGuest?: boolean;
  testID?: string;
};

/**
 * Chooses a saved customer for a manual order: search by name or phone fragment, pick one masked result.
 * An explicitly opted-in local preview can show the no-customer choice. Nothing is searched until the member submits at least three characters, results show only
 * a name and the last four phone digits, and access refusals or an unavailable lookup show a notice, never results.
 */
export function CustomerPicker({
  scope,
  onSelectionChange,
  onAccessLost,
  allowGuest = false,
  testID = 'customer-picker',
}: CustomerPickerProps) {
  const picker = useCustomerPicker({ scope, onSelectionChange, onAccessLost, allowGuest });
  const { accessRefusal, phase, selection } = picker;

  if (accessRefusal) {
    return (
      <Box className="gap-3" testID={testID}>
        <Text accessibilityRole="header" variant="label">
          {STRINGS.title}
        </Text>
        <Banner testID={`${testID}-refusal`} tone="error">
          {describeCustomerSearchFailure(accessRefusal)}
        </Banner>
      </Box>
    );
  }

  const isLoading = phase.kind === 'loading';
  const failure = phase.kind === 'failed' ? phase.failure : null;

  return (
    <Box className="gap-3" testID={testID}>
      <Text accessibilityRole="header" variant="label">
        {STRINGS.title}
      </Text>
      <SelectionSummary
        onClear={picker.clearSelection}
        selection={selection}
        testID={`${testID}-selection`}
      />
      <FormField
        error={picker.fieldError ?? undefined}
        hint={STRINGS.searchHint}
        label={STRINGS.searchLabel}
      >
        <Box className="gap-2">
          <SearchInput
            accessibilityLabel={STRINGS.searchLabel}
            autoComplete="off"
            autoCorrect={false}
            clearAccessibilityLabel={STRINGS.clearSearchLabel}
            importantForAutofill="no"
            maxLength={CUSTOMER_PICKER_QUERY_MAX}
            onChangeText={picker.changeDraft}
            onClear={picker.clearDraft}
            onSubmitEditing={picker.submitSearch}
            placeholder={STRINGS.searchPlaceholder}
            testID={`${testID}-input`}
            value={picker.draft}
          />
          <Button
            disabled={isLoading}
            label={STRINGS.searchButton}
            loading={isLoading}
            onPress={picker.submitSearch}
            testID={`${testID}-submit`}
          />
        </Box>
      </FormField>
      {isLoading ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-muted-foreground"
          testID={`${testID}-loading`}
          variant="body"
        >
          {STRINGS.searching}
        </Text>
      ) : null}
      {failure ? (
        <Banner testID={`${testID}-failure`} tone={failure === 'gate' ? 'info' : 'error'}>
          <Box className="min-w-0 flex-1 gap-2">
            <Text variant="label">{describeCustomerSearchFailure(failure)}</Text>
            {picker.canRetry ? (
              <Box className="flex-row">
                <Button
                  label={STRINGS.retryButton}
                  onPress={picker.retrySearch}
                  size="sm"
                  testID={`${testID}-retry`}
                  variant="secondary"
                />
              </Box>
            ) : null}
          </Box>
        </Banner>
      ) : null}
      {phase.kind === 'success' ? (
        <Box className="gap-2" testID={`${testID}-results`}>
          {phase.items.length === 0 ? (
            <Text
              accessibilityLiveRegion="polite"
              className="text-muted-foreground"
              testID={`${testID}-empty`}
              variant="body"
            >
              {STRINGS.noResults}
            </Text>
          ) : (
            <Box accessibilityLabel={STRINGS.resultsLabel} accessibilityRole="list">
              {phase.items.map((customer) => (
                <ListRow
                  accessibilityLabel={`${CUSTOMER_PICKER_SELECT_LABEL_PREFIX} ${customer.displayName}, ${formatMaskedPhone(customer.phoneLast4)}`}
                  key={customer.customerId}
                  onPress={() => picker.selectCustomer(customer)}
                  subtitle={formatMaskedPhone(customer.phoneLast4)}
                  testID={`${testID}-result-${customer.customerId}`}
                  title={customer.displayName}
                />
              ))}
            </Box>
          )}
          {phase.hasMore ? (
            <Text
              accessibilityLiveRegion="polite"
              className="text-muted-foreground"
              testID={`${testID}-refine`}
              variant="caption"
            >
              {STRINGS.refineHint(phase.items.length)}
            </Text>
          ) : null}
        </Box>
      ) : null}
      {!allowGuest || selection?.kind === 'guest' ? null : (
        <Box className="flex-row">
          <Button
            label={STRINGS.guestButton}
            onPress={picker.selectGuest}
            size="sm"
            testID={`${testID}-guest`}
            variant="ghost"
          />
        </Box>
      )}
    </Box>
  );
}

type SelectionSummaryProps = {
  selection: CustomerPickerSelection | null;
  onClear: () => void;
  testID: string;
};

/** Shows the current choice, a saved customer by masked details or the no-customer choice, with a way to clear it. */
function SelectionSummary({ selection, onClear, testID }: SelectionSummaryProps) {
  if (!selection) return null;
  const isGuest = selection.kind === 'guest';
  return (
    <Box
      accessibilityLiveRegion="polite"
      className="flex-row items-center gap-3 rounded-sm border border-border bg-card p-3"
      testID={testID}
    >
      <Box className="min-w-0 flex-1 gap-1">
        <Text className="text-muted-foreground" variant="caption">
          {isGuest ? STRINGS.guestHeading : STRINGS.selectedHeading}
        </Text>
        <Text variant="label">
          {isGuest ? STRINGS.guestSelectedBody : selection.customer.displayName}
        </Text>
        {isGuest ? null : (
          <Text className="text-muted-foreground" variant="caption">
            {formatMaskedPhone(selection.customer.phoneLast4)}
          </Text>
        )}
      </Box>
      <Button
        accessibilityLabel={STRINGS.clearSelectionLabel}
        label={STRINGS.clearSelectionButton}
        onPress={onClear}
        size="sm"
        testID={`${testID}-clear`}
        variant="secondary"
      />
    </Box>
  );
}
