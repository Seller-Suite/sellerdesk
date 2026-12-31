import { useApiClient } from '@repo/api-client';
import { Banner, Modal, ModalBody } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useState } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { ChooserBody } from './chooserBody';
import { TEMPLATE_QUERY_KEY, TEMPLATE_READ_PERMISSION } from './constants';
import { useSelectionDelivery, useTemplateAccessVisit } from './hooks';
import { templateChooserStrings as strings } from './strings';
import type { TemplateChooserProps } from './types';
import { buildScopeKey, describeLoadError, isCompleteTarget } from './utils';

type VisitProps = Pick<
  TemplateChooserProps,
  'channel' | 'target' | 'windowState' | 'onSelect' | 'onClose'
> & {
  scopeKey: string;
  workspaceId: string;
  ready: boolean;
};

// Show one status message inside the dialog body, with no template data.
function Notice({ children, tone }: { children: string; tone: 'info' | 'error' }) {
  return (
    <ModalBody>
      <Banner tone={tone}>{children}</Banner>
    </ModalBody>
  );
}

// One authorization visit: it shows data only while the session, workspace and transport are ready, keeps a
// real refusal latched for as long as the visit lives, and removes its cached templates when access is lost.
function ChooserVisit({
  scopeKey,
  workspaceId,
  ready,
  channel,
  target,
  windowState,
  onSelect,
  onClose,
}: VisitProps) {
  const visit = useTemplateAccessVisit(scopeKey, ready);
  const deliver = useSelectionDelivery(visit, onSelect, target);
  const queryClient = useQueryClient();
  useLayoutEffect(() => {
    if (!ready) queryClient.removeQueries({ queryKey: [TEMPLATE_QUERY_KEY, scopeKey] });
  }, [ready, queryClient, scopeKey]);
  if (visit.refusal !== null)
    return <Notice tone="error">{describeLoadError(visit.refusal).message}</Notice>;
  if (!ready) return <Notice tone="info">{strings.checkingAccess}</Notice>;
  return (
    <ChooserBody
      channel={channel}
      onClose={onClose}
      deliver={deliver}
      scopeKey={scopeKey}
      visit={visit}
      windowState={windowState}
      workspaceId={workspaceId}
    />
  );
}

// Bind the chooser to the real session, selected workspace, its permissions and the API transport.
function ChooserGate({
  channel,
  target,
  windowState,
  onSelect,
  onClose,
}: Omit<VisitProps, 'scopeKey' | 'workspaceId' | 'ready'>) {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const client = useApiClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  const ready = !isPending && !isRefetching && !error && isSelectionReady;
  const userId = data?.user.id;
  const sessionId = data?.session?.id;
  if (
    !userId ||
    !sessionId ||
    data.session.userId !== userId ||
    !selectedWorkspace ||
    !isCompleteTarget(target)
  ) {
    return <Notice tone="info">{strings.checkingAccess}</Notice>;
  }
  const { id: workspaceId, permissions } = selectedWorkspace;
  if (!permissions.includes(TEMPLATE_READ_PERMISSION)) {
    return ready ? (
      <Notice tone="error">{strings.noPermission}</Notice>
    ) : (
      <Notice tone="info">{strings.checkingAccess}</Notice>
    );
  }
  const scopeKey = buildScopeKey({
    userId,
    sessionId,
    revision,
    workspaceId,
    permissions,
    channelId: channel.id,
    target,
  });
  return (
    <ChooserVisit
      channel={channel}
      target={target}
      key={scopeKey}
      onClose={onClose}
      onSelect={onSelect}
      ready={ready}
      scopeKey={scopeKey}
      windowState={windowState}
      workspaceId={workspaceId}
    />
  );
}

/**
 * Responsive chooser for the approved WhatsApp templates of the selected channel: a dialog on wide screens and a
 * full-screen sheet on narrow ones. It lists, searches, filters by language and previews; it hands back only the
 * identity of an explicitly picked, freshly re-verified template and never sends, syncs or fills in parameters.
 */
export function TemplateChooser({
  isOpen,
  onClose,
  topInset,
  bottomInset,
  ...rest
}: TemplateChooserProps) {
  return (
    <Modal
      bottomInset={bottomInset}
      isOpen={isOpen}
      onClose={onClose}
      title={strings.title}
      topInset={topInset}
    >
      {isOpen ? <ChooserGate onClose={onClose} {...rest} /> : null}
    </Modal>
  );
}
