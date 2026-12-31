import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  describeDisposeFailures,
  disposeOwned,
  disposeOwnedOrThrow,
  type OwnedDatabase,
} from './disposeOwned';

/** Builds an owned database whose dispose is a spy, optionally failing. */
function owned(name: string, outcome: 'ok' | 'reject' | 'throw' = 'ok') {
  const dispose = jest.fn(async () => {
    if (outcome === 'reject') throw new Error('connection details that must not be reported');
    if (outcome === 'throw') throw new Error('thrown while starting');
  });
  const database: OwnedDatabase = { name, dispose };
  return { database, dispose };
}

/** Returns a `<temp directory>/drizzle` path, the shape of the folders the Postgres suite owns. */
function ownedFolder(parent = 'sd-migseq-test-'): string {
  const directory = mkdtempSync(path.join(tmpdir(), parent));
  const folder = path.join(directory, 'drizzle');
  mkdirSync(folder);
  return folder;
}

describe('disposeOwned', () => {
  it('drops every database and removes every directory, reporting nothing, when all succeed', async () => {
    const first = owned('sd_test_aaa');
    const second = owned('sd_test_bbb');
    const folders = [ownedFolder(), ownedFolder()];
    const failures = await disposeOwned([first.database, undefined, second.database], folders);
    expect(failures).toEqual({ databases: [], folders: [] });
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    for (const folder of folders) expect(existsSync(path.dirname(folder))).toBe(false);
    expect(describeDisposeFailures(failures)).toBeNull();
  });

  it('attempts every database even when one rejects or throws, and names only the exact failures', async () => {
    const good = owned('sd_test_good');
    const rejects = owned('sd_test_rejects', 'reject');
    const throws = owned('sd_test_throws', 'throw');
    const later = owned('sd_test_later');
    const failures = await disposeOwned(
      [rejects.database, good.database, throws.database, later.database],
      []
    );
    expect(failures.databases).toEqual(['sd_test_rejects', 'sd_test_throws']);
    for (const attempted of [good, rejects, throws, later]) {
      expect(attempted.dispose).toHaveBeenCalledTimes(1);
    }
  });

  it('attempts every directory even when one cannot be removed, and names the exact failed path', async () => {
    const folders = [ownedFolder(), ownedFolder(), ownedFolder()];
    const stuck = path.dirname(folders[1] as string);
    const attempted: string[] = [];
    const failures = await disposeOwned([], folders, (directory) => {
      attempted.push(directory);
      if (directory === stuck) throw new Error('EPERM');
    });
    expect(attempted).toEqual(folders.map((folder) => path.dirname(folder)));
    expect(failures).toEqual({ databases: [], folders: [stuck] });
  });

  it('still removes directories when a database fails, and still drops databases when a directory fails', async () => {
    const failing = owned('sd_test_failing', 'reject');
    const folder = ownedFolder();
    const result = await disposeOwned([failing.database], [folder]);
    expect(result).toEqual({ databases: ['sd_test_failing'], folders: [] });
    expect(existsSync(path.dirname(folder))).toBe(false);

    const fine = owned('sd_test_fine');
    const other = await disposeOwned([fine.database], [ownedFolder()], () => {
      throw new Error('EPERM');
    });
    expect(fine.dispose).toHaveBeenCalledTimes(1);
    expect(other.databases).toEqual([]);
    expect(other.folders).toHaveLength(1);
  });
});

describe('describeDisposeFailures and disposeOwnedOrThrow', () => {
  it('names only the exact failed databases and directories, never a pattern or a hand-cleanup hint', () => {
    const message = describeDisposeFailures({
      databases: ['sd_test_rejects', 'sd_test_throws'],
      folders: ['/tmp/sd-migseq-db-x1'],
    });
    expect(message).toBe(
      'could not drop the disposable database(s) this suite created: sd_test_rejects, sd_test_throws; ' +
        'could not remove the temporary directory(ies) this suite created: /tmp/sd-migseq-db-x1'
    );
    expect(message).not.toMatch(/\*|by hand|any sd_test|wildcard/i);
  });

  it('leaves out the part that did not fail', () => {
    expect(describeDisposeFailures({ databases: ['sd_test_one'], folders: [] })).toBe(
      'could not drop the disposable database(s) this suite created: sd_test_one'
    );
    expect(describeDisposeFailures({ databases: [], folders: ['/tmp/x'] })).toBe(
      'could not remove the temporary directory(ies) this suite created: /tmp/x'
    );
  });

  it('resolves when everything was cleaned up', async () => {
    await expect(
      disposeOwnedOrThrow([owned('sd_test_ok').database], [ownedFolder()])
    ).resolves.toBeUndefined();
  });

  it('throws with the exact names after attempting everything, without leaking the underlying error text', async () => {
    const bad = owned('sd_test_bad', 'reject');
    const good = owned('sd_test_good');
    const folder = ownedFolder();
    const run = disposeOwnedOrThrow([bad.database, good.database], [folder]);
    await expect(run).rejects.toThrow(
      'could not drop the disposable database(s) this suite created: sd_test_bad'
    );
    await expect(run).rejects.not.toThrow(/connection details/);
    expect(good.dispose).toHaveBeenCalledTimes(1);
    expect(existsSync(path.dirname(folder))).toBe(false);
  });
});
