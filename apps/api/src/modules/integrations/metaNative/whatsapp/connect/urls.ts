import { RETURN_PATH, SETUP_PATH } from './constants';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/;

/** Builds the setup and return links from validated configuration; rejects configuration that would send a ticket to an unsafe origin. */
export function createConnectUrlBuilder({
  webBaseUrl,
  appScheme,
}: {
  webBaseUrl: string;
  appScheme: string;
}) {
  const base = new URL(webBaseUrl);
  // The ticket travels to this origin, so it must be HTTPS; plain HTTP is only for a local development host.
  if (
    base.protocol !== 'https:' &&
    !(base.protocol === 'http:' && LOOPBACK_HOSTS.has(base.hostname))
  ) {
    throw new Error('The web base URL must be HTTPS.');
  }
  if (base.username || base.password || base.search || base.hash) {
    throw new Error('The web base URL must be a bare origin.');
  }
  if (!SCHEME_PATTERN.test(appScheme)) throw new Error('The app scheme is not a valid URL scheme.');
  const origin = base.origin;

  return {
    /** The setup page URL; the ticket and workspace id sit in the fragment so they never reach a server log. */
    setupUrl(ticket: string, workspaceId: string) {
      const fragment = new URLSearchParams({ ticket, workspaceId });
      return `${origin}${SETUP_PATH}#${fragment.toString()}`;
    },
    /** The return link, carrying only opaque identifiers, for the platform that started the attempt. */
    returnUrl(returnTarget: 'web' | 'native', attemptId: string, workspaceId: string) {
      const query = new URLSearchParams({ attemptId, workspaceId }).toString();
      return returnTarget === 'native'
        ? `${appScheme}://connect/return?${query}`
        : `${origin}${RETURN_PATH}?${query}`;
    },
  };
}

export type ConnectUrlBuilder = ReturnType<typeof createConnectUrlBuilder>;
