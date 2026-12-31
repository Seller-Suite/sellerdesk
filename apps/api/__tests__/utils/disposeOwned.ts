import { rmSync } from 'node:fs';
import path from 'node:path';

/** A database a suite created itself. `name` is the exact name it was created under. */
export type OwnedDatabase = { name: string; dispose: () => Promise<void> };

export type DisposeFailures = {
  /** Exact names of the databases this suite created and could not drop. */
  databases: string[];
  /** Exact paths of the temporary directories this suite created and could not remove. */
  folders: string[];
};

/**
 * Drops every database and removes every temporary directory a suite created, attempting all of them even when one
 * fails. It only ever touches the databases and folders it is handed, never a pattern of names. It returns the exact
 * names and paths that could not be cleaned up and throws nothing.
 */
export async function disposeOwned(
  databases: (OwnedDatabase | undefined)[],
  folders: string[],
  removeDirectory: (directory: string) => void = (directory) =>
    rmSync(directory, { recursive: true, force: true })
): Promise<DisposeFailures> {
  const owned = databases.filter((database): database is OwnedDatabase => database !== undefined);
  const results = await Promise.allSettled(owned.map(async (database) => database.dispose()));
  const failedDatabases = owned
    .filter((_, position) => results[position]?.status === 'rejected')
    .map((database) => database.name);
  const failedFolders: string[] = [];
  for (const folder of folders) {
    // A suite's migrations folder is `<temp directory>/drizzle`; the temp directory is what it created and owns.
    const directory = path.dirname(folder);
    try {
      removeDirectory(directory);
    } catch {
      failedFolders.push(directory);
    }
  }
  return { databases: failedDatabases, folders: failedFolders };
}

/** Builds the error text for a non-empty result, naming only the exact failed databases and folders, or null when none failed. */
export function describeDisposeFailures(failures: DisposeFailures): string | null {
  const parts: string[] = [];
  if (failures.databases.length > 0) {
    parts.push(
      `could not drop the disposable database(s) this suite created: ${failures.databases.join(', ')}`
    );
  }
  if (failures.folders.length > 0) {
    parts.push(
      `could not remove the temporary directory(ies) this suite created: ${failures.folders.join(', ')}`
    );
  }
  return parts.length > 0 ? parts.join('; ') : null;
}

/** Cleans up everything the suite owns, then throws with the exact failed names if anything was left behind. */
export async function disposeOwnedOrThrow(
  databases: (OwnedDatabase | undefined)[],
  folders: string[]
): Promise<void> {
  const message = describeDisposeFailures(await disposeOwned(databases, folders));
  if (message) throw new Error(message);
}
