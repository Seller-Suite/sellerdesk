import { Card, Text } from '@repo/ui';
import type { ReactNode } from 'react';

export type SectionCardProps = {
  heading: string;
  children: ReactNode;
  testID?: string;
};

/** A titled card grouping one part of the order; the heading is a real header for assistive technology. */
export function SectionCard({ heading, children, testID }: SectionCardProps) {
  return (
    <Card className="gap-3 p-4 lg:p-5" testID={testID}>
      <Text accessibilityRole="header" variant="title">
        {heading}
      </Text>
      {children}
    </Card>
  );
}
