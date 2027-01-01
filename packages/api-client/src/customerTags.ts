import type { CustomerTagsAppType } from '@repo/api';
import {
  addCustomerTagInputSchema,
  canonicalCustomerTagName,
  CUSTOMER_TAG_MEMBER_HEADER,
  CUSTOMER_TAG_USER_HEADER,
  customerTagMutationSchema,
  customerTagIdSchema,
  customerTagPageQuerySchema,
  customerTagPageSchema,
  removeCustomerTagInputSchema,
  workspaceTagPageSchema,
  type AddCustomerTagInput,
  type CustomerTagActor,
  type CustomerTagMutation,
  type CustomerTagPage,
  type RemoveCustomerTagInput,
  type WorkspaceTagPage,
} from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { ApiError, toApiError } from './errors';

export type CustomerTagsClient = Readonly<{
  request: (assertCurrent: () => void) => ReturnType<typeof hc<CustomerTagsAppType>>;
}>;
export type CustomerTagOpening = Readonly<
  CustomerTagActor & {
    client: CustomerTagsClient;
    customerId: string;
    sessionId: string;
  }
>;
type CurrentOpening = (opening: CustomerTagOpening) => boolean;
const uuid = customerTagIdSchema;

export class CustomerTagOpeningRetiredError extends Error {
  constructor() {
    super('Customer tag opening retired.');
    this.name = 'CustomerTagOpeningRetiredError';
  }
}

/** Staged client captures exact editor authority before credentials and again immediately before fetch. */
export function createCustomerTagsClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): CustomerTagsClient {
  const underlying = options.fetch ?? fetch;
  const auth = options.auth ? { ...options.auth } : undefined;
  return Object.freeze({
    request(assertCurrent: () => void) {
      const scopedFetch: typeof fetch = (input, init) => {
        assertCurrent();
        return underlying(input, init);
      };
      const transport = auth
        ? createAuthenticatedFetch(
            {
              ...auth,
              captureRequestCurrent() {
                const upstream = auth.captureRequestCurrent?.();
                return () => {
                  try {
                    assertCurrent();
                    return !auth.captureRequestCurrent || upstream?.() === true;
                  } catch {
                    return false;
                  }
                };
              },
              onUnauthorized: () => {
                assertCurrent();
                return auth.onUnauthorized?.();
              },
            },
            scopedFetch
          )
        : scopedFetch;
      return hc<CustomerTagsAppType>(baseUrl, {
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          transport(input, init).catch((error) => {
            assertCurrent();
            throw error;
          }),
      });
    },
  });
}

/** Capture an immutable attempt, not a render-time permission flag or later credentials. */
function guard(
  client: CustomerTagsClient,
  opening: CustomerTagOpening,
  isCurrent: CurrentOpening,
  signal?: AbortSignal
) {
  const { workspaceId, userId, memberId, customerId, sessionId } = opening;
  const live = () =>
    !signal?.aborted &&
    opening.client === client &&
    Boolean(sessionId) &&
    opening.workspaceId === workspaceId &&
    opening.userId === userId &&
    opening.memberId === memberId &&
    opening.customerId === customerId &&
    opening.sessionId === sessionId &&
    isCurrent(opening);
  const assertCurrent = () => {
    if (!live()) throw new CustomerTagOpeningRetiredError();
  };
  assertCurrent();
  if (![workspaceId, userId, memberId, customerId].every((id) => uuid.safeParse(id).success))
    throw new Error('Invalid customer tag opening.');
  const options = {
    headers: { [CUSTOMER_TAG_MEMBER_HEADER]: memberId, [CUSTOMER_TAG_USER_HEADER]: userId },
    init: { signal, cache: 'no-store' as const },
  };
  return { workspaceId, userId, memberId, customerId, live, assertCurrent, options };
}

type Guard = ReturnType<typeof guard>;
type TypedResponse = { status: number; ok: boolean; json(): Promise<unknown> };

/** Check before and after body decoding; a retired body cannot become data for another actor. */
async function responseBody(response: TypedResponse, attempt: Guard): Promise<unknown> {
  const retired = (): never => {
    if ([401, 403, 404].includes(response.status))
      throw new ApiError(response.status, 'unknown_error', 'Request failed');
    throw new CustomerTagOpeningRetiredError();
  };
  if (!attempt.live()) retired();
  if (!response.ok) {
    try {
      const error = await toApiError(response);
      if (!attempt.live()) retired();
      throw error;
    } catch (error) {
      if (!attempt.live()) retired();
      throw error;
    }
  }
  if (response.status !== 200) throw new Error('Unexpected customer tag response.');
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    if (!attempt.live()) retired();
    throw new Error('Invalid customer tag response.');
  }
  attempt.assertCurrent();
  return body;
}

/** Server attestation must match all ids before the host may use any returned tag. */
function assertActor(actor: CustomerTagActor, attempt: Guard) {
  attempt.assertCurrent();
  if (
    actor.workspaceId !== attempt.workspaceId ||
    actor.memberId !== attempt.memberId ||
    actor.userId !== attempt.userId
  )
    throw new Error('Unexpected customer tag actor.');
}

/** Read suggestions for the current customer editor; never put a tag name into the URL. */
export async function readWorkspaceTagPage(
  client: CustomerTagsClient,
  opening: CustomerTagOpening,
  isCurrent: CurrentOpening,
  cursor?: string,
  signal?: AbortSignal
): Promise<WorkspaceTagPage> {
  const attempt = guard(client, opening, isCurrent, signal);
  const query = customerTagPageQuerySchema.parse({ cursor });
  const response = await client
    .request(attempt.assertCurrent)
    .api.workspaces[':workspaceId'].inbox['customer-tags'].$get(
      { param: { workspaceId: attempt.workspaceId }, query },
      attempt.options
    );
  const result = workspaceTagPageSchema.parse(await responseBody(response, attempt));
  assertActor(result.actor, attempt);
  return result;
}

/** Read one versioned assigned-tag page, retaining the same exact editor opening for pagination. */
export async function readCustomerTagPage(
  client: CustomerTagsClient,
  opening: CustomerTagOpening,
  isCurrent: CurrentOpening,
  cursor?: string,
  signal?: AbortSignal
): Promise<CustomerTagPage> {
  const attempt = guard(client, opening, isCurrent, signal);
  const query = customerTagPageQuerySchema.parse({ cursor });
  const response = await client
    .request(attempt.assertCurrent)
    .api.workspaces[':workspaceId'].inbox.customers[':customerId'].tags.$get(
      { param: { workspaceId: attempt.workspaceId, customerId: attempt.customerId }, query },
      attempt.options
    );
  const result = customerTagPageSchema.parse(await responseBody(response, attempt));
  assertActor(result.actor, attempt);
  if (result.customerId !== attempt.customerId)
    throw new Error('Unexpected customer tag customer.');
  return result;
}

/** A mutation response must attest the exact requested association and resulting revision. */
function assertMutation(
  result: CustomerTagMutation,
  attempt: Guard,
  version: number,
  state: 'linked' | 'unlinked'
) {
  assertActor(result.actor, attempt);
  if (
    result.customerId !== attempt.customerId ||
    result.state !== state ||
    result.customerVersion !== version + (result.changed ? 1 : 0)
  )
    throw new Error('Unexpected customer tag outcome.');
}

/** One explicit, versioned add; no automatic retry or inference from equality after uncertainty. */
export async function addCustomerTagLink(
  client: CustomerTagsClient,
  opening: CustomerTagOpening,
  isCurrent: CurrentOpening,
  input: AddCustomerTagInput,
  signal?: AbortSignal
): Promise<CustomerTagMutation> {
  const attempt = guard(client, opening, isCurrent, signal);
  const json = addCustomerTagInputSchema.parse(input);
  const response = await client
    .request(attempt.assertCurrent)
    .api.workspaces[':workspaceId'].inbox.customers[':customerId'].tags.$post(
      { param: { workspaceId: attempt.workspaceId, customerId: attempt.customerId }, json },
      attempt.options
    );
  const result = customerTagMutationSchema.parse(await responseBody(response, attempt));
  assertMutation(result, attempt, json.expectedCustomerVersion, 'linked');
  if (
    json.tag.kind === 'existing'
      ? result.tag.id !== json.tag.tagId
      : canonicalCustomerTagName(result.tag.name) !== canonicalCustomerTagName(json.tag.name)
  )
    throw new Error('Unexpected linked tag.');
  return result;
}

/** Remove only an association from the exact customer version. This never deletes a workspace tag. */
export async function removeCustomerTagLink(
  client: CustomerTagsClient,
  opening: CustomerTagOpening,
  isCurrent: CurrentOpening,
  tagId: string,
  input: RemoveCustomerTagInput,
  signal?: AbortSignal
): Promise<CustomerTagMutation> {
  const attempt = guard(client, opening, isCurrent, signal);
  const id = uuid.parse(tagId);
  const json = removeCustomerTagInputSchema.parse(input);
  const response = await client
    .request(attempt.assertCurrent)
    .api.workspaces[':workspaceId'].inbox.customers[':customerId'].tags[':tagId'].$delete(
      {
        param: { workspaceId: attempt.workspaceId, customerId: attempt.customerId, tagId: id },
        json,
      },
      attempt.options
    );
  const result = customerTagMutationSchema.parse(await responseBody(response, attempt));
  assertMutation(result, attempt, json.expectedCustomerVersion, 'unlinked');
  if (result.tag.id !== id) throw new Error('Unexpected removed tag.');
  return result;
}
