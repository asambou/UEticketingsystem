"""Reads the Unique Energy invoice workbook (one sheet per document) and
writes the SQL that imports it into migration 008's tables.

The output holds customer data: write it outside the repository and never
commit it. The workbook itself is not read from or written to the repository.

Usage: python3 -I invoices_from_workbook.py WORKBOOK.xlsx OUTPUT.sql [REPORT.json]
       python3 -I invoices_from_workbook.py --repair WORKBOOK.xlsx REPAIR.sql

Imported documents keep the workbook's numbers and the totals as the
workbook computed them (status issued, legacy). Anything the reader could
not interpret cleanly is listed in the report and in each document's
legacy_source.warnings.
"""
import datetime
import json
import re
import sys
import uuid

import openpyxl

NS = uuid.UUID('6f1c6c1e-3a52-4a8f-9a55-2b1d0e7d1c01')
KINDS = {
    'PROFORMA INVOICE': 'proforma', 'QUOTATION': 'proforma', 'FINANCIAL OFFER': 'proforma',
    'INVOICE': 'invoice', 'PRO BONO INVOICE': 'invoice', 'RECEIPT': 'receipt',
}


def text(v):
    if v is None:
        return ''
    return re.sub(r'\s+', ' ', str(v).replace('\xa0', ' ')).strip()


def num(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(text(v).replace(',', ''))
    except ValueError:
        return None


def day(v):
    if isinstance(v, datetime.datetime):
        return v.date().isoformat()
    if isinstance(v, datetime.date):
        return v.isoformat()
    return None


def norm(label):
    return re.sub(r'[^a-z0-9%]', '', label.lower())


def read_sheet(ws, wf):
    warnings = []
    grid = {}
    for row in ws.iter_rows():
        for c in row:
            if c.value is not None and text(c.value) != '':
                grid[(c.row, c.column)] = c.value

    def right_of(r, c):
        for cc in range(c + 1, c + 6):
            if (r, cc) in grid:
                return grid[(r, cc)]
        return None

    # Item header: the row holding Quantity (some sheets mislabel Description).
    hdr = next(((r, c) for (r, c), v in sorted(grid.items()) if norm(text(v)).startswith('quantity') or norm(text(v)) == 'qty'), None)
    if not hdr:
        return None, ['no item table']
    hr = hdr[0]
    cols = {}
    for (r, c), v in grid.items():
        if r != hr:
            continue
        h = norm(text(v))
        if h.startswith('quantity') or h == 'qty':
            cols['qty'] = c
        elif h.startswith('price') or h.startswith('unitprice'):
            cols['price'] = c
            m = re.search(r'(gmd|usd|eur|dalasi|euro|dollar)', h)
            cols['currency'] = {'dalasi': 'GMD', 'euro': 'EUR', 'dollar': 'USD'}.get(m.group(1), m.group(1).upper()) if m else None
        elif h.startswith('total') or h.startswith('amount'):
            cols['total'] = c
    qc = cols.get('qty')
    if 'price' not in cols or 'total' not in cols:
        return None, ['item table has no price or total column']
    dc, ic = qc - 1, qc - 2
    if text(grid.get((hr, dc))).lower() != 'description':
        warnings.append('item table header reads %r over the description column' % text(grid.get((hr, dc))))

    # Title: first known heading above the item table.
    title_row, original_title = None, ''
    for (r, c), v in sorted(grid.items()):
        if r >= hr:
            break
        t = text(v).upper()
        if c == 2 and t in KINDS:
            title_row, original_title = r, t
            break
    kind = KINDS.get(original_title)

    # Labelled fields to the right of their label, above the item table.
    fields = {}
    names = {'customerno': 'customer_code', 'invoiceno': 'number', 'receiptno': 'number', 'date': 'date',
             'terms': 'terms', 'vatno': 'vat_no', 'tin': 'vat_no', 'tinno': 'vat_no'}
    label_cells = set()
    for (r, c), v in sorted(grid.items()):
        if r >= hr or isinstance(v, (int, float, datetime.date)):
            continue
        key = names.get(norm(text(v)))
        if key and key not in fields:
            fields[key] = right_of(r, c)
            label_cells.add((r, c))
            label_cells.update((r, cc) for cc in range(c + 1, c + 6) if (r, cc) in grid and grid[(r, cc)] is fields[key])

    # Customer block and job title: column B text between the heading and the table.
    start = (title_row or 13) + 1
    block = [(r, text(grid[(r, 2)])) for r in range(start, hr) if (r, 2) in grid and (r, 2) not in label_cells]
    block = [(r, t) for r, t in block if t and not t.upper() in KINDS]
    # The customer block is the first run of consecutive rows; it ends at the
    # first blank row. Below it sit the job title and, in many sheets, a
    # leftover template line "Tell: ..." that is not the customer's.
    phone_label = r'^(tell?|telephone|phone|mob(ile)?)\b\.?\s*:?\s*'
    is_phone = lambda t: re.match(phone_label, t, re.I) or re.fullmatch(r'[0-9 /+-]{7,}', t)
    run_end = 0
    while run_end + 1 < len(block) and block[run_end + 1][0] == block[run_end][0] + 1:
        run_end += 1
    below = [(r, t) for r, t in block[run_end + 1:] if not re.match(phone_label, t, re.I)] if block else []
    block = block[:run_end + 1]
    job = ''
    heads = [i for i, (_, t) in enumerate(block) if re.match(r'^(PRO ?FORMA?|INVOICE|QUOTATION|RECEIPT|FINANCIAL OFFER|PRO BONO)\b', t, re.I)]
    looks_like_job = lambda r, t: (re.match(r'^(PRO ?FORMA?|PRFORMA|INVOICE|QUOTATION|RECEIPT|FINANCIAL OFFER|PRO BONO|MONTHLY|QUARTERLY)\b', t, re.I)
                                    or (t.upper() == t and len(t) > 25) or r >= hr - 3)
    # A phone line right after the job title is the template's, not the customer's.
    while len(block) > 2 and re.match(phone_label, block[-1][1], re.I) and looks_like_job(*block[-2]):
        block = block[:-1]
    if below:
        job = below[-1][1]
    elif heads and heads[-1] > 0:
        job = block[heads[-1]][1]
        block = block[:heads[-1]] + block[heads[-1] + 1:]
    elif len(block) > 1 and looks_like_job(*block[-1]):
        job = block[-1][1]
        block = block[:-1]
    elif len(block) == 1 and looks_like_job(*block[0]) and len(block[0][1]) > 40:
        # Only a job title, no customer written on the sheet.
        job = block[0][1]
        block = []
    cust_lines = [t for _, t in block]
    name = cust_lines[0].rstrip(', ') if cust_lines else ''
    phone = ' / '.join(re.sub(phone_label, '', t, flags=re.I) for t in cust_lines[1:] if is_phone(t))
    email = ' '.join(t for t in cust_lines[1:] if '@' in t and ' ' not in t)
    address = '\n'.join(t for t in cust_lines[1:] if not is_phone(t) and t != email)
    if not kind:
        heading = job.upper()
        kind = 'proforma' if re.search(r'PROFORM|QUOT|OFFER', heading) else 'invoice' if 'INVOICE' in heading else 'proforma'
        warnings.append('no document heading; imported as %s from the job title' % ('an invoice' if kind == 'invoice' else 'a proforma invoice'))
    if not name:
        warnings.append('no customer name')
        name = ws.title

    # Lines, then totals, then notes until "Prepared by".
    lines, extras, notes, prepared, valid = [], [], [], '', ''
    r = hr + 1
    in_items = True
    while r <= ws.max_row:
        row = {c: v for (rr, c), v in grid.items() if rr == r}
        r += 1
        if not row:
            continue
        labels = [text(v) for c, v in sorted(row.items()) if isinstance(v, str)]
        joined = ' '.join(labels).lower()
        if 'prepared by' in joined:
            prepared = text(next((v for c, v in sorted(row.items()) if c > min(c2 for c2, v2 in row.items() if 'prepared by' in text(v2).lower())), ''))
            continue
        if re.search(r'valid until|price validity|validity', joined):
            v = next((v for c, v in sorted(row.items()) if not (isinstance(v, str) and re.search(r'valid', v, re.I))), '')
            valid = day(v) or text(v)
            continue
        if 'signature' in joined or 'powering the energy' in joined:
            continue
        q, p, t = num(row.get(qc)), num(row.get(cols['price'])), num(row.get(cols['total']))
        lab = next((text(v) for c, v in sorted(row.items()) if isinstance(v, str) and c < cols['total']
                    and re.search(r'sub ?total|vat|total|discount|grand|balance|paid|advance|amount due', v, re.I)), '')
        desc = text(row.get(dc))
        if in_items and q is not None and (desc or text(row.get(ic))):
            lines.append({'item_code': text(row.get(ic)), 'description': desc or text(row.get(ic)), 'quantity': q,
                          'unit_price': p if p is not None else 0, 'line_total': t if t is not None else round(q * (p or 0), 2)})
            if p is None or t is None:
                warnings.append('line %r has no price or total' % desc)
            continue
        if lab and t is not None:
            in_items = False
            extras.append((lab, t))
            continue
        if in_items and desc and q is None and t is None and not lab:
            # Heading or note inside the item table: keep it as a zero line.
            lines.append({'item_code': text(row.get(ic)), 'description': desc, 'quantity': 0, 'unit_price': 0, 'line_total': 0})
            continue
        in_items = False
        note = ' '.join(text(v) if not isinstance(v, (datetime.date, datetime.datetime)) else day(v) for c, v in sorted(row.items()))
        if note:
            notes.append(note)

    # Totals as the workbook shows them.
    def find(pattern, last=False):
        hits = [(k, v) for k, v in extras if re.search(pattern, k, re.I)]
        return hits[-1] if last and hits else hits[0] if hits else (None, None)
    pos = lambda k: next(i for i, (kk, _) in enumerate(extras) if kk == k)
    vat_label, vat = find(r'\bvat\b(?!\s*no)')
    disc_label, disc = find(r'discount')
    _, sub = find(r'sub ?total')
    if sub is None:
        # Some sheets label the pre-VAT amount "Total" and the final one "Total Due".
        k, v = find(r'^total$')
        first_adj = min([pos(x) for x in (vat_label, disc_label) if x] or [10 ** 6])
        if k and pos(k) < first_adj:
            sub = v
    total_hits = [i for i, (k, _) in enumerate(extras) if re.search(r'total due|due total|grand total|amount due|^total$', k, re.I)]
    total = extras[total_hits[-1]][1] if total_hits else None
    if total_hits and vat_label and total_hits[-1] < pos(vat_label):
        total = None
    if sub is None and total is not None and not vat_label and not disc_label:
        sub = total
    line_sum = round(sum(l['line_total'] for l in lines), 2)
    if sub is None:
        sub = line_sum
    if abs(line_sum - sub) > 0.01:
        warnings.append('lines add up to %.2f but the workbook sub total is %.2f' % (line_sum, sub))
    vat_rate = 0.0
    if vat_label:
        m = re.search(r'(\d+(?:\.\d+)?)\s*%', vat_label)
        vat_rate = float(m.group(1)) if m else (round(vat / (sub - (disc or 0)) * 100, 2) if vat and sub else 0)
    discount_kind, discount_value = 'none', 0.0
    if disc_label:
        m = re.search(r'(\d+(?:\.\d+)?)\s*%', disc_label)
        if m:
            discount_kind, discount_value = 'percent', float(m.group(1))
            disc = round(sub * discount_value / 100, 2) if disc is None or disc > sub else disc
        else:
            discount_kind, discount_value = 'amount', abs(disc or 0)
        disc = abs(disc or 0)
    if total is None:
        total = round(sub - (disc or 0) + (vat or 0), 2)
        if vat or disc:
            warnings.append('no total row; total calculated')
    if abs(sub - (disc or 0) + (vat or 0) - total) > 0.05:
        warnings.append('workbook total %.2f differs from sub total less discount plus VAT (%.2f)' % (total, sub - (disc or 0) + (vat or 0)))

    number = text(fields.get('number'))
    if not number:
        warnings.append('no document number')
        number = 'NO-NUMBER ' + ws.title[:28]
    issue = day(fields.get('date'))
    if not issue:
        warnings.append('no date')
    terms_field = fields.get('terms')
    terms_text = '' if terms_field is None else (text(terms_field) if not isinstance(terms_field, (int, float)) else '')
    terms = '\n'.join([t for t in [('Terms: ' + terms_text) if terms_text else ''] + notes if t])
    bank = False

    doc = {
        'id': str(uuid.uuid5(NS, ws.title)), 'kind': kind, 'number': number[:40],
        'customer': {'code': text(fields.get('customer_code')), 'name': name[:200], 'address': address[:500],
                     'phone': phone[:80], 'email': email[:200], 'vat_no': text(fields.get('vat_no'))[:60]},
        'title': job[:300], 'issue_date': issue, 'valid_until': valid[:60] if isinstance(valid, str) else valid,
        'currency': cols.get('currency') or 'GMD', 'vat_rate': vat_rate,
        'discount_kind': discount_kind, 'discount_value': discount_value, 'terms': terms[:4000],
        'show_bank_details': bank,
        'subtotal': round(sub, 2), 'discount_amount': round(disc or 0, 2), 'vat_amount': round(vat or 0, 2), 'total': round(total, 2),
        'prepared_by_name': prepared or 'Unknown',
        'lines': lines,
        'legacy_source': {'sheet': ws.title, 'heading': original_title, 'excel': [[k, v] for k, v in extras],
                          'warnings': warnings},
    }
    if not cols.get('currency'):
        warnings.append('currency not in the price header; GMD assumed')
    if doc['valid_until'] and len(str(doc['valid_until'])) > 60:
        doc['valid_until'] = str(doc['valid_until'])[:60]
    return doc, warnings


def lit(v):
    if v is None:
        return 'null'
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return repr(round(v, 6))
    if isinstance(v, (dict, list)):
        v = json.dumps(v, ensure_ascii=False, default=str)
        return "'" + v.replace("'", "''") + "'::jsonb"
    return "'" + str(v).replace("'", "''") + "'"


def repair(src, out):
    """SQL that corrects customer details and job titles of imported documents
    in place, after a reader fix. Amounts, numbers and lines are not touched."""
    wb = openpyxl.load_workbook(src, data_only=True)
    docs = [d for d in (read_sheet(ws, None)[0] for ws in wb.worksheets) if d]
    customers = {}
    for d in docs:
        c = d['customer']
        key = (c['code'].lower(), c['name'].lower())
        if key not in customers:
            customers[key] = dict(c, id=str(uuid.uuid5(NS, 'customer|%s|%s' % key)))
        else:
            for f in ('address', 'phone', 'email', 'vat_no'):
                if not customers[key][f] and c[f]:
                    customers[key][f] = c[f]
        d['customer_id'] = customers[key]['id']
    cust_json = json.dumps(list(customers.values()), ensure_ascii=False).replace("'", "''")
    doc_json = json.dumps([{'id': d['id'], 'customer_id': d['customer_id'], 'customer': d['customer'], 'title': d['title'][:300]} for d in docs],
                          ensure_ascii=False).replace("'", "''")
    sql = [
        '-- Repairs customer details and job titles of imported workbook documents. Contains customer data: do not commit.',
        '-- Safe to re-run. Amounts, numbers and lines are not changed.',
        'begin;',
        "insert into public.invoice_customers(id, code, name, address, phone, email, vat_no) "
        "select x.id, x.code, x.name, x.address, x.phone, x.email, x.vat_no from jsonb_to_recordset('%s'::jsonb) "
        "as x(id uuid, code text, name text, address text, phone text, email text, vat_no text) "
        "on conflict (id) do update set address = excluded.address, phone = excluded.phone, email = excluded.email, vat_no = excluded.vat_no;" % cust_json,
        "with x as (select * from jsonb_to_recordset('%s'::jsonb) as x(id uuid, customer_id uuid, customer jsonb, title text)) "
        "update public.invoice_documents d set customer_id = x.customer_id, customer = x.customer, title = x.title "
        "from x where d.id = x.id and d.legacy and (d.customer_id, d.customer, d.title) is distinct from (x.customer_id, x.customer, x.title);" % doc_json,
        '-- Customers created by the first import that no document uses any more.',
        "delete from public.invoice_customers c where c.created_by is null and not exists (select 1 from public.invoice_documents d where d.customer_id = c.id);",
        'do $$ begin if (select count(*) from public.invoice_documents where legacy) <> %d then raise exception \'Unexpected number of imported documents. Nothing changed.\'; end if; end $$;' % len(docs),
        'commit;',
        "select count(*) as imported_documents, count(distinct customer_id) as customers_used from public.invoice_documents where legacy;",
    ]
    with open(out, 'w', encoding='utf-8') as f:
        f.write('\n'.join(sql) + '\n')
    print('repair for', len(docs), 'documents and', len(customers), 'customers written')


def main():
    if sys.argv[1] == '--repair':
        repair(sys.argv[2], sys.argv[3])
        return
    src, out = sys.argv[1], sys.argv[2]
    report_path = sys.argv[3] if len(sys.argv) > 3 else None
    wb = openpyxl.load_workbook(src, data_only=True)
    docs, report = [], []
    for ws in wb.worksheets:
        doc, warnings = read_sheet(ws, None)
        if doc is None:
            report.append({'sheet': ws.title, 'skipped': True, 'warnings': warnings})
            continue
        docs.append(doc)
        if warnings:
            report.append({'sheet': ws.title, 'number': doc['number'], 'warnings': warnings})

    customers = {}
    for d in docs:
        c = d['customer']
        key = (c['code'].lower(), c['name'].lower())
        if key not in customers:
            customers[key] = dict(c, id=str(uuid.uuid5(NS, 'customer|%s|%s' % key)))
        else:
            for f in ('address', 'phone', 'email', 'vat_no'):
                if not customers[key][f] and c[f]:
                    customers[key][f] = c[f]
        d['customer_id'] = customers[key]['id']

    sli = [int(m.group(1)) for d in docs for m in [re.match(r'^SLI2026(\d+)$', d['number'])] if m]
    rct = [int(m.group(1)) for d in docs for m in [re.match(r'^RCT2026(\d+)$', d['number'])] if m]

    o = ['-- Generated from the invoice workbook. Contains customer data: do not commit.',
         '-- Re-running is safe: documents already imported are skipped.', 'begin;',
         "do $$ begin if not exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'invoice_documents') "
         "then raise exception 'Run migration 008 first'; end if; end $$;"]
    for c in customers.values():
        o.append('insert into public.invoice_customers(id, code, name, address, phone, email, vat_no) values (%s) on conflict (id) do nothing;'
                 % ', '.join(lit(c[k]) for k in ('id', 'code', 'name', 'address', 'phone', 'email', 'vat_no')))
    cols = ['id', 'kind', 'number', 'legacy', 'status', 'customer_id', 'customer', 'title', 'issue_date', 'valid_until', 'currency',
            'vat_rate', 'discount_kind', 'discount_value', 'terms', 'show_bank_details', 'subtotal', 'discount_amount', 'vat_amount',
            'total', 'prepared_by_name', 'legacy_source']
    for d in docs:
        row = dict(d, legacy=True, status='issued', valid_until=str(d['valid_until'] or ''))
        o.append('insert into public.invoice_documents(%s) values (%s) on conflict (id) do nothing;'
                 % (', '.join(cols), ', '.join(lit(row[k]) for k in cols)))
        o.append("insert into public.invoice_events(document_id, actor_name, action, note, detail) select %s, 'Workbook import', 'imported', %s, %s "
                 "where not exists (select 1 from public.invoice_events where document_id = %s and action = 'imported');"
                 % (lit(d['id']), lit('Imported from sheet ' + d['legacy_source']['sheet']), lit({'warnings': d['legacy_source']['warnings']}), lit(d['id'])))
        for i, l in enumerate(d['lines'], 1):
            o.append('insert into public.invoice_lines(document_id, position, item_code, description, quantity, unit_price, line_total) '
                     'values (%s, %d, %s, %s, %s, %s, %s) on conflict (document_id, position) do nothing;'
                     % (lit(d['id']), i, lit(l['item_code'][:60]), lit(l['description'][:1000]), lit(l['quantity']), lit(l['unit_price']), lit(l['line_total'])))
    for series, nums in (('SLI', sli), ('RCT', rct)):
        if nums:
            o.append("insert into public.invoice_counters(series, year, last) values ('%s', 2026, %d) "
                     "on conflict (series, year) do update set last = greatest(public.invoice_counters.last, excluded.last);" % (series, max(nums)))
    o.append('do $$ begin if (select count(*) from public.invoice_documents where legacy) < %d then '
             "raise exception 'Import incomplete'; end if; end $$;" % len(docs))
    o.append('commit;')
    o.append("select count(*) as imported_documents, sum(case when jsonb_array_length(legacy_source->'warnings') > 0 then 1 else 0 end) as with_warnings "
             'from public.invoice_documents where legacy;')
    with open(out, 'w', encoding='utf-8') as f:
        f.write('\n'.join(o) + '\n')
    # The same statements in parts small enough to paste into the SQL Editor.
    # Run them in order; each is its own transaction and safe to re-run.
    head, body, tail = o[:4], o[4:-3], o[-3:]
    parts, cur, size = [], [], 0
    for stmt in body:
        if size > 180_000 and stmt.startswith('insert into public.invoice_documents'):
            parts.append(cur)
            cur, size = [], 0
        cur.append(stmt)
        size += len(stmt)
    parts.append(cur)
    for i, part in enumerate(parts, 1):
        last = i == len(parts)
        text_out = head[:1] + ['-- Part %d of %d. Run the parts in order.' % (i, len(parts))] + head[2:] + part + (tail if last else ['commit;'])
        with open(out.replace('.sql', '-part%d.sql' % i), 'w', encoding='utf-8') as f:
            f.write('\n'.join(text_out) + '\n')
    print('parts:', len(parts))
    summary = {'documents': len(docs), 'customers': len(customers), 'skipped': [r for r in report if r.get('skipped')],
               'next_numbers': {'SLI': max(sli, default=0) + 1, 'RCT': max(rct, default=0) + 1},
               'kinds': {k: sum(1 for d in docs if d['kind'] == k) for k in ('proforma', 'invoice', 'receipt')},
               'currencies': {k: sum(1 for d in docs if d['currency'] == k) for k in ('GMD', 'USD', 'EUR')},
               'warnings': [r for r in report if not r.get('skipped')]}
    if report_path:
        with open(report_path, 'w', encoding='utf-8') as f:
            json.dump(summary, f, indent=1, default=str)
    print(json.dumps({k: v for k, v in summary.items() if k != 'warnings'}, indent=1, default=str))
    print('documents with warnings:', len(summary['warnings']))


if __name__ == '__main__':
    main()
