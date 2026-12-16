import { beforeEach, describe, expect, it } from 'vitest';
import { demoBackend } from '../src/backend/demo';
import { ConflictError } from '../src/backend/backend';

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.get(k) ?? null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

const newTicket = { title: 'Pump fault', customer: 'Farm', phone: '', location: 'Brikama', category: 'Pump / Power Supply', priority: 'High', team: 'Technical', channel: 'Call', description: 'No water', assignee_id: 'demo-tech-a', due: '2030-01-01' };

describe('demo backend applies the database rules', () => {
  let b: ReturnType<typeof demoBackend>;
  beforeEach(() => { b = demoBackend(new MemoryStorage()); });

  it('lets an operations officer create and assign; numbers follow the server format', async () => {
    const t = await b.createTicket('new-1', newTicket);
    expect(t.status).toBe('Assigned');
    expect(t.number).toMatch(/^UE-TKT-\d{6}-\d{6}$/);
    await expect(b.createTicket('new-1', newTicket)).rejects.toThrow(/already created/);
    await expect(b.createTicket('new-2', { ...newTicket, channel: 'Not recorded' })).rejects.toThrow(/Invalid channel/);
  });

  it('limits technicians to their own tickets and allowed fields', async () => {
    const t = await b.createTicket('new-1', newTicket);
    b.switchUser('demo-tech-b');
    await expect(b.updateTicket(t.id, t.version, { status: 'In Progress' })).rejects.toThrow(/assigned technician/);
    await expect(b.addMaterial(t.id, 'Fuse', 1)).rejects.toThrow(/assigned technician/);
    await expect(b.createTicket('new-2', newTicket)).rejects.toThrow(/cannot create tickets/);
    b.switchUser('demo-tech-a');
    const n = await b.updateTicket(t.id, t.version, { status: 'In Progress' });
    expect(n.version).toBe(t.version + 1);
    await expect(b.updateTicket(t.id, n.version, { priority: 'Low' })).rejects.toThrow(/Field not allowed/);
    await expect(b.updateTicket(t.id, n.version, { status: 'Closed', resolution: 'x', satisfaction: 'Satisfied' })).rejects.toThrow(/close or cancel/);
  });

  it('rejects stale saves', async () => {
    const t = await b.createTicket('new-1', newTicket);
    await b.updateTicket(t.id, t.version, { priority: 'Low' });
    await expect(b.updateTicket(t.id, t.version, { priority: 'Critical' })).rejects.toBeInstanceOf(ConflictError);
  });

  it('enforces resolution and feedback, and records only what changed', async () => {
    const t = await b.createTicket('new-1', newTicket);
    await expect(b.updateTicket(t.id, 1, { status: 'Resolved' })).rejects.toThrow(/resolution/);
    const n = await b.updateTicket(t.id, 1, { status: 'Resolved', resolution: 'Replaced capacitor' });
    await expect(b.updateTicket(t.id, n.version, { status: 'Closed' })).rejects.toThrow(/feedback/);
    const snap = await b.load();
    const last = snap.events.filter((e) => e.ticket_id === t.id).at(-1)!;
    expect(last.changes).toEqual({ status: ['Assigned', 'Resolved'], resolution: ['', 'Replaced capacitor'] });
  });

  it('records site work as structured fields and resolves with the action taken', async () => {
    const t = await b.createTicket('new-1', newTicket);
    b.switchUser('demo-tech-a');
    await expect(b.recordTechnical(t.id, 1, { activity: 'Repair', completion: 'Completed', started: '2030-01-01T10:00', completed: '2030-01-01T09:00', vehicle: '', action: 'x', notes: '', status: 'Assigned' })).rejects.toThrow(/after the start/);
    const n = await b.recordTechnical(t.id, 1, { activity: 'Repair', completion: 'Completed', started: '2030-01-01T09:00', completed: '2030-01-01T10:00', vehicle: 'Van 2', action: 'Replaced pump relay', notes: '', status: 'Resolved - Pending Confirmation' });
    expect(n.resolution).toBe('Replaced pump relay');
    const ev = (await b.load()).events.filter((e) => e.ticket_id === t.id).at(-1)!;
    expect(ev.kind).toBe('technical');
    expect(ev.detail).toMatchObject({ vehicle: 'Van 2', activity: 'Repair' });
  });

  it('escalates from a customer update, and keeps technicians out of it', async () => {
    const t = await b.createTicket('new-1', newTicket);
    const u = { type: 'WhatsApp', contact: '220', followup: 'Yes', due: '2030-02-01', escalation: 'Yes', satisfaction: 'Not Yet Confirmed', status: 'Assigned', resolution: '', notes: 'Chased', next_action: 'Send senior tech', manager_notes: '' };
    const n = await b.recordCustomer(t.id, 1, u);
    expect(n.status).toBe('Escalated');
    expect(n.due).toBe('2030-02-01');
    b.switchUser('demo-tech-a');
    await expect(b.recordCustomer(t.id, n.version, u)).rejects.toThrow(/cannot record customer updates/);
  });

  it('only accepts catalogue materials with a positive quantity', async () => {
    const t = await b.createTicket('new-1', newTicket);
    await expect(b.addMaterial(t.id, 'Unobtainium', 1)).rejects.toThrow(/catalogue/);
    await expect(b.addMaterial(t.id, 'Fuse', 0)).rejects.toThrow(/positive/);
    await b.addMaterial(t.id, 'Fuse', 3);
    const snap = await b.load();
    expect(snap.materials.find((m) => m.ticket_id === t.id)).toMatchObject({ material: 'Fuse', qty: 3, unit: 'Unit' });
  });
});
