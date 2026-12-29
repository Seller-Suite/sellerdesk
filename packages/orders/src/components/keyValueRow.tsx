import { Box, Text } from '@repo/ui';

export type KeyValueRowProps = {
  label: string;
  value: string;
  /** Shows the value larger and bolder, for totals and the amount still due. */
  emphasis?: boolean;
  testID?: string;
};

/** One label and value on a single row; the value wraps rather than pushing the row wider than the screen. */
export function KeyValueRow({ label, value, emphasis = false, testID }: KeyValueRowProps) {
  return (
    <Box className="flex-row flex-wrap items-center justify-between gap-2" testID={testID}>
      <Text className="text-muted-foreground" variant="body">
        {label}
      </Text>
      <Text className="shrink text-right text-foreground" variant={emphasis ? 'title' : 'body'}>
        {value}
      </Text>
    </Box>
  );
}
