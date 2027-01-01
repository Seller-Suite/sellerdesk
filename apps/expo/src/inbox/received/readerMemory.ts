import type { InboxTab } from '@repo/contracts';
import type { InboxSearchState } from '../filters/types';
import { createInboxFilterMemory } from '../filters/filterMemory';
import type { InboxReaderMemory } from './types';

/** One exact root/selection's local control memory, never a cache of customer records. */
export function createInboxReaderMemory(): InboxReaderMemory {
  let conversationId: string | undefined;
  let tab: InboxTab | undefined;
  let search: InboxSearchState | undefined;
  let memberProved = false;
  return {
    getConversationId: () => conversationId,
    setConversationId: (id) => {
      conversationId = id;
    },
    getTab: () => tab,
    setTab: (value) => {
      tab = value;
    },
    filters: createInboxFilterMemory(),
    getSearch: () => search,
    setSearch: (value) => {
      search = value;
    },
    hasMemberProof: () => memberProved,
    markMemberProved: () => {
      memberProved = true;
    },
  };
}
