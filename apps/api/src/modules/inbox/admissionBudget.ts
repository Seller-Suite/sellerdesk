import { createHash } from 'node:crypto';
import type Redis from 'ioredis';

export type AdmissionBudget = (workspaceId: string, memberId: string) => Promise<void>;

type Options = {
  redis: Pick<Redis, 'eval'>;
  namespace: string;
  memberLimit?: number;
  workspaceLimit?: number;
};

// One hash per workspace, with a 60-second window anchored to its first admission.
// One HSET changes both counters, so concurrent requests cannot consume only one
// scope. An invalid existing key, missing TTL or malformed count fails closed.
const RESERVE = `
local exists = redis.call('EXISTS', KEYS[1])
if exists == 1 and redis.call('PTTL', KEYS[1]) < 0 then return -1 end
local function count(field)
  local raw = redis.call('HGET', KEYS[1], field)
  if not raw then return 0 end
  if not string.match(raw, '^%d+$') then return -1 end
  local value = tonumber(raw)
  if not value or value > 9007199254740991 then return -1 end
  return value
end
if exists == 1 and redis.call('HEXISTS', KEYS[1], 'workspace') == 0 then return -1 end
local workspace = count('workspace')
local member = count(ARGV[1])
if workspace < 0 or member < 0 or member > workspace then return -1 end
if workspace >= tonumber(ARGV[2]) or member >= tonumber(ARGV[3]) then return 0 end
redis.call('HSET', KEYS[1], 'workspace', string.format('%.0f', workspace + 1), ARGV[1], string.format('%.0f', member + 1))
if exists == 0 then redis.call('PEXPIRE', KEYS[1], 60000) end
return 1`;

const digest = (scope: string) => createHash('sha256').update(scope).digest('hex');
const validLimit = (value: number | undefined): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

// No numeric defaults and no fail-open path. Redis and Postgres cannot commit
// atomically; a charged but rolled-back/uncertain DB operation is conservatively
// not refunded, and a completed idempotent replay never calls this budget.
export function createAdmissionBudget({
  redis,
  namespace,
  memberLimit,
  workspaceLimit,
}: Options): AdmissionBudget {
  return async (workspaceId, memberId) => {
    if (
      !validLimit(memberLimit) ||
      !validLimit(workspaceLimit) ||
      !namespace ||
      !workspaceId ||
      !memberId
    )
      throw new Error('service_unavailable');

    let result: unknown;
    try {
      result = await redis.eval(
        RESERVE,
        1,
        `inbox:admission:${digest(JSON.stringify([namespace, workspaceId]))}`,
        `member:${digest(memberId)}`,
        workspaceLimit,
        memberLimit
      );
    } catch {
      // Never disclose a Redis error or retry an uncertain charge.
      throw new Error('service_unavailable');
    }
    if (result === 1) return;
    if (result === 0) throw new Error('rate_limited');
    throw new Error('service_unavailable');
  };
}
