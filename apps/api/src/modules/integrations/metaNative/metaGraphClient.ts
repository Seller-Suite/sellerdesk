import type Redis from 'ioredis';
import { z } from 'zod';
import type { Env } from '../../../env/types';

type Scope = { workspaceId: string; channelId: string };
type Request = Scope & { token: string; id: string } & (
    | { method: 'GET'; endpoint: 'health' | 'templates' | 'metadata' }
    | { method: 'POST'; endpoint: 'messages' | 'media'; body: BodyInit }
  );
type Dependencies = {
  redis: Pick<Redis, 'eval'>;
  request: typeof fetch;
  workspaceLimit: number;
  channelLimit: number;
  timeoutMs: number;
};
const BUDGET = `
for i=1,2 do
 if tonumber(redis.call('get',KEYS[i]) or '0') >= tonumber(ARGV[i]) then return 0 end
end
for i=1,2 do
 if redis.call('incr',KEYS[i]) == 1 then redis.call('expire',KEYS[i],60) end
end
return 1`;
const RESPONSE = z.object({
  error: z
    .object({ code: z.number().int().optional(), error_subcode: z.number().int().optional() })
    .optional(),
});

// Reserve both scopes atomically on every attempt. No fallback if Redis fails.
async function reserve(deps: Dependencies, { workspaceId, channelId }: Scope) {
  const prefix = 'inbox:graph:{' + workspaceId + '}:';
  try {
    if (
      (await deps.redis.eval(
        BUDGET,
        2,
        prefix + 'workspace',
        prefix + channelId,
        deps.workspaceLimit,
        deps.channelLimit
      )) === 1
    )
      return;
  } catch {
    throw { ...failure(503, 'service_unavailable'), type: 'budget' };
  }
  throw { ...failure(429, 'rate_limited'), type: 'budget' };
}

// Never propagate response text, request headers or transport exceptions.
function failure(httpStatus: number, safeMessage: string, code?: number, subcode?: number) {
  return { httpStatus, code, subcode, type: 'graph', safeMessage };
}

// Only known read endpoints may retry. OAuth exchange is deliberately outside this surface.
export function graphClient(
  { META_GRAPH_API_VERSION: version }: Pick<Env, 'META_GRAPH_API_VERSION'>,
  deps: Dependencies
) {
  if (!version || !/^v\d+\.\d+$/.test(version)) throw failure(503, 'service_unavailable');
  return async (input: Request) => {
    if (!/^\d+$/.test(input.id) || !input.token.trim()) throw failure(422, 'validation_failed');
    const suffix = {
      health: '',
      metadata: '',
      templates: '/message_templates',
      messages: '/messages',
      media: '/media',
    }[input.endpoint];
    const url = 'https://graph.facebook.com/' + version + '/' + input.id + suffix;
    for (let attempt = 0; ; attempt++) {
      await reserve(deps, input);
      let status = 0;
      let responseError: z.infer<typeof RESPONSE>['error'];
      try {
        const response = await deps.request(url, {
          method: input.method,
          headers: { Authorization: 'Bearer ' + input.token },
          redirect: 'error',
          signal: AbortSignal.timeout(deps.timeoutMs),
          body: input.method === 'POST' ? input.body : undefined,
        });
        status = response.status;
        const data: unknown = await response.json().catch(() => undefined);
        responseError = RESPONSE.safeParse(data).data?.error;
        if (response.ok && data !== undefined && !responseError) return data;
      } catch {
        status = 0;
      }
      const code = responseError?.code;
      const transient =
        !status ||
        status >= 500 ||
        status === 408 ||
        (status >= 200 && status < 300 && !responseError);
      if (input.method === 'GET' && transient && attempt < 2) {
        await new Promise((resolve) =>
          setTimeout(resolve, 100 * 2 ** attempt + Math.random() * 100)
        );
        continue;
      }
      const safeMessage =
        status === 429 || code === 4 || code === 613
          ? 'rate_limited'
          : status === 401 || code === 190
            ? 'channel_disconnected'
            : transient
              ? input.method === 'POST'
                ? 'unknown_outcome'
                : 'provider_unavailable'
              : 'provider_rejected';
      throw failure(status, safeMessage, code, responseError?.error_subcode);
    }
  };
}
