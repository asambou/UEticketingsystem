import { beforeEach, describe, expect, it } from 'vitest';
import { demoBackend } from '../src/backend/demo';
import { startApp } from '../src/app';

describe('contracts and debts page', () => {
  beforeEach(() => { document.body.innerHTML = '<div id="app"></div>'; localStorage.clear(); location.hash = ''; });

  it('adds a row, updates what is paid, and keeps the history', async () => {
    const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
    const backend = demoBackend(localStorage);
    backend.switchUser('demo-sales');
    startApp(document.getElementById('app')!, backend, { demo: backend, authType: null, authError: null });
    await tick();
    location.hash = 'registers'; window.dispatchEvent(new HashChangeEvent('hashchange')); await tick(120);
    expect(document.body.textContent).toContain('NAWEC O&M spare parts');
    expect(document.body.textContent).toContain('Old debts');
    const tenders = [...document.querySelectorAll('section.register')].find((s) => s.querySelector('h2')?.textContent === 'Tenders')!;
    (([...tenders.querySelectorAll('button')].find((b) => b.textContent === 'Add row')) as HTMLButtonElement).click();
    const dlg = document.querySelector('dialog.account-dialog')!;
    (dlg.querySelector('[name=customer]') as HTMLInputElement).value = 'Ministry of Works (demo)';
    (dlg.querySelector('[name=description]') as HTMLInputElement).value = 'Road lighting';
    (dlg.querySelector('[name=amount]') as HTMLInputElement).value = '50000';
    (dlg.querySelector('form') as HTMLFormElement).requestSubmit();
    await tick(300);
    let data = (await backend.load()).sales!;
    const added = data.accounts.find((a) => a.description === 'Road lighting')!;
    expect([added.register, added.amount, added.paid]).toEqual(['tenders', 50000, 0]);
    await backend.sales.saveAccount(added.id, added.version, { ...added, paid: 20000 });
    data = (await backend.load()).sales!;
    const ev = data.accountEvents.filter((e) => e.account_id === added.id);
    expect(ev.map((e) => e.action)).toEqual(['added', 'changed']);
    expect([ev[1].before?.paid, ev[1].after?.paid]).toEqual([0, 20000]);
    await expect(backend.sales.saveAccount(added.id, added.version, { ...added, paid: 1 })).rejects.toThrow(/changed/);
    backend.switchUser('demo-tech-a');
    await expect(backend.sales.saveAccount('x', null, { ...added, description: 'y' })).rejects.toThrow(/sales report/);
  });
});
