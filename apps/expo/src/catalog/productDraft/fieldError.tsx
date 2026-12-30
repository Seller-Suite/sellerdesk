import { Text } from '@repo/ui';

/** Shows one validation message under a field, announced to assistive technology; nothing without a message. */
export function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <Text accessibilityRole="alert" className="text-destructive" selectable variant="bodyCompact">
      {message}
    </Text>
  );
}
