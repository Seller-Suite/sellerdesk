import { AttachmentTray, GuardedAttachmentTray, useAttachmentDownload } from '@/inbox/attachments';
import type {
  AttachmentDownloadMap,
  AttachmentTrayItem,
  AttachmentTrayProps,
} from '@/inbox/attachments/types';
import { ThemeModeProvider } from '@repo/ui';
import { ApiError } from '@repo/api-client';
import type { InboxAttachmentDownloadUrl } from '@repo/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import {
  SIGNED_URL_MARKER,
  ATTACHMENT_TEST_POLICY,
  attachmentTestNow,
  buildAttachmentScope,
  buildDownloadUrl,
  buildTrayAttachment,
  setWindowWidth,
} from '../../utils/fakeAttachments';

const PHONE_WIDTH = 393;
const LAPTOP_WIDTH = 1280;
const SIGNED_URL = `https://files.example.test/TEST-ONLY/${SIGNED_URL_MARKER}?expires=1`;

// Wraps the tray in the theme provider the design-system primitives read.
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}

// Renders the tray with plain props; the test passes its own open handler or the default one.
async function renderTray(props: Partial<AttachmentTrayProps> = {}) {
  const onOpen = jest.fn();
  const view = await render(
    <AttachmentTray
      attachments={props.attachments ?? []}
      downloads={props.downloads ?? {}}
      onOpen={props.onOpen ?? onOpen}
    />,
    { wrapper: Wrapper }
  );
  return { ...view, onOpen };
}

// Renders the tray wired to the real open hook, so a press runs the whole open path against fake collaborators.
function TrayWithDownloads({
  attachments,
  loadDownloadUrl,
  openUrl,
}: {
  attachments: readonly AttachmentTrayItem[];
  loadDownloadUrl: (attachmentId: string) => Promise<InboxAttachmentDownloadUrl>;
  openUrl: (url: string) => void;
}) {
  const { downloads, open } = useAttachmentDownload({
    loadDownloadUrl,
    openUrl,
    scope: buildAttachmentScope(
      attachments.filter((item) => item.copyStatus === 'copied').map((item) => item.id)
    ),
    policy: ATTACHMENT_TEST_POLICY,
    now: attachmentTestNow,
  });
  return <AttachmentTray attachments={attachments} downloads={downloads} onOpen={open} />;
}

const COPIED = buildTrayAttachment(1);
const COPIED_ID = COPIED.id;
const OPEN_COPIED = `Open ${COPIED.fileName}`;

beforeEach(() => setWindowWidth(PHONE_WIDTH));

describe('AttachmentTray', () => {
  it('is a labelled private region with no upload control', async () => {
    await renderTray({ attachments: [COPIED] });

    // The region is a container, not a single accessible element, so its role is read from the labelled node.
    expect(screen.getByLabelText('Attachments')).toHaveProp('role', 'region');
    expect(
      screen.getByText('Private to this workspace. A link is made only when you open a file.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /upload|add|choose|attach/i })).toBeNull();
    // A positive control: the test-id query used by the empty-state test does find a row when one is shown.
    expect(screen.getByTestId(/^attachment-row-/)).toBeOnTheScreen();
  });

  it('says there are no attachments when the list is empty', async () => {
    await renderTray({ attachments: [] });

    expect(screen.getByText('No attachments.')).toBeOnTheScreen();
    // Rows are containers rather than accessible elements, so a role query cannot see them; their test ids can.
    expect(screen.queryByTestId(/^attachment-row-/)).toBeNull();
  });

  it('offers Open only for a copied attachment, and says why the others cannot be opened', async () => {
    const attachments = [
      COPIED,
      buildTrayAttachment(2, { copyStatus: 'pending' }),
      buildTrayAttachment(3, { copyStatus: 'failed' }),
      buildTrayAttachment(4, { copyStatus: 'expired' }),
    ];
    await renderTray({ attachments });

    expect(screen.getAllByRole('button', { name: /^Open / })).toHaveLength(1);
    expect(screen.getByRole('button', { name: OPEN_COPIED })).toBeOnTheScreen();
    expect(screen.getByText('Still copying')).toBeOnTheScreen();
    expect(screen.getByText('Copy failed')).toBeOnTheScreen();
    expect(screen.getByText('No longer available')).toBeOnTheScreen();
  });

  it('calls onOpen with the attachment id when Open is pressed', async () => {
    const { onOpen } = await renderTray({ attachments: [COPIED] });

    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(COPIED_ID);
  });

  it('shows a busy Open action and does not ask again while the URL is being fetched', async () => {
    const downloads: AttachmentDownloadMap = { [COPIED_ID]: { status: 'loading' } };
    const { onOpen } = await renderTray({ attachments: [COPIED], downloads });

    const open = screen.getByRole('button', { name: OPEN_COPIED });
    expect(open).toBeBusy();
    expect(open).toBeDisabled();
    expect(screen.getByText('Opening…')).toBeOnTheScreen();
    await fireEvent.press(open);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('says it opened after a successful open and keeps Open available', async () => {
    const downloads: AttachmentDownloadMap = { [COPIED_ID]: { status: 'opened' } };
    await renderTray({ attachments: [COPIED], downloads });

    expect(screen.getByText('Opened.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: OPEN_COPIED })).toBeOnTheScreen();
  });

  it.each([
    ['unavailable', 'This attachment could not be opened. Try again.'],
    ['network', 'Check your connection and try again.'],
    [
      'mismatch',
      'The server answered for a different attachment, so nothing was opened. Try again.',
    ],
  ] as const)(
    'after a %s failure, explains it and offers Retry, which asks again',
    async (failure, text) => {
      const downloads: AttachmentDownloadMap = { [COPIED_ID]: { status: 'failed', failure } };
      const { onOpen } = await renderTray({ attachments: [COPIED], downloads });

      expect(screen.getByText(text)).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: OPEN_COPIED })).toBeNull();
      await fireEvent.press(
        screen.getByRole('button', { name: `Retry opening ${COPIED.fileName}` })
      );
      expect(onOpen).toHaveBeenCalledWith(COPIED_ID);
    }
  );

  it.each([
    ['denied', 'You do not have permission to open this attachment.'],
    ['notFound', 'This attachment is no longer available.'],
  ] as const)('after a %s refusal, explains it and offers no Retry', async (failure, text) => {
    const downloads: AttachmentDownloadMap = { [COPIED_ID]: { status: 'failed', failure } };
    await renderTray({ attachments: [COPIED], downloads });

    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(screen.queryByRole('button', { name: OPEN_COPIED })).toBeNull();
  });

  it('shows the kind beside a real file name and a fallback name when the file name is missing', async () => {
    await renderTray({
      attachments: [
        buildTrayAttachment(5, { kind: 'audio', fileName: 'voice note.ogg' }),
        buildTrayAttachment(6, { kind: 'image', fileName: null }),
      ],
    });

    expect(screen.getByText('Audio')).toBeOnTheScreen();
    expect(screen.getByText('voice note.ogg')).toBeOnTheScreen();
    expect(screen.getByText('Unnamed image')).toBeOnTheScreen();
  });

  it('cuts a long name on screen, and keeps the whole name for the spoken label', async () => {
    const longName = `${'a'.repeat(120)}.pdf`;
    await renderTray({ attachments: [buildTrayAttachment(7, { fileName: longName })] });

    expect(screen.getByText(`${'a'.repeat(79)}…`)).toBeOnTheScreen();
    expect(screen.getByLabelText(longName)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: `Open ${longName}` })).toBeOnTheScreen();
  });

  it('shows the human size when it is known and nothing when it is not', async () => {
    await renderTray({
      attachments: [
        buildTrayAttachment(8, { byteSize: 2048 }),
        buildTrayAttachment(9, { byteSize: null, fileName: 'TEST-ONLY no size.pdf' }),
      ],
    });

    expect(screen.getByText('2 KB')).toBeOnTheScreen();
    expect(screen.getByText('TEST-ONLY no size.pdf')).toBeOnTheScreen();
    expect(screen.getAllByText(/ KB$| B$| MB$/)).toHaveLength(1);
  });

  it('never turns a file name that looks like a URL into a link', async () => {
    await renderTray({
      attachments: [buildTrayAttachment(10, { fileName: 'https://evil.example.test/pay.pdf' })],
    });

    expect(screen.getByText('https://evil.example.test/pay.pdf')).toBeOnTheScreen();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('stacks its rows on a phone-width window and sets them inline on a laptop-width one', async () => {
    setWindowWidth(PHONE_WIDTH);
    const phone = await renderTray({ attachments: [COPIED] });
    expect(screen.getByTestId('attachment-tray-narrow')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: OPEN_COPIED })).toBeOnTheScreen();
    await phone.unmount();

    setWindowWidth(LAPTOP_WIDTH);
    await renderTray({ attachments: [COPIED] });
    expect(screen.getByTestId('attachment-tray-wide')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: OPEN_COPIED })).toBeOnTheScreen();
  });

  it('opens a copied attachment through the hook, and never shows the signed URL on screen', async () => {
    const loadDownloadUrl = jest.fn(async (attachmentId: string) =>
      buildDownloadUrl(attachmentId, { url: SIGNED_URL })
    );
    const openUrl = jest.fn();
    const view = await render(
      <TrayWithDownloads
        attachments={[COPIED]}
        loadDownloadUrl={loadDownloadUrl}
        openUrl={openUrl}
      />,
      { wrapper: Wrapper }
    );

    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));

    await waitFor(() => expect(screen.getByText('Opened.')).toBeOnTheScreen());
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(SIGNED_URL);
    expect(JSON.stringify(view.toJSON())).not.toContain(SIGNED_URL_MARKER);
  });

  it('never shows the signed URL on screen after a failed open either', async () => {
    const loadDownloadUrl = jest.fn(async () => {
      throw new TypeError(`Network request failed for ${SIGNED_URL}`);
    });
    const openUrl = jest.fn();
    const view = await render(
      <TrayWithDownloads
        attachments={[COPIED]}
        loadDownloadUrl={loadDownloadUrl}
        openUrl={openUrl}
      />,
      { wrapper: Wrapper }
    );

    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));

    await waitFor(() =>
      expect(screen.getByText('Check your connection and try again.')).toBeOnTheScreen()
    );
    expect(openUrl).not.toHaveBeenCalled();
    expect(JSON.stringify(view.toJSON())).not.toContain(SIGNED_URL_MARKER);
  });
});

describe('Guarded attachment tray composition', () => {
  it('hides retired message rows and all private metadata after a same-scope denial', async () => {
    const other = buildTrayAttachment(2);
    const openUrl = jest.fn();
    const loadDownloadUrl = jest.fn(async () => {
      throw new ApiError(403, 'forbidden', 'TEST-ONLY');
    });
    const scope = buildAttachmentScope([COPIED_ID]);
    await render(
      <GuardedAttachmentTray
        attachments={[COPIED, other]}
        scope={scope}
        policy={ATTACHMENT_TEST_POLICY}
        now={attachmentTestNow}
        loadDownloadUrl={loadDownloadUrl}
        openUrl={openUrl}
      />,
      { wrapper: Wrapper }
    );
    expect(screen.queryByText(other.fileName!)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: OPEN_COPIED }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Attachments are not available to this account.'
    );
    expect(screen.queryByText(COPIED.fileName!)).toBeNull();
    expect(screen.queryByRole('button', { name: OPEN_COPIED })).toBeNull();
    expect(openUrl).not.toHaveBeenCalled();
  });
});
