import { ApiError } from '@repo/api-client';
import { act, renderHook } from '@testing-library/react-native';

import { useAccessVisit } from '../../src/hooks/useAccessVisit';

const REFUSAL = new ApiError(403, 'forbidden', 'Refused.');
const OTHER_REFUSAL = new ApiError(404, 'not_found', 'Gone.');

describe('useAccessVisit', () => {
  it('latches the first refusal for its scope and tells the listener once', async () => {
    const listener = jest.fn();
    const { result } = await renderHook(() => useAccessVisit('scope-a', listener));

    expect(result.current.isCurrent()).toBe(true);
    await act(async () => result.current.refuse(REFUSAL, 'scope-a'));
    await act(async () => result.current.refuse(OTHER_REFUSAL, 'scope-a'));

    expect(result.current.refusal).toBe(REFUSAL);
    expect(result.current.isCurrent()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(REFUSAL);
  });

  it('ignores a refusal sent under another scope', async () => {
    const listener = jest.fn();
    const { result } = await renderHook(() => useAccessVisit('scope-a', listener));

    await act(async () => result.current.refuse(REFUSAL, 'scope-b'));

    expect(result.current.refusal).toBeNull();
    expect(result.current.isCurrent()).toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });

  it('ignores a refusal once the visit retired, and reports it no longer current', async () => {
    const listener = jest.fn();
    const { result, unmount } = await renderHook(() => useAccessVisit('scope-a', listener));
    const { refuse, isCurrent } = result.current;

    await unmount();
    refuse(REFUSAL, 'scope-a');

    expect(isCurrent()).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('calls the latest listener, not the one from the first render', async () => {
    const first = jest.fn();
    const second = jest.fn();
    let listener = first;
    const { result, rerender } = await renderHook(() => useAccessVisit('scope-a', listener));

    listener = second;
    await rerender({});
    await act(async () => result.current.refuse(REFUSAL, 'scope-a'));

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
