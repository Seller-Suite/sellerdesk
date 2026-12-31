import type {
  AttachmentObjectOwnership,
  AttachmentStorage,
} from '../../src/modules/inboxAttachments/types';

/** One recorded signing call, so a test can prove which key, lifetime and disposition the module asked for. */
export type SignCall = Parameters<AttachmentStorage['createDownloadUrl']>[0];

/**
 * A provider-neutral, in-memory stand-in for the private object store. It holds synthetic keys only and never touches a
 * network, a bucket or a credential. Every signed URL is unique, so a test can look for it anywhere it must not appear.
 */
export function createFakeAttachmentStorage(initialKeys: string[] = []) {
  const objects = new Set(initialKeys);
  const signCalls: SignCall[] = [];
  const deleteCalls: string[] = [];
  const locked = new Set<string>();
  const state = {
    signFailure: null as string | null,
    deleteFailureKeys: new Set<string>(),
    signGate: null as Promise<void> | null,
    deleteGate: null as Promise<void> | null,
    sawAbort: false,
    counter: 0,
  };
  const storage: AttachmentStorage = {
    async createDownloadUrl(input) {
      signCalls.push(input);
      if (state.signGate) {
        await Promise.race([
          state.signGate,
          new Promise<never>((_, reject) => {
            input.signal?.addEventListener('abort', () => {
              state.sawAbort = true;
              reject(new Error('aborted'));
            });
          }),
        ]);
      }
      if (state.signFailure) throw new Error(state.signFailure);
      state.counter += 1;
      return {
        expiresAt: input.expiresNoLaterThan,
        url: `https://objects.example.test/private/${state.counter}-${encodeURIComponent(input.key)}?signature=sig-${state.counter}-synthetic`,
      };
    },
    async delete(key) {
      deleteCalls.push(key);
      if (state.deleteGate) await state.deleteGate;
      if (state.deleteFailureKeys.has(key)) throw new Error(`provider text for ${key}`);
      objects.delete(key);
    },
  };
  // Synthetic only: all fake operations share this object lease; no production writer or provider is claimed.
  const objectOwnership: AttachmentObjectOwnership = {
    async acquireExclusiveUploadObject(scope) {
      if (locked.has(scope.key)) return null;
      locked.add(scope.key);
      return {
        ...scope,
        release: async () => {
          locked.delete(scope.key);
        },
      };
    },
  };
  return { storage, objectOwnership, objects, signCalls, deleteCalls, state };
}
