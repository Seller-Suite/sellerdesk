import type {
  AgentCallOptions,
  AgentProviderTransport,
  AgentTransportRequest,
} from '../../src/modules/aiAgent/types';

/** A recorded transport call: the request as received and a JSON copy taken before the transport could change it. */
export type SyntheticTransportCall = {
  request: AgentTransportRequest;
  snapshot: string;
  signal: AbortSignal;
};

export type SyntheticTransport = AgentProviderTransport & {
  calls: SyntheticTransportCall[];
};

/**
 * Builds an in-process transport that never touches a network, a credential or a model. The handler decides
 * the answer for each call, so a test can answer, refuse, fail, hang or answer late and ignore cancellation.
 */
export function createSyntheticTransport(
  handler: (
    request: AgentTransportRequest,
    options: AgentCallOptions,
    callNumber: number
  ) => unknown | Promise<unknown>
): SyntheticTransport {
  const calls: SyntheticTransportCall[] = [];
  return {
    calls,
    async send(request, options) {
      calls.push({ request, snapshot: JSON.stringify(request), signal: options.signal });
      return handler(request, options, calls.length);
    },
  };
}

/** A transport answer that proposes the given action. */
export function proposalAnswer(proposal: unknown) {
  return { outcome: 'proposal', proposal };
}

/** A promise that never settles, standing for a provider that stops answering. */
export function never(): Promise<never> {
  return new Promise<never>(() => undefined);
}
