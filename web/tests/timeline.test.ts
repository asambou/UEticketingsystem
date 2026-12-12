import { describe, expect, it } from 'vitest';
import { timeline } from '../src/pages/components';
import type { TicketEvent } from '../src/types';

describe('history of imported tickets', () => {
  it('shows an entry with no recorded time, and keeps the original workbook row', () => {
    const events: TicketEvent[] = [
      { id: 1, ticket_id: 't', at: null, actor_id: null, actor_name: 'Workbook Clerk', kind: 'update', update_type: 'Imported record', note: 'Imported record.', changes: {}, detail: { v1_index: 1 } },
      { id: 2, ticket_id: 't', at: '2026-09-01T16:16:00Z', actor_id: null, actor_name: 'Ousman Njie', kind: 'technical', update_type: 'Imported technical activity', note: 'UE-ACT-1',
        changes: {}, detail: { v1_index: 2, activity: 'Site Survey', vehicle: 'bjl:3340', v1_extra: { source_activity: { 'Vehicle No.': 'bjl:3340' } } } },
    ];
    const el = timeline(events);
    const text = el.textContent ?? '';
    expect(text).toContain('Workbook Clerk, Not recorded');
    expect(text).toContain('Original workbook record');
    expect(text).toContain('"Vehicle No.": "bjl:3340"');
    expect(text).toContain('Site Survey');
    // Newest first, in recorded order.
    expect(el.querySelectorAll('li.ev')[0].textContent).toContain('Ousman Njie');
  });
});
