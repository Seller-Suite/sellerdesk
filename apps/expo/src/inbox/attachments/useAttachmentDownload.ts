import { AttachmentResponseMismatchError } from '@repo/api-client';
import { isApprovedPrivateAttachmentUrl, isFreshAttachmentDownload } from '@repo/contracts';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { IDLE_DOWNLOAD_STATE } from './constants';
import type {
  AttachmentDownloadMap,
  AttachmentDownloadParams,
  AttachmentDownloadState,
  AttachmentDownloadView,
} from './types';
import { classifyDownloadFailure, isSameAttachmentId, withDownloadState } from './utils';

/**
 * Staged download visit. Only the actual host's coherent, settled actor/client/message/opening and copied
 * row IDs may dispatch. Every response is checked again immediately before the private browser hand-off.
 * No URL is retained in state, cache or errors. A same-auth 401/403 closes the whole visit, even if an
 * aborted earlier request responds late; another authenticated identity's late refusal is ignored.
 */
export function useAttachmentDownload({
  loadDownloadUrl,
  openUrl,
  scope,
  policy,
  now = Date.now,
}: AttachmentDownloadParams): AttachmentDownloadView {
  const userId = scope?.userId;
  const sessionId = scope?.sessionId;
  const client = scope?.client;
  const workspaceId = scope?.workspaceId;
  const memberId = scope?.memberId;
  const permissions = JSON.stringify([...(scope?.permissions ?? [])].sort());
  const allowed = new Set((scope?.attachmentIds ?? []).map((id) => id.toLowerCase()));
  const copied = JSON.stringify(
    [...(scope?.copiedAttachmentIds ?? [])]
      .map((id) => id.toLowerCase())
      .filter((id) => allowed.has(id))
      .sort()
  );
  const messageId = scope?.messageId;
  const openingId = scope?.openingId;
  const coherent =
    !!userId?.trim() &&
    !!sessionId?.trim() &&
    scope?.sessionUserId === userId &&
    !!workspaceId?.trim() &&
    !!memberId?.trim() &&
    !!messageId?.trim() &&
    !!openingId?.trim() &&
    !!client;
  const ready = Boolean(
    scope?.ready &&
    coherent &&
    scope.permissions.includes('inbox.read') &&
    isApprovedPrivateAttachmentUrl(policy.downloadUrlOrigin, policy.downloadUrlOrigin) &&
    Number.isSafeInteger(policy.downloadUrlTtlSeconds) &&
    policy.downloadUrlTtlSeconds > 0
  );
  const auth = useMemo(
    () => ({ userId, sessionId, client, workspaceId, memberId, permissions }),
    [userId, sessionId, client, workspaceId, memberId, permissions]
  );
  const visit = useMemo(
    () => ({
      auth,
      ready,
      messageId,
      openingId,
      copied,
      loadDownloadUrl,
      openUrl,
      origin: policy.downloadUrlOrigin,
      ttl: policy.downloadUrlTtlSeconds,
      now,
    }),
    [
      auth,
      ready,
      messageId,
      openingId,
      copied,
      loadDownloadUrl,
      openUrl,
      policy.downloadUrlOrigin,
      policy.downloadUrlTtlSeconds,
      now,
    ]
  );
  const [state, setState] = useState<{ visit: typeof visit; downloads: AttachmentDownloadMap }>({
    visit,
    downloads: {},
  });
  const [deniedFor, setDeniedFor] = useState<typeof auth | null>(null);
  const liveAuth = useRef<typeof auth | null>(null);
  const liveVisit = useRef<typeof visit | null>(null);
  const denied = useRef<typeof auth | null>(null);
  const controllers = useRef(new Map<string, AbortController>());

  useLayoutEffect(() => {
    liveAuth.current = auth;
    if (denied.current !== auth) denied.current = null;
    return () => {
      if (liveAuth.current === auth) liveAuth.current = null;
    };
  }, [auth]);
  useLayoutEffect(() => {
    liveVisit.current = visit;
    const pending = controllers.current;
    return () => {
      if (liveVisit.current === visit) liveVisit.current = null;
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    };
  }, [visit]);

  const isLive = useCallback(
    () => liveVisit.current === visit && visit.ready && denied.current !== auth,
    [visit, auth]
  );

  const open = useCallback(
    (attachmentId: string) => {
      if (
        !isLive() ||
        !workspaceId ||
        !(JSON.parse(visit.copied) as string[]).includes(attachmentId.toLowerCase())
      )
        return;
      const key = attachmentId.toLowerCase();
      controllers.current.get(key)?.abort();
      const controller = new AbortController();
      controllers.current.set(key, controller);
      const isCurrent = () =>
        isLive() && !controller.signal.aborted && controllers.current.get(key) === controller;
      const write = (next: AttachmentDownloadState) =>
        setState((current) => ({
          visit,
          downloads: withDownloadState(
            current.visit === visit ? current.downloads : {},
            attachmentId,
            next
          ),
        }));
      const settle = (next: AttachmentDownloadState) => {
        if (!isCurrent()) return;
        controllers.current.delete(key);
        write(next);
      };
      write({ status: 'loading' });
      void (async () => {
        try {
          if (!isCurrent()) return;
          const download = await visit.loadDownloadUrl(attachmentId, { signal: controller.signal });
          if (!isCurrent()) return;
          if (
            !isSameAttachmentId(download.workspaceId, workspaceId) ||
            !isSameAttachmentId(download.attachmentId, attachmentId) ||
            !isApprovedPrivateAttachmentUrl(download.url, visit.origin) ||
            !isFreshAttachmentDownload(download.expiresAt, visit.now(), {
              downloadUrlOrigin: visit.origin,
              downloadUrlTtlSeconds: visit.ttl,
            })
          )
            throw new AttachmentResponseMismatchError();
          if (!isCurrent()) return;
          try {
            await visit.openUrl(download.url);
          } catch {
            settle({ status: 'failed', failure: 'unavailable' });
            return;
          }
          settle({ status: 'opened' });
        } catch (error) {
          const failure = classifyDownloadFailure(error);
          if (failure === 'denied' && liveAuth.current === auth) {
            denied.current = auth;
            setDeniedFor(auth);
            for (const pending of controllers.current.values()) pending.abort();
            controllers.current.clear();
            return;
          }
          settle(failure ? { status: 'failed', failure } : IDLE_DOWNLOAD_STATE);
        }
      })();
    },
    [auth, isLive, visit, workspaceId]
  );

  const isDenied = deniedFor === auth;
  const canRead = ready && !isDenied;
  return {
    downloads: canRead && state.visit === visit ? state.downloads : {},
    open,
    canRead,
    isDenied,
  };
}
