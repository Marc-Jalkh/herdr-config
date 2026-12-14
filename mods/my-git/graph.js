import { div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { checking, exec, focused, notify, panes, props, run, shared, watchFolder, window } from "herdr";
import { READ, letterColor, splitPath, tail } from "./git.js";
import { openCommitMenu } from "./popups.js";
import { sparkle } from "./spark.js";

const ROW = 26;
const LANE = 14;
const PAD = 8;
const MAX_LANES = 18;
const LIMIT = 1500;
const PALETTE = ["ansi4", "ansi2", "ansi3", "ansi5", "ansi6", "ansi1", "ansi12", "ansi10"];
const FORMAT = "--format=%H%x1f%P%x1f%D%x1f%s%x1f%an%x1f%at";

const laneX = k => PAD + k * LANE;
const shade = (t, i) => t[PALETTE[i % PALETTE.length]];

export function layoutGraph(commits) {
  const lanes = [], colors = [];
  let next = 0, widest = 0;
  const free = () => {
    let k = lanes.indexOf(null);
    if (k < 0) {
      k = lanes.length;
      lanes.push(null);
    }
    return k;
  };
  for (const c of commits) {
    const mine = [];
    for (let k = 0; k < lanes.length; k++) if (lanes[k] === c.hash) mine.push(k);
    const incoming = mine.length > 0;
    let col;
    if (incoming) col = mine[0];
    else {
      col = free();
      lanes[col] = c.hash;
      colors[col] = next++ % PALETTE.length;
    }
    const pass = [];
    for (let k = 0; k < lanes.length; k++) {
      if (lanes[k] !== null && k !== col && !mine.includes(k)) pass.push({ k, c: colors[k] });
    }
    const ins = mine.slice(1).map(k => ({ k, c: colors[k] }));
    for (const k of mine.slice(1)) lanes[k] = null;
    lanes[col] = c.parents.length ? c.parents[0] : null;
    const outs = [];
    for (const p of c.parents.slice(1)) {
      let m = lanes.indexOf(p);
      if (m < 0) {
        m = free();
        lanes[m] = p;
        colors[m] = next++ % PALETTE.length;
      }
      if (m !== col) outs.push({ k: m, c: colors[m] });
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const row = { col, color: colors[col], merge: c.parents.length > 1, top: incoming, bottom: c.parents.length > 0, pass, ins, outs };
    for (const e of [...pass, ...ins, ...outs]) widest = Math.max(widest, e.k);
    widest = Math.max(widest, col);
    c.row = row;
  }
  return widest;
}

export function parseRefs(text) {
  const refs = [];
  for (const token of text.split(", ")) {
    if (!token) continue;
    if (token === "HEAD") refs.push({ kind: "head", name: "HEAD" });
    else if (token.startsWith("HEAD -> ")) refs.push({ kind: "head", name: token.slice(8).replace(/^refs\/heads\//, "") });
    else if (token.startsWith("tag: ")) refs.push({ kind: "tag", name: token.slice(5).replace(/^refs\/tags\//, "") });
    else if (token.startsWith("refs/heads/")) refs.push({ kind: "local", name: token.slice(11) });
    else if (token.startsWith("refs/remotes/")) {
      if (!token.endsWith("/HEAD")) refs.push({ kind: "remote", name: token.slice(13) });
    }
  }
  const order = { head: 0, local: 1, tag: 2, remote: 3 };
  return refs.sort((a, b) => order[a.kind] - order[b.kind]);
}

function ago(at) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - at);
  if (s < 60) return "now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  if (d < 365) return `${Math.floor(d / 30)}mo ago`;
  return `${Math.floor(d / 365)}y ago`;
}

function stamp(at) {
  const d = new Date(at * 1000), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const wrap = (el, size) => el.w(size).flex_none();

export class GraphView {
  constructor(options, cx, locate) {
    this.o = options ?? {};
    this.locate = locate;
    this.on = this.o.on ?? null;
    this.root = null;
    this.commits = [];
    this.shown = [];
    this.index = new Map();
    this.widest = 0;
    this.flat = false;
    this.all = true;
    this.filter = "";
    this.sel = null;
    this.detail = null;
    this.pending = this.o.select ?? null;
    this.note = "Loading…";
    this.raw = null;
    this.loading = false;
    this.again = false;
    this.dirtyAt = 0;
    this.at = 0;
    this.height = 0;
    this.typing = false;
    this.copied = false;
    this.wasHidden = false;
    this.tries = 0;
    this.signalAt = shared("my-git.signal")?.at;
    this.selectAt = shared("my-git.graph.select")?.at;
    this.scroll = VirtualListScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Filter by message, author or hash" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.rebuild();
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      if (!this.sel && this.shown.length) this.select(this.shown[0].hash, cx);
      this.handle.focus();
    });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    if (checking()) return;
    this.reload(cx);
    cx.timer.every(60000, cx => this.tick(cx));
    this.nameChecks = 0;
    const task = cx.timer.every(500, () => {
      if (this.syncName() || ++this.nameChecks >= 60) task.cancel();
    });
    this.nameTask = task;
  }

  release() {
    this.nameTask?.cancel();
    this.watch?.pending?.cancel();
    this.watch = null;
    this.input.release();
    this.scroll.release();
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
    if (checking() || this.tries >= 12) return true;
    if (!this.root) return false;
    if (!this.own) {
      const candidate = this.ownPane();
      if (!candidate) return false;
      if (panes().find(p => p.pane === candidate)?.name) return true;
      this.own = candidate;
    }
    const name = `History · ${this.root.split("/").filter(Boolean).pop()}`;
    if (panes().find(p => p.pane === this.own)?.name === name) return true;
    this.tries++;
    run("pane.rename", { pane: this.own, name });
    return false;
  }

  tick(cx) {
    if (window()?.visible === false) {
      this.wasHidden = true;
      return;
    }
    if (this.loading) return;
    this.wasHidden = false;
    this.reload(cx);
  }

  schedule(cx) {
    this.dirtyAt = Date.now();
    if (this.scheduled) return;
    this.scheduled = true;
    cx.timer.after(700, cx => {
      this.scheduled = false;
      if (window()?.visible === false) {
        this.wasHidden = true;
        return;
      }
      this.reload(cx);
    });
  }

  refChange(gitdir, p) {
    if (p === gitdir) return true;
    const rel = p.startsWith(`${gitdir}/`) ? p.slice(gitdir.length + 1) : p;
    if (rel.endsWith(".lock")) return false;
    return rel === "HEAD" || rel === "packed-refs" || rel === "ORIG_HEAD" || rel === "MERGE_HEAD" || rel.startsWith("refs/");
  }

  startWatch(cx) {
    if (this.on || this.watch?.root === this.root) return;
    this.watch?.pending?.cancel();
    const watch = { root: this.root };
    this.watch = watch;
    const gitdir = `${watch.root}/.git`;
    cx.spawn(async cx => {
      try {
        while (this.watch === watch) {
          watch.pending = watchFolder(gitdir);
          const paths = await watch.pending;
          if (this.watch !== watch) return;
          if (paths.some(p => this.refChange(gitdir, p))) this.schedule(cx);
        }
      } catch {
        if (this.watch === watch) this.watch = null;
      }
    });
  }

  reload(cx) {
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    this.again = false;
    this.at = Date.now();
    this.dirtyAt = 0;
    cx.spawn(async cx => {
      let changed = false;
      try {
        if (!this.root) {
          await this.resolve(cx);
          changed = true;
        }
        if (this.root && (await this.fetch())) changed = true;
      } catch (e) {
        const note = String(e?.message ?? e).trim().split("\n")[0];
        changed = this.note !== note;
        this.note = note;
      } finally {
        this.loading = false;
        if (this.again) this.reload(cx);
        if (changed) cx.notify();
      }
    });
  }

  async resolve(cx) {
    const base = this.o.root ? { cwd: this.o.root, on: this.on } : this.locate();
    if (!base?.cwd) {
      this.note = "Not a git repository";
      return;
    }
    this.on = this.o.root ? this.on : base.on;
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: base.cwd, on: this.on }).catch(() => null);
    if (!top || top.code !== 0) {
      this.note = "Not a git repository";
      return;
    }
    this.root = top.stdout.trim();
    this.startWatch(cx);
    this.syncName();
  }

  async fetch() {
    const args = [...READ, "log", ...(this.all ? ["--all"] : []), "--topo-order", "--decorate=full", "-n", String(LIMIT), FORMAT];
    const r = await exec("git", args, { cwd: this.root, on: this.on });
    if (r.code !== 0) {
      const text = tail(r.stderr || r.stdout);
      const note = /does not have any commits/.test(text) ? "No commits yet" : text;
      const was = this.raw !== null || this.note !== note;
      this.commits = [];
      this.raw = null;
      this.rebuild();
      this.note = note;
      return was;
    }
    const key = `${this.all}|${r.stdout}`;
    if (key === this.raw) return false;
    this.raw = key;
    const commits = [];
    for (const line of r.stdout.split("\n")) {
      if (!line) continue;
      const [hash, parents, refs, subject, author, at] = line.split("\x1f");
      commits.push({ hash, parents: parents ? parents.split(" ") : [], refs: parseRefs(refs ?? ""), subject: subject ?? "", author: author ?? "", at: Number(at) || 0 });
    }
    this.widest = layoutGraph(commits);
    this.commits = commits;
    this.note = commits.length ? "" : "No commits yet";
    this.rebuild();
    if (this.pending) {
      const hit = commits.find(c => c.hash.startsWith(this.pending));
      this.pending = null;
      if (hit) this.sel = hit.hash, this.detail = null;
    }
    return true;
  }

  rebuild() {
    const q = this.filter.trim().toLowerCase();
    this.flat = q.length > 0;
    this.shown = !q ? this.commits : this.commits.filter(c => c.subject.toLowerCase().includes(q)
      || c.author.toLowerCase().includes(q) || c.hash.startsWith(q) || c.refs.some(r => r.name.toLowerCase().includes(q)));
    this.index = new Map(this.shown.map((c, i) => [c.hash, i]));
  }

  reveal(hash) {
    const i = this.index.get(hash);
    if (i === undefined) return;
    const top = this.scroll.offset().y, view = this.scroll.viewport_size().height;
    if (view <= 0) this.scroll.scroll_to_item(i, "center");
    else if (i * ROW < top) this.scroll.scroll_to_item(i, "top");
    else if ((i + 1) * ROW > top + view) this.scroll.scroll_to_item(Math.max(0, i - Math.floor(view / ROW) + 1), "top");
  }

  select(hash, cx) {
    this.sel = hash;
    this.reveal(hash);
    this.loadDetail(hash, cx);
    cx.notify();
  }

  clear(cx) {
    this.sel = null;
    this.detail = null;
    cx.notify();
  }

  move(by, cx) {
    if (!this.shown.length) return;
    const at = this.sel ? this.index.get(this.sel) : undefined;
    const i = at === undefined ? (by > 0 ? 0 : this.shown.length - 1) : Math.min(this.shown.length - 1, Math.max(0, at + by));
    this.select(this.shown[i].hash, cx);
  }

  loadDetail(hash, cx) {
    const detail = { hash, info: null, files: [], error: null };
    this.detail = detail;
    const c = { cwd: this.root, on: this.on };
    cx.spawn(async cx => {
      const g = args => exec("git", [...READ, ...args], c).catch(e => ({ code: -1, stdout: "", stderr: String(e) }));
      const [a, b] = await Promise.all([
        g(["show", "-s", "--format=%H%x1f%an <%ae>%x1f%at%x1f%P%x1f%B", hash]),
        g(["show", "--name-status", "--format=", "-m", "--first-parent", "-M", hash]),
      ]);
      if (this.detail !== detail) return;
      if (a.code !== 0) detail.error = tail(a.stderr) || "Cannot read commit";
      else {
        const [full, author, at, parents, ...rest] = a.stdout.split("\x1f");
        detail.info = { full, author, at: Number(at) || 0, parents: parents.split(" ").filter(Boolean), message: rest.join("\x1f").replace(/\s+$/, "") };
      }
      detail.files = b.code !== 0 ? [] : b.stdout.split("\n").filter(Boolean).map(l => {
        const parts = l.split("\t");
        return { letter: parts[0][0], path: parts[parts.length - 1], orig: parts.length > 2 ? parts[1] : null };
      });
      cx.notify();
    });
  }

  openFile(file) {
    const hash = this.detail?.hash ?? this.sel;
    if (!hash || !this.root) return;
    const { name } = splitPath(file.path);
    run("tab.new", {
      name: `${name} (${hash.slice(0, 7)})`,
      mod: "my-git",
      props: { diff: { root: this.root, path: file.path, commit: hash, on: this.on } },
    });
  }

  copyHash(hash, cx) {
    cx.spawn(async cx => {
      const r = await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "copy", hash]);
      if (r.code !== 0) {
        notify({ title: "Copy failed", body: tail(r.stderr), level: "error" });
        return;
      }
      this.copied = true;
      cx.notify();
      cx.timer.after(1200, cx => {
        this.copied = false;
        cx.notify();
      });
    });
  }

  cell(t, c, width) {
    const row = c.row, kids = [];
    const line = (k, top, height, color) => {
      if (k < MAX_LANES) kids.push(div().absolute().left(laneX(k) - 1).top(top).w(2).h(height).bg(shade(t, color)));
    };
    for (const p of row.pass) line(p.k, 0, ROW, p.c);
    if (row.top && row.col < MAX_LANES) line(row.col, 0, ROW / 2, row.color);
    if (row.bottom && row.col < MAX_LANES) line(row.col, ROW / 2, ROW / 2, row.color);
    for (const e of row.ins) {
      if (e.k >= MAX_LANES) continue;
      const base = div().absolute().top(0).h(ROW / 2 + 1).border_b(2).border_color(shade(t, e.c));
      if (e.k > row.col) kids.push(base.left(laneX(row.col)).w(laneX(e.k) - laneX(row.col) + 1).border_r(2).rounded_br(7));
      else kids.push(base.left(laneX(e.k) - 1).w(laneX(row.col) - laneX(e.k) + 1).border_l(2).rounded_bl(7));
    }
    for (const e of row.outs) {
      if (e.k >= MAX_LANES) continue;
      const base = div().absolute().top(ROW / 2 - 1).h(ROW / 2 + 1).border_t(2).border_color(shade(t, e.c));
      if (e.k > row.col) kids.push(base.left(laneX(row.col)).w(laneX(e.k) - laneX(row.col) + 1).border_r(2).rounded_tr(7));
      else kids.push(base.left(laneX(e.k) - 1).w(laneX(row.col) - laneX(e.k) + 1).border_l(2).rounded_tl(7));
    }
    if (row.col < MAX_LANES) {
      const color = shade(t, row.color);
      const dot = div().absolute().left(laneX(row.col) - 4.5).top(ROW / 2 - 4.5).size(9).rounded_full();
      kids.push(row.merge ? dot.bg(t.background).border_2().border_color(color) : dot.bg(color));
    }
    return div().relative().h(ROW).flex_none().w(width).children(kids);
  }

  pill(t, ref) {
    const base = div().flex_none().max_w(180).h(18).px(7).flex().items_center().rounded_full().text_size(11).truncate();
    if (ref.kind === "head") return base.border_1().border_color(t.accent).font_bold().text_color(t.foreground).bg(t.raised).child(ref.name);
    if (ref.kind === "local") return base.bg(t.selected).text_color(t.foreground).child(ref.name);
    if (ref.kind === "tag") return base.border_1().border_color(t.ansi3).text_color(t.ansi3).child(`◆ ${ref.name}`);
    return base.border_1().border_color(t.border).text_color(t.dim).child(ref.name);
  }

  row(t, c, width) {
    const sel = c.hash === this.sel;
    const shown = c.refs.slice(0, 4);
    return h_flex().w_full().h(ROW).flex_none().items_center().gap(8).pr(14).text_size(12.5)
      .when(sel, el => el.bg(t.selected))
      .when(!sel, el => el.hover(s => s.bg(t.hover)))
      .child(this.flat
        ? div().w(66).flex_none().pl(10).text_size(11).text_color(t.dim).child(c.hash.slice(0, 7))
        : this.cell(t, c, width))
      .when(shown.length > 0, el => el.child(h_flex().flex_none().gap(4).items_center()
        .children(shown.map(r => this.pill(t, r)))
        .when(c.refs.length > shown.length, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`+${c.refs.length - shown.length}`)))))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.subject))
      .child(wrap(div().truncate().text_size(11.5).text_color(t.dim).child(c.author), 130))
      .child(wrap(div().truncate().text_size(11.5).text_color(t.dim).text_right().child(ago(c.at)), 70));
  }

  button(t, id, label, action, active) {
    return div().id(id).flex_none().h(24).px(9).flex().items_center().rounded(10).border_1().border_color(t.border)
      .text_size(11.5).text_color(active ? t.foreground : t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => action(cx)).child(label);
  }

  topBar(t) {
    return h_flex().h(32).flex_none().px(10).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(div().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).flex_1().min_w(0)
        .child(Input.new(this.input).h(24).px(9).rounded(10).border_1().border_color(this.typing ? t.accent : t.border)
          .bg(t.background).text_size(12).text_color(t.foreground)))
      .child(this.button(t, "graph-scope", this.all ? "All branches" : "Current branch", cx => {
        this.all = !this.all;
        this.raw = null;
        this.reload(cx);
        cx.notify();
      }, true))
      .child(h_flex().id("graph-refresh").size(24).flex_none().items_center().justify_center().rounded(8).text_color(t.dim)
        .cursor_pointer().tooltip("Refresh").hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.reload(cx))
        .child(this.loading
          ? sparkle(t)
          : svg("mods/my-git/refresh.svg").size(14).flex_none()));
  }

  fileRow(t, file, i) {
    const { name, dir } = splitPath(file.path);
    return h_flex().id(`graph-file-${i}`).h(24).flex_none().px(6).gap(7).items_center().rounded(10).cursor_pointer()
      .hover(s => s.bg(t.hover)).on_click(() => this.openFile(file))
      .child(div().w(12).flex_none().text_size(11).font_medium().text_color(letterColor(t, file.letter)).child(file.letter))
      .child(div().min_w(0).truncate().text_size(12).child(name))
      .when(Boolean(dir), el => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir)));
  }

  details(t, height) {
    const d = this.detail;
    const info = d?.info;
    const box = v_flex().id("graph-details").h(height).flex_none().min_h(0).border_t(1).border_color(t.border).bg(t.chrome).text_size(12);
    if (!d) return box;
    if (d.error) return box.child(div().p(12).text_color(t.blocked).child(d.error));
    if (!info) return box.child(div().p(12).text_color(t.dim).child("Loading…"));
    const MAX_FILES = 400;
    const lines = info.message.split("\n");
    return box
      .child(h_flex().h(30).flex_none().px(12).gap(12).items_center().border_b(1).border_color(t.border)
        .child(h_flex().id("graph-hash").flex_none().h(22).px(6).items_center().rounded_full().cursor_pointer().text_size(11.5)
          .text_color(this.copied ? t.ansi2 : t.muted).hover(s => s.bg(t.hover)).tooltip("Copy hash")
          .on_click((_e, cx) => this.copyHash(info.full, cx))
          .child(this.copied ? "Copied" : info.full))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(info.author))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(stamp(info.at))))
      .child(h_flex().flex_1().min_h(0)
        .child(div().id("graph-message").flex_1().min_w(0).h_full().overflow_y_scrollbar().mode("hover").px(12).py(8)
          .child(v_flex().gap(2).children(lines.map(l => div().min_h(16).text_color(t.foreground).child(l || " ")))))
        .child(v_flex().id("graph-files").flex_1().min_w(0).h_full().overflow_y_scrollbar().mode("hover").border_l(1).border_color(t.border).p(6)
          .child(div().h(22).flex_none().px(6).flex().items_center().text_size(11).text_color(t.dim).child(`${d.files.length} changed file${d.files.length === 1 ? "" : "s"}`))
          .children(d.files.slice(0, MAX_FILES).map((f, i) => this.fileRow(t, f, i)))));
  }

  render(t, cx) {
    const sig = shared("my-git.signal")?.at;
    if (sig !== this.signalAt) {
      this.signalAt = sig;
      this.schedule(cx);
    }
    const pick = shared("my-git.graph.select");
    if (pick && pick.at !== this.selectAt) {
      this.selectAt = pick.at;
      this.pending = pick.hash;
      this.raw = null;
      this.schedule(cx);
    }
    if (this.pending && this.commits.length) {
      const hit = this.commits.find(c => c.hash.startsWith(this.pending));
      this.pending = null;
      if (hit) {
        this.sel = hit.hash;
        this.reveal(hit.hash);
        this.loadDetail(hit.hash, cx);
      }
    }
    if (this.sel && !this.detail && this.root) this.loadDetail(this.sel, cx);
    const width = (Math.min(this.widest, MAX_LANES - 1) + 1) * LANE + PAD * 2;
    const detailHeight = this.sel ? Math.max(120, Math.floor(this.height * 0.4)) : 0;
    const list = this.shown;
    return v_flex().id("git-graph").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const h = size.height;
        if (Math.abs(h - this.height) > 1) {
          this.height = h;
          cx.notify();
        }
      })
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.typing) {
            this.input.blur();
            this.handle.focus();
          } else this.clear(cx);
        } else if (e.key === "down") this.move(1, cx);
        else if (e.key === "up") this.move(-1, cx);
        else if (e.key === "enter" && !this.typing && this.detail?.files.length) this.openFile(this.detail.files[0]);
        else return;
        cx.stop_propagation();
      })
      .child(this.topBar(t))
      .child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("git-graph-list", list.length, ROW, i => list[i].hash,
          range => list.slice(range.start, range.end).map(c => this.row(t, c, width)))
          .track_scroll(this.scroll)
          .size_full()
          .on_item_click((hash, cx) => {
            this.handle.focus();
            this.select(hash, cx);
          })
          .on_item_secondary_click((hash, e) => {
            const c = this.index.has(hash) ? this.shown[this.index.get(hash)] : null;
            if (c) openCommitMenu({ hash: c.hash, subject: c.subject, cwd: this.root, on: this.on, inGraph: true }, e.position);
          }))
        .child(Scrollbar.vertical("git-graph-list").viewport_from_layout().absolute().inset_0())
        .when(list.length === 0, el => el.child(div().absolute().top(10).left(14).text_size(12).text_color(t.dim)
          .child(this.flat ? "No matching commits" : this.note || "Loading…"))))
      .when(this.sel !== null, el => el.child(this.details(t, detailHeight)));
  }
}
