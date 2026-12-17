"""Reads the "Weekly Sales Report" workbook and writes SQL for migration 015:

  * cash sales rows from the Commodities, Nyamannari and Energy cash sales sheets
  * the Invoice Tracker status of each imported invoice (matched by number and
    amount), with the amount paid

The output holds customer data: write it outside the repository, never commit it.

Usage: python3 -I weekly_report_from_workbook.py WORKBOOK.xlsx OUTPUT.sql
Run the output after migration 015 and after the invoice import. Re-running
it is safe: rows already imported are skipped and statuses are set again.
"""
import datetime
import json
import sys
import uuid

import openpyxl

NS = uuid.UUID('1b9e6f0c-41a4-4c6e-9a52-3f1f2d8c7a11')
SHEETS = [('Commodities - Cash Sales', 'commodities', True), ('Nyamarri Sales', 'nyamannari', False), ('Energy Cash Sales', 'energy', True)]
# Invoice Tracker columns K..O.
STATUS_COLS = {11: 'awaiting_confirmation', 12: 'not_interested', 13: 'paid', 14: 'awaiting_payment', 15: 'pro_bono'}


def text(v):
    return ' '.join(str(v).replace('\xa0', ' ').split()) if v is not None else ''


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


def main():
    src, out = sys.argv[1], sys.argv[2]
    wb = openpyxl.load_workbook(src, data_only=True)
    sql = ['-- Generated from the Weekly Sales Report workbook. Contains customer data: do not commit.', 'begin;',
           "do $$ begin if to_regclass('public.sales_entries') is null then raise exception 'Run migration 015 first'; end if; end $$;"]
    counts = {}
    for title, line, has_customer in SHEETS:
        ws = sheet(wb, title)
        n = 0
        for r in range(1, ws.max_row + 1):
            d, b, c, q, p = (ws.cell(r, k).value for k in range(1, 6))
            if not isinstance(d, datetime.datetime) or not text(c) or not isinstance(q, (int, float)) or not isinstance(p, (int, float)) or q <= 0:
                continue
            n += 1
            sql.append('insert into public.sales_entries(id, line_key, sale_date, customer, item, qty, unit_price, amount, recorded_by_name, note) '
                       'values (%s, %s, %s, %s, %s, %s, %s, round(%s, 2), %s, %s) on conflict (id) do nothing;' % (
                           lit(str(uuid.uuid5(NS, '%s|%d' % (title, r)))), lit(line), lit(d.date().isoformat()),
                           lit(text(b) if has_customer else ''), lit(text(c)), lit(q), lit(p), lit(q * p), lit('Workbook import'),
                           lit('From sheet %s, row %d' % (title, r))))
        counts[line] = n

    ws = sheet(wb, 'Invoice Tracker.')
    statuses = []
    for r in range(8, ws.max_row + 1):
        number = text(ws.cell(r, 6).value).upper()
        amount = ws.cell(r, 7).value
        if not number.startswith('SLI') or not isinstance(amount, (int, float)):
            continue
        cols = {k: ws.cell(r, k).value for k in STATUS_COLS}
        hit = [k for k, v in cols.items() if isinstance(v, (int, float)) and v]
        if not hit:
            continue
        sent = text(ws.cell(r, 9).value).lower()
        if hit == [13, 14]:
            status, paid = 'part_paid', cols[13]
        else:
            status = STATUS_COLS[hit[0]]
            paid = cols[13] if status == 'paid' else 0
            if status == 'awaiting_confirmation' and sent == 'not sent':
                status = 'not_sent'
        statuses.append({'number': number, 'amount': amount, 'status': status, 'paid': paid})
    sql.append("create temporary table tracker_status(number text, amount numeric, status text, paid numeric) on commit drop;")
    sql.append("insert into tracker_status select x.number, x.amount, x.status, x.paid from jsonb_to_recordset(%s::jsonb) "
               "as x(number text, amount numeric, status text, paid numeric);" % lit(json.dumps(statuses)))
    # Matching: the number in either form (SLI20260101 and SLI2026101 are the same), and the tracker's
    # amount equal to the invoice total or sub total. A different amount is accepted only when the
    # number appears once in the tracker and once among the imported invoices (a revised invoice).
    norm = "(case when %s ~ '^SLI2026[0-9]+$' then 'SLI2026' || ltrim(substr(%s, 8), '0') else %s end)"
    sql.append("create temporary table doc_key on commit drop as select d.id, %s as k, d.total, d.subtotal from public.invoice_documents d where d.legacy;"
               % (norm % ('upper(d.number)', 'upper(d.number)', 'upper(d.number)')))
    sql.append("create temporary table matched on commit drop as "
               "select distinct on (d.id) d.id, t.status, t.paid, abs(d.total - t.amount) >= 1 and abs(d.subtotal - t.amount) >= 1 as amount_differs "
               "from tracker_status t join doc_key d on d.k = %s "
               "where abs(d.total - t.amount) < 1 or abs(d.subtotal - t.amount) < 1 "
               "or ((select count(*) from tracker_status t2 where %s = %s) = 1 and (select count(*) from doc_key d2 where d2.k = d.k) = 1) "
               "order by d.id, least(abs(d.total - t.amount), abs(d.subtotal - t.amount));"
               % (norm % ('t.number', 't.number', 't.number'), norm % ('t2.number', 't2.number', 't2.number'), norm % ('t.number', 't.number', 't.number')))
    sql.append("update public.invoice_documents d set workbook_status = m.status, paid_amount = least(m.paid, d.total) from matched m where d.id = m.id and d.legacy;")
    sql.append("select (select count(*) from public.sales_entries where recorded_by_name = 'Workbook import') as cash_sales_imported, "
               "(select count(*) from matched) as invoices_with_tracker_status, "
               "(select count(*) from matched where amount_differs) as matched_with_a_different_amount, "
               "(select count(*) from tracker_status) - (select count(*) from matched) as tracker_rows_not_matched;")
    sql.append('commit;')
    with open(out, 'w', encoding='utf-8') as f:
        f.write('\n'.join(sql) + '\n')
    print('cash sales rows:', counts, 'tracker statuses:', len(statuses))


if __name__ == '__main__':
    main()
