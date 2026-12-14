import { div } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { checking, exec, focused, panes, props, readTextFile, run, settings, setShared, shared, watchFolder, window } from "herdr";
import { LITERAL, READ } from "./git.js";

const rowHeight = size => Math.ceil(size * 1.8);
const charWidth = size => size * 0.64;
const untab = text => text.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));
const alpha = (color, hex) => color.slice(0, 7) + hex;
const tone = (t, kind) => (kind === "-" ? t.blocked : kind === "+" ? t.done : null);
const MODE_KEY = "my-git.diffmode";

function plainLine(kind, number, text) {
  return { kind, number, len: text.length, spans: [[text || " ", false]] };
}

function pairSpans(a, b) {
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

function parseDiff(lines) {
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

export class DiffView {
  constructor(diff, cx) {
    this.d = diff;
    this.split = [];
    this.flat = [];
    this.adding = 0;
    this.deleting = 0;
    this.single = false;
    this.longest = 0;
    this.gutterChars = 4;
    this.note = "Loading diff…";
    this.loading = false;
    this.named = null;
    this.raw = null;
    this.stale = false;
    this.watching = null;
    this.alive = true;
    this.load(cx);
    if (checking()) return;
    if (!this.syncName()) {
      let checks = 0;
      const task = cx.timer.every(400, () => {
        if (this.syncName() || !this.alive || ++checks >= 75) task.cancel();
      });
      this.nameTask = task;
    }
    if (this.d.commit) return;
    this.pollTask = cx.timer.every(15000, cx => {
      if (window()?.visible === false) return;
      this.stale = false;
      this.load(cx);
    });
    this.startWatch(cx);
  }

  release() {
    this.alive = false;
    this.nameTask?.cancel();
    this.pollTask?.cancel();
    this.watching?.cancel();
    this.watching = null;
  }

  startWatch(cx) {
    const d = this.d;
    if (d.on || !d.root) return;
    const file = `${d.root}/${d.path}`;
    const cut = file.lastIndexOf("/");
    const dir = cut > 0 ? file.slice(0, cut) : d.root;
    cx.spawn(async cx => {
      try {
        while (this.alive) {
          const pending = watchFolder(dir);
          this.watching = pending;
          const paths = await pending;
          if (!this.alive) return;
          if (!paths.some(p => p === file || p === dir)) continue;
          if (window()?.visible === false) this.stale = true;
          else this.load(cx);
        }
      } catch {
        this.watching = null;
      }
    });
  }

  ownPane() {
    const id = props()?.pane;
    if (id) return id;
    const f = focused();
    const mine = panes().filter(p => p.mod === "my-git");
    if (f?.pane && mine.some(p => p.pane === f.pane)) return f.pane;
    const inTab = mine.filter(p => p.tab === f?.tab);
    return inTab.length === 1 ? inTab[0].pane : null;
  }

  syncName() {
    const own = this.ownPane();
    const name = `${this.d.path} (${this.d.commit ? this.d.commit.slice(0, 7) : "diff"})`;
    if (checking()) return true;
    if ((this.tries ?? 0) >= 12) return true;
    if (!own) return false;
    if (panes().find(p => p.pane === own)?.name === name) return true;
    this.tries = (this.tries ?? 0) + 1;
    run("pane.rename", { pane: own, name });
    return false;
  }

  load(cx) {
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    this.again = false;
    const d = this.d;
    cx.spawn(async cx => {
      let changed = true;
      try {
        let lines, key;
        if (d.untracked) {
          const text = await readTextFile(`${d.root}/${d.path}`, { on: d.on }).catch(() => null);
          key = text === null ? "\0unreadable" : text;
          if (text === null) lines = null, this.note = "Cannot preview this file";
          else if (text.includes("\0")) lines = null, this.note = "Binary file";
          else {
            const body = text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 3000);
            lines = [`@@ -0,0 +1,${body.length} @@`, ...body.map(l => `+${l}`)];
          }
        } else if (d.commit) {
          const args = [...READ, LITERAL, "show", "--format=", "-m", "--first-parent", "--no-ext-diff", "--no-textconv", "--no-color", d.commit, "--", d.path];
          const r = await exec("git", args, { cwd: d.root, on: d.on });
          if (r.code !== 0) throw new Error(r.stderr);
          key = r.stdout;
          const all = r.stdout.replace(/\n$/, "").split("\n");
          const first = all.findIndex(l => l.startsWith("@@"));
          if (first < 0) lines = null, this.note = r.stdout.includes("Binary files") ? "Binary file changed" : "No textual changes";
          else lines = all.slice(first).slice(0, 5000);
        } else {
          const args = [...READ, "diff", ...(d.staged ? ["--cached"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", d.path];
          const r = await exec("git", args, { cwd: d.root, on: d.on });
          if (r.code !== 0) throw new Error(r.stderr);
          key = r.stdout;
          const all = r.stdout.replace(/\n$/, "").split("\n");
          const first = all.findIndex(l => l.startsWith("@@"));
          if (first < 0) lines = null, this.note = r.stdout.includes("Binary files") ? "Binary file changed" : "No changes";
          else lines = all.slice(first).slice(0, 5000);
        }
        if (key === this.raw) {
          changed = false;
          return;
        }
        this.raw = key;
        const parsed = parseDiff((lines ?? []).map(l => (l.length > 4000 ? l.slice(0, 4000) : l)));
        this.split = parsed.split;
        this.flat = parsed.flat;
        this.adding = parsed.adding;
        this.deleting = parsed.deleting;
        this.single = parsed.single;
        let longest = 0, top = 0;
        for (const r of parsed.flat) {
          if (r.kind !== "line") continue;
          longest = Math.max(longest, r.line.len);
          top = Math.max(top, r.old ?? 0, r.next ?? 0);
        }
        this.longest = longest;
        this.gutterChars = Math.max(3, String(top).length);
      } catch (e) {
        const msg = String(e?.message ?? e).trim().split("\n")[0];
        changed = !(this.raw === "\0error" && this.note === msg);
        this.raw = "\0error";
        this.split = [];
        this.flat = [];
        this.adding = 0;
        this.deleting = 0;
        this.note = msg;
      } finally {
        this.loading = false;
        if (this.alive && this.again) this.load(cx);
        if (changed) cx.notify();
      }
    });
  }

  gutter(number, size) {
    const width = Math.ceil(this.gutterChars * charWidth(size)) + 12;
    return div().w(width).h_full().flex_none().flex().items_center().justify_end().px(6).text_color(this.t.dim)
      .child(number === null || number === undefined ? "" : String(number));
  }

  code(line, size) {
    const color = tone(this.t, line.kind);
    return h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden().whitespace_nowrap().px(6)
      .children(line.spans.map(([text, strong]) =>
        div().flex_none().when(strong && color, el => el.bg(alpha(color, "55"))).child(text)));
  }

  half(line, size, right) {
    const t = this.t;
    const base = h_flex().flex_1().min_w(0).h_full().overflow_hidden().when(right, el => el.border_l(1).border_color(t.border));
    if (!line) return base.bg(t.hover);
    const color = tone(t, line.kind);
    return base
      .when(color, el => el.bg(alpha(color, "22")))
      .child(div().w(2).h_full().flex_none().when(color, el => el.bg(color)))
      .child(this.gutter(line.number, size))
      .child(this.code(line, size));
  }

  banner(text, height, header) {
    const t = this.t;
    return h_flex().w_full().h(height).flex_none().px(12).items_center().overflow_hidden().whitespace_nowrap()
      .when(header, el => el.bg(t.raised)).text_color(t.dim).child(text);
  }

  splitRow(row, size) {
    const height = rowHeight(size);
    if (row.kind !== "pair") return this.banner(row.text, height, row.kind === "@");
    return h_flex().w_full().h(height).flex_none().child(this.half(row.l, size, false)).child(this.half(row.r, size, true));
  }

  flatRow(row, size) {
    const height = rowHeight(size);
    if (row.kind !== "line") return this.banner(row.text, height, row.kind === "@");
    const color = tone(this.t, row.line.kind);
    const both = !this.single;
    return h_flex().w_full().h(height).flex_none()
      .when(color, el => el.bg(alpha(color, "22")))
      .child(div().w(2).h_full().flex_none().when(color, el => el.bg(color)))
      .when(both || row.line.kind === "-", el => el.child(this.gutter(row.old, size)))
      .when(both || row.line.kind === "+", el => el.child(this.gutter(row.next, size)))
      .child(this.code(row.line, size));
  }

  segment(t) {
    const mode = this.mode();
    const item = (id, label) => h_flex().id(`git-diff-mode-${id}`).h(20).px(10).items_center().justify_center().rounded(8)
      .text_size(11).cursor_pointer().flex_none()
      .when(mode === id, el => el.bg(t.selected).text_color(t.foreground).font_semibold())
      .when(mode !== id, el => el.text_color(t.muted).hover(s => s.bg(t.hover)))
      .on_click(() => {
        localStorage.setItem("diffmode", id);
        setShared(MODE_KEY, id);
      })
      .child(label);
    return h_flex().flex_none().p(2).gap(2).rounded(10).bg(t.raised).border(1).border_color(t.border)
      .child(item("split", "Side by Side"))
      .child(item("unified", "Unified"));
  }

  mode() {
    const stored = shared(MODE_KEY) ?? localStorage.getItem("diffmode");
    return stored === "unified" ? "unified" : "split";
  }

  render(t) {
    this.t = t;
    const s = settings(), size = s.font_size ?? 13;
    this.syncName();
    const unified = this.mode() === "unified" || this.single;
    const rows = unified ? this.flat : this.split;
    const gutter = Math.ceil(this.gutterChars * charWidth(size)) * 2 + 40;
    const head = h_flex().h(34).flex_none().px(14).gap(10).items_center().border_b(1).border_color(t.border)
      .child(this.segment(t))
      .when(this.adding > 0, el => el.child(div().flex_none().text_size(11).text_color(t.done).child(`+${this.adding}`)))
      .when(this.deleting > 0, el => el.child(div().flex_none().text_size(11).text_color(t.blocked).child(`−${this.deleting}`)))
      .child(div().flex_1())
      .child(div().flex_none().text_size(11).text_color(t.dim).child(this.d.commit ? this.d.commit.slice(0, 7) : this.d.staged ? "staged" : this.d.untracked ? "untracked" : "unstaged"));
    const list = v_virtual_list(unified ? "git-diff-flat" : "git-diff-split", rows.length, rowHeight(size), i => String(i),
      range => rows.slice(range.start, range.end).map(row => (unified ? this.flatRow(row, size) : this.splitRow(row, size)))).size_full();
    const body = unified
      ? div().id("git-diff-x").size_full().overflow_x_scrollbar()
        .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + gutter + 20)).h_full().child(list))
      : list;
    return v_flex().id("git-diff").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .child(head)
      .child(div().flex_1().min_h(0).relative().font_family(s.font_family ?? "JetBrains Mono").text_size(size)
        .child(body)
        .child(Scrollbar.vertical(unified ? "git-diff-flat" : "git-diff-split").viewport_from_layout().absolute().inset_0())
        .when(rows.length === 0, el => el.child(div().absolute().top(8).left(14).text_size(12).text_color(t.dim).child(this.note))));
  }
}
