import { LAUNCH_NONCE_BYTES } from './constants';
import type { SetupEnvironment } from './types';

type MessageListener = (event: { origin: string; source: unknown; data: unknown }) => void;

/** The parts of `window` the setup page uses, so tests can supply a stand-in. */
export type BrowserWindowLike = {
  location: {
    hash: string;
    pathname: string;
    search: string;
    origin: string;
    assign: (url: string) => void;
  };
  history: { replaceState: (data: unknown, unused: string, url?: string | null) => void };
  addEventListener: (type: 'message', listener: MessageListener) => void;
  removeEventListener: (type: 'message', listener: MessageListener) => void;
  crypto: { getRandomValues: (array: Uint8Array) => Uint8Array };
};

/** Connects the setup page to a browser window: fragment, message channel and return navigation. */
export function createBrowserSetupEnvironment(
  win: BrowserWindowLike,
  appScheme: string
): SetupEnvironment {
  return {
    readFragment: () => win.location.hash,
    // Replacing the history entry drops the fragment, and with it the ticket, from the address bar.
    clearFragment: () =>
      win.history.replaceState(null, '', win.location.pathname + win.location.search),
    listenForMessages: (handler) => {
      win.addEventListener('message', handler);
      return () => win.removeEventListener('message', handler);
    },
    // Hex of random bytes from the browser's CSPRNG; there is no weaker fallback.
    createNonce: () =>
      Array.from(win.crypto.getRandomValues(new Uint8Array(LAUNCH_NONCE_BYTES)), (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join(''),
    openReturnUrl: (url) => win.location.assign(url),
    returnLinkPolicy: { webOrigin: win.location.origin, appScheme },
  };
}
