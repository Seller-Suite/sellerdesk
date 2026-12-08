import { Box, type BoxProps } from '../box';
import { Button } from '../button';
import { Icon, type IconSource } from '../icon';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  EMPTY_STATE_CONTAINER_CLASSES,
  EMPTY_STATE_DESCRIPTION_CLASSES,
  EMPTY_STATE_ICON_SIZE,
  EMPTY_STATE_ICON_WELL_CLASSES,
} from './constants';

// The single action an empty state can offer; the shared Button supplies the touch target and focus behaviour.
export type EmptyStateAction = {
  accessibilityLabel?: string;
  label: string;
  onPress: () => void;
};

export type EmptyStateProps = Omit<BoxProps, 'children'> & {
  action?: EmptyStateAction;
  description?: string;
  icon?: IconSource;
  title: string;
};

// Renders a centred message for an empty or no-results list, with an optional decorative icon and one optional action.
export function EmptyState({
  action,
  className,
  description,
  icon,
  title,
  ...props
}: EmptyStateProps) {
  return (
    <Box className={joinClassNames(EMPTY_STATE_CONTAINER_CLASSES, className)} {...props}>
      {icon ? (
        <Box className={EMPTY_STATE_ICON_WELL_CLASSES}>
          <Icon color="primary" icon={icon} size={EMPTY_STATE_ICON_SIZE} />
        </Box>
      ) : null}
      <Text accessibilityRole="header" className="text-center" variant="title">
        {title}
      </Text>
      {description ? (
        <Text className={EMPTY_STATE_DESCRIPTION_CLASSES} variant="body">
          {description}
        </Text>
      ) : null}
      {action ? (
        <Button
          accessibilityLabel={action.accessibilityLabel}
          className="mt-2"
          label={action.label}
          onPress={action.onPress}
        />
      ) : null}
    </Box>
  );
}
