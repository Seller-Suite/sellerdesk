import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import * as ReactNative from 'react-native';

import { CustomerSegmentsScreen } from '@/customerSegments/customerSegmentsScreen';
import type { CustomerSegmentReader } from '@/customerSegments/types';

import {
  TEST_MEMBERS_PAGE,
  TEST_OTHER_TAG_ID,
  TEST_OTHER_TAG_MEMBERS_PAGE,
  TEST_SEGMENT_SCOPE,
  TEST_TAG_ID,
  TEST_TAGS_PAGE,
} from '../utils/customerSegmentFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

const mockMemberListRender = jest.fn();
const mockTagListRender = jest.fn();
const mockSearchFormRender = jest.fn();
const mockButtonRender = jest.fn();
jest.mock('@/customerSegments/segmentTagList', () => {
  const actual = jest.requireActual<typeof import('@/customerSegments/segmentTagList')>(
    '@/customerSegments/segmentTagList'
  );
  return {
    ...actual,
    SegmentTagList: (props: Parameters<typeof actual.SegmentTagList>[0]) => {
      mockTagListRender(props);
      return <actual.SegmentTagList {...props} />;
    },
  };
});
jest.mock('@/customerSegments/segmentSearchForm', () => {
  const actual = jest.requireActual<typeof import('@/customerSegments/segmentSearchForm')>(
    '@/customerSegments/segmentSearchForm'
  );
  return {
    ...actual,
    SegmentSearchForm: (props: Parameters<typeof actual.SegmentSearchForm>[0]) => {
      mockSearchFormRender(props);
      return <actual.SegmentSearchForm {...props} />;
    },
  };
});
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Button: (props: Parameters<typeof actual.Button>[0]) => {
      mockButtonRender(props);
      return <actual.Button {...props} />;
    },
  };
});
jest.mock('@/customerSegments/segmentMemberList', () => {
  const actual = jest.requireActual<typeof import('@/customerSegments/segmentMemberList')>(
    '@/customerSegments/segmentMemberList'
  );
  return {
    ...actual,
    SegmentMemberList: (props: Parameters<typeof actual.SegmentMemberList>[0]) => {
      mockMemberListRender(props);
      return <actual.SegmentMemberList {...props} />;
    },
  };
});

const listTags = jest.fn();
const searchSegment = jest.fn();
const reader: CustomerSegmentReader = { listTags, searchSegment };
const VIP_ROW = { name: 'TEST-ONLY VIP, 2 customers' };
const WHOLESALE_ROW = { name: 'TEST-ONLY Wholesale 🛍️, 1,234 customers' };
const REFUSAL = 'You do not have access to customer segments in this workspace.';
const SEARCH_LABEL = 'Search segment customers';
const STALE_PAGE = {
  ...TEST_MEMBERS_PAGE,
  items: [{ ...TEST_MEMBERS_PAGE.items[0]!, displayName: 'TEST-ONLY Stale Person' }],
  matchingCount: 1,
};
let client: QueryClient;

/** Real React Query with in-memory defaults and a synthetic reader. */
function Wrapper({ children }: PropsWithChildren) {
  const [queryClient] = useState(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return client;
  });
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Renders the segments for the standard synthetic scope. */
async function renderSegments(onAccessLost?: () => void) {
  return render(
    <CustomerSegmentsScreen
      scope={TEST_SEGMENT_SCOPE}
      ready
      reader={reader}
      access={{ epoch: 0, isCurrent: () => true }}
      onAccessLost={onAccessLost}
    />,
    { wrapper: Wrapper }
  );
}

/** A read the test settles later, as a slow network would. */
function deferRead() {
  let resolve: (value: unknown) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

/** Presses a tag row by its accessible name. */
async function pickTag(name: { name: string }) {
  await fireEvent.press(await screen.findByRole('button', name));
}

/** The search box as the screen currently renders it. */
function searchBox() {
  return screen.getByLabelText(SEARCH_LABEL);
}

/** Types into the search box. */
async function type(text: string) {
  await fireEvent.changeText(searchBox(), text);
}

/** The props the member list last rendered with, which a native list would retain. */
function latestMemberList() {
  return mockMemberListRender.mock.calls.at(-1)![0] as {
    onLoadMore: () => void;
    onRetry: () => void;
  };
}

/** The tag selection callback the tag list last rendered with, which a native list would retain. */
function latestSelectTag() {
  return (mockTagListRender.mock.calls.at(-1)![0] as { onSelect: (tagId: string) => void })
    .onSelect;
}

/** The props the search form last rendered with, which a native control would retain. */
function latestSearchForm() {
  return mockSearchFormRender.mock.calls.at(-1)![0] as {
    tagId: string;
    onSubmit: (search: string, tagId: string) => void;
    onClear: (tagId: string) => void;
  };
}

/** The press handler the named button last rendered with, which a native control would retain. */
function latestButtonPress(label: string): () => void {
  const props = mockButtonRender.mock.calls
    .map(([rendered]) => rendered)
    .findLast((rendered) => rendered.label === label);
  return props.onPress as () => void;
}

/** The handlers a native control would retain from the current render of the search form. */
function retainSearchForm() {
  return {
    submit: searchBox().props.onSubmitEditing as () => void,
    clear: latestButtonPress('Clear search'),
  };
}

/** Every read the reader received that carried a search term. */
function searchedReads() {
  return searchSegment.mock.calls.filter(([, body]) => 'search' in body);
}

beforeEach(() => {
  jest.clearAllMocks();
  listTags.mockResolvedValue(TEST_TAGS_PAGE);
  searchSegment.mockImplementation(async (_workspaceId: string, body: { tagId: string }) =>
    body.tagId === TEST_OTHER_TAG_ID ? TEST_OTHER_TAG_MEMBERS_PAGE : TEST_MEMBERS_PAGE
  );
});

afterEach(async () => {
  await act(async () => {
    ReactNative.Dimensions.set({ window: { width: 750, height: 1334, scale: 1, fontScale: 1 } });
  });
});

/** Switches to the two-pane layout, where every tag stays selectable beside the member list. */
async function useDesktopWidth() {
  await act(async () => {
    ReactNative.Dimensions.set({ window: { width: 1280, height: 800, scale: 1, fontScale: 1 } });
  });
}

describe('event-time tag row authority', () => {
  it('rejects a retained loaded tag when a head/background refetch has started, even before render', async () => {
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    const stale = latestSelectTag();
    const waiting = deferRead();
    listTags.mockReturnValueOnce(waiting.promise);
    const tagsQuery = client
      .getQueryCache()
      .findAll({ queryKey: ['customer-segments'] })
      .find((query) => query.queryKey.includes('tags'))!;
    await act(async () => {
      void client.refetchQueries({ queryKey: tagsQuery.queryKey, exact: true });
      stale(TEST_TAG_ID);
    });
    expect(searchSegment).not.toHaveBeenCalled();
    await act(async () => waiting.reject(new Error('TEST-ONLY head refetch failed')));
    await screen.findByText('Could not load tags.');
    await act(async () => stale(TEST_TAG_ID));
    expect(searchSegment).not.toHaveBeenCalled();
  });
});

describe('retained search form callbacks', () => {
  it('does nothing when a submit retained from draft A runs after draft B was typed', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await type('alice');
    const retainedA = retainSearchForm();
    await type('bobby');
    await act(async () => retainedA.submit());
    expect(searchedReads()).toHaveLength(0);
    expect(searchBox().props.value).toBe('bobby');
  });

  it('does nothing when a submit retained from A runs in the same tick as typing B', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await type('alice');
    const retainedA = retainSearchForm();
    await act(async () => {
      searchBox().props.onChangeText('bobby');
      retainedA.submit();
    });
    expect(searchedReads()).toHaveLength(0);
  });

  it('never submits a retained valid draft after a NUL was typed, and flags the new draft', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await type('alice');
    const retainedA = retainSearchForm();
    await type('ali\u0000ce');
    await act(async () => retainedA.submit());
    expect(searchedReads()).toHaveLength(0);
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(searchedReads()).toHaveLength(0);
  });

  it('does nothing when a clear retained from draft A runs after draft B was typed', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await type('alice');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('TEST-ONLY Asha Buyer');
    const callsAfterSearch = searchSegment.mock.calls.length;
    const retainedA = retainSearchForm();
    await type('bobby');
    await act(async () => retainedA.clear());
    expect(searchBox().props.value).toBe('bobby');
    expect(searchSegment).toHaveBeenCalledTimes(callsAfterSearch);
  });

  it('submits the newest draft normally, so the guard only refuses stale callbacks', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await type('alice');
    await type('bobby');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('TEST-ONLY Asha Buyer');
    expect(searchedReads().map(([, body]) => body.search)).toEqual(['bobby']);
  });

  it('resets the form when the selected tag changes, and refuses a retired form of the old tag', async () => {
    await useDesktopWidth();
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await type('alice');
    const retainedForVip = retainSearchForm();
    await pickTag(WHOLESALE_ROW);
    await screen.findByText('TEST-ONLY Zoya Buyer');
    expect(searchBox().props.value).toBe('');
    searchSegment.mockClear();

    await act(async () => {
      retainedForVip.submit();
      retainedForVip.clear();
    });
    expect(searchSegment).not.toHaveBeenCalled();
    expect(screen.getByText('TEST-ONLY Zoya Buyer')).toBeTruthy();
  });
});

describe('monotonic exact tag and search generation', () => {
  it('never shows or stores a read from an earlier A when the filter went A, B, A', async () => {
    await useDesktopWidth();
    const first = deferRead();
    searchSegment.mockReturnValueOnce(first.promise);
    await renderSegments();
    await pickTag(VIP_ROW);
    await pickTag(WHOLESALE_ROW);
    await screen.findByText('TEST-ONLY Zoya Buyer');
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');

    await act(async () => first.resolve(STALE_PAGE));
    expect(screen.queryByText('TEST-ONLY Stale Person')).toBeNull();
    expect(screen.getByText('TEST-ONLY Asha Buyer')).toBeTruthy();
    const cached = client
      .getQueryCache()
      .findAll({ queryKey: ['customer-segments'] })
      .filter((query) => JSON.stringify(query.state.data ?? null).includes('Stale Person'));
    expect(cached).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does nothing from an old filter retry or load-more retained across a same-tick filter change', async () => {
    await useDesktopWidth();
    searchSegment.mockResolvedValueOnce({ ...TEST_MEMBERS_PAGE, nextCursor: 'members_1' });
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    const retained = latestMemberList();
    searchSegment.mockClear();

    await act(async () => {
      await fireEvent.press(screen.getByRole('button', WHOLESALE_ROW));
      retained.onLoadMore();
      retained.onRetry();
    });
    await screen.findByText('TEST-ONLY Zoya Buyer');
    expect(searchSegment.mock.calls.every(([, body]) => body.tagId === TEST_OTHER_TAG_ID)).toBe(
      true
    );
    expect(searchSegment.mock.calls.some(([, body]) => 'cursor' in body)).toBe(false);
  });

  it('ignores a success that settles after its filter was superseded, without latching', async () => {
    await useDesktopWidth();
    const slow = deferRead();
    searchSegment.mockReturnValueOnce(slow.promise);
    const onAccessLost = jest.fn();
    await renderSegments(onAccessLost);
    await pickTag(VIP_ROW);
    await pickTag(WHOLESALE_ROW);
    await screen.findByText('TEST-ONLY Zoya Buyer');
    await act(async () => slow.resolve(STALE_PAGE));
    expect(screen.queryByText('TEST-ONLY Stale Person')).toBeNull();
    expect(screen.getByText('TEST-ONLY Zoya Buyer')).toBeTruthy();
    expect(onAccessLost).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])(
    'latches the visit when a superseded filter is refused late with %s, with no stale success',
    async (status) => {
      await useDesktopWidth();
      const slow = deferRead();
      searchSegment.mockReturnValueOnce(slow.promise);
      const onAccessLost = jest.fn();
      await renderSegments(onAccessLost);
      await pickTag(VIP_ROW);
      await pickTag(WHOLESALE_ROW);
      await screen.findByText('TEST-ONLY Zoya Buyer');
      await act(async () => slow.reject(new ApiError(status, 'refused', 'TEST-ONLY detail')));
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
      expect(screen.queryByText('TEST-ONLY Zoya Buyer')).toBeNull();
      expect(screen.queryByText('TEST-ONLY Stale Person')).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      searchSegment.mockClear();
      await act(async () => latestMemberList().onRetry());
      expect(searchSegment).not.toHaveBeenCalled();
    }
  );

  it('reads the exact selected tag every time, even after returning to a tag', async () => {
    await useDesktopWidth();
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await pickTag(WHOLESALE_ROW);
    await screen.findByText('TEST-ONLY Zoya Buyer');
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    expect(searchSegment.mock.calls.map(([, body]) => body.tagId)).toEqual([
      TEST_TAG_ID,
      TEST_OTHER_TAG_ID,
      TEST_TAG_ID,
    ]);
  });
});

describe('parent callbacks retained across same-tick and A, B, A filter changes', () => {
  it('retires a tag selection retained from an earlier render once the filter went A, B, A', async () => {
    await useDesktopWidth();
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    const retainedFromStart = latestSelectTag();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    const retainedFromFirstA = latestSelectTag();
    await pickTag(WHOLESALE_ROW);
    await screen.findByText('TEST-ONLY Zoya Buyer');
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockClear();

    await act(async () => {
      retainedFromStart(TEST_OTHER_TAG_ID);
      retainedFromFirstA(TEST_OTHER_TAG_ID);
    });
    expect(searchSegment).not.toHaveBeenCalled();
    expect(screen.getByText('TEST-ONLY Asha Buyer')).toBeTruthy();
    expect(screen.queryByText('TEST-ONLY Zoya Buyer')).toBeNull();
  });

  it('lets only the first selection from one render act when two arrive in the same tick', async () => {
    await useDesktopWidth();
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    const selectTag = latestSelectTag();
    await act(async () => {
      selectTag(TEST_TAG_ID);
      selectTag(TEST_OTHER_TAG_ID);
    });
    await screen.findByText('TEST-ONLY Asha Buyer');
    expect(searchSegment.mock.calls.map(([, body]) => body.tagId)).toEqual([TEST_TAG_ID]);
    expect(screen.queryByText('TEST-ONLY Zoya Buyer')).toBeNull();
  });

  it('retires a back-to-tags press retained from an earlier filter', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    const retainedBack = latestButtonPress('Back to tags');
    await fireEvent.press(screen.getByRole('button', { name: 'Back to tags' }));
    await pickTag(WHOLESALE_ROW);
    await screen.findByText('TEST-ONLY Zoya Buyer');
    searchSegment.mockClear();

    await act(async () => retainedBack());
    expect(screen.getByText('TEST-ONLY Zoya Buyer')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to tags' })).toBeTruthy();
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('retires a selection retained from before a back-to-tags press in the same tick', async () => {
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    const retainedSelect = latestSelectTag();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    const back = latestButtonPress('Back to tags');
    searchSegment.mockClear();

    await act(async () => {
      back();
      retainedSelect(TEST_OTHER_TAG_ID);
    });
    expect(searchSegment).not.toHaveBeenCalled();
    expect(screen.queryByText('TEST-ONLY Zoya Buyer')).toBeNull();
    expect(screen.queryByText('TEST-ONLY Asha Buyer')).toBeNull();
    expect(screen.getByRole('button', VIP_ROW)).toBeTruthy();
  });

  it('retires a search submit or clear retained from an earlier filter, including after A, B, A search', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    const retainedForm = latestSearchForm();
    await type('alice');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('TEST-ONLY Asha Buyer');
    await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
    await type('alice');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockClear();

    await act(async () => {
      retainedForm.onSubmit('bobby', TEST_TAG_ID);
      retainedForm.onClear(TEST_TAG_ID);
    });
    expect(searchSegment).not.toHaveBeenCalled();
    expect(screen.getByText('TEST-ONLY Asha Buyer')).toBeTruthy();
  });

  it('still applies the newest filter callbacks, so only retained ones are retired', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await act(async () => latestSearchForm().onSubmit('bobby', TEST_TAG_ID));
    await screen.findByText('TEST-ONLY Asha Buyer');
    expect(searchedReads().map(([, body]) => body.search)).toEqual(['bobby']);
  });
});

describe('same-render callbacks invoked repeatedly before React re-renders', () => {
  it('lets only the first of an A, B, A selection from one render act', async () => {
    await useDesktopWidth();
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    const selectTag = latestSelectTag();
    await act(async () => {
      selectTag(TEST_TAG_ID);
      selectTag(TEST_OTHER_TAG_ID);
      selectTag(TEST_TAG_ID);
    });
    await screen.findByText('TEST-ONLY Asha Buyer');
    expect(searchSegment.mock.calls.map(([, body]) => body.tagId)).toEqual([TEST_TAG_ID]);
    expect(screen.queryByText('TEST-ONLY Zoya Buyer')).toBeNull();
  });

  it('lets only the first of two searches from one form render act, and the first clear after it is retired', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    const form = latestSearchForm();
    searchSegment.mockClear();
    await act(async () => {
      form.onSubmit('alice', TEST_TAG_ID);
      form.onSubmit('bobby', TEST_TAG_ID);
      form.onClear(TEST_TAG_ID);
    });
    await screen.findByText('TEST-ONLY Asha Buyer');
    expect(searchSegment.mock.calls.map(([, body]) => body.search)).toEqual(['alice']);
  });

  it('lets only the first of a back press and a following back press from one render act', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    const back = latestButtonPress('Back to tags');
    searchSegment.mockClear();
    await act(async () => {
      back();
      back();
    });
    expect(screen.getByRole('button', VIP_ROW)).toBeTruthy();
    expect(searchSegment).not.toHaveBeenCalled();
  });
});
