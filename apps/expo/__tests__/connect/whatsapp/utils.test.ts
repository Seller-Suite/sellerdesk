import type { SetupEnvironment } from '@/connect/whatsapp/types';
import {
  isExpectedSignupOrigin,
  isReturnLinkBound,
  isSafeReturnUrl,
  parseSignupMessage,
  readConnectFragment,
  readConnectLinkOnce,
  readHeldTicket,
  releaseConnectLink,
} from '@/connect/whatsapp/utils';

const TICKET = 'T'.repeat(43);
const WORKSPACE = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const POLICY = { webOrigin: 'https://app.sellerdesk.example', appScheme: 'sellerdesk' };

describe('isExpectedSignupOrigin', () => {
  it("accepts exactly Meta's signup origin", () => {
    expect(isExpectedSignupOrigin('https://www.facebook.com')).toBe(true);
  });

  it.each([
    'https://facebook.com',
    'https://business.facebook.com',
    'https://m.facebook.com',
    'https://web.facebook.com',
    'https://evilfacebook.com',
    'https://www.evilfacebook.com',
    'https://facebook.com.evil.com',
    'https://www.facebook.com.evil.com',
    'http://www.facebook.com',
    'https://www.facebook.com:8443',
    'https://www.facebook.com/',
    'https://www.facebook.com/path',
    'https://user@www.facebook.com',
    'https://www.facebook.com.',
    'https://WWW.facebook.com',
    'https://www.fаcebook.com',
    'null',
    '',
  ])('rejects %s', (origin) => {
    expect(isExpectedSignupOrigin(origin)).toBe(false);
  });

  it.each([undefined, null, 42, {}])('rejects the non-string %p', (origin) => {
    expect(isExpectedSignupOrigin(origin)).toBe(false);
  });
});

describe('isReturnLinkBound', () => {
  const attemptId = '27c192dc-2546-4504-a680-8773a763bfd4';
  const link = (query: string, suffix = '') =>
    `https://app.sellerdesk.example/connect/return?${query}${suffix}`;

  it('accepts a link naming this workspace and attempt, in any letter case', () => {
    expect(
      isReturnLinkBound(link(`attemptId=${attemptId.toUpperCase()}&workspaceId=${WORKSPACE}`), {
        workspaceId: WORKSPACE,
        attemptId,
      })
    ).toBe(true);
  });

  it.each([
    ['another attempt', `attemptId=${WORKSPACE}&workspaceId=${WORKSPACE}`, ''],
    ['another workspace', `attemptId=${attemptId}&workspaceId=${attemptId}`, ''],
    ['no attempt', `workspaceId=${WORKSPACE}`, ''],
    ['a fragment', `attemptId=${attemptId}&workspaceId=${WORKSPACE}`, '#x'],
  ])('rejects a link with %s', (_label, query, suffix) => {
    expect(isReturnLinkBound(link(query, suffix), { workspaceId: WORKSPACE, attemptId })).toBe(
      false
    );
  });

  it('rejects a value that is not a URL', () => {
    expect(isReturnLinkBound('nope', { workspaceId: WORKSPACE, attemptId })).toBe(false);
  });
});

describe('readConnectFragment', () => {
  it('reads the ticket and workspace id', () => {
    expect(readConnectFragment(`#ticket=${TICKET}&workspaceId=${WORKSPACE}`)).toEqual({
      ticket: TICKET,
      workspaceId: WORKSPACE,
    });
    expect(readConnectFragment(`ticket=${TICKET}&workspaceId=${WORKSPACE}`)).not.toBeNull();
  });

  it.each([
    '',
    '#',
    `#ticket=${TICKET}`,
    `#workspaceId=${WORKSPACE}`,
    `#ticket=short&workspaceId=${WORKSPACE}`,
    `#ticket=${TICKET}&workspaceId=not-a-uuid`,
    `#ticket=${'!'.repeat(43)}&workspaceId=${WORKSPACE}`,
  ])('returns null for %j', (fragment) => {
    expect(readConnectFragment(fragment)).toBeNull();
  });
});

describe('parseSignupMessage', () => {
  const finish = {
    type: 'WA_EMBEDDED_SIGNUP',
    event: 'FINISH',
    data: { waba_id: '123', phone_number_id: '456' },
  };

  it('reads a finish event sent as an object or as JSON text', () => {
    const expected = { kind: 'finish', wabaId: '123', phoneNumberId: '456', nonce: null };
    expect(parseSignupMessage(finish)).toEqual(expected);
    expect(parseSignupMessage(JSON.stringify(finish))).toEqual(expected);
  });

  it.each([
    [{ ...finish, data: {} }],
    [{ ...finish, data: { waba_id: '123' } }],
    [{ ...finish, data: { waba_id: 'abc', phone_number_id: '456' } }],
    [{ ...finish, data: { waba_id: 123, phone_number_id: 456 } }],
    [{ ...finish, data: undefined }],
  ])('treats a finish without usable ids as a failure: %j', (message) => {
    expect(parseSignupMessage(message)).toEqual({ kind: 'failed', nonce: null });
  });

  it('separates a dismissal from an error', () => {
    expect(
      parseSignupMessage({
        type: 'WA_EMBEDDED_SIGNUP',
        event: 'CANCEL',
        data: { current_step: 'x' },
      })
    ).toEqual({ kind: 'dismissed', nonce: null });
    expect(parseSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL' })).toEqual({
      kind: 'dismissed',
      nonce: null,
    });
    expect(
      parseSignupMessage({
        type: 'WA_EMBEDDED_SIGNUP',
        event: 'CANCEL',
        data: { error_message: 'boom' },
      })
    ).toEqual({ kind: 'failed', nonce: null });
    expect(parseSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: {} })).toEqual({
      kind: 'failed',
      nonce: null,
    });
  });

  it('carries the nonce when it is a string and ignores any other type', () => {
    expect(parseSignupMessage({ ...finish, nonce: 'n-1' })).toMatchObject({ nonce: 'n-1' });
    expect(parseSignupMessage({ ...finish, nonce: 5 })).toMatchObject({ nonce: null });
  });

  it.each([
    null,
    undefined,
    42,
    'not json',
    '"text"',
    {},
    { type: 'OTHER', event: 'FINISH' },
    { type: 'WA_EMBEDDED_SIGNUP', event: 'SOMETHING_ELSE' },
  ])('ignores %j', (data) => {
    expect(parseSignupMessage(data)).toBeNull();
  });
});

describe('isSafeReturnUrl', () => {
  it.each([
    'https://app.sellerdesk.example/connect/return?attemptId=a&workspaceId=w',
    'sellerdesk://connect/return?attemptId=a&workspaceId=w',
  ])('allows %s', (url) => {
    expect(isSafeReturnUrl(url, POLICY)).toBe(true);
  });

  it.each([
    'https://evil.example/connect/return?attemptId=a',
    'https://app.sellerdesk.example.evil.example/connect/return?x=1',
    'https://app.sellerdesk.example/other?x=1',
    'https://app.sellerdesk.example/connect/return',
    'javascript:alert(1)',
    'otherscheme://connect/return?x=1',
    'sellerdesk://evil/return?x=1',
    'https://app.sellerdesk.example/connect/return?x=1\nSet-Cookie: a',
    `https://app.sellerdesk.example/connect/return?x=${'a'.repeat(3000)}`,
    '',
  ])('refuses %j', (url) => {
    expect(isSafeReturnUrl(url, POLICY)).toBe(false);
  });
});

describe('the held setup link', () => {
  function environment(fragment: string) {
    return {
      readFragment: jest.fn(() => fragment),
      clearFragment: jest.fn(),
      listenForMessages: jest.fn(),
      createNonce: jest.fn(() => 'nonce'),
      openReturnUrl: jest.fn(),
      returnLinkPolicy: POLICY,
    } satisfies SetupEnvironment;
  }

  it('reads and clears the fragment once, however many times it is asked', () => {
    const env = environment(`#ticket=${TICKET}&workspaceId=${WORKSPACE}`);
    expect(readConnectLinkOnce(env)).toEqual({ workspaceId: WORKSPACE });
    expect(readConnectLinkOnce(env)).toEqual({ workspaceId: WORKSPACE });
    expect(env.readFragment).toHaveBeenCalledTimes(1);
    expect(env.clearFragment).toHaveBeenCalledTimes(1);
  });

  it('never returns the ticket from the public read and forgets it on release', () => {
    const env = environment(`#ticket=${TICKET}&workspaceId=${WORKSPACE}`);
    expect(JSON.stringify(readConnectLinkOnce(env))).not.toContain(TICKET);
    expect(readHeldTicket(env)).toBe(TICKET);
    releaseConnectLink(env);
    expect(readHeldTicket(env)).toBeNull();
    expect(readConnectLinkOnce(env)).toBeNull();
  });

  it('clears an invalid fragment too and reports no link', () => {
    const env = environment('#ticket=bad');
    expect(readConnectLinkOnce(env)).toBeNull();
    expect(env.clearFragment).toHaveBeenCalledTimes(1);
    expect(readHeldTicket(env)).toBeNull();
  });
});
