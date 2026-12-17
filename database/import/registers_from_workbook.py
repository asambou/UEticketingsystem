"""Reads the "Weekly Sales Report" workbook and writes SQL for migration 017:
the NAWEC O&M spare parts, Monthly O&M, Tenders and Old debts sheets as rows
of public.sales_accounts, each with its running paid total.

How the sheets are read:
  * NAWEC O&M spare parts: a row's amount sits in one of AMOUNT EURO, DOLLAR,
    AMOUNT GMD (unpaid) or in the PAID column next to it (paid in full);
    that column gives the currency. STATUS PAID also means paid in full.
  * Monthly O&M: GMD amount (or paid + outstanding when it is blank), the
    euro amount beside it, and the payment received.
  * Tenders: the amount won (any week column, or total sales) and the payment.
  * Old debts: quantity, unit price, total and paid, under Commodities or Oil.

The output holds customer data: write it outside the repository, never commit it.

Usage: python3 -I registers_from_workbook.py WORKBOOK.xlsx OUTPUT.sql
Run the output after migration 017. Re-running it is safe: rows already
imported are skipped, so later changes made in the system are kept.
"""
import datetime
import sys
import uuid

import openpyxl

NS = uuid.UUID('5c0d2a77-9e43-4f1b-8b8e-2d6a4f7c9e30')


def text(v):
    return ' '.join(str(v).replace('\xa0', ' ').split()) if v is not None else ''


def num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def lit(v):
    if v is None:
        return 'null'
    if isinstance(v, (int, float)):
        return repr(round(float(v), 6))
    return "'" + str(v).replace("'", "''") + "'"


def sheet(wb, name):
    for ws in wb.worksheets:
        if ws.title.strip().lower() == name.lower():
            return ws
    raise SystemExit('Sheet not found: ' + name)


def row(title, r, register, description, amount, currency='GMD', paid=0.0, entry_date=None, reference='', customer='',
        category='', qty=None, unit_price=None, fx_amount=None, fx_currency=None, status=''):
    return ('insert into public.sales_accounts(id, register, entry_date, reference, customer, description, category, qty, unit_price, amount, '
            'currency, fx_amount, fx_currency, paid, status, note, recorded_by_name) values '
            '(%s, %s, %s, %s, %s, %s, %s, %s, %s, round(%s, 2), %s, %s, %s, round(%s, 2), %s, %s, %s) on conflict (id) do nothing;' % (
                lit(str(uuid.uuid5(NS, '%s|%d' % (title, r)))), lit(register), lit(entry_date), lit(reference), lit(customer), lit(description),
                lit(category), lit(qty), lit(unit_price), lit(amount), lit(currency), lit(fx_amount), lit(fx_currency), lit(paid or 0),
                lit(status), lit('From sheet %s, row %d' % (title, r)), lit('Workbook import')))


def nawec(wb, out):
    title = 'NAWEC O&M SPARE PARTS'
    ws = sheet(wb, title)
    # (amount column, currency, paid in full)
    cols = [(4, 'EUR', False), (5, 'EUR', True), (7, 'USD', False), (8, 'USD', True), (9, 'GMD', False), (10, 'GMD', True)]
    for r in range(3, ws.max_row + 1):
        desc, cust = text(ws.cell(r, 2).value), text(ws.cell(r, 3).value)
        if not desc or not cust:
            continue
        found = [(num(ws.cell(r, c).value), cur, full) for c, cur, full in cols if num(ws.cell(r, c).value)]
        if len(found) != 1:
            print('NAWEC row %d skipped: %d amounts' % (r, len(found)), file=sys.stderr)
            continue
        amount, cur, full = found[0]
        status = text(ws.cell(r, 12).value)
        ref = ws.cell(r, 1).value
        out.append(row(title, r, 'nawec_spares', desc, amount, cur, amount if full or status.upper() == 'PAID' else 0,
                       reference='' if ref is None else text(ref), customer=cust, status=status))


def monthly(wb, out):
    title = 'Monthly O&M.'
    ws = sheet(wb, title)
    for r in range(5, ws.max_row + 1):
        ref = text(ws.cell(r, 1).value)
        if not ref.upper().startswith('SLI'):
            continue
        eur, gmd, paid, owed = (num(ws.cell(r, c).value) for c in (4, 5, 6, 7))
        amount = gmd if gmd else (paid or 0) + (owed or 0)
        out.append(row(title, r, 'monthly_om', text(ws.cell(r, 2).value).title(), amount, 'GMD', paid or 0, reference=ref,
                       customer='NAWEC O&M', fx_amount=eur, fx_currency='EUR' if eur else None))


def tenders(wb, out):
    title = 'Tenders'
    ws = sheet(wb, title)
    for r in range(6, ws.max_row + 1):
        cust, desc = text(ws.cell(r, 2).value), text(ws.cell(r, 3).value)
        if not cust or not desc:
            continue
        weeks = [num(ws.cell(r, c).value) for c in range(5, 9)]
        amount = sum(w for w in weeks if w) or num(ws.cell(r, 9).value) or 0
        d = ws.cell(r, 1).value
        out.append(row(title, r, 'tenders', desc, amount, 'GMD', num(ws.cell(r, 10).value) or 0,
                       entry_date=d.date().isoformat() if isinstance(d, datetime.datetime) else None, customer=cust))


def old_debts(wb, out):
    title = 'OLD DEBTS - COMMODITIES & OIL'
    ws = sheet(wb, title)
    category = 'Commodities'
    for r in range(1, ws.max_row + 1):
        a = text(ws.cell(r, 1).value)
        if a.upper().startswith('OIL DEBTS'):
            category = 'Oil'
        q, p, total, paid = (num(ws.cell(r, c).value) for c in (3, 4, 5, 6))
        if not a or a.upper().startswith('TOTAL') or total is None or q is None:
            continue
        out.append(row(title, r, 'old_debts', text(ws.cell(r, 2).value) or category, total, 'GMD', paid or 0, customer=a,
                       category=category, qty=q, unit_price=p))


def main():
    src, dest = sys.argv[1], sys.argv[2]
    wb = openpyxl.load_workbook(src, data_only=True)
    rows = []
    for read in (nawec, monthly, tenders, old_debts):
        read(wb, rows)
    sql = ['-- Generated from the Weekly Sales Report workbook. Contains customer data: do not commit.', 'begin;',
           "do $$ begin if to_regclass('public.sales_accounts') is null then raise exception 'Run migration 017 first'; end if; end $$;"]
    sql += rows
    sql.append("insert into public.sales_account_events(account_id, by_name, action, after) "
               "select a.id, 'Workbook import', 'added', public._account_figures(a) from public.sales_accounts a "
               "where a.recorded_by_name = 'Workbook import' and not exists (select 1 from public.sales_account_events e where e.account_id = a.id);")
    sql.append("select register, count(*) as rows, string_agg(distinct currency, ', ') as currencies from public.sales_accounts "
               "where recorded_by_name = 'Workbook import' group by register order by register;")
    sql.append('commit;')
    with open(dest, 'w', encoding='utf-8') as f:
        f.write('\n'.join(sql) + '\n')
    print('rows:', len(rows))


if __name__ == '__main__':
    main()
