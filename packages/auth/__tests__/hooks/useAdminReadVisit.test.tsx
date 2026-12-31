import { ApiError } from '@repo/api-client';
import { act, renderHook } from '@testing-library/react-native';

import {
  isAdminReadRefusal,
  useAdminReadVisit,
  useCurrentRenderCheck,
} from '../../src/hooks/useAdminReadVisit';

describe('isAdminReadRefusal', () => {
  it('treats only 401, 403 and 404 API errors as a refusal', () => {
    expect(isAdminReadRefusal(new ApiError(401, 'unauthorized', 'x'))).toBe(true);
    expect(isAdminReadRefusal(new ApiError(403, 'forbidden', 'x'))).toBe(true);
    expect(isAdminReadRefusal(new ApiError(404, 'not_found', 'x'))).toBe(true);
    expect(isAdminReadRefusal(new ApiError(500, 'boom', 'x'))).toBe(false);
    expect(isAdminReadRefusal(new Error('offline'))).toBe(false);
  });
});

describe('useAdminReadVisit', () => {
  it('latches one refusal, notifies once, and stops being current', async () => {
    const onDenied = jest.fn();
    const { result } = await renderHook(() => useAdminReadVisit(onDenied));
    expect(result.current.isCurrent()).toBe(true);

    await act(async () => {
      result.current.refuse();
      result.current.refuse();
    });

    expect(result.current.refused).toBe(true);
    expect(result.current.isCurrent()).toBe(false);
    expect(onDenied).toHaveBeenCalledTimes(1);
  });

  it('ignores a refusal that arrives after the visit unmounted', async () => {
    const onDenied = jest.fn();
    const { result, unmount } = await renderHook(() => useAdminReadVisit(onDenied));
    const { refuse, isCurrent } = result.current;

    await unmount();
    refuse();

    expect(isCurrent()).toBe(false);
    expect(onDenied).not.toHaveBeenCalled();
  });
});

describe('useCurrentRenderCheck', () => {
  it('is true only for the latest committed render of a live visit', async () => {
    const { result, rerender, unmount } = await renderHook(() => {
      const visit = useAdminReadVisit();
      return { visit, isCurrentRender: useCurrentRenderCheck(visit) };
    });
    const retained = result.current.isCurrentRender;
    expect(retained()).toBe(true);

    await rerender({});
    expect(retained()).toBe(false);
    const latest = result.current.isCurrentRender;
    expect(latest()).toBe(true);

    await act(async () => result.current.visit.refuse());
    expect(result.current.isCurrentRender()).toBe(false);

    await unmount();
    expect(latest()).toBe(false);
  });
});
