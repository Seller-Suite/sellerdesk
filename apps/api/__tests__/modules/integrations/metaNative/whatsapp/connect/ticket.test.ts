import {
  createConnectTicket,
  hashConnectTicket,
} from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/ticket';
import { CONNECT_TICKET_PATTERN } from '@repo/contracts';

describe('connect ticket', () => {
  it('creates a 43 character base64url ticket that the contract accepts', () => {
    expect(createConnectTicket()).toMatch(CONNECT_TICKET_PATTERN);
  });

  it('never repeats across many tickets', () => {
    const tickets = new Set(Array.from({ length: 500 }, () => createConnectTicket()));
    expect(tickets.size).toBe(500);
  });

  it('hashes to a stable SHA-256 hex digest that does not contain the ticket', () => {
    const ticket = createConnectTicket();
    const hash = hashConnectTicket(ticket);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashConnectTicket(ticket)).toBe(hash);
    expect(hash).not.toContain(ticket);
    expect(hashConnectTicket(createConnectTicket())).not.toBe(hash);
  });
});
