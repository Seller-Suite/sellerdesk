import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { CollapsibleSection } from '../../../src/workspaceSetup/components/collapsibleSection';

describe('CollapsibleSection', () => {
  it('hides its content while closed and reports the collapsed state', async () => {
    await render(
      <CollapsibleSection isOpen={false} onToggle={jest.fn()} title="Additional details">
        <Text>Inner field</Text>
      </CollapsibleSection>
    );

    expect(screen.queryByText('Inner field')).toBeNull();
    expect(screen.getByRole('button', { name: 'Additional details' })).toBeCollapsed();
  });

  it('shows its content while open and toggles from the header', async () => {
    const onToggle = jest.fn();
    await render(
      <CollapsibleSection isOpen onToggle={onToggle} title="Additional details">
        <Text>Inner field</Text>
      </CollapsibleSection>
    );

    expect(screen.getByText('Inner field')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Additional details' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
