import { Box, type BoxProps } from '../box';
import { Text } from '../text';
import { joinClassNames } from '../utils';

export type DividerProps = BoxProps & {
  label?: string;
};

// Draws a hairline separator, with an optional centred label such as "or continue with email".
export function Divider({ className, label, ...props }: DividerProps) {
  if (!label) {
    return <DividerLine className={joinClassNames('w-full', className)} {...props} />;
  }

  return (
    <Box
      className={joinClassNames('h-[23px] flex-row items-center gap-2 lg:gap-4', className)}
      {...props}
    >
      <DividerLine className="flex-1" />
      <Text className="text-muted-foreground lg:text-body" variant="bodyCompact">
        {label}
      </Text>
      <DividerLine className="flex-1" />
    </Box>
  );
}

// Decorative hairline segment; hidden from assistive technology because the label carries the meaning.
function DividerLine({ className, ...props }: BoxProps) {
  return (
    <Box
      accessibilityElementsHidden
      className={joinClassNames('h-px bg-border', className)}
      importantForAccessibility="no-hide-descendants"
      {...props}
    />
  );
}
