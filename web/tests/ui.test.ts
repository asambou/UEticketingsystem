// Renders the real app on the demo backend and walks the main flows.
import { beforeEach, describe, expect, it } from 'vitest';
import { startApp } from '../src/app';
import { demoBackend } from '../src/backend/demo';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const text = () => document.body.textContent ?? '';

describe('app on the demo backend', () => {
  let backend: ReturnType<typeof demoBackend>;
  beforeEach(async () => {
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    location.hash = '';
    backend = demoBackend(localStorage);
    startApp(document.getElementById('app')!, backend, { demo: backend, authType: null, authError: null });
    await tick();
  });

  it('shows the pipeline, the real initials and the Unique Group name', () => {
    expect(document.querySelectorAll('.pipe-seg').length).toBeGreaterThan(3);
    expect(document.querySelector('.who .avatar')?.textContent).toBe('DO');
    expect(text()).toContain('Unique Group');
    expect(text()).not.toMatch(/Energy/);
  });

  it('filters the ticket list from a pipeline stage', async () => {
    (document.querySelector('.pipe-seg.s-escalated') as HTMLButtonElement).click();
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await tick();
    const rows = document.querySelectorAll('table.tickets tbody tr');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('Changeover switch fault');
  });

  it('creates a ticket from the New ticket form and lists it', async () => {
    (document.querySelector('.top-actions button.primary') as HTMLButtonElement).click();
    const form = document.querySelector('dialog form') as HTMLFormElement;
    const set = (name: string, v: string) => { (form.elements.namedItem(name) as HTMLInputElement).value = v; };
    set('title', 'Borehole pump trips'); set('customer', 'Test Farm'); set('location', 'Sukuta'); set('description', 'Trips at start-up');
    form.requestSubmit();
    await tick(60);
    expect((await backend.load()).tickets.some((t) => t.title === 'Borehole pump trips')).toBe(true);
    expect(text()).toContain('created');
  });

  it('lets finance view tickets without running them', async () => {
    backend.switchUser('demo-finance');
    await tick(500);
    expect(document.querySelector('.who')?.textContent).toContain('Finance');
    expect(document.querySelector('.top-actions button.primary')).toBeNull();
    const nav = [...document.querySelectorAll('.rail nav a')].map((a) => a.textContent).join('|');
    expect(nav).not.toContain('Customer updates');
    expect(nav).not.toContain('Site work');
    expect(document.querySelectorAll('.pipe-seg').length).toBeGreaterThan(3);
  });

  it('shows a technician only the work pages they may use', async () => {
    backend.switchUser('demo-tech-a');
    await tick(500);
    const nav = [...document.querySelectorAll('.rail nav a')].map((a) => a.textContent);
    expect(nav.join('|')).not.toContain('Customer updates');
    expect(document.querySelector('.top-actions button.primary')).toBeNull();
    location.hash = 'tech';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await tick();
    const options = [...document.querySelectorAll('#pick-tech option')].map((o) => o.textContent ?? '');
    expect(options.length).toBe(2);
    expect(options.every((o) => /Inverter shuts down|New site load/.test(o))).toBe(true);
  });
});
