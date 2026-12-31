import { configure, screen } from '@testing-library/react-native';

import {
  NARROW,
  WIDE,
  createApi,
  renderSheet,
  resetAssignmentEnv,
  setWindowWidth,
} from '../../utils/assignmentSheetHarness';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => jest.requireActual('../../utils/assignmentSheetHarness').mockUseSession(),
  },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () =>
    jest.requireActual('../../utils/assignmentSheetHarness').mockUseWorkspaceContext(),
}));

// Rendering a native modal is slow on a busy machine, so async queries wait longer than the 1 s default.
configure({ asyncUtilTimeout: 5000 });

beforeEach(resetAssignmentEnv);

describe('AssignmentSheet layout', () => {
  afterAll(() => setWindowWidth(NARROW));

  it('uses a bottom sheet on narrow windows', async () => {
    await renderSheet(createApi(), { width: NARROW });
    expect(
      await screen.findByTestId('bottom-sheet-backdrop', { includeHiddenElements: true })
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('modal-backdrop', { includeHiddenElements: true })).toBeNull();
    expect(await screen.findByRole('button', { name: /^Asha/ })).toBeOnTheScreen();
  });

  it('uses a centred dialog on wide windows', async () => {
    await renderSheet(createApi(), { width: WIDE });
    expect(
      await screen.findByTestId('modal-backdrop', { includeHiddenElements: true })
    ).toBeOnTheScreen();
    expect(
      screen.queryByTestId('bottom-sheet-backdrop', { includeHiddenElements: true })
    ).toBeNull();
    expect(await screen.findByRole('button', { name: /^Asha/ })).toBeOnTheScreen();
  });
});
