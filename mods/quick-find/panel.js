import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, run, home, theme, settings, props, closeOverlay, shared, setShared, checking } from "herdr";
import { fileIcon } from "./filetype.js";

const KICK = 48;
const RETRIES = 4;
const DROP = 6;
const FADE = { duration: 160, easing: "ease-out" };
const SPRING = { response: 320, damping: 0.78, epsilon: 0.5 };
const LIST_LIMIT = 300;
const FILE_CAP = 20000;
const MATCH_CAP = 500;
const RECENT_MAX = 30;
const H = { head: 26, file: 36, group: 36, match: 30 };

const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p) => (p.lastIndexOf("/") > 0 ? p.slice(0, p.lastIndexOf("/")) : "");
const join = (root, rel) => (root.endsWith("/") ? root + rel : `${root}/${rel}`);
const alpha = (c, a) => (/^#[0-9a-f]{6}$/i.test(c) ? c + a : c);
const selectable = (r) => r && (r.kind === "file" || r.kind === "match");

function matchIn(q, s, from) {
  const sub = s.indexOf(q, from);
  if (sub >= 0) return Array.from({ length: q.length }, (_, i) => sub + i);
  const pos = [];
  let i = from;
  for (const ch of q) {
    i = s.indexOf(ch, i);
    if (i < 0) return null;
    pos.push(i);
    i++;
  }
  return pos;
}

function bonus(pos, s, from) {
  let b = 0;
  for (let i = 0; i < pos.length; i++) {
    const p = pos[i];
    if (i > 0 && p === pos[i - 1] + 1) b += 6;
    const prev = p > from ? s[p - 1] : "/";
    if (p === from) b += 20;
    else if ("/_-. ".includes(prev)) b += 8;
  }
  return b;
}

function fuzzy(q, lower) {
  const nameStart = lower.lastIndexOf("/") + 1;
  if (!q.includes("/")) {
    const inName = matchIn(q, lower, nameStart);
    if (inName) return { score: 10000 + bonus(inName, lower, nameStart) - (lower.length - nameStart) * 2, pos: inName };
  }
  const inPath = matchIn(q, lower, 0);
  if (inPath) return { score: bonus(inPath, lower, 0) - lower.length, pos: inPath };
  return null;
}

function runs(text, pos, offset) {
  const out = [];
  let cur = null;
  for (let i = 0; i < text.length; i++) {
    const on = pos.has(i + offset);
    if (cur && cur.on === on) cur.text += text[i];
    else out.push((cur = { on, text: text[i] }));
  }
  return out;
}

function ranges(text, re) {
  const out = [];
  if (!re) return out;
  re.lastIndex = 0;
  let m;
  while (out.length < 20 && (m = re.exec(text))) {
    if (m[0] === "") { re.lastIndex++; continue; }
    out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

function splitRuns(text, rs) {
  const out = [];
  let at = 0;
  for (const [a, b] of rs) {
    if (a > at) out.push({ on: false, text: text.slice(at, a) });
    out.push({ on: true, text: text.slice(a, b) });
    at = b;
  }
  if (at < text.length) out.push({ on: false, text: text.slice(at) });
  return out;
}

async function resolveRoot() {
  const sp = spaces().find((s) => s.active) ?? null;
  const on = sp?.machine ?? null;
  const f = focused();
  const cwd = f?.cwd ?? panes().find((p) => p.focused && p.cwd)?.cwd ?? sp?.folder ?? home();
  try {
    const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on, timeout: 8000 });
    const top = r.stdout.trim();
    if (r.code === 0 && top) return { root: top, on, repo: true };
  } catch {}
  return { root: cwd, on, repo: false };
}

async function listFiles(ctx) {
  const { root, on, repo } = ctx;
  let r;
  if (repo) r = await exec("git", ["-c", "core.quotepath=false", "ls-files", "-co", "--exclude-standard"], { cwd: root, on, timeout: 30000 });
  else r = await exec("sh", ["-c", `find . -type f -not -path '*/.git/*' -not -path '*/node_modules/*' | head -n ${FILE_CAP}`], { cwd: root, on, timeout: 30000 });
  return r.stdout.split("\n").map((l) => (l.startsWith("./") ? l.slice(2) : l)).filter(Boolean).slice(0, FILE_CAP);
}

export function openFile({ abs, on, line, column, split }) {
  const sp = spaces().find((s) => s.active);
  const extra = {};
  if (line) extra.line = line;
  if (column) extra.column = column;
  if (split) {
    const f = focused();
    const args = { direction: "right", mod: "file-view", props: { file: abs, on, ...extra } };
    if (f?.pane) args.pane = f.pane;
    run("pane.split", args);
    return;
  }
  if (!sp) return;
  const key = JSON.stringify([on, abs]);
  const known = (shared("file-view.tabs") ?? {})[key];
  if (known && sp.tabs.some((t) => t.id === known)) {
    run("tab.select", { id: known });
    if (line) setShared("file-view.goto", { file: abs, on, line, column: column ?? null, at: Date.now() });
    return;
  }
  run("tab.new", { name: baseName(abs), space: sp.id, mod: "file-view", props: { file: abs, on, ...extra } });
}

export function makePanel(defaultMode) {
  return class QuickPanel extends View {
    init(_p, cx) {
      const p = props() ?? {};
      this.mode = p.mode === "find" || p.mode === "open" ? p.mode : defaultMode;
      this.find = this.mode === "find";
      this.ctx = null;
      this.files = [];
      this.lower = [];
      this.loading = true;
      this.error = null;
      this.rows = [];
      this.total = 0;
      this.at = -1;
      this.caseSensitive = false;
      this.regex = false;
      this.searching = false;
      this.capped = false;
      this.matchCount = 0;
      this.fileCount = 0;
      this.qseq = 0;
      this.gen = 0;
      this.opening = false;
      this.highlight = null;
      this.input = InputState.new({ placeholder: this.find ? "Find in project" : "Open Quickly", value: typeof p.query === "string" ? p.query : "" });
      this.input.on("change", (_e, cx) => this.changed(cx));
      this.input.on("submit", (e, cx) => this.activate(this.at, !!(e?.secondary || e?.shift), cx));
      this.input.focus();
      cx.timer.after(250, () => this.input.focus());
      cx.timer.after(700, () => this.input.focus());
      this.handle = cx.focus_handle();
      this.scroll = ScrollHandle.new();
      if (checking()) return;
      this.entering = true;
      this.drawn = false;
      cx.spawn(async (cx) => {
        for (let i = 0; i < RETRIES; i++) {
          await cx.sleep(KICK);
          if (this.drawn) break;
        }
        this.entering = false;
        cx.notify();
      });
      cx.spawn(async (cx) => {
        try {
          this.ctx = await resolveRoot();
          if (!this.find) this.files = await listFiles(this.ctx);
          this.lower = this.files.map((f) => f.toLowerCase());
        } catch (err) {
          this.error = String(err?.message ?? err);
        }
        this.loading = false;
        this.changed(cx, true);
        cx.notify();
      });
    }

    async close(_cx) {
      this.gen++;
      this.input.release();
      this.scroll.release();
    }

    recents() {
      if (!this.ctx) return [];
      const all = shared("quick-open.recent") ?? {};
      return all[`${this.ctx.on ?? ""}|${this.ctx.root}`] ?? [];
    }

    remember(rel) {
      const key = `${this.ctx.on ?? ""}|${this.ctx.root}`;
      const all = { ...(shared("quick-open.recent") ?? {}) };
      all[key] = [rel, ...(all[key] ?? []).filter((x) => x !== rel)].slice(0, RECENT_MAX);
      setShared("quick-open.recent", all);
    }

    changed(cx, immediate) {
      if (this.find) {
        const n = ++this.qseq;
        if (!this.input.value().trim()) {
          this.gen++;
          this.rows = [];
          this.at = -1;
          this.searching = false;
          this.error = null;
          cx.notify();
          return;
        }
        if (immediate) return this.search(cx);
        cx.timer.after(250, (cx) => {
          if (n === this.qseq) this.search(cx);
        });
        return;
      }
      const n = ++this.qseq;
      if (immediate || !this.input.value().trim()) {
        this.filter();
        cx.notify();
        return;
      }
      cx.timer.after(100, (cx) => {
        if (n !== this.qseq) return;
        this.filter();
        cx.notify();
      });
    }

    filter() {
      const raw = this.input.value();
      const q = raw.toLowerCase().replace(/\s+/g, "");
      const rows = [];
      if (!q) {
        const known = new Set(this.files);
        const recent = this.recents().filter((r) => known.has(r));
        const seen = new Set(recent);
        if (recent.length) rows.push({ kind: "head", text: "Recently Opened" });
        for (const rel of recent) rows.push({ kind: "file", rel, pos: new Set() });
        const rest = this.files.filter((f) => !seen.has(f));
        if (rest.length) rows.push({ kind: "head", text: recent.length ? "All Files" : "Files" });
        for (const rel of rest.slice(0, LIST_LIMIT)) rows.push({ kind: "file", rel, pos: new Set() });
        this.total = this.files.length;
      } else {
        const better = (a, b) => b.score - a.score || this.files[a.i].length - this.files[b.i].length || (this.files[a.i] < this.files[b.i] ? -1 : 1);
        const hits = [];
        let total = 0;
        for (let i = 0; i < this.files.length; i++) {
          const m = fuzzy(q, this.lower[i]);
          if (!m) continue;
          total++;
          const hit = { i, ...m };
          if (hits.length >= LIST_LIMIT && better(hit, hits[hits.length - 1]) >= 0) continue;
          let lo = 0, hi = hits.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (better(hits[mid], hit) <= 0) lo = mid + 1;
            else hi = mid;
          }
          hits.splice(lo, 0, hit);
          if (hits.length > LIST_LIMIT) hits.pop();
        }
        this.total = total;
        for (const h of hits) rows.push({ kind: "file", rel: this.files[h.i], pos: new Set(h.pos) });
      }
      this.rows = rows;
      this.at = rows.findIndex(selectable);
      this.scroll.scroll_to_item(0);
    }

    pattern(q) {
      if (!this.regex) return new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), this.caseSensitive ? "g" : "gi");
      return new RegExp(q, this.caseSensitive ? "g" : "gi");
    }

    search(cx) {
      const q = this.input.value();
      if (!this.ctx || !q.trim()) return;
      let re = null;
      try {
        re = this.pattern(q);
      } catch {
        if (this.regex) {
          this.gen++;
          this.rows = [];
          this.at = -1;
          this.searching = false;
          this.error = "Invalid regular expression";
          cx.notify();
          return;
        }
      }
      const { root, on, repo } = this.ctx;
      if (!repo && q.trim().length < 2) return;
      const gen = ++this.gen;
      this.searching = true;
      this.error = null;
      cx.notify();
      const flags = [...(this.caseSensitive ? [] : ["-i"]), this.regex ? "-E" : "-F", "-e", q];
      const script = repo
        ? `git -c core.quotepath=false grep -n -I --column "$@" 2>/dev/null | head -n ${MATCH_CAP + 1} | cut -c1-600`
        : `grep -rnI --exclude-dir=.git --exclude-dir=node_modules "$@" . 2>/dev/null | head -n ${MATCH_CAP + 1} | cut -c1-600`;
      cx.spawn(async (cx) => {
        let out = "";
        let failed = null;
        try {
          const r = await exec("sh", ["-c", script, "sh", ...flags], { cwd: root, on, timeout: 25000 });
          out = r.stdout;
        } catch (err) {
          failed = String(err?.message ?? err);
        }
        if (gen !== this.gen) return;
        this.searching = false;
        this.highlight = re;
        this.error = failed;
        this.build(out, repo, re);
        cx.notify();
      });
    }

    build(out, repo, re) {
      const lines = out.split("\n").filter(Boolean);
      this.capped = lines.length > MATCH_CAP;
      const rx = repo ? /^(.*?):(\d+):(\d+):(.*)$/ : /^(.*?):(\d+):(.*)$/;
      const groups = new Map();
      let n = 0;
      for (const l of lines.slice(0, MATCH_CAP)) {
        const m = rx.exec(l);
        if (!m) continue;
        const file = m[1].startsWith("./") ? m[1].slice(2) : m[1];
        const line = Number(m[2]);
        const raw = repo ? m[4] : m[3];
        let column = repo ? Number(m[3]) : 1;
        let text = raw.replace(/^\s+/, "");
        let rs = ranges(text, re);
        if (!repo && rs.length) column = raw.length - text.length + rs[0][0] + 1;
        if (rs.length && rs[0][0] > 50) {
          const cut = rs[0][0] - 30;
          text = "…" + text.slice(cut);
          rs = ranges(text, re);
        }
        text = text.slice(0, 260);
        rs = rs.filter(([a]) => a < 260).map(([a, b]) => [a, Math.min(b, 260)]);
        if (!groups.has(file)) groups.set(file, []);
        groups.get(file).push({ kind: "match", file, line, column, segs: splitRuns(text, rs) });
        n++;
      }
      const rows = [];
      for (const [file, ms] of groups) {
        rows.push({ kind: "group", file, count: ms.length });
        rows.push(...ms);
      }
      this.rows = rows;
      this.matchCount = n;
      this.fileCount = groups.size;
      this.at = rows.findIndex(selectable);
      this.scroll.scroll_to_item(0);
    }

    activate(index, split, cx) {
      const r = this.rows[index];
      if (!r || this.opening || !this.ctx) return;
      this.opening = true;
      const { root, on } = this.ctx;
      const rel = r.kind === "file" ? r.rel : r.file;
      this.remember(rel);
      const target = { abs: join(root, rel), on, split };
      if (r.kind === "match") {
        target.line = r.line;
        target.column = r.column;
      }
      closeOverlay(props().overlay);
      openFile(target);
    }

    move(step, cx) {
      const idx = this.rows.map((r, i) => (selectable(r) ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) return;
      const cur = idx.indexOf(this.at);
      const next = idx[(cur + step + idx.length) % idx.length];
      this.at = next;
      let reveal = next;
      if (this.rows[next - 1]?.kind === "group" || this.rows[next - 1]?.kind === "head") reveal = next - 1;
      this.scroll.scroll_to_item(reveal);
      cx.notify();
    }

    toggle(name, cx) {
      this[name] = !this[name];
      if (this.input.value().trim()) this.search(cx);
      this.input.focus();
      cx.notify();
    }

    icon(t, name, size) {
      return h_flex().size(size).flex_none().justify_center().items_center().child(image(fileIcon(name)).size(14).flex_none().opacity(0.8));
    }

    spans(t, runsList, sel, mono) {
      return runsList.map((s, i) => {
        const d = div().flex_none().whitespace_nowrap().child(s.text);
        if (!s.on) return d;
        if (this.find) return d.font_semibold().rounded(3).bg(alpha(sel ? t.accent_foreground : t.accent, "40"));
        return d.font_semibold().text_color(sel ? t.accent_foreground : t.accent);
      });
    }

    fileRow(t, r, i) {
      const sel = i === this.at;
      const name = baseName(r.rel);
      const dir = dirName(r.rel);
      const nameStart = r.rel.length - name.length;
      const nameRuns = runs(name, r.pos, nameStart);
      const dirRuns = dir ? runs(dir, r.pos, 0) : [];
      return h_flex().id(`qo-${i}`).flex_none().h(H.file).mx(6).px(10).gap(10).items_center().rounded(8).cursor_pointer()
        .when(sel, (el) => el.bg(t.accent))
        .when(!sel, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((e) => this.activate(i, !!(e?.modifiers?.platform || e?.modifiers?.shift), null))
        .child(this.icon(t, name, 16))
        .child(h_flex().flex_none().max_w(320).overflow_hidden().text_size(13.5).font_medium().text_color(sel ? t.accent_foreground : t.foreground).children(this.spans(t, nameRuns, sel)))
        .child(h_flex().flex_1().min_w(0).overflow_hidden().text_size(12).text_color(sel ? alpha(t.accent_foreground, "b3") : t.dim).children(this.spans(t, dirRuns, sel)));
    }

    groupRow(t, r, i) {
      const name = baseName(r.file);
      const dir = dirName(r.file);
      return h_flex().id(`qg-${i}`).flex_none().h(H.group).mx(6).mt(i === 0 ? 0 : 4).px(10).gap(8).items_center().rounded(8).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((e) => this.activate(i + 1, !!(e?.modifiers?.platform || e?.modifiers?.shift), null))
        .child(this.icon(t, name, 16))
        .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(dir))
        .child(div().flex_none().min_w(20).h(18).px(6).rounded_full().bg(t.raised).flex().items_center().justify_center().text_size(11).text_color(t.dim).child(String(r.count)));
    }

    matchRow(t, r, i) {
      const sel = i === this.at;
      return h_flex().id(`qm-${i}`).flex_none().h(H.match).mx(6).pl(30).pr(10).gap(10).items_center().rounded(8).cursor_pointer()
        .when(sel, (el) => el.bg(t.accent))
        .when(!sel, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((e) => this.activate(i, !!(e?.modifiers?.platform || e?.modifiers?.shift), null))
        .child(div().flex_none().w(34).text_right().text_size(11.5).text_color(sel ? alpha(t.accent_foreground, "b3") : t.dim).child(String(r.line)))
        .child(h_flex().flex_1().min_w(0).overflow_hidden().font_family(settings().font_family).text_size(12).text_color(sel ? t.accent_foreground : t.foreground).children(this.spans(t, r.segs, sel)));
    }

    headRow(t, r) {
      return div().flex_none().h(H.head).px(16).pt(8).text_size(11).font_semibold().text_color(t.dim).child(r.text.toUpperCase());
    }

    toggleButton(t, id, label, on, tip, name) {
      return div().id(id).flex_none().h(22).px(7).rounded_full().flex().items_center().justify_center().cursor_pointer().text_size(12).font_semibold().tooltip(tip)
        .when(on, (el) => el.bg(t.selected).text_color(t.foreground))
        .when(!on, (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => this.toggle(name, cx))
        .child(label);
    }

    status() {
      if (this.loading) return this.find ? "Locating project…" : "Indexing files…";
      if (this.error) return this.error;
      const where = this.ctx ? baseName(this.ctx.root) || this.ctx.root : "";
      if (!this.find) return `${this.total.toLocaleString()} file${this.total === 1 ? "" : "s"} in ${where}`;
      if (!this.input.value().trim()) return `in ${where}`;
      if (this.searching) return "Searching…";
      if (!this.matchCount) return "No Results";
      const base = `${this.matchCount} result${this.matchCount === 1 ? "" : "s"} in ${this.fileCount} file${this.fileCount === 1 ? "" : "s"}`;
      return this.capped ? `${base} · limited to the first ${MATCH_CAP}, refine your search` : base;
    }

    render(cx) {
      const t = theme();
      if (this.entering) this.drawn = true;
      const rows = this.rows;
      const hasQuery = this.input.value().trim().length > 0;
      const empty = rows.length === 0;
      let listH = 0;
      if (this.find) listH = hasQuery && !empty ? 440 : 0;
      else listH = empty ? 0 : Math.min(340, 12 + rows.slice(0, 10).reduce((a, r) => a + H[r.kind], 0));
      const message = !empty ? null : this.loading ? (this.find ? "" : "Indexing files…") : this.error ?? (this.find ? (hasQuery ? (this.searching ? "Searching…" : "No Results") : null) : "No Results");
      return v_flex().id("quick-panel").track_focus(this.handle).relative().top(this.entering ? -DROP : 0).opacity(this.entering ? 0 : 1).spring("top", SPRING).transition("opacity", FADE).w_full().bg(t.popover).rounded(14).border_1().border_color(t.border).overflow_hidden().shadow_lg().text_size(13).text_color(t.foreground)
        .on_key_down((e, cx) => {
          const k = e.key;
          if (k === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); return; }
          if (k === "down" || (k === "n" && e.modifiers.control)) this.move(1, cx);
          else if (k === "up" || (k === "p" && e.modifiers.control)) this.move(-1, cx);
          else if (k === "enter" && (e.modifiers.platform || e.modifiers.shift)) this.activate(this.at, true, cx);
          else return;
          cx.stop_propagation();
        })
        .child(h_flex().flex_none().h(44).px(16).gap(10).items_center()
          .child(svg("mods/workspace-chrome/search.svg").size(18).flex_none().text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(17).text_color(t.foreground))
          .when(this.find, (el) => el
            .child(this.toggleButton(t, "qo-case", "Aa", this.caseSensitive, "Match case", "caseSensitive"))
            .child(this.toggleButton(t, "qo-regex", ".*", this.regex, "Regular expression", "regex"))))
        .when(listH > 0 || message, (el) => el.child(div().flex_none().h(1).bg(t.border)))
        .when(listH > 0, (el) => el.child(
          v_flex().id("qo-list").flex_none().h(listH).py(6).overflow_y_scroll().track_scroll(this.scroll)
            .children(rows.map((r, i) => (r.kind === "head" ? this.headRow(t, r) : r.kind === "group" ? this.groupRow(t, r, i) : r.kind === "match" ? this.matchRow(t, r, i) : this.fileRow(t, r, i))))))
        .when(listH === 0 && message, (el) => el.child(div().flex_none().h(64).flex().items_center().justify_center().text_size(13).text_color(this.error ? t.blocked : t.dim).child(message)))
        .child(div().flex_none().h(1).bg(t.border))
        .child(h_flex().flex_none().h(28).px(16).gap(12).items_center().text_size(11).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(this.status()))
          .child(div().flex_none().child("↩ Open"))
          .child(div().flex_none().child("⇧↩ Open to the Right")));
    }
  };
}
