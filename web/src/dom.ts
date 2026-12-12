// Tiny element builder. Children that are strings become text nodes, so data
// from the database can never be interpreted as HTML.
type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, unknown> & { class?: string; on?: Record<string, (e: Event) => void>; dataset?: Record<string, string> };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'on') for (const [ev, fn] of Object.entries(v as Record<string, EventListener>)) el.addEventListener(ev, fn);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

export function append(el: Node, children: Child[]): void {
  for (const c of children.flat(Infinity as 1) as Child[]) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el: Element, ...children: Child[]): void {
  el.replaceChildren();
  append(el, children);
}

export function options(values: string[], selected = '', blank?: string, labels: Record<string, string> = {}): HTMLOptionElement[] {
  const out = values.map((v) => h('option', { value: v, selected: v === selected }, labels[v] ?? v));
  if (blank !== undefined) out.unshift(h('option', { value: '', selected: selected === '' }, blank));
  return out;
}

let fieldSeq = 0;
/** A labelled form control. The label is tied to the control for screen readers. */
export function field(label: string, control: HTMLElement, hint?: string, wide = false): HTMLElement {
  const id = control.id || `f${++fieldSeq}`;
  control.id = id;
  return h('div', { class: wide ? 'field wide' : 'field' },
    h('label', { for: id }, label), control, hint ? h('small', { class: 'hint' }, hint) : null);
}

export const formValues = (form: HTMLFormElement) =>
  Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v)])) as Record<string, string>;
