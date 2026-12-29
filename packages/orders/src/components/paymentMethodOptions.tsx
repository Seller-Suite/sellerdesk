import { Box, Pressable, Text } from '@repo/ui';
import { PAYMENT_METHODS } from '@repo/contracts';

import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '../constants';

export type PaymentMethodOptionsProps = {
  value: PaymentMethod;
  onChange: (method: PaymentMethod) => void;
  disabled?: boolean;
};

/** The manual payment methods as a radio group that wraps on narrow screens; the chosen method is announced as checked. */
export function PaymentMethodOptions({
  value,
  onChange,
  disabled = false,
}: PaymentMethodOptionsProps) {
  return (
    <Box
      accessibilityLabel="Payment method"
      accessibilityRole="radiogroup"
      className="flex-row flex-wrap gap-2"
    >
      {PAYMENT_METHODS.map((method) => {
        const isChecked = method === value;
        return (
          <Pressable
            accessibilityLabel={PAYMENT_METHOD_LABELS[method]}
            accessibilityRole="radio"
            accessibilityState={{ checked: isChecked, disabled }}
            className={
              isChecked
                ? 'min-h-11 justify-center rounded-sm border border-primary bg-accent px-3'
                : 'min-h-11 justify-center rounded-sm border border-border bg-card px-3'
            }
            disabled={disabled}
            key={method}
            onPress={() => onChange(method)}
            testID={`payment-method-${method}`}
          >
            <Text
              className={isChecked ? 'text-foreground' : 'text-muted-foreground'}
              variant="label"
            >
              {PAYMENT_METHOD_LABELS[method]}
            </Text>
          </Pressable>
        );
      })}
    </Box>
  );
}
