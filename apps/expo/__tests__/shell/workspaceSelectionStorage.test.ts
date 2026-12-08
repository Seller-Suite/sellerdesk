import * as SecureStore from 'expo-secure-store';

import { workspaceSelectionStorage } from '../../src/shell/workspaceSelectionStorage';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
}));

const mockedStore = jest.mocked(SecureStore);
const STORAGE_KEY = 'sellerdesk.selectedWorkspace.v1.user-seller-1';

describe('workspaceSelectionStorage (native)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reads the saved business id under the given key', async () => {
    mockedStore.getItemAsync.mockResolvedValue('3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60');

    await expect(workspaceSelectionStorage.read(STORAGE_KEY)).resolves.toBe(
      '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60'
    );
    expect(mockedStore.getItemAsync).toHaveBeenCalledWith(STORAGE_KEY);
  });

  it('resolves to null when nothing is saved for the key', async () => {
    mockedStore.getItemAsync.mockResolvedValue(null);

    await expect(workspaceSelectionStorage.read(STORAGE_KEY)).resolves.toBeNull();
  });

  it('writes the chosen business id under the given key', async () => {
    await workspaceSelectionStorage.write(STORAGE_KEY, 'workspace-2');

    expect(mockedStore.setItemAsync).toHaveBeenCalledWith(STORAGE_KEY, 'workspace-2');
  });
});
