import { act, renderHook } from '@testing-library/react-native';

import { useInboxSearch } from '@/inbox/filters';

// A visit whose liveness the test controls.
function createVisit() {
  const state = { current: true };
  return { state, visit: { isCurrent: () => state.current } };
}

describe('useInboxSearch', () => {
  it('holds a draft, applies it only on submit, and clears it', async () => {
    const { visit } = createVisit();
    const { result } = await renderHook(() => useInboxSearch(visit));
    expect(result.current).toMatchObject({ draft: '', committed: undefined, generation: 0 });
    await act(async () => result.current.edit('blue'));
    expect(result.current).toMatchObject({ draft: 'blue', committed: undefined, generation: 0 });
    await act(async () => result.current.submit());
    expect(result.current).toMatchObject({ committed: 'blue', generation: 1 });
    await act(async () => result.current.clear());
    expect(result.current).toMatchObject({ draft: '', committed: undefined, generation: 2 });
  });

  it('ignores edit, submit and clear from a visit that is no longer current', async () => {
    const { visit, state } = createVisit();
    const { result } = await renderHook(() => useInboxSearch(visit));
    await act(async () => result.current.edit('blue'));
    const { edit, submit, clear } = result.current;
    state.current = false;
    await act(async () => {
      edit('other');
      submit();
      clear();
    });
    expect(result.current).toMatchObject({ draft: 'blue', committed: undefined, generation: 0 });
  });

  it('ignores callbacks kept from an unmounted reader', async () => {
    const { visit } = createVisit();
    const { result, unmount } = await renderHook(() => useInboxSearch(visit));
    await act(async () => result.current.edit('blue'));
    const { edit, submit } = result.current;
    await unmount();
    await act(async () => {
      edit('later');
      submit();
    });
    expect(result.current).toMatchObject({ draft: 'blue', committed: undefined });
  });

  it('starts empty again for a new mount, keeping nothing in memory between visits', async () => {
    const { visit } = createVisit();
    const first = await renderHook(() => useInboxSearch(visit));
    await act(async () => first.result.current.edit('blue'));
    await act(async () => first.result.current.submit());
    await first.unmount();
    const second = await renderHook(() => useInboxSearch(visit));
    expect(second.result.current).toMatchObject({ draft: '', committed: undefined, generation: 0 });
  });
});
