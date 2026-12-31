import {
  CUSTOMER_SEGMENT_ROUTE,
  CUSTOMER_SEGMENT_SEARCH_PATH,
  CUSTOMER_SEGMENT_TAGS_PATH,
  customerSegmentSearchBodySchema,
  customerSegmentSearchResponseSchema,
  customerSegmentTagsBodySchema,
  customerSegmentTagsResponseSchema,
  type CustomerSegmentSearchBody,
  type CustomerSegmentSearchResponse,
  type CustomerSegmentTagsBody,
  type CustomerSegmentTagsResponse,
} from '@repo/contracts';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { toApiError } from './errors';

const WORKSPACES_PATH = '/api/workspaces';
/** A workspace id is an opaque UUID, the same shape as a tag id. */
const workspaceIdSchema = customerSegmentSearchBodySchema.shape.tagId;

/**
 * Transport for the staged segmentation routes. They are not in the server's `AppType` until a separate
 * integration step mounts them, so this client is typed by the shared Zod contracts instead of Hono RPC.
 */
export type CustomerSegmentClient = { baseUrl: string; fetch: typeof fetch };

/** Builds the transport, adding the session transport exactly as `createApiClient` does when auth options are given. */
export function createCustomerSegmentClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): CustomerSegmentClient {
  const baseFetch = options.fetch ?? fetch;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    fetch: options.auth ? createAuthenticatedFetch(options.auth, baseFetch) : baseFetch,
  };
}

/** POSTs one validated JSON body, never caches it, and returns the raw parsed JSON or throws the API's error. */
async function postSegmentBody(
  client: CustomerSegmentClient,
  workspaceId: string,
  path: string,
  body: unknown,
  signal: AbortSignal | undefined
): Promise<unknown> {
  const safeWorkspaceId = workspaceIdSchema.parse(workspaceId);
  const response = await client.fetch(
    `${client.baseUrl}${WORKSPACES_PATH}/${safeWorkspaceId}/${CUSTOMER_SEGMENT_ROUTE}/${path}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal,
    }
  );
  if (!response.ok) throw await toApiError(response);
  return response.json();
}

/** Lists one page of existing tags; the expected current member and cursor travel only in the strict POST body. */
export async function listCustomerSegmentTags(
  client: CustomerSegmentClient,
  workspaceId: string,
  input: CustomerSegmentTagsBody,
  { signal }: { signal?: AbortSignal } = {}
): Promise<CustomerSegmentTagsResponse> {
  return customerSegmentTagsResponseSchema.parse(
    await postSegmentBody(
      client,
      workspaceId,
      CUSTOMER_SEGMENT_TAGS_PATH,
      customerSegmentTagsBodySchema.parse(input),
      signal
    )
  );
}

/** Searches one selected tag's members; expected member, tag, search and cursor travel only in the strict body. */
export async function searchCustomerSegment(
  client: CustomerSegmentClient,
  workspaceId: string,
  input: CustomerSegmentSearchBody,
  { signal }: { signal?: AbortSignal } = {}
): Promise<CustomerSegmentSearchResponse> {
  return customerSegmentSearchResponseSchema.parse(
    await postSegmentBody(
      client,
      workspaceId,
      CUSTOMER_SEGMENT_SEARCH_PATH,
      customerSegmentSearchBodySchema.parse(input),
      signal
    )
  );
}
