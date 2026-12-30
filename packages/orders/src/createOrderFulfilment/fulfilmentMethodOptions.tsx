import { Box, Pressable, Text } from '@repo/ui';
import type { FulfilmentMethod } from '@repo/contracts';

import {
  FULFILMENT_METHOD_LABELS,
  FULFILMENT_METHOD_NOTES,
  FULFILMENT_METHOD_OPTIONS,
  FULFILMENT_STRINGS,
  FULFILMENT_TEST_IDS,
} from './constants';

export type FulfilmentMethodOptionsProps = {
  value: FulfilmentMethod;
  onChange: (method: FulfilmentMethod) => void;
  disabled?: boolean;
};

/** The four fulfilment methods as a radio group that wraps on narrow screens; the chosen one is announced as checked. */
export function FulfilmentMethodOptions({
  value,
  onChange,
  disabled = false,
}: FulfilmentMethodOptionsProps) {
  return (
    <Box
      accessibilityLabel={FULFILMENT_STRINGS.methodLabel}
      accessibilityRole="radiogroup"
      className="flex-row flex-wrap gap-2"
      testID={FULFILMENT_TEST_IDS.methodGroup}
    >
      {FULFILMENT_METHOD_OPTIONS.map((method) => {
        const isChecked = method === value;
        return (
          <Pressable
            accessibilityHint={FULFILMENT_METHOD_NOTES[method]}
            accessibilityLabel={FULFILMENT_METHOD_LABELS[method]}
            accessibilityRole="radio"
            accessibilityState={{ checked: isChecked, disabled }}
            className={
              isChecked
                ? 'min-h-11 justify-center rounded-sm border border-primary bg-accent px-3 py-2'
                : 'min-h-11 justify-center rounded-sm border border-border bg-card px-3 py-2'
            }
            disabled={disabled}
            key={method}
            onPress={() => onChange(method)}
            testID={FULFILMENT_TEST_IDS.method(method)}
          >
            <Text
              className={isChecked ? 'text-foreground' : 'text-muted-foreground'}
              variant="label"
            >
              {FULFILMENT_METHOD_LABELS[method]}
            </Text>
            <Text className="text-muted-foreground" variant="bodyCompact">
              {FULFILMENT_METHOD_NOTES[method]}
            </Text>
          </Pressable>
        );
      })}
    </Box>
  );
}
