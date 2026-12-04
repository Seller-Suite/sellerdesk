import {
  holdAccountReady,
  isAccountReadyHeld,
  releaseAccountReadyHold,
  subscribeToAccountReadyHold,
} from '@/auth/accountReadyHold';

describe('account-ready hold', () => {
  afterEach(() => {
    releaseAccountReadyHold();
  });

  it('is inactive until a hold is placed', () => {
    expect(isAccountReadyHeld()).toBe(false);

    holdAccountReady();

    expect(isAccountReadyHeld()).toBe(true);
  });

  it('ends when the hold is released', () => {
    holdAccountReady();

    releaseAccountReadyHold();

    expect(isAccountReadyHeld()).toBe(false);
  });

  it('notifies subscribers only when the state changes', () => {
    const listener = jest.fn();
    const unsubscribe = subscribeToAccountReadyHold(listener);

    holdAccountReady();
    holdAccountReady();
    releaseAccountReadyHold();
    releaseAccountReadyHold();

    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('stops notifying a subscriber after it unsubscribes', () => {
    const listener = jest.fn();
    const unsubscribe = subscribeToAccountReadyHold(listener);
    unsubscribe();

    holdAccountReady();

    expect(listener).not.toHaveBeenCalled();
  });
});
