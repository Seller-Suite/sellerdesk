import { createConnectUrlBuilder } from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/urls';

const ATTEMPT = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const WORKSPACE = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

describe('createConnectUrlBuilder', () => {
  const urls = createConnectUrlBuilder({
    webBaseUrl: 'https://app.sellerdesk.example/',
    appScheme: 'sellerdesk',
  });

  it('puts the ticket and workspace in the fragment, never the query', () => {
    const url = new URL(urls.setupUrl('t'.repeat(43), WORKSPACE));
    expect(url.origin).toBe('https://app.sellerdesk.example');
    expect(url.pathname).toBe('/connect/whatsapp');
    expect(url.search).toBe('');
    expect(Object.fromEntries(new URLSearchParams(url.hash.slice(1)))).toEqual({
      ticket: 't'.repeat(43),
      workspaceId: WORKSPACE,
    });
  });

  it('builds the web and native return links from opaque identifiers only', () => {
    expect(urls.returnUrl('web', ATTEMPT, WORKSPACE)).toBe(
      `https://app.sellerdesk.example/connect/return?attemptId=${ATTEMPT}&workspaceId=${WORKSPACE}`
    );
    expect(urls.returnUrl('native', ATTEMPT, WORKSPACE)).toBe(
      `sellerdesk://connect/return?attemptId=${ATTEMPT}&workspaceId=${WORKSPACE}`
    );
  });

  it('allows plain HTTP only for a loopback development host', () => {
    expect(() =>
      createConnectUrlBuilder({ webBaseUrl: 'http://localhost:8081', appScheme: 'sellerdesk' })
    ).not.toThrow();
    expect(() =>
      createConnectUrlBuilder({ webBaseUrl: 'http://app.sellerdesk.example', appScheme: 'x' })
    ).toThrow('HTTPS');
  });

  it.each([
    'https://user:pass@app.sellerdesk.example',
    'https://app.sellerdesk.example/?a=1',
    'https://app.sellerdesk.example/#frag',
  ])('refuses a web base URL that is not a bare origin: %s', (webBaseUrl) => {
    expect(() => createConnectUrlBuilder({ webBaseUrl, appScheme: 'sellerdesk' })).toThrow(
      'bare origin'
    );
  });

  it.each(['', '1abc', 'has space', 'javascript:'])('refuses the app scheme %j', (appScheme) => {
    expect(() =>
      createConnectUrlBuilder({ webBaseUrl: 'https://app.sellerdesk.example', appScheme })
    ).toThrow();
  });
});
