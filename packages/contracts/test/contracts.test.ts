import { describe, expect, it } from 'vitest';
import { PAYLOAD_SCHEMAS, SyncBatchRequest } from '../src/index';

describe('contracts', () => {
  it('accepts a well-formed sync batch', () => {
    const parsed = SyncBatchRequest.safeParse({
      items: [
        {
          id: crypto.randomUUID(),
          type: 'queue.checkin',
          payload: { venueId: 'v1', ticketId: 't1' },
          clientTs: Date.now(),
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects an empty batch and unknown mutation types', () => {
    expect(SyncBatchRequest.safeParse({ items: [] }).success).toBe(false);
    expect(
      SyncBatchRequest.safeParse({
        items: [{ id: crypto.randomUUID(), type: 'hack.the.planet', payload: {}, clientTs: 1 }],
      }).success,
    ).toBe(false);
  });

  it('validates per-type payloads', () => {
    expect(PAYLOAD_SCHEMAS['ticket.redeem'].safeParse({ ticketId: 't', frames: 0 }).success).toBe(false);
    expect(PAYLOAD_SCHEMAS['ticket.redeem'].safeParse({ ticketId: 't', frames: 2 }).success).toBe(true);
  });
});
