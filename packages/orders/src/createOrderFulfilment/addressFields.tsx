import { Box, FormField, TextInput } from '@repo/ui';

import { ADDRESS_FIELDS, FULFILMENT_TEST_IDS } from './constants';
import type { AddressDraft, AddressFieldName, FulfilmentFieldErrors } from './types';
import { isAddressFieldRequired } from './utils';

export type AddressFieldsProps = {
  address: AddressDraft;
  /** Messages to show now; the section decides which fields have earned one. */
  errors: FulfilmentFieldErrors;
  disabled?: boolean;
  onFieldChange: (field: AddressFieldName, value: string) => void;
  onFieldBlur: (field: AddressFieldName) => void;
};

/** The editable address fields. Required ones are marked, each shows its own error, and browser or keyboard autofill is off because the address is the customer's, not the seller's. */
export function AddressFields({
  address,
  errors,
  disabled = false,
  onFieldChange,
  onFieldBlur,
}: AddressFieldsProps) {
  return (
    <Box className="gap-3">
      {ADDRESS_FIELDS.map((config) => (
        <FormField
          error={errors[config.name]}
          hint={config.hint}
          key={config.name}
          label={config.label}
          required={isAddressFieldRequired(config.name)}
        >
          <TextInput
            autoCapitalize={config.autoCapitalize}
            autoComplete="off"
            autoCorrect={false}
            editable={!disabled}
            importantForAutofill="no"
            keyboardType={config.keyboardType}
            maxLength={config.maxLength}
            onBlur={() => onFieldBlur(config.name)}
            onChangeText={(value) => onFieldChange(config.name, value)}
            testID={FULFILMENT_TEST_IDS.field(config.name)}
            value={address[config.name]}
          />
        </FormField>
      ))}
    </Box>
  );
}
