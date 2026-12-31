import {
  createBrowserSetupEnvironment,
  type BrowserWindowLike,
} from '@/connect/whatsapp/browserEnvironment';

function createWindow(): jest.Mocked<BrowserWindowLike> {
  return {
    location: {
      hash: '#ticket=abc',
      pathname: '/connect/whatsapp',
      search: '?lang=en',
      origin: 'https://app.sellerdesk.example',
      assign: jest.fn(),
    },
    history: { replaceState: jest.fn() },
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    crypto: {
      getRandomValues: jest.fn((array: Uint8Array) => array.fill(171)),
    },
  };
}

describe('createBrowserSetupEnvironment', () => {
  it('reads the fragment and clears it by replacing the history entry without it', () => {
    const win = createWindow();
    const environment = createBrowserSetupEnvironment(win, 'sellerdesk');
    expect(environment.readFragment()).toBe('#ticket=abc');
    environment.clearFragment();
    expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/connect/whatsapp?lang=en');
  });

  it('adds and removes the same message listener', () => {
    const win = createWindow();
    const environment = createBrowserSetupEnvironment(win, 'sellerdesk');
    const handler = jest.fn();
    const stop = environment.listenForMessages(handler);
    expect(win.addEventListener).toHaveBeenCalledWith('message', handler);
    stop();
    expect(win.removeEventListener).toHaveBeenCalledWith('message', handler);
  });

  it('navigates to the return link and allows only its own origin and the app scheme', () => {
    const win = createWindow();
    const environment = createBrowserSetupEnvironment(win, 'sellerdesk');
    environment.openReturnUrl('https://app.sellerdesk.example/connect/return?x=1');
    expect(win.location.assign).toHaveBeenCalledWith(
      'https://app.sellerdesk.example/connect/return?x=1'
    );
    expect(environment.returnLinkPolicy).toEqual({
      webOrigin: 'https://app.sellerdesk.example',
      appScheme: 'sellerdesk',
    });
  });

  it('creates the launch nonce from the browser CSPRNG, hex encoded, with no fallback', () => {
    const win = createWindow();
    const environment = createBrowserSetupEnvironment(win, 'sellerdesk');
    expect(environment.createNonce()).toBe('ab'.repeat(16));
    expect(win.crypto.getRandomValues).toHaveBeenCalledTimes(1);
    win.crypto.getRandomValues = jest.fn(() => {
      throw new Error('no csprng');
    });
    expect(() => environment.createNonce()).toThrow('no csprng');
  });
});
