import type { Permission } from '@repo/contracts';
import { Banner, Box, Button, Card, EmptyState, Icon, Pressable, Screen, Text } from '@repo/ui';
import { useEffect, useLayoutEffect, useRef, useState, type PropsWithChildren } from 'react';
import { AccessibilityInfo, Platform, useWindowDimensions } from 'react-native';

import {
  REPORT_SOURCE_CATEGORIES,
  visibleReportSources,
  type ReportSource,
  type ReportSourceCategory,
} from './sources';

export const REPORTS_COPY = {
  title: 'Reports & Analytics',
  introduction: 'Find the source records behind your business activity.',
  library: 'Report library',
  unavailableTitle: 'Aggregate reports are not available yet',
  unavailableDescription:
    'Report definitions, reporting periods and export access are not configured. No totals or estimates are generated here.',
  records: 'Source records',
  recordsDescription:
    'Choose a source to review the original records in its existing screen. Filters here select sources, not transaction dates.',
  filterTitle: 'Filter sources',
  noSources: 'No sources match this selection',
  noSourcesDescription: 'Choose another source category, or check whether your role has access.',
  exportTitle: 'Export unavailable',
  exportDescription:
    'Export is not enabled. No records are copied, downloaded or sent from this screen.',
  accessRetry: 'Check membership again',
  checking: 'Checking current business access',
  noBusiness: 'No business selected',
  sessionProblem: 'Confirm your session',
  offline: 'Connection unavailable',
  device: 'Source records are unavailable on this device',
  refused: 'Business access could not be confirmed',
  unavailable: 'Business access check unavailable',
} as const;

export type ReportsNotice = Readonly<{
  title: string;
  description: string;
  retry?: () => void;
}>;

function ReportsFrame({ children }: PropsWithChildren) {
  return (
    <Screen contentContainerClassName="p-4 lg:p-6" testID="reports-screen">
      <Box className="w-full max-w-5xl self-center gap-5">
        <Box className="gap-1">
          <Text accessibilityRole="header" variant="title">
            {REPORTS_COPY.title}
          </Text>
          <Text className="text-muted-foreground" variant="body">
            {REPORTS_COPY.introduction}
          </Text>
        </Box>
        {children}
      </Box>
    </Screen>
  );
}

export function ReportsUnavailable({ notice }: { notice: ReportsNotice }) {
  const message = `${notice.title}. ${notice.description}`;
  const previousMessage = useRef<string | undefined>(undefined);
  useEffect(() => {
    // iOS ignores live-region props; announce only a changed notice, without a second
    // announcement on Android/web or when unrelated render state changes.
    if (Platform.OS === 'ios' && previousMessage.current !== message)
      AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
    previousMessage.current = message;
  }, [message]);
  return (
    <ReportsFrame>
      <EmptyState
        accessible
        accessibilityLabel={message}
        accessibilityLiveRegion="polite"
        accessibilityRole={notice.title === REPORTS_COPY.checking ? 'progressbar' : 'alert'}
        description={notice.description}
        icon="chartColumn"
        testID="reports-unavailable"
        title={notice.title}
      />
      {notice.retry ? (
        <Button label={REPORTS_COPY.accessRetry} onPress={notice.retry} variant="secondary" />
      ) : null}
    </ReportsFrame>
  );
}

function ReportSourceCard({ entry, onOpen }: { entry: ReportSource; onOpen: () => void }) {
  return (
    <Card className="min-w-0 flex-1 gap-3 p-4" testID={`report-source-${entry.key}`}>
      <Box className="flex-row items-center gap-2">
        <Icon color="primary" icon={entry.icon} size={20} />
        <Text className="min-w-0 flex-1" variant="label">
          {entry.title}
        </Text>
      </Box>
      <Text className="text-muted-foreground" variant="bodyCompact">
        {entry.description}
      </Text>
      <Button
        accessibilityLabel={`Open ${entry.title}`}
        label="Open source"
        onPress={onOpen}
        testID={`report-source-open-${entry.key}`}
        variant="secondary"
      />
    </Card>
  );
}

/** Every destination is derived from the currently committed authorized proof. Changing a filter or
 * permission replaces callbacks. A retained callback additionally rechecks the host's current proof. */
export function ReportsScreen({
  permissions,
  isCurrent,
  onOpen,
}: {
  permissions: readonly Permission[];
  isCurrent: () => boolean;
  onOpen: (href: ReportSource['href']) => void;
}) {
  const [category, setCategory] = useState<ReportSourceCategory>('all');
  const { width } = useWindowDimensions();
  const wide = width >= 768;
  const entries = visibleReportSources(permissions, category);
  const committed = useRef<object | null>(null);
  const render = {};
  useLayoutEffect(() => {
    committed.current = render;
    return () => {
      if (committed.current === render) committed.current = null;
    };
  });
  function filter(next: ReportSourceCategory) {
    if (committed.current !== render || !isCurrent() || next === category) return;
    // A queued category change retires every action from this render synchronously, before React
    // commits the new rows. Choosing the current category is a true no-op: no commit may follow.
    committed.current = null;
    setCategory(next);
  }
  function open(entry: ReportSource) {
    if (committed.current !== render || !isCurrent() || !entries.includes(entry)) return;
    // Prevent a retained double press from opening a second route before the focus event.
    committed.current = null;
    onOpen(entry.href);
  }
  return (
    <ReportsFrame>
      <Card className="gap-3 p-4">
        <Text accessibilityRole="header" variant="heading">
          {REPORTS_COPY.library}
        </Text>
        <Text variant="label">{REPORTS_COPY.unavailableTitle}</Text>
        <Text className="text-muted-foreground" variant="bodyCompact">
          {REPORTS_COPY.unavailableDescription}
        </Text>
      </Card>
      <Box className="gap-2">
        <Text accessibilityRole="header" variant="heading">
          {REPORTS_COPY.records}
        </Text>
        <Text className="text-muted-foreground" variant="bodyCompact">
          {REPORTS_COPY.recordsDescription}
        </Text>
        <Text variant="label">{REPORTS_COPY.filterTitle}</Text>
        <Box accessibilityLabel={REPORTS_COPY.filterTitle} className="flex-row flex-wrap gap-2">
          {REPORT_SOURCE_CATEGORIES.map(({ key, label }) => (
            <Pressable
              key={key}
              accessibilityLabel={label}
              accessibilityState={{ selected: category === key }}
              className={`min-h-11 justify-center rounded-md border border-border px-3 py-2 ${category === key ? 'bg-accent' : 'bg-card'}`}
              onPress={() => filter(key)}
              testID={`report-filter-${key}`}
            >
              <Text variant="label">{label}</Text>
            </Pressable>
          ))}
        </Box>
      </Box>
      {entries.length === 0 ? (
        <EmptyState
          description={REPORTS_COPY.noSourcesDescription}
          icon="fileText"
          testID="reports-no-sources"
          title={REPORTS_COPY.noSources}
        />
      ) : (
        <Box className="gap-3" testID={wide ? 'reports-layout-wide' : 'reports-layout-narrow'}>
          {Array.from({ length: Math.ceil(entries.length / (wide ? 2 : 1)) }, (_, index) =>
            entries.slice(index * (wide ? 2 : 1), (index + 1) * (wide ? 2 : 1))
          ).map((row) => (
            <Box className={wide ? 'flex-row gap-3' : 'gap-3'} key={row[0]!.key}>
              {row.map((entry) => (
                <ReportSourceCard entry={entry} key={entry.key} onOpen={() => open(entry)} />
              ))}
            </Box>
          ))}
        </Box>
      )}
      <Card className="gap-2 p-4">
        <Text accessibilityRole="header" variant="heading">
          {REPORTS_COPY.exportTitle}
        </Text>
        <Banner tone="info">{REPORTS_COPY.exportDescription}</Banner>
      </Card>
    </ReportsFrame>
  );
}
