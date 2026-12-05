import { RECOVERY_CODE_LIFETIME_MS } from '@/auth/constants';
import {
  clearPendingRecovery,
  getPendingRecovery,
  setPendingRecovery,
} from '@/auth/recoveryCodeStore';

describe('recovery code store', () => {
  afterEach(() => {
    clearPendingRecovery();
  });

  it('holds the verified code for the reset step', () => {
    setPendingRecovery('asha@example.com', '012345', 1_000);

    expect(getPendingRecovery(1_500)).toEqual({
      email: 'asha@example.com',
      code: '012345',
      storedAt: 1_000,
    });
  });

  it('replaces an earlier code when a new one is verified', () => {
    setPendingRecovery('asha@example.com', '012345', 1_000);
    setPendingRecovery('asha@example.com', '654321', 2_000);

    expect(getPendingRecovery(2_000)?.code).toBe('654321');
  });

  it('forgets the code once it is cleared', () => {
    setPendingRecovery('asha@example.com', '012345', 1_000);

    clearPendingRecovery();

    expect(getPendingRecovery(1_000)).toBeUndefined();
  });

  it('drops the code once its lifetime has passed', () => {
    setPendingRecovery('asha@example.com', '012345', 1_000);

    expect(getPendingRecovery(1_000 + RECOVERY_CODE_LIFETIME_MS)).toBeUndefined();
    expect(getPendingRecovery(1_000)).toBeUndefined();
  });

  it('returns undefined when nothing has been stored', () => {
    expect(getPendingRecovery()).toBeUndefined();
  });
});
