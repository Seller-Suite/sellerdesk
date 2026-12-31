import {
  Avatar,
  Banner,
  BottomSheet,
  Box,
  Button,
  ListRow,
  Modal,
  ModalBody,
  SkeletonRow,
  Text,
  useIsWideLayout,
} from '@repo/ui';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { LOADING_ROW_COUNT } from './constants';
import { assignmentStrings } from './strings';
import type { AssigneeRow } from './types';
import type { useConversationAssignment } from './useConversationAssignment';
import { describeAssignmentError } from './utils';

type AssignmentState = ReturnType<typeof useConversationAssignment>;

type AssignmentChoicesProps = {
  canChange: boolean;
  state: AssignmentState;
  onChoose: (row: AssigneeRow) => void;
};

// Renders the loading, failed and ready states of the choice list; rows are locked while saving or refreshing, or when the caller cannot change assignments.
// A failed load of either list hides every row, so a cached roster is never shown beside an error.
function AssignmentChoices({ canChange, state, onChoose }: AssignmentChoicesProps) {
  if (state.accessLost) {
    return <Banner tone="error">{assignmentStrings.accessLost}</Banner>;
  }
  if (state.isLoading) {
    return (
      <Box>
        {Array.from({ length: LOADING_ROW_COUNT }, (_, index) => (
          <SkeletonRow key={index} />
        ))}
      </Box>
    );
  }
  if (state.hasLoadError) {
    return (
      <Box className="gap-3">
        <Banner tone="error">{assignmentStrings.loadFailed}</Banner>
        <Button label={assignmentStrings.retry} onPress={state.retryLoad} variant="secondary" />
      </Box>
    );
  }
  const isLocked = !canChange || state.isSaving || state.isRefreshing;
  return (
    <Box>
      {state.rows.map((row) => (
        <ListRow
          accessibilityLabel={assignmentStrings.rowLabel(row.title, row.subtitle, row.selected)}
          disabled={isLocked || row.isUnavailable || row.selected}
          key={row.key}
          leading={row.memberId ? <Avatar name={row.title} size="sm" /> : undefined}
          onPress={() => onChoose(row)}
          selected={row.selected}
          subtitle={row.subtitle}
          title={row.title}
          trailing={
            row.selected ? (
              <Text className="text-muted-foreground" variant="caption">
                {assignmentStrings.currentBadge}
              </Text>
            ) : undefined
          }
        />
      ))}
    </Box>
  );
}

type AssignmentSheetViewProps = {
  state: AssignmentState;
  canChange: boolean;
  isOpen: boolean;
  onClose: () => void;
  onChoose: (row: AssigneeRow) => void;
};

// The assignment selection: a bottom sheet on narrow windows and a centred dialog on wide ones, listing the unassigned choice and every active member.
export function AssignmentSheetView({
  state,
  canChange,
  isOpen,
  onClose,
  onChoose,
}: AssignmentSheetViewProps) {
  const isWide = useIsWideLayout();
  const insets = useSafeAreaInsets();

  // Until the sheet is open, ready and coherent, only a placeholder is drawn: no rows, banners or save state from an earlier moment.
  const content = state.isActive ? (
    <Box className="gap-3">
      {canChange ? null : <Banner tone="info">{assignmentStrings.readOnlyNotice}</Banner>}
      {state.saveError ? (
        <Banner tone="error">{describeAssignmentError(state.saveError)}</Banner>
      ) : null}
      {state.isSaving ? (
        <Text accessibilityLiveRegion="polite" className="text-muted-foreground" variant="caption">
          {assignmentStrings.saving}
        </Text>
      ) : null}
      <AssignmentChoices canChange={canChange} onChoose={onChoose} state={state} />
    </Box>
  ) : (
    <Box className="gap-3">
      <AssignmentChoices canChange={false} onChoose={onChoose} state={state} />
    </Box>
  );

  if (isWide) {
    return (
      <Modal
        bottomInset={insets.bottom}
        closeLabel={assignmentStrings.closeLabel}
        isOpen={isOpen}
        onClose={onClose}
        title={assignmentStrings.title}
        topInset={insets.top}
      >
        <ModalBody>{content}</ModalBody>
      </Modal>
    );
  }
  return (
    <BottomSheet
      bottomInset={insets.bottom}
      closeLabel={assignmentStrings.closeLabel}
      isOpen={isOpen}
      onClose={onClose}
      title={assignmentStrings.title}
    >
      {content}
    </BottomSheet>
  );
}
