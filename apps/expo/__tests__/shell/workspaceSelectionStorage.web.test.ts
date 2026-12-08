import { workspaceSelectionStorage } from '../../src/shell/workspaceSelectionStorage.web';

const STORAGE_KEY = 'sellerdesk.selectedWorkspace.v1.user-seller-1';

// Installs a fake window with the given localStorage for the test.
function stubLocalStorage(localStorage: Partial<Storage>): void {
  Object.defineProperty(globalThis, 'window', { value: { localStorage }, configurable: true });
}

describe('workspaceSelectionStorage (web)', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window');
  });

  it('reads the saved business id under the given key', async () => {
    stubLocalStorage({ getItem: (key) => (key === STORAGE_KEY ? 'workspace-1' : null) });

    await expect(workspaceSelectionStorage.read(STORAGE_KEY)).resolves.toBe('workspace-1');
  });

  it('remembers nothing when localStorage throws on read', async () => {
    stubLocalStorage({
      getItem: () => {
        throw new Error('blocked');
      },
    });

    await expect(workspaceSelectionStorage.read(STORAGE_KEY)).resolves.toBeNull();
  });

  it('remembers nothing during static rendering, when there is no window', async () => {
    Reflect.deleteProperty(globalThis, 'window');

    await expect(workspaceSelectionStorage.read(STORAGE_KEY)).resolves.toBeNull();
    await expect(
      workspaceSelectionStorage.write(STORAGE_KEY, 'workspace-1')
    ).resolves.toBeUndefined();
  });

  it('saves the chosen business id under the given key', async () => {
    const setItem = jest.fn();
    stubLocalStorage({ setItem });

    await workspaceSelectionStorage.write(STORAGE_KEY, 'workspace-2');

    expect(setItem).toHaveBeenCalledWith(STORAGE_KEY, 'workspace-2');
  });

  it('does not reject when localStorage throws on write', async () => {
    stubLocalStorage({
      setItem: () => {
        throw new Error('quota');
      },
    });

    await expect(
      workspaceSelectionStorage.write(STORAGE_KEY, 'workspace-2')
    ).resolves.toBeUndefined();
  });
});
