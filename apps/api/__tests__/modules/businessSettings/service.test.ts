import { permissionsForRole, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { workspaceMembers, workspaces, type Database } from '@repo/database';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { authorizeSettingsActor } from '../../../src/modules/businessSettings/authorizeSettingsActor';
import { readBusinessSettings } from '../../../src/modules/businessSettings/readBusinessSettings';
import type { SettingsActor } from '../../../src/modules/businessSettings/types';
import { updateBusinessSettings } from '../../../src/modules/businessSettings/updateBusinessSettings';
import {
  toBusinessSettings,
  versionTokenSql,
  type BusinessSettingsRow,
} from '../../../src/modules/businessSettings/utils';

const ACTOR: SettingsActor = {
  workspaceId: 'a0000000-0000-4000-8000-000000000001',
  actorUserId: 'a0000000-0000-4000-8000-000000000002',
  actorMemberId: 'a0000000-0000-4000-8000-000000000003',
  permissions: permissionsForRole(WorkspaceRole.OWNER),
};
const VERSION = '2026-12-30T10:15:30.123Z';
const ROW: BusinessSettingsRow = {
  id: ACTOR.workspaceId,
  name: 'Synthetic shop',
  timezone: 'Asia/Kolkata',
  businessCategory: 'Fashion',
  country: 'IN',
  currency: 'INR',
  description: null,
  websiteUrl: 'https://example.test',
  taxId: 'SYNTHETIC-TAX',
  companyEmail: 'owner@example.test',
  version: VERSION,
};

/** In-memory query-chain double: no database connection, and every select and lock is observable. */
function transaction(memberRows: { role: string }[], settingsRows: unknown[] = []) {
  const memberLock = jest.fn(async () => memberRows);
  const memberWhere = jest.fn((_predicate: SQL) =>
    Object.assign(Promise.resolve(memberRows), { for: memberLock })
  );
  const memberJoin = jest.fn(() => ({ where: memberWhere }));
  const settingsLock = jest.fn(async () => settingsRows);
  const settingsWhere = jest.fn((_predicate: SQL) => ({ for: settingsLock }));
  const select = jest
    .fn()
    .mockReturnValueOnce({ from: jest.fn(() => ({ innerJoin: memberJoin })) })
    .mockReturnValueOnce({ from: jest.fn(() => ({ where: settingsWhere })) });
  const update = jest.fn(() => {
    throw new Error('Unexpected update');
  });
  const insert = jest.fn(() => {
    throw new Error('Unexpected audit insert');
  });
  const tx = { select, update, insert };
  const db = {
    transaction: jest.fn(async (run: (executor: typeof tx) => Promise<unknown>) => run(tx)),
  } as unknown as Database;
  return {
    db,
    executor: tx as unknown as Pick<Database, 'select'>,
    select,
    update,
    insert,
    memberLock,
    memberWhere,
    settingsLock,
    settingsWhere,
  };
}

describe('business settings stored-row mapping', () => {
  it('maps the public fields, preserves the exact edit version, and reports locked fields and readiness', () => {
    expect(toBusinessSettings(ROW)).toEqual({
      workspaceId: ROW.id,
      name: ROW.name,
      timezone: ROW.timezone,
      category: ROW.businessCategory,
      country: ROW.country,
      currency: ROW.currency,
      description: null,
      websiteUrl: ROW.websiteUrl,
      taxId: ROW.taxId,
      companyEmail: ROW.companyEmail,
      version: VERSION,
      lockedFields: ['country', 'currency'],
      readiness: {
        orderCurrencySupported: true,
        taxIdProvided: true,
        companyEmailProvided: true,
      },
    });
  });

  it('does not infer tax, contact or order-currency readiness from absent or unsupported values', () => {
    expect(
      toBusinessSettings({ ...ROW, currency: 'ZZZ', taxId: null, companyEmail: null }).readiness
    ).toEqual({
      orderCurrencySupported: false,
      taxIdProvided: false,
      companyEmailProvided: false,
    });
  });

  it('derives the compare-and-set token at millisecond precision in UTC', () => {
    const rendered = new PgDialect().sqlToQuery(versionTokenSql(workspaces.updatedAt));
    expect(rendered.sql).toContain('date_trunc(\'milliseconds\', "workspaces"."updated_at")');
    expect(rendered.sql).toContain("at time zone 'UTC'");
    expect(rendered.sql).toContain('YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    expect(rendered.params).toEqual([]);
  });
});

describe('business settings service authorization', () => {
  it.each(['workspaceId', 'actorUserId', 'actorMemberId'] as const)(
    'refuses a malformed %s without selecting private settings or writing',
    async (field) => {
      const mock = transaction([{ role: WorkspaceRole.OWNER }]);
      const actor = { ...ACTOR, [field]: 'invalid' };
      expect(await readBusinessSettings(mock.db, actor)).toEqual({ status: 'not_found' });
      expect(
        await updateBusinessSettings(mock.db, {
          ...actor,
          input: { expectedVersion: VERSION, name: 'Changed' },
        })
      ).toEqual({ status: 'not_found' });
      expect(mock.select).not.toHaveBeenCalled();
      expect(mock.update).not.toHaveBeenCalled();
      expect(mock.insert).not.toHaveBeenCalled();
    }
  );

  it('checks the exact active member and workspace, and share-locks the current membership', async () => {
    const mock = transaction([{ role: WorkspaceRole.OWNER }]);
    expect(await authorizeSettingsActor(mock.executor, ACTOR, { lock: true })).toBe('allowed');
    expect(mock.memberLock).toHaveBeenCalledWith('share', { of: workspaceMembers });
    const predicate = mock.memberWhere.mock.calls[0]?.[0];
    if (!predicate) throw new Error('Missing membership predicate');
    const rendered = new PgDialect().sqlToQuery(predicate);
    expect(rendered.params).toEqual([
      ACTOR.workspaceId,
      ACTOR.actorMemberId,
      ACTOR.actorUserId,
      WorkspaceStatus.ACTIVE,
    ]);
    expect(rendered.sql).toContain('"workspace_members"."removed_at" is null');
  });

  it.each([
    { role: 'unknown', permissions: ACTOR.permissions },
    { role: WorkspaceRole.AGENT, permissions: ACTOR.permissions },
    { role: WorkspaceRole.OWNER, permissions: [] },
  ])('refuses a stale or insufficient role/permission claim', async ({ role, permissions }) => {
    const mock = transaction([{ role }]);
    expect(
      await authorizeSettingsActor(mock.executor, { ...ACTOR, permissions }, { lock: true })
    ).toBe('forbidden');
  });

  it('does not expose settings when current membership has disappeared', async () => {
    const mock = transaction([]);
    expect(await readBusinessSettings(mock.db, ACTOR)).toEqual({ status: 'not_found' });
    expect(mock.select).toHaveBeenCalledTimes(1);
    expect(mock.settingsLock).not.toHaveBeenCalled();
  });

  it('returns not found when the workspace is no longer active at the settings read', async () => {
    const mock = transaction([{ role: WorkspaceRole.OWNER }], []);
    expect(await readBusinessSettings(mock.db, ACTOR)).toEqual({ status: 'not_found' });
    expect(mock.settingsLock).toHaveBeenCalledWith('share');
    const predicate = mock.settingsWhere.mock.calls[0]?.[0];
    if (!predicate) throw new Error('Missing settings predicate');
    expect(new PgDialect().sqlToQuery(predicate).params).toEqual([
      ACTOR.workspaceId,
      WorkspaceStatus.ACTIVE,
    ]);
  });

  it('reads the current settings row only after the locked actor check', async () => {
    const mock = transaction([{ role: WorkspaceRole.OWNER }], [ROW]);
    expect(await readBusinessSettings(mock.db, ACTOR)).toEqual({
      status: 'ok',
      settings: toBusinessSettings(ROW),
    });
    expect(mock.memberLock.mock.invocationCallOrder[0]).toBeLessThan(
      mock.settingsLock.mock.invocationCallOrder[0]!
    );
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.insert).not.toHaveBeenCalled();
  });

  it('refuses a stale edit version before any settings or audit write', async () => {
    const mock = transaction(
      [{ role: WorkspaceRole.OWNER }],
      [{ ...ROW, status: WorkspaceStatus.ACTIVE }]
    );
    expect(
      await updateBusinessSettings(mock.db, {
        ...ACTOR,
        input: { expectedVersion: '2026-12-30T10:15:29.123Z', name: 'Changed' },
      })
    ).toEqual({ status: 'conflict' });
    expect(mock.settingsLock).toHaveBeenCalledWith('no key update');
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.insert).not.toHaveBeenCalled();
  });

  it('returns an unchanged response without writing or auditing a no-op', async () => {
    const mock = transaction(
      [{ role: WorkspaceRole.OWNER }],
      [{ ...ROW, status: WorkspaceStatus.ACTIVE }]
    );
    expect(
      await updateBusinessSettings(mock.db, {
        ...ACTOR,
        input: { expectedVersion: VERSION, name: ROW.name, description: null },
      })
    ).toEqual({ status: 'unchanged', settings: toBusinessSettings(ROW) });
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.insert).not.toHaveBeenCalled();
  });
});
