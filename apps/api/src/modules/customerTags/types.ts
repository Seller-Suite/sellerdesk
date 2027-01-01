import type { CustomerTagActor, Permission } from '@repo/contracts';

export type TagRequestActor = CustomerTagActor & { permissions: readonly Permission[] };
export type TagReadRequest = { actor: TagRequestActor; cursor?: string };
export type CustomerTagReadRequest = TagReadRequest & { customerId: string };
export type TagWriteRequest = { actor: TagRequestActor; customerId: string; input: unknown };
