import { randomUUID } from 'node:crypto';

import type {
  OperationRecoveryKind,
  OperationRecoveryToken,
  OperationRecoveryResponse,
} from '@repo/contracts';
import type { Database } from '@repo/database';

import {
  createOperationRecoveryClient,
  fenceOperationRecovery,
  prepareOperationRecovery,
  readOperationRecoveryStatus,
  type OperationRecoveryOpening,
} from '../../../../packages/api-client/src/operationRecovery';
import { createOperationRecoveryRoutes } from '../../src/modules/operationRecovery/routes';
import {
  fenceOperation,
  prepareOperation,
  readOperationStatus,
  type RecoveryActor,
} from '../../src/modules/operationRecovery/service';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';

const origin = 'http://operation-recovery-acceptance.test';
const cookieName = 'synthetic_recovery_session';

/** Real staged recovery route and SDK against disposable PG; never a writer HTTP endpoint. */
export function createRecoveryReadHarness(
  db: Database,
  actor: RecoveryActor,
  kind: OperationRecoveryKind,
  token: OperationRecoveryToken,
  options: {
    getCookie?: () => string | Promise<string>;
    enabled?: boolean;
  } = {}
) {
  const { getSessionUser, findMembership } = createWorkspacesDependencies(db, async (headers) => {
    const cookie = headers.get('cookie');
    if (!cookie?.startsWith(cookieName + '=')) return null;
    return { id: cookie.slice(cookieName.length + 1), name: 'TEST-ONLY', role: 'user' };
  });
  const app = createOperationRecoveryRoutes({
    db,
    getSessionUser,
    findMembership,
    enabled: options.enabled ?? true,
    isPrepareKindEnabled: (candidate) => candidate === kind,
    prepareOperation,
    readOperationStatus,
    fenceOperation,
  });
  let live = true;
  const requests: string[] = [];
  const sendInProcess: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(url.origin).toBe(origin);
    expect(url.search).toBe('');
    expect(request.method).toBe('POST');
    expect(init?.cache).toBe('no-store');
    const prefix = `/api/workspaces/${actor.workspaceId}/operation-recovery/`;
    expect(url.pathname.startsWith(prefix)).toBe(true);
    const action = url.pathname.slice(prefix.length);
    expect(['prepare', 'status', 'fence']).toContain(action);
    const body = await request.clone().json();
    expect(body).toEqual({
      ...token,
      expectedMemberId: actor.memberId,
      ...(action === 'prepare' ? { kind } : {}),
    });
    requests.push(action);
    return app.fetch(request);
  };
  const client = createOperationRecoveryClient(origin, {
    fetch: sendInProcess,
    auth: {
      usesBrowserCookies: false,
      getCookie: options.getCookie ?? (() => `${cookieName}=${actor.userId}`),
      captureRequestCurrent: () => () => live,
    },
  });
  const opening: OperationRecoveryOpening = Object.freeze({
    client,
    workspaceId: actor.workspaceId,
    memberId: actor.memberId,
    userId: actor.userId,
    sessionId: randomUUID(),
    kind,
    token: Object.freeze({ ...token }),
  });
  const isCurrent = (candidate: OperationRecoveryOpening) => live && candidate === opening;
  return {
    requests,
    expected(status: OperationRecoveryResponse['status']): OperationRecoveryResponse {
      return status === 'unknown'
        ? { ...token, status }
        : { ...token, status, kind, workspaceId: actor.workspaceId, memberId: actor.memberId };
    },
    prepare: () => prepareOperationRecovery(client, opening, isCurrent),
    status: () => readOperationRecoveryStatus(client, opening, isCurrent),
    fence: () => fenceOperationRecovery(client, opening, isCurrent),
    retire: () => {
      live = false;
    },
  };
}
