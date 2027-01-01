import { GuardedAttachmentTray } from '@/inbox/attachments';
import type { AttachmentDownloadScope } from '@/inbox/attachments/types';
import { ThemeModeProvider } from '@repo/ui';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ComponentProps, PropsWithChildren } from 'react';

import {
  ATTACHMENT_TEST_POLICY,
  SIGNED_URL_MARKER,
  attachmentTestNow,
  buildAttachmentScope,
  buildDownloadUrl,
  buildTrayAttachment,
  setWindowWidth,
} from '../../utils/fakeAttachments';

const PHONE_WIDTH = 393;
const LAPTOP_WIDTH = 1280;
const NOT_AVAILABLE_NOW = 'Attachments are not available right now.';

const COPIED = buildTrayAttachment(1);
const PENDING = buildTrayAttachment(2, { copyStatus: 'pending' });
const OTHER_MESSAGE = buildTrayAttachment(3);
const OPEN_COPIED = `Open ${COPIED.fileName}`;

// Wraps the tray in the theme provider the design-system primitives read.
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}

type GuardedProps = ComponentProps<typeof GuardedAttachmentTray>;

// Builds the guarded tray's props from fake collaborators; a test overrides only what it is about.
function buildGuardedProps(overrides: Partial<GuardedProps> = {}) {
  const loadDownloadUrl = jest.fn(async (attachmentId: string) => buildDownloadUrl(attachmentId));
  const openUrl = jest.fn();
  const props: GuardedProps = {
    attachments: [COPIED, PENDING, OTHER_MESSAGE],
    scope: buildAttachmentScope([COPIED.id], { attachmentIds: [COPIED.id, PENDING.id] }),
    policy: ATTACHMENT_TEST_POLICY,
    now: attachmentTestNow,
    loadDownloadUrl,
    openUrl,
    ...overrides,
  };
  return { props, loadDownloadUrl, openUrl };
}

// Renders the guarded tray and returns it with a rerender that keeps the wrapper.
async function renderGuarded(overrides: Partial<GuardedProps> = {}) {
  const built = buildGuardedProps(overrides);
  const view = await render(<GuardedAttachmentTray {...built.props} />, { wrapper: Wrapper });
  return { ...built, view };
}

// Asserts nothing private about the message's attachments is on screen or was requested.
function expectNothingExposed(loadDownloadUrl: jest.Mock, openUrl: jest.Mock) {
  for (const item of [COPIED, PENDING, OTHER_MESSAGE]) {
    expect(screen.queryByText(item.fileName!)).toBeNull();
  }
  expect(screen.queryByRole('button', { name: OPEN_COPIED })).toBeNull();
  expect(screen.queryByText('Private to this workspace.', { exact: false })).toBeNull();
  expect(loadDownloadUrl).not.toHaveBeenCalled();
  expect(openUrl).not.toHaveBeenCalled();
}

beforeEach(() => setWindowWidth(PHONE_WIDTH));

describe('GuardedAttachmentTray unavailable states', () => {
  it('shows a plain unavailable notice, not an alert, and no private metadata when the scope is retired', async () => {
    const { loadDownloadUrl, openUrl } = await renderGuarded({ scope: null });

    expect(screen.getByText(NOT_AVAILABLE_NOW)).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
    expectNothingExposed(loadDownloadUrl, openUrl);
  });

  it('withholds every row while the host is not ready, and restores them when readiness returns', async () => {
    const { props, loadDownloadUrl, openUrl, view } = await renderGuarded({
      scope: buildAttachmentScope([COPIED.id], {
        attachmentIds: [COPIED.id, PENDING.id],
        ready: false,
      }),
    });

    expect(screen.getByText(NOT_AVAILABLE_NOW)).toBeOnTheScreen();
    expectNothingExposed(loadDownloadUrl, openUrl);

    const recovered = { ...props.scope!, ready: true };
    await view.rerender(<GuardedAttachmentTray {...props} scope={recovered} />);

    expect(screen.queryByText(NOT_AVAILABLE_NOW)).toBeNull();
    expect(screen.getByRole('button', { name: OPEN_COPIED })).toBeOnTheScreen();
  });

  it('withholds every row and never requests a URL when the member lacks inbox.read', async () => {
    const { loadDownloadUrl, openUrl } = await renderGuarded({
      scope: buildAttachmentScope([COPIED.id], {
        attachmentIds: [COPIED.id, PENDING.id],
        permissions: ['inbox.reply'],
      }),
    });

    expect(screen.getByText(NOT_AVAILABLE_NOW)).toBeOnTheScreen();
    expectNothingExposed(loadDownloadUrl, openUrl);
  });

  it.each<[string, Partial<AttachmentDownloadScope>]>([
    ['a session owned by another user', { sessionUserId: 'someone-else' }],
    ['a missing workspace', { workspaceId: ' ' }],
    ['a missing member', { memberId: '' }],
    ['a missing message', { messageId: '' }],
    ['a missing opening', { openingId: ' ' }],
  ])('treats %s as not ready and withholds the rows', async (_label, change) => {
    const { loadDownloadUrl, openUrl } = await renderGuarded({
      scope: buildAttachmentScope([COPIED.id], {
        attachmentIds: [COPIED.id, PENDING.id],
        ...change,
      }),
    });

    expect(screen.getByText(NOT_AVAILABLE_NOW)).toBeOnTheScreen();
    expectNothingExposed(loadDownloadUrl, openUrl);
  });

  it.each([
    ['an origin that carries a path', 'https://files.example.test/bucket'],
    ['a plain-http origin', 'http://files.example.test'],
    ['an empty origin', ''],
  ])('refuses to read with %s in the download policy', async (_label, downloadUrlOrigin) => {
    const { loadDownloadUrl, openUrl } = await renderGuarded({
      policy: { ...ATTACHMENT_TEST_POLICY, downloadUrlOrigin },
    });

    expect(screen.getByText(NOT_AVAILABLE_NOW)).toBeOnTheScreen();
    expectNothingExposed(loadDownloadUrl, openUrl);
  });

  it.each([0, -1, 1.5, Number.NaN])(
    'refuses to read with a non-positive or fractional TTL of %p',
    async (downloadUrlTtlSeconds) => {
      const { loadDownloadUrl, openUrl } = await renderGuarded({
        policy: { ...ATTACHMENT_TEST_POLICY, downloadUrlTtlSeconds },
      });

      expect(screen.getByText(NOT_AVAILABLE_NOW)).toBeOnTheScreen();
      expectNothingExposed(loadDownloadUrl, openUrl);
    }
  );
});

describe('GuardedAttachmentTray message projection', () => {
  it('shows only rows in the current message projection and keeps non-copied rows without Open', async () => {
    await renderGuarded();

    expect(screen.getByText(COPIED.fileName!)).toBeOnTheScreen();
    expect(screen.getByText(PENDING.fileName!)).toBeOnTheScreen();
    expect(screen.getByText('Still copying')).toBeOnTheScreen();
    expect(screen.queryByText(OTHER_MESSAGE.fileName!)).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('matches projection ids without regard to letter case', async () => {
    const { loadDownloadUrl } = await renderGuarded({
      attachments: [COPIED],
      scope: buildAttachmentScope([COPIED.id.toUpperCase()], {
        attachmentIds: [COPIED.id.toUpperCase()],
      }),
    });

    expect(screen.getByText(COPIED.fileName!)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));
    await waitFor(() => expect(loadDownloadUrl).toHaveBeenCalledTimes(1));
  });

  it('says there are no attachments when none of the rows belong to the projection', async () => {
    const { loadDownloadUrl, openUrl } = await renderGuarded({
      attachments: [OTHER_MESSAGE],
      scope: buildAttachmentScope([], { attachmentIds: [] }),
    });

    expect(screen.getByText('No attachments.')).toBeOnTheScreen();
    expect(screen.queryByText(OTHER_MESSAGE.fileName!)).toBeNull();
    expect(screen.queryByText(NOT_AVAILABLE_NOW)).toBeNull();
    expect(loadDownloadUrl).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('never lets a copied id outside the projection dispatch a request', async () => {
    const { loadDownloadUrl, openUrl } = await renderGuarded({
      attachments: [OTHER_MESSAGE],
      scope: buildAttachmentScope([OTHER_MESSAGE.id], { attachmentIds: [COPIED.id] }),
    });

    expect(screen.queryByRole('button', { name: `Open ${OTHER_MESSAGE.fileName}` })).toBeNull();
    expect(loadDownloadUrl).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });
});

describe('GuardedAttachmentTray open and refusal paths', () => {
  it.each([
    ['phone', PHONE_WIDTH],
    ['laptop', LAPTOP_WIDTH],
  ])(
    'opens a copied row once on a %s window without leaking the signed URL',
    async (_label, width) => {
      setWindowWidth(width);
      const { view, loadDownloadUrl, openUrl } = await renderGuarded();

      await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));

      await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
      expect(loadDownloadUrl).toHaveBeenCalledTimes(1);
      expect(loadDownloadUrl.mock.calls[0]?.[0]).toBe(COPIED.id);
      expect(await screen.findByText('Opened.')).toBeOnTheScreen();
      expect(JSON.stringify(view.toJSON())).not.toContain(SIGNED_URL_MARKER);
    }
  );

  it('refuses a stale signed URL that expired before the hand-off and opens nothing', async () => {
    const loadDownloadUrl = jest.fn(async (attachmentId: string) =>
      buildDownloadUrl(attachmentId, { expiresAt: '2031-05-05T09:59:59.000Z' })
    );
    const { view, openUrl } = await renderGuarded({ loadDownloadUrl });

    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));

    expect(
      await screen.findByText(
        'The server answered for a different attachment, so nothing was opened. Try again.'
      )
    ).toBeOnTheScreen();
    expect(openUrl).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: `Retry opening ${COPIED.fileName}` })
    ).toBeOnTheScreen();
    expect(JSON.stringify(view.toJSON())).not.toContain(SIGNED_URL_MARKER);
  });

  it('refuses a signed URL whose lifetime exceeds the approved TTL', async () => {
    const loadDownloadUrl = jest.fn(async (attachmentId: string) =>
      buildDownloadUrl(attachmentId, { expiresAt: '2031-05-05T10:10:00.000Z' })
    );
    const { openUrl } = await renderGuarded({ loadDownloadUrl });

    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));

    await screen.findByText(/nothing was opened/);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('refuses a signed URL on another origin and an answer for another workspace', async () => {
    const otherOrigin = jest.fn(async (attachmentId: string) =>
      buildDownloadUrl(attachmentId, { url: `https://evil.example.test/${SIGNED_URL_MARKER}` })
    );
    const first = await renderGuarded({ loadDownloadUrl: otherOrigin });
    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));
    await screen.findByText(/nothing was opened/);
    expect(first.openUrl).not.toHaveBeenCalled();
    await first.view.unmount();

    const otherWorkspace = jest.fn(async (attachmentId: string) =>
      buildDownloadUrl(attachmentId, { workspaceId: '00000000-0000-4000-8000-000000000999' })
    );
    const second = await renderGuarded({ loadDownloadUrl: otherWorkspace });
    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));
    await screen.findByText(/nothing was opened/);
    expect(second.openUrl).not.toHaveBeenCalled();
  });
});
