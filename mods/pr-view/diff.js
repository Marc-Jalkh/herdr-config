import { div } from "gpui-kit";
import { h_flex } from "gpui-base";

export const rowHeight = size => Math.ceil(size * 1.8);
export const charWidth = size => size * 0.64;
export const untab = text => text.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));
export const alpha = (color, hex) => color.slice(0, 7) + hex;
export const tone = (t, kind) => (kind === "-" ? t.blocked : kind === "+" ? t.done : null);

export function plainLine(kind, number, text) {
  return { kind, number, len: text.length, spans: [[text || " ", false]] };
}

export function pairSpans(a, b) {
  let p = 0;
  const max = Math.min(a.length, b.length);
  while (p < max && a[p] === b[p]) p++;
  let s = 0;
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  if (p + s === 0) return null;
  const cut = (text) => [
    [text.slice(0, p), false],
    [text.slice(p, text.length - s), true],
    [text.slice(text.length - s), false],
  ].filter(([x]) => x.length > 0);
  return [cut(a), cut(b)];
}

export function parseDiff(lines) {
  const split = [], flat = [];
  let old = 0, next = 0, dels = [], adds = [];
  let adding = 0, deleting = 0, context = 0;
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    const l = dels.map(d => plainLine("-", d.number, d.text));
    const r = adds.map(d => plainLine("+", d.number, d.text));
    for (let i = 0; i < Math.min(dels.length, adds.length); i++) {
      const spans = pairSpans(dels[i].text, adds[i].text);
      if (spans) {
        l[i].spans = spans[0];
        r[i].spans = spans[1];
      }
    }
    for (let i = 0; i < n; i++) split.push({ kind: "pair", l: l[i] ?? null, r: r[i] ?? null });
    for (const line of l) flat.push({ kind: "line", line, old: line.number, next: null });
    for (const line of r) flat.push({ kind: "line", line, old: null, next: line.number });
    dels = [];
    adds = [];
  };
  for (const line of lines) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) {
      flush();
      old = +match[1];
      next = +match[2];
      split.push({ kind: "@", text: line });
      flat.push({ kind: "@", text: line });
      continue;
    }
    const kind = line[0];
    const text = untab(line.slice(1));
    if (kind === "-") {
      dels.push({ number: old++, text });
      deleting++;
    } else if (kind === "+") {
      adds.push({ number: next++, text });
      adding++;
    } else if (kind === " ") {
      flush();
      const l = plainLine(" ", old, text), r = plainLine(" ", next, text);
      split.push({ kind: "pair", l, r });
      flat.push({ kind: "line", line: l, old: old++, next: next++ });
      context++;
    } else {
      flush();
      split.push({ kind: "note", text: line });
      flat.push({ kind: "note", text: line });
    }
  }
  flush();
  const single = context === 0 && (adding === 0 || deleting === 0);
  return { split, flat, adding, deleting, single };
}

export function gutter(t, chars, size, number) {
  const width = Math.ceil(chars * charWidth(size)) + 12;
  return div().w(width).h_full().flex_none().flex().items_center().justify_end().px(6).text_color(t.dim)
    .child(number === null || number === undefined ? "" : String(number));
}

export function code(t, line) {
  const color = tone(t, line.kind);
  return h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden().whitespace_nowrap().px(6)
    .children(line.spans.map(([text, strong]) =>
      div().flex_none().when(strong && color, el => el.bg(alpha(color, "55"))).child(text)));
}

export function half(t, chars, size, line, right) {
  const base = h_flex().flex_1().min_w(0).h_full().overflow_hidden().when(right, el => el.border_l(1).border_color(t.border));
  if (!line) return base.bg(t.hover);
  const color = tone(t, line.kind);
  return base
    .when(color, el => el.bg(alpha(color, "22")))
    .child(div().w(2).h_full().flex_none().when(color, el => el.bg(color)))
    .child(gutter(t, chars, size, line.number))
    .child(code(t, line));
}

export function banner(t, text, height, header) {
  return h_flex().w_full().h(height).flex_none().px(12).items_center().overflow_hidden().whitespace_nowrap()
    .when(header, el => el.bg(t.raised)).text_color(t.dim).child(text);
}

export function splitRow(t, chars, row, size) {
  const height = rowHeight(size);
  if (row.kind !== "pair") return banner(t, row.text, height, row.kind === "@");
  return h_flex().w_full().h(height).flex_none()
    .child(half(t, chars, size, row.l, false))
    .child(half(t, chars, size, row.r, true));
}

export function flatRow(t, chars, single, row, size) {
  const height = rowHeight(size);
  if (row.kind !== "line") return banner(t, row.text, height, row.kind === "@");
  const color = tone(t, row.line.kind);
  const both = !single;
  return h_flex().w_full().h(height).flex_none()
    .when(color, el => el.bg(alpha(color, "22")))
    .child(div().w(2).h_full().flex_none().when(color, el => el.bg(color)))
    .when(both || row.line.kind === "-", el => el.child(gutter(t, chars, size, row.old)))
    .when(both || row.line.kind === "+", el => el.child(gutter(t, chars, size, row.next)))
    .child(code(t, row.line));
}
