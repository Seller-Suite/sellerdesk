import { AGENT_PROVIDER_INSTRUCTIONS, AGENT_PROVIDER_REFUSAL_SUMMARY } from './constants';
import { agentTransportResponseSchema, type AgentContext } from './contracts';
import { AgentProviderCancelledError } from './errors';
import type {
  AgentCallOptions,
  AgentProviderTransport,
  AgentTransportRequest,
  TextAgentProvider,
} from './types';

/** Builds the minimal frozen request: fixed instructions plus role and text of each turn, no ids or actor. */
export function buildAgentTransportRequest(context: AgentContext): AgentTransportRequest {
  const turns = context.history.map(({ role, text }) => Object.freeze({ role, text }));
  return Object.freeze({
    instructions: AGENT_PROVIDER_INSTRUCTIONS,
    turns: Object.freeze(turns),
  });
}

/**
 * Waits for the transport but never past cancellation. A transport that ignores the signal cannot deliver a
 * late answer, and its eventual failure is absorbed so nothing is left unhandled.
 */
function awaitUnlessCancelled<T>(pending: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) {
    return pending;
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new AgentProviderCancelledError());
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(new AgentProviderCancelledError());
        } else {
          resolve(value);
        }
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(signal.aborted ? new AgentProviderCancelledError() : error);
      }
    );
  });
}

/**
 * Adapts an injected transport to the provider port. Each call makes exactly one transport attempt and never
 * retries: after a timeout, cancellation or error the transport may already have processed the request, so a
 * second attempt could double the spend with no way to tell. A new attempt is the seller's explicit request.
 * A refusal becomes a fixed handoff, and an envelope that fails the strict schema becomes `null`, which the
 * service turns into a malformed-output handoff. The returned proposal is still untrusted: the service
 * parses it, binds it to the authorized scope and prices any draft from the catalog.
 */
export function createTransportAgentProvider(transport: AgentProviderTransport): TextAgentProvider {
  return {
    async propose(context: AgentContext, options?: AgentCallOptions): Promise<unknown> {
      const signal = options?.signal;
      if (signal?.aborted) {
        throw new AgentProviderCancelledError();
      }
      const request = buildAgentTransportRequest(context);
      const callOptions = { signal: signal ?? new AbortController().signal };
      // Dispatch runs in a microtask, which also turns a synchronous transport throw into a rejection.
      // Cancellation is checked again right here, because it can arrive after the check above and before
      // this runs, and a transport that ignores its signal would otherwise still be sent the request.
      const answer = await awaitUnlessCancelled(
        Promise.resolve().then(() => {
          if (signal?.aborted) {
            throw new AgentProviderCancelledError();
          }
          return transport.send(request, callOptions);
        }),
        signal
      );
      const envelope = agentTransportResponseSchema.safeParse(answer);
      if (!envelope.success) {
        return null;
      }
      if (envelope.data.outcome === 'refused') {
        return {
          kind: 'handoff',
          reason: 'out_of_policy',
          summary: AGENT_PROVIDER_REFUSAL_SUMMARY,
        };
      }
      return envelope.data.proposal;
    },
  };
}
