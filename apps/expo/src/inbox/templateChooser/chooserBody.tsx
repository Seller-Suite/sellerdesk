import { listApprovedTemplates, useApiClient } from '@repo/api-client';
import type { TemplateSelection } from '@repo/contracts';
import { Banner, Box, Button, Chip, ModalBody, ModalFooter, SearchInput } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';

import { TEMPLATE_SEARCH_DEBOUNCE_MS } from './constants';
import { useApprovedTemplates, useDebouncedValue, type TemplateAccessVisit } from './hooks';
import { templateChooserStrings as strings } from './strings';
import { TemplateList } from './templateList';
import { TemplatePreview } from './templatePreview';
import type { TemplateChooserChannel, TemplateWindowState } from './types';
import { formatSyncedAt, isTemplateReadRefusal } from './utils';

type PickedKey = { id: string; name: string; language: string; revision: string };

type ChooserBodyProps = {
  scopeKey: string;
  workspaceId: string;
  channel: TemplateChooserChannel;
  windowState?: TemplateWindowState;
  visit: TemplateAccessVisit;
  deliver: (selection: TemplateSelection) => boolean;
  onClose: () => void;
};

// Explain the reply-window situation that makes a template useful, or nothing when the window is open.
function windowNotice(windowState: TemplateWindowState | undefined) {
  if (windowState === 'expired') return strings.windowExpired;
  if (windowState === 'closing_soon') return strings.windowClosingSoon;
  return undefined;
}

// The chooser's content for one ready, authorized visit. It is mounted only while the visit is ready, so
// every pick, draft, language choice and in-flight check is dropped when readiness, scope or access is lost.
export function ChooserBody({
  scopeKey,
  workspaceId,
  channel,
  windowState,
  visit,
  deliver,
}: ChooserBodyProps) {
  const client = useApiClient();
  const [draft, setDraft] = useState('');
  const [language, setLanguage] = useState<string | undefined>();
  const [picked, setPicked] = useState<PickedKey | null>(null);
  const [languages, setLanguages] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const generation = useRef(0);
  const mounted = useRef(false);
  const pickedRef = useRef<PickedKey | null>(null);
  const check = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    pickedRef.current = picked;
    generation.current += 1;
    check.current?.abort();
  }, [picked]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      check.current?.abort();
    };
  }, []);
  const search = useDebouncedValue(draft.trim(), TEMPLATE_SEARCH_DEBOUNCE_MS);
  const supported = channel.type === 'whatsapp';
  const { query, refetch, fetchNextPage } = useApprovedTemplates({
    scopeKey,
    workspaceId,
    channelId: channel.id,
    language,
    search,
    enabled: supported,
    visit,
  });
  const pages = (query.data?.pages ?? []).filter((page) => page.channel.id === channel.id);
  const first = pages[0];
  const items = pages.flatMap((page) => page.items);
  const live = picked ? items.find((template) => template.id === picked.id) : undefined;
  const connected = first?.channel.status === 'connected';

  // Retire the current pick and any check still running for it.
  function retirePick() {
    generation.current += 1;
    check.current?.abort();
    setVerifying(false);
    setPicked(null);
  }

  // Drop the pick during render; the layout effect on the pick then retires any check still running for it.
  function dropPick() {
    setVerifying(false);
    setPicked(null);
  }

  // Fail closed on stale data: a failed load drops the pick and the language choices, a de-approved or
  // changed template is never shown as if it were still the one that was picked.
  if (query.isError && (picked || languages.length > 0)) {
    dropPick();
    setLanguages([]);
  } else if (!query.isError && first && first.languages !== languages) {
    setLanguages(first.languages);
  }
  if (picked && query.isSuccess && !query.isFetching && !live) {
    dropPick();
    setNotice(strings.noLongerApproved);
  } else if (picked && live && live.revision !== picked.revision) {
    setPicked({ ...picked, revision: live.revision });
    setNotice(strings.templateChanged);
  }

  // Re-read the exact template from the server, and hand it over only if it is still the same approved,
  // sendable template on a connected channel for this very visit.
  async function handOffTemplate() {
    const target = live;
    if (!target || verifying || !target.sendable || !connected) return;
    if (!mounted.current || !visit.isCurrent() || pickedRef.current?.id !== target.id) return;
    const inVisit = visit.begin();
    generation.current += 1;
    const token = generation.current;
    check.current?.abort();
    const controller = new AbortController();
    check.current = controller;
    setVerifying(true);
    setNotice(null);
    const stale = () =>
      !mounted.current ||
      generation.current !== token ||
      !inVisit() ||
      pickedRef.current?.id !== target.id;
    try {
      const fresh = await listApprovedTemplates(
        client,
        workspaceId,
        channel.id,
        { name: target.name, language: target.language, limit: 1 },
        { signal: controller.signal }
      );
      if (stale()) return;
      const match = fresh.items.find(
        (template) =>
          template.id === target.id &&
          template.name === target.name &&
          template.language === target.language
      );
      if (!match) {
        retirePick();
        setNotice(strings.noLongerApproved);
        void refetch();
      } else if (match.revision !== target.revision) {
        setNotice(strings.templateChanged);
        void refetch();
      } else if (!match.sendable || fresh.channel.status !== 'connected') {
        setNotice(
          fresh.channel.status !== 'connected'
            ? strings.channelNotConnected
            : strings.unsupportedContent
        );
        void refetch();
      } else {
        deliver({ channelId: channel.id, name: match.name, language: match.language });
      }
    } catch (error) {
      if (isTemplateReadRefusal(error) && inVisit()) visit.refuse(error);
      else if (!stale()) setNotice(strings.verifyFailed);
    } finally {
      if (mounted.current && generation.current === token) setVerifying(false);
    }
  }

  if (!supported) {
    return (
      <ModalBody>
        <Banner tone="info">{strings.instagramUnsupported}</Banner>
      </ModalBody>
    );
  }

  if (picked && live) {
    const blocked = !live.sendable || !connected || verifying;
    return (
      <>
        <ModalBody>
          <Box className="gap-3 pb-3">
            {notice ? <Banner tone="info">{notice}</Banner> : null}
            {!connected ? <Banner tone="info">{strings.channelNotConnected}</Banner> : null}
          </Box>
          <TemplatePreview template={live} />
        </ModalBody>
        <ModalFooter>
          <Button
            label={strings.back}
            onPress={() => {
              retirePick();
              setNotice(null);
            }}
            variant="secondary"
          />
          <Button
            disabled={blocked}
            label={strings.use}
            loading={verifying}
            onPress={() => void handOffTemplate()}
          />
        </ModalFooter>
      </>
    );
  }

  const hasFilters = Boolean(language) || search.length > 0;
  const windowText = windowNotice(windowState);
  return (
    <ModalBody>
      <Box className="gap-3">
        {notice ? <Banner tone="info">{notice}</Banner> : null}
        {windowText ? <Banner tone="info">{windowText}</Banner> : null}
        {first && !connected ? <Banner tone="info">{strings.channelNotConnected}</Banner> : null}
        <SearchInput
          accessibilityLabel={strings.searchLabel}
          clearAccessibilityLabel={strings.searchClearLabel}
          onChangeText={setDraft}
          placeholder={strings.searchLabel}
          value={draft}
        />
        {languages.length > 1 ? (
          <Box
            accessibilityLabel={strings.languageFilterLabel}
            className="flex-row flex-wrap gap-2"
            role="group"
          >
            <Chip
              label={strings.allLanguages}
              onPress={() => setLanguage(undefined)}
              selected={language === undefined}
            />
            {languages.map((code) => (
              <Chip
                key={code}
                label={code}
                onPress={() => setLanguage(code)}
                selected={language === code}
              />
            ))}
          </Box>
        ) : null}
        <TemplateList
          error={query.error}
          failed={query.isError}
          hasFilters={hasFilters}
          hasMore={query.hasNextPage}
          items={items}
          lastSyncedLabel={
            first?.lastSyncedAt ? strings.lastSynced(formatSyncedAt(first.lastSyncedAt)) : undefined
          }
          loadingMore={query.isFetchingNextPage}
          onClearFilters={() => {
            setDraft('');
            setLanguage(undefined);
          }}
          onMore={() => void fetchNextPage()}
          onPick={(template) => {
            setNotice(null);
            setPicked({
              id: template.id,
              name: template.name,
              language: template.language,
              revision: template.revision,
            });
          }}
          onRetry={() => void refetch()}
          pending={query.isPending}
        />
      </Box>
    </ModalBody>
  );
}
