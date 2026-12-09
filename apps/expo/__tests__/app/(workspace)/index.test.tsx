import { render, screen } from '@testing-library/react-native';

import WorkspaceIndexRoute from '@/app/(workspace)/index';

jest.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => {
    const { Text: MockText } = jest.requireActual('react-native');
    return <MockText>{`redirect:${href}`}</MockText>;
  },
}));

describe('WorkspaceIndexRoute', () => {
  it('opens the Unified Inbox instead of showing placeholder copy', async () => {
    await render(<WorkspaceIndexRoute />);

    expect(screen.getByText('redirect:/inbox')).toBeOnTheScreen();
    expect(screen.queryByText('Hello world')).not.toBeOnTheScreen();
  });
});
