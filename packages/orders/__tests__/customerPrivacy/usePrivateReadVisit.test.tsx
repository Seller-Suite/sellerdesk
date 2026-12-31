import { ApiError } from '@repo/api-client';
import { act, renderHook } from '@testing-library/react-native';

import {
  isPrivateReadRefusal,
  usePrivateReadVisit,
} from '../../src/customerPrivacy/usePrivateReadVisit';

describe('isPrivateReadRefusal', () => {
  it('is true only for a 401, 403 or 404 API error', () => {
    for (const status of [401, 403, 404]) {
      expect(isPrivateReadRefusal(new ApiError(status, 'x', 'y'))).toBe(true);
    }
    for (const status of [400, 409, 422, 500]) {
      expect(isPrivateReadRefusal(new ApiError(status, 'x', 'y'))).toBe(false);
    }
    expect(isPrivateReadRefusal(new TypeError('offline'))).toBe(false);
    expect(isPrivateReadRefusal(undefined)).toBe(false);
  });
});

describe('usePrivateReadVisit', () => {
  it('is current until refused, latches the refusal once and calls back once', async () => {
    const onDenied = jest.fn();
    const { result } = await renderHook(() => usePrivateReadVisit(onDenied));
    expect(result.current.refused).toBe(false);
    expect(result.current.isCurrent()).toBe(true);
    await act(async () => {
      result.current.refuse();
      result.current.refuse();
    });
    expect(result.current.refused).toBe(true);
    expect(result.current.isCurrent()).toBe(false);
    expect(onDenied).toHaveBeenCalledTimes(1);
  });

  it('calls the latest callback, not the one from when it was created', async () => {
    const first = jest.fn();
    const second = jest.fn();
    const { result, rerender } = await renderHook(
      ({ callback }: { callback: () => void }) => usePrivateReadVisit(callback),
      { initialProps: { callback: first } }
    );
    await rerender({ callback: second });
    await act(async () => result.current.refuse());
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('is retired on unmount: it is no longer current and can neither refuse nor call back', async () => {
    const onDenied = jest.fn();
    const { result, unmount } = await renderHook(() => usePrivateReadVisit(onDenied));
    const { refuse, isCurrent } = result.current;
    await unmount();
    expect(isCurrent()).toBe(false);
    refuse();
    expect(onDenied).not.toHaveBeenCalled();
  });
});
