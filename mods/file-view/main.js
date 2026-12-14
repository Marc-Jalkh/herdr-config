import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { panes, focused, spaces, exec, run, readTextFile, watchFolder, theme, settings, props, shared, setShared, checking, home } from "herdr";
import { sparkle } from "./spark.js";

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const LIMIT = 400000;
const SYNTAX = {
  keyword: "#fc5fa3", string: "#ffa65a", "string.escape": "#ffc387", comment: "#7f8c98", function: "#d0a8ff", type: "#5dd8ff",
  number: "#d0bf69", boolean: "#fc5fa3", constant: "#a167e6", variable: "#e3e3e8", operator: "#c7c7cc", punctuation: "#a1a1a8",
  heading: "#5dd8ff", strong: "#e3e3e8", emphasis: "#c7c7cc", code: "#ffa65a", quote: "#7f8c98", list: "#fc5fa3", link: "#5dd8ff",
};
const NAMES = {
  js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JavaScript", ts: "TypeScript", tsx: "TypeScript", mts: "TypeScript", cts: "TypeScript",
  kt: "Kotlin", kts: "Kotlin", swift: "Swift", md: "Markdown", json: "JSON", jsonc: "JSON", gradle: "Gradle", xml: "XML",
  yml: "YAML", yaml: "YAML", sh: "Shell", py: "Python", rs: "Rust",
};
const PRESS = { duration: 110, easing: "ease-out" };
const WRAP_KEY = "file-view.wrap";
const extOf = (p) => (baseName(p).includes(".") ? baseName(p).split(".").pop() : "txt");
const sep = (p) => p.lastIndexOf("/");
const baseName = (p) => p.slice(sep(p) + 1);
const indentOf = (text) => {
  const lines = text.split("\n", 200);
  let min = 0, tabs = false;
  for (const l of lines) {
    if (l.startsWith("\t")) { tabs = true; continue; }
    const m = /^ +(?=\S)/.exec(l);
    if (m && (min === 0 || m[0].length < min)) min = m[0].length;
  }
  return { tab_size: tabs || min === 4 ? 4 : 2, hard_tabs: tabs };
};
const dirName = (p) => (sep(p) > 0 ? p.slice(0, sep(p)) : sep(p) === 0 ? "/" : ".");

export default class FileView extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.file = p.file ?? null;
    this.on = p.on ?? null;
    this.lastSeq = shared("file-view.open")?.seq ?? 0;
    this.lastGoto = shared("file-view.goto")?.at ?? 0;
    this.pendingGoto = p.line ? { line: Number(p.line), column: p.column ? Number(p.column) : null } : null;
    this.registered = null;
    this.code = null;
    this.text = null;
    this.message = null;
    this.gen = 0;
    this.watching = null;
    this.named = null;
    this.lines = 0;
    this.copied = false;
    this.wrap = localStorage.getItem(WRAP_KEY) === "1";
    if (checking()) {
      this.message = "Loading file…";
      return;
    }
    this.syncName(this.ownPane());
    this.open(this.file, this.on, cx);
  }

  ownPane() {
    const id = props()?.pane;
    if (id) return id;
    const f = focused();
    const mine = panes().filter((x) => x.mod === "file-view");
    if (f?.pane && mine.some((x) => x.pane === f.pane)) return f.pane;
    const inTab = mine.filter((x) => x.tab === f?.tab);
    return inTab.length === 1 ? inTab[0].pane : null;
  }

  syncName(own) {
    if (checking() || !own || !this.file || this.named === this.file) return;
    this.named = this.file;
    run("pane.rename", { pane: own, name: baseName(this.file) });
  }

  stopWatch() {
    this.watching?.cancel();
    this.watching = null;
  }

  releaseCode() {
    this.code?.release();
    this.code = null;
  }

  open(file, on, cx) {
    this.stopWatch();
    this.releaseCode();
    this.file = file;
    this.on = on ?? null;
    this.text = null;
    this.message = file ? "Loading file…" : "No file";
    this.lines = 0;
    this.registered = null;
    const gen = ++this.gen;
    if (!file) return;
    cx.spawn(async (cx) => {
      await this.read(file, gen);
      cx.notify();
      if (gen === this.gen && !this.on) this.watch(file, gen, cx);
    });
  }

  fail(message) {
    const same = this.message === message && !this.code && this.text === null;
    this.releaseCode();
    this.text = null;
    this.message = message;
    return !same;
  }

  async read(file, gen) {
    let text;
    try {
      text = await readTextFile(file, { on: this.on });
    } catch {
      return gen === this.gen && this.fail("Cannot preview this file (binary, too large, or unreadable)");
    }
    if (gen !== this.gen) return false;
    if (text === null) return this.fail("This file is no longer available");
    if (text.includes("\0")) return this.fail("Binary file · no text preview");
    if (text === this.text && this.code) return false;
    const ext = extOf(file);
    const next = EditorState.new({
      language: LANG[ext] ?? ext,
      readonly: true,
      value: text.length > LIMIT ? text.slice(0, LIMIT) + "\n… (file truncated)" : text,
      font_family: settings().font_family,
      soft_wrap: this.wrap,
      ...indentOf(text),
      syntax: SYNTAX,
    });
    this.lines = text.split("\n").length;
    this.releaseCode();
    this.code = next;
    this.text = text;
    this.message = null;
    if (this.pendingGoto) this.applyGoto();
    return true;
  }

  applyGoto() {
    const goto = this.pendingGoto;
    this.pendingGoto = null;
    if (!goto || !this.code || this.text === null) return;
    const lines = this.text.split("\n");
    const index = Math.max(0, Math.min(goto.line - 1, lines.length - 1));
    let start = 0;
    for (let i = 0; i < index; i++) start += lines[i].length + 1;
    this.code.set_selected_range({ start, end: start + lines[index].length });
    try { this.code.focus(); } catch {}
  }

  registerTab(own) {
    if (checking() || !own || !this.file) return;
    const key = JSON.stringify([this.on ?? null, this.file]);
    if (this.registered === key) return;
    const tab = panes().find((x) => x.pane === own)?.tab;
    if (!tab) return;
    this.registered = key;
    const map = shared("file-view.tabs") ?? {};
    if (map[key] !== tab) setShared("file-view.tabs", { ...map, [key]: tab });
  }

  watch(file, gen, cx) {
    if (checking()) return;
    const dir = dirName(file);
    cx.spawn(async (cx) => {
      try {
        while (gen === this.gen) {
          const pending = watchFolder(dir);
          this.watching = pending;
          const paths = await pending;
          if (gen !== this.gen) return;
          if (paths.some((p) => p === file || p === dir)) {
            if (await this.read(file, gen)) cx.notify();
          }
        }
      } catch {
        if (gen === this.gen) this.watching = null;
      }
    });
  }

  async close(_cx) {
    this.gen++;
    this.stopWatch();
    this.releaseCode();
  }

  render(cx) {
    const own = this.ownPane();
    const req = shared("file-view.open");
    if (req && own && req.pane === own && typeof req.seq === "number" && req.seq > this.lastSeq) {
      this.lastSeq = req.seq;
      if (req.file) this.open(req.file, req.on ?? null, cx);
    }
    const goto = shared("file-view.goto");
    if (goto && typeof goto.at === "number" && goto.at > this.lastGoto && goto.file === this.file && (goto.on ?? null) === (this.on ?? null)) {
      this.lastGoto = goto.at;
      this.pendingGoto = { line: Number(goto.line), column: goto.column ? Number(goto.column) : null };
      if (this.code) cx.timer.after(0, (cx) => { this.applyGoto(); cx.notify(); });
    }
    this.syncName(own);
    this.registerTab(own);
    const t = theme();
    const file = this.file;
    const font = settings();
    const body = this.code
      ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
      : this.state(t);
    const root = v_flex().id("file-view").size_full().min_h(0).overflow_hidden().relative().bg(t.background).text_color(t.foreground).text_size(13);
    if (file) root.child(this.jumpBar(t, file));
    return root.child(body);
  }

  state(t) {
    const loading = this.message === "Loading file…";
    const label = div().text_size(13).text_color(t.muted).text_center();
    const waiting = h_flex().gap(6).items_center().text_size(12).text_color(t.dim).child(sparkle(t, t.dim)).child("Loading");
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).p(16)
      .child(svg("mods/workspace-chrome/file-text.svg").size(28).flex_none().text_color(t.dim))
      .child(loading ? waiting : label.child(this.message ?? ""));
  }

  segments(file) {
    if (this.on) return file.split("/").filter(Boolean);
    const space = spaces().find((s) => s.active)?.folder;
    const base = space ? space.replace(/\/+$/, "") : null;
    if (base && file.startsWith(base + "/")) return file.slice(base.length + 1).split("/").filter(Boolean);
    const h = home().replace(/\/+$/, "");
    if (file === h || file.startsWith(h + "/")) return ["~", ...file.slice(h.length + 1).split("/").filter(Boolean)];
    return file.split("/").filter(Boolean);
  }

  iconButton(t, id, icon, tip, on, handler) {
    return div().id(id).w(24).h(22).flex_none().rounded(8).flex().items_center().justify_center().cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover)).active((s) => s.opacity(0.55)).transition("opacity", PRESS)
      .tooltip(tip).on_click(handler)
      .child(svg(icon).size(14).flex_none().text_color(on ? t.accent : t.muted));
  }

  jumpBar(t, file) {
    const segs = this.segments(file);
    const name = segs.length ? segs[segs.length - 1] : baseName(file);
    const dirs = segs.slice(0, -1);
    const crumbs = [];
    dirs.forEach((d) => {
      crumbs.push(div().flex_none().whitespace_nowrap().text_color(t.muted).child(d));
      crumbs.push(div().flex_none().text_color(t.dim).text_size(11).child("›"));
    });
    const ext = extOf(file);
    const lang = NAMES[ext] ?? ext.toUpperCase();
    const info = this.code ? `${lang} · ${this.lines} ${this.lines === 1 ? "line" : "lines"}` : "";
    return h_flex().id("file-view-bar").h(30).w_full().flex_none().px(10).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border).text_size(12)
      .child(h_flex().flex_1().min_w(0).items_center().gap(5).overflow_hidden()
        .child(h_flex().min_w(0).flex_shrink(1).items_center().gap(5).overflow_hidden().justify_end().children(crumbs))
        .child(div().flex_none().whitespace_nowrap().font_medium().text_color(t.foreground).child(name)))
      .child(h_flex().flex_none().items_center().gap(2)
        .when(info !== "", (el) => el.child(div().flex_none().whitespace_nowrap().mr(6).text_color(t.dim).child(info)))
        .when(!!this.code, (el) => el.child(this.iconButton(t, "file-view-wrap", "mods/file-view/wrap.svg", this.wrap ? "Wrap lines: on" : "Wrap lines", this.wrap, (_e, cx) => {
          this.wrap = !this.wrap;
          localStorage.setItem(WRAP_KEY, this.wrap ? "1" : "0");
          this.code?.set_soft_wrap(this.wrap);
          cx.notify();
        })))
        .when(!this.on, (el) => el.child(this.iconButton(t, "file-view-copy", this.copied ? "mods/workspace-chrome/check.svg" : "mods/file-view/copy.svg", "Copy path", this.copied, (_e, cx) => {
          exec("sh", ["-c", "printf %s \"$1\" | pbcopy", "sh", file]).catch(() => {});
          this.copied = true;
          cx.notify();
          cx.timer.after(1200, (cx) => { this.copied = false; cx.notify(); });
        })))
        .when(!this.on, (el) => el.child(this.iconButton(t, "file-view-code", "mods/workspace-chrome/square-pen.svg", "Open in VS Code", false, () => {
          exec("code", [file]).catch(() => {});
        }))));
  }
}
