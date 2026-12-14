import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme, settings, window, props, layout, run, notify, shared, setShared, checking } from "herdr";
import { READ, LITERAL, must, tail, parseStatus, splitPath, letterColor, relevant, sharedStatus } from "./git.js";
import { BranchHere, BranchPicker, CommitMenu, Confirm, openBranches, openCommitMenu, openConfirm } from "./popups.js";
import { DiffView } from "./diff.js";
import { GraphView } from "./graph.js";
import { swipeHandler } from "./swipe.js";
import { Slide } from "./slide.js";
import { sparkle } from "./spark.js";

const ROW = 28;
const MAX_ROWS = 300;
const KEPT = ["root", "repo", "branch", "detached", "hasUpstream", "hasHead", "ahead", "behind", "staged", "changes", "stashes", "commits"];
const KEEP_LIMIT = 8;
const WATCHED_POLL = 60000;
const POLL = 10000;

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active);
  if (!space) return { cwd: undefined, on: null, space: undefined };
  const all = panes();
  const terminals = [];
  for (const tab of space.tabs) {
    for (const p of all) if (p.tab === tab.id && p.terminal !== null) terminals.push(p);
  }
  const cwd = terminals[0]?.cwd || terminals.find(p => p.cwd)?.cwd || space.folder;
  return { cwd, on: space.machine ?? null, space: space.id };
}

const icon = (name, size, own) => svg(`mods/${own ? "my-git" : "workspace-chrome"}/${name}.svg`).size(size).flex_none();

export default class Git extends View {
  init(_props, cx) {
    const options = props();
    if (options?.branches) { this.popup = new BranchPicker(options.branches, cx); return; }
    if (options?.commitMenu) { this.popup = new CommitMenu(options.commitMenu, cx); return; }
    if (options?.confirm) { this.popup = new Confirm(options.confirm, cx); return; }
    if (options?.branchHere) { this.popup = new BranchHere(options.branchHere, cx); return; }
    if (options?.graph) { this.popup = new GraphView(options.graph, cx, () => location()); return; }
    if (options?.diff) { this.popup = new DiffView(options.diff, cx); return; }
    this.staged = [];
    this.changes = [];
    this.stashes = [];
    this.commits = [];
    this.hovered = null;
    this.stashOpen = false;
    this.commitsOpen = false;
    this.message = "";
    this.amend = false;
    this.busy = null;
    this.typing = false;
    this.signalAt = shared("my-git.signal")?.at;
    this.cache = new Map();
    this.perSpace = new Map();
    this.slide = new Slide();
    this.fresh = 0;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Message" });
    this.input.on("change", (_e, cx) => {
      const had = Boolean(this.message.trim());
      this.message = this.input.value();
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(false, cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(5000, cx => this.tick(cx));
  }

  async close() {
    this.popup?.release?.();
    this.input?.release();
    this.context?.watch?.pending?.cancel();
  }

  locate() {
    return location();
  }

  isCollapsed() {
    return false;
  }

  ctx() {
    return { cwd: this.root, on: this.on };
  }

  isShown() {
    if (window()?.visible === false) return false;
    if (props()?.sidebar !== true) return true;
    const root = layout();
    if (findNode(root, "sidebar")?.hidden) return false;
    const nav = findNode(root, "sidebar-nav");
    if (nav && (nav.active ?? "sidebar-files") !== "sidebar-git") return false;
    return !(this.width < 160);
  }

  tick(cx) {
    if (!this.isShown()) {
      this.wasHidden = true;
      return;
    }
    this.due(cx);
  }

  due(cx) {
    if (!this.context || this.loading || this.busy) return;
    if (!this.isShown()) {
      this.wasHidden = true;
      return;
    }
    const now = Date.now();
    const poll = this.context.watch ? WATCHED_POLL : POLL;
    if (this.wasHidden) {
      this.wasHidden = false;
      if (this.dirtyAt || now - this.context.at > 5000) this.refresh(cx);
    } else if ((this.dirtyAt && now - this.dirtyAt >= 600) || now - this.context.at >= poll) this.refresh(cx);
  }

  kick(cx) {
    if (this.kicking) return;
    this.kicking = true;
    cx.spawn(async cx => {
      await cx.sleep(620);
      this.kicking = false;
      if (this.dirtyAt) this.due(cx);
    });
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.context === context && relevant(paths, root)) {
            this.dirtyAt = Date.now();
            this.kick(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  remember() {
    const context = this.context;
    if (!context?.sig || this.repo === null) return;
    const kept = { sig: context.sig };
    for (const field of KEPT) kept[field] = this[field];
    this.cache.delete(context.key);
    this.cache.set(context.key, kept);
    while (this.cache.size > KEEP_LIMIT) this.cache.delete(this.cache.keys().next().value);
  }

  visit(loc, key) {
    this.remember();
    const outgoing = this.context?.space;
    const spaceChanged = outgoing !== loc.space;
    if (this.context && spaceChanged && outgoing !== undefined) {
      this.perSpace.set(outgoing, {
        message: this.message, amend: this.amend, prefill: this.prefill, draft: this.draft,
        stashOpen: this.stashOpen, commitsOpen: this.commitsOpen,
      });
    }
    const live = new Set(spaces().map(s => s.id));
    for (const id of this.perSpace.keys()) if (!live.has(id)) this.perSpace.delete(id);
    this.context?.watch?.pending?.cancel();
    this.context = { key, cwd: loc.cwd, on: loc.on, space: loc.space, at: 0, full: false, sig: null };
    this.root = null;
    this.on = loc.on;
    this.repo = null;
    this.branch = null;
    this.detached = false;
    this.hasUpstream = false;
    this.hasHead = false;
    this.ahead = 0;
    this.behind = 0;
    this.staged = [];
    this.changes = [];
    this.stashes = [];
    this.commits = [];
    this.error = null;
    this.amend = false;
    this.prefill = null;
    this.message = "";
    this.draft = undefined;
    const saved = spaceChanged ? this.perSpace.get(loc.space) : null;
    if (spaceChanged) {
      this.stashOpen = saved?.stashOpen ?? false;
      this.commitsOpen = saved?.commitsOpen ?? false;
    }
    if (saved) {
      this.amend = saved.amend;
      this.prefill = saved.prefill;
      this.draft = saved.draft;
      this.message = saved.message;
    }
    this.input.set_value(this.message);
    this.dirtyAt = 0;
    const hit = this.cache.get(key);
    if (hit) {
      for (const field of KEPT) this[field] = hit[field];
      this.context.sig = hit.sig;
      this.context.restored = true;
    }
  }

  publishCount() {
    if (props()?.sidebar !== true || checking()) return;
    const id = this.context?.space;
    if (id === undefined) return;
    const count = new Set([...this.staged, ...this.changes].map(f => f.path)).size;
    const old = shared("git.changes");
    const map = old && typeof old === "object" && !Array.isArray(old) ? old : {};
    const live = new Set(spaces().map(s => s.id));
    const next = {};
    for (const [key, value] of Object.entries(map)) if (live.has(key)) next[key] = value;
    next[id] = count;
    const same = map === old && Object.keys(next).length === Object.keys(map).length && Object.keys(next).every(key => map[key] === next[key]);
    if (!same) setShared("git.changes", next);
  }

  refresh(cx) {
    const loc = this.locate(), key = JSON.stringify(loc);
    if (key !== this.context?.key) this.visit(loc, key);
    const context = this.context;
    if (!loc.cwd) {
      this.repo = false;
      return;
    }
    if (this.loading === context) {
      context.again = true;
      return;
    }
    if (this.busy) return;
    const full = !this.isCollapsed();
    this.loading = context;
    context.again = false;
    context.at = Date.now();
    context.full = full;
    context.after = this.dirtyAt || this.fresh ? Math.max(this.dirtyAt, this.fresh) : context.at - 5000;
    this.dirtyAt = 0;
    this.fresh = 0;
    const restored = context.restored;
    context.restored = false;
    cx.spawn(async cx => {
      let changed = false;
      try {
        if (restored) this.publishCount();
        changed = await this.load(context, full, cx);
      } catch (e) {
        if (this.context === context) {
          this.error = String(e?.message ?? e).trim().split("\n")[0];
          context.sig = null;
          changed = true;
        }
      } finally {
        if (this.loading === context) this.loading = null;
        if (this.context === context && context.again) this.refresh(cx);
        if (changed || this.repo === null) cx.notify();
      }
    });
  }

  async load(context, full, cx) {
    const { cwd, on } = context;
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
    if (this.context !== context) return false;
    if (!top || top.code !== 0) {
      const changed = this.repo !== false || this.error !== null;
      this.repo = false;
      this.root = null;
      this.error = null;
      context.sig = null;
      return changed;
    }
    const root = top.stdout.trim();
    const g = args => exec("git", [...READ, ...args], { cwd: root, on }).catch(e => ({ code: -1, stdout: "", stderr: String(e) }));
    this.watch(root, context, cx);
    const [branch, head, up] = await Promise.all([
      g(["branch", "--show-current"]),
      g(["rev-parse", "--short", "HEAD"]),
      g(["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]),
    ]);
    if (this.context !== context) return false;
    let data = {
      root, repo: true, hasHead: head.code === 0, error: null,
      detached: branch.code === 0 && !branch.stdout.trim(),
      branch: branch.stdout.trim() || (head.code === 0 ? head.stdout.trim() : "no commits"),
      hasUpstream: up.code === 0, ahead: 0, behind: 0,
    };
    if (up.code === 0) {
      const [behind, ahead] = up.stdout.trim().split(/\s+/).map(Number);
      data.behind = behind || 0;
      data.ahead = ahead || 0;
    }
    if (full) {
      const [st, stash, log] = await Promise.all([
        sharedStatus(root, on, context.after, cx, () => this.context === context),
        g(["stash", "list", "--format=%gd%x1f%s"]),
        this.commitsOpen ? g(["log", "--format=%h%x1f%s%x1f%an%x1f%ar", "-n", "30"]) : null,
      ]);
      if (this.context !== context || !st) return false;
      if (st.code !== 0) throw new Error(tail(st.stderr));
      Object.assign(data, parseStatus(st.stdout));
      data.stashes = stash.code === 0 ? stash.stdout.split("\n").filter(Boolean).map(l => {
        const [ref, subject] = l.split("\x1f");
        return { ref, subject };
      }) : [];
      if (log) data.commits = log.code === 0 ? log.stdout.split("\n").filter(Boolean).map(l => {
        const [hash, subject, author, when] = l.split("\x1f");
        return { hash, subject, author, when };
      }) : [];
    }
    const sig = JSON.stringify(data);
    if (sig === context.sig && this.repo === true && this.error === null) return false;
    context.sig = sig;
    Object.assign(this, data);
    if (full) this.publishCount();
    return true;
  }

  act(label, fn, cx) {
    if (this.busy || !this.root) return;
    this.busy = label;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await fn();
      } catch (e) {
        notify({ title: `git ${e?.label ?? label} failed`, body: String(e?.message ?? e), level: "error" });
      } finally {
        this.busy = null;
        this.fresh = Date.now();
        this.refresh(cx);
        cx.notify();
      }
    });
  }

  pushArgs() {
    return this.hasUpstream ? ["push"] : ["push", "-u", "origin", "HEAD"];
  }

  remote(label, args, cx) {
    const c = this.ctx();
    this.act(label, () => must(c, args, 120000), cx);
  }

  stage(file, cx) {
    const c = this.ctx();
    this.act("stage", () => must(c, [LITERAL, "add", "-A", "--", file.path]), cx);
  }

  unstage(file, cx) {
    const c = this.ctx();
    this.act("unstage", () => must(c, [LITERAL, "reset", "-q", "--", file.path, ...(file.orig ? [file.orig] : [])]), cx);
  }

  discard(file) {
    const c = this.ctx();
    const { name } = splitPath(file.path);
    const abs = `${c.cwd}/${file.path}`;
    if (file.untracked) {
      openConfirm({
        title: `Delete ${name}?`,
        body: c.on ? "It is removed permanently." : "It is moved to the Trash.",
        label: "Delete",
        command: c.on ? "rm" : "trash", args: c.on ? ["-rf", "--", abs] : [abs], cwd: c.cwd, on: c.on,
      });
      return;
    }
    openConfirm({
      title: `Discard changes to ${name}?`,
      body: "This cannot be undone.",
      label: "Discard",
      command: "git", args: [LITERAL, "restore", "--", file.path], cwd: c.cwd, on: c.on,
    });
  }

  openDiff(file, staged) {
    if (!this.root) return;
    const { name } = splitPath(file.path);
    run("tab.new", {
      name: `${name} (diff)`,
      mod: "my-git",
      props: { diff: { root: this.root, path: file.path, staged, untracked: Boolean(file.untracked), on: this.on } },
    });
  }

  setMessage(text) {
    this.message = text;
    this.input.set_value(text);
  }

  canCommit() {
    return Boolean(this.root && !this.busy && (this.staged.length > 0 || this.amend) && this.message.trim());
  }

  commit(push, cx) {
    if (!this.canCommit()) return;
    const c = this.ctx(), amend = this.amend, text = this.message.trim();
    const message = amend && this.prefill && text === this.prefill.subject ? this.prefill.full : text;
    const args = this.pushArgs();
    this.act(push ? "commit & push" : "commit", async () => {
      await must(c, ["commit", ...(amend ? ["--amend"] : []), "-m", message]);
      this.amend = false;
      this.prefill = null;
      this.setMessage("");
      if (push) {
        try { await must(c, args, 120000); } catch (e) { e.label = "push"; throw e; }
      }
    }, cx);
  }

  toggleAmend(cx) {
    if (this.amend) {
      this.amend = false;
      if (this.prefill && this.message === this.prefill.subject) this.setMessage(this.draft ?? "");
      this.prefill = null;
      cx.notify();
      return;
    }
    if (!this.root) return;
    this.amend = true;
    this.draft = this.message;
    const c = this.ctx(), context = this.context;
    cx.notify();
    cx.spawn(async cx => {
      const r = await exec("git", [...READ, "log", "-1", "--format=%B"], { cwd: c.cwd, on: c.on }).catch(() => null);
      if (this.amend && this.context === context && r?.code === 0) {
        const full = r.stdout.trim();
        this.prefill = { subject: full.split("\n")[0], full };
        this.setMessage(this.prefill.subject);
      }
      cx.notify();
    });
  }

  hover(id) {
    return (hovered, cx) => {
      if (hovered) this.hovered = id;
      else if (this.hovered === id) this.hovered = null;
      cx.notify();
    };
  }

  iconButton(t, id, glyph, label, action, own, spinning) {
    return h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(8)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(spinning ? sparkle(t) : icon(glyph, 14, own));
  }

  header(t, collapsed) {
    const row = h_flex().h(34).flex_none().px(10).gap(6).items_center();
    if (collapsed) return row.child(div().text_size(11.5).font_medium().text_color(t.dim).child("Git"));
    if (!this.repo) return row.child(div().flex_1());
    const busy = this.busy;
    return row
      .child(h_flex().id("git-branch").flex_1().min_w(0).h(26).px(8).gap(6).items_center().rounded(10).bg(t.hover)
        .border_1().border_color(t.hover).cursor_pointer().text_size(12.5).text_color(t.foreground)
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          if (this.root && !this.busy) openBranches(this.ctx(), e.position);
        })
        .child(svg("mods/workspace-chrome/git-branch.svg").size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().child(this.branch ?? ""))
        .when(this.ahead > 0 || this.behind > 0, el => el.child(div().flex_none().text_size(11).text_color(t.dim)
          .child([this.ahead ? `↑${this.ahead}` : "", this.behind ? `↓${this.behind}` : ""].filter(Boolean).join(" ")))))
      .child(h_flex().gap(2).flex_none().items_center()
        .child(this.iconButton(t, "git-fetch", "refresh", "Fetch", cx => this.remote("fetch", ["fetch", "--all", "--prune"], cx), true, busy === "fetch"))
        .child(this.iconButton(t, "git-pull", "arrow-down", this.behind ? `Pull (${this.behind} behind)` : "Pull", cx => this.remote("pull", ["-c", "core.editor=true", "pull"], cx), true, busy === "pull"))
        .child(this.iconButton(t, "git-push", "arrow-up", this.ahead ? `Push (${this.ahead} ahead)` : "Push", cx => this.remote("push", this.pushArgs(), cx), true, busy === "push"))
        .child(this.iconButton(t, "git-history", "git-compare", "History", () => run("tab.new", { name: "History", mod: "my-git", props: { graph: { root: this.root, on: this.on } } }), false)));
  }

  textButton(t, id, label, action, disabled) {
    return div().id(id).flex_none().px(6).h(20).flex().items_center().rounded_full().text_size(11).text_color(t.dim)
      .when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)))
      .when(disabled, el => el.opacity(0.5))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (!disabled) action(cx); })
      .child(label);
  }

  groupHeader(t, id, title, actionLabel, action) {
    return h_flex().h(ROW).flex_none().px(8).items_center().justify_between().text_size(11.5).font_medium().text_color(t.dim)
      .child(div().child(title))
      .child(this.textButton(t, id, actionLabel, action));
  }

  fileRow(t, file, staged) {
    const id = `git-${staged ? "s" : "c"}-${file.path}`;
    const { name, dir } = splitPath(file.path);
    const hovered = this.hovered === id;
    return h_flex().id(id).h(ROW).flex_none().px(8).gap(7).items_center().rounded(10).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_hover(this.hover(id))
      .on_click(() => this.openDiff(file, staged))
      .child(div().w(12).flex_none().text_size(11).font_medium().text_color(letterColor(t, file.letter)).child(file.letter))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().min_w(0).truncate().text_size(12.5).child(name))
        .when(Boolean(dir), el => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))))
      .when(hovered, el => el.child(h_flex().flex_none().gap(1).items_center()
        .when(!staged && !file.conflict, el => el.child(this.iconButton(t, `${id}-discard`, "x", file.untracked ? "Delete" : "Discard changes", () => this.discard(file), false)))
        .child(staged
          ? this.iconButton(t, `${id}-unstage`, "minus", "Unstage", cx => this.unstage(file, cx), false)
          : this.iconButton(t, `${id}-stage`, "plus", "Stage", cx => this.stage(file, cx), false))));
  }

  fileGroup(t, files, staged) {
    const c = this.ctx();
    return [
      this.groupHeader(t, staged ? "git-unstage-all" : "git-stage-all", `${staged ? "Staged" : "Changes"} (${files.length})`,
        staged ? "Unstage all" : "Stage all",
        cx => this.act(staged ? "unstage" : "stage", () => must(c, staged ? ["reset", "-q"] : ["add", "-A"]), cx)),
      ...files.slice(0, MAX_ROWS).map(file => this.fileRow(t, file, staged)),
      ...(files.length > MAX_ROWS ? [div().h(ROW).px(8).flex().items_center().text_size(11).text_color(t.dim).child(`Showing the first ${MAX_ROWS}`)] : []),
    ];
  }

  commitBox(t) {
    const can = this.canCommit();
    const c = this.ctx();
    const fill = (id, label, primary, enabled, action) => div().id(id).h(ROW).flex().items_center().justify_center().rounded(10).text_size(12)
      .when(primary, el => el.flex_1().bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim))
      .when(!primary, el => el.flex_none().px(10).border_1().border_color(t.border).text_color(enabled ? t.foreground : t.dim))
      .when(enabled, el => el.cursor_pointer().hover(s => s.opacity(0.88)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { if (enabled) action(cx); })
      .child(label);
    return v_flex().flex_none().px(8).pt(8).pb(4).gap(6)
      .child(div().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.input).h(ROW).flex_none().px(10).rounded(10).border_1()
          .border_color(this.typing ? t.accent : t.border).bg(t.background).text_size(12).text_color(t.foreground)))
      .child(h_flex().id("git-amend").h(22).flex_none().gap(7).items_center().cursor_pointer().px(2)
        .text_size(11.5).text_color(this.amend ? t.foreground : t.dim).hover(s => s.text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.toggleAmend(cx))
        .child(div().size(14).flex_none().flex().items_center().justify_center().rounded(4).border_1()
          .border_color(this.amend ? t.solid : t.input).when(this.amend, el => el.bg(t.solid).text_color(t.solid_foreground))
          .when(this.amend, el => el.child(icon("check", 10))))
        .child("Amend last commit"))
      .child(h_flex().gap(6)
        .child(fill("git-commit", this.busy === "commit" ? "Committing…" : this.amend ? "Amend" : "Commit", true, can, cx => this.commit(false, cx)))
        .child(fill("git-commit-push", "Commit & Push", false, can, cx => this.commit(true, cx))));
  }

  sectionRow(t, id, title, count, open, toggle, extra) {
    return h_flex().id(id).h(ROW).flex_none().px(8).gap(5).items_center().rounded(10).cursor_pointer()
      .text_size(11.5).font_medium().text_color(t.dim).hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => toggle(cx))
      .child(icon(`chevron-${open ? "down" : "right"}`, 13))
      .child(div().flex_1().min_w(0).truncate().child(count === null ? title : `${title} (${count})`))
      .when(Boolean(extra), el => el.child(extra));
  }

  stashRow(t, stash) {
    const id = `git-stash-${stash.ref}`;
    const c = this.ctx();
    const hovered = this.hovered === id;
    return h_flex().id(id).h(ROW).flex_none().px(8).gap(7).items_center().rounded(10)
      .hover(s => s.bg(t.hover)).on_hover(this.hover(id))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).tooltip(stash.subject).child(stash.subject))
      .when(hovered, el => el.child(h_flex().flex_none().gap(1)
        .child(this.textButton(t, `${id}-apply`, "Apply", cx => this.act("stash apply", () => must(c, ["stash", "apply", stash.ref]), cx)))
        .child(this.textButton(t, `${id}-pop`, "Pop", cx => this.act("stash pop", () => must(c, ["stash", "pop", stash.ref]), cx)))
        .child(this.textButton(t, `${id}-drop`, "Drop", () => openConfirm({
          title: "Drop this stash?",
          body: stash.subject,
          label: "Drop",
          command: "git", args: ["stash", "drop", stash.ref], cwd: c.cwd, on: c.on,
        })))));
  }

  commitRow(t, commit) {
    return v_flex().id(`git-log-${commit.hash}`).h(40).flex_none().px(8).justify_center().rounded(10)
      .hover(s => s.bg(t.hover)).tooltip(commit.author)
      .on_mouse_down("right", (e, cx) => {
        cx.stop_propagation();
        openCommitMenu({ hash: commit.hash, subject: commit.subject, cwd: this.root, on: this.on }, e.position);
      })
      .child(div().min_w(0).truncate().text_size(12.5).child(commit.subject))
      .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(`${commit.hash} · ${commit.when}`));
  }

  body(t) {
    const c = this.ctx();
    const empty = text => div().h(ROW).px(8).flex().items_center().text_size(12).text_color(t.dim).child(text);
    const hasChanges = this.staged.length + this.changes.length > 0;
    const list = [];
    if (this.staged.length) list.push(...this.fileGroup(t, this.staged, true));
    if (this.changes.length) list.push(...this.fileGroup(t, this.changes, false));
    if (!hasChanges) list.push(empty("No changes"));
    return this.slide.slide(v_flex().id("git-body").flex_1().min_h(0).px(2).pb(10).overflow_y_scrollbar().mode("hover")
      .children(list)
      .child(this.commitBox(t))
      .when(Boolean(this.error), el => el.child(div().px(8).py(4).text_size(11).text_color(t.blocked).child(this.error)))
      .child(this.sectionRow(t, "git-stashes", "Stashes", this.stashes.length, this.stashOpen, cx => { this.stashOpen = !this.stashOpen; cx.notify(); },
        this.stashOpen ? this.textButton(t, "git-stash-push", "Stash changes", cx => this.act("stash", () => must(c, ["stash", "push", "-u"]), cx), !hasChanges) : null))
      .when(this.stashOpen, el => el.children(this.stashes.length ? this.stashes.map(s => this.stashRow(t, s)) : [empty("No stashes")]))
      .child(this.sectionRow(t, "git-commits", "Recent commits", null, this.commitsOpen, cx => {
        this.commitsOpen = !this.commitsOpen;
        if (this.commitsOpen) this.refresh(cx);
        cx.notify();
      }))
      .when(this.commitsOpen, el => el.children(this.commits.length ? this.commits.map(m => this.commitRow(t, m)) : [empty("No commits")])), "git-body");
  }

  render(cx) {
    const t = theme();
    if (this.popup) return this.popup.render(t, cx);
    this.slide.sync(cx);
    const sig = shared("my-git.signal")?.at;
    if (sig !== this.signalAt) {
      this.signalAt = sig;
      this.fresh = Date.now();
      this.refresh(cx);
    } else if (JSON.stringify(this.locate()) !== this.context?.key) this.refresh(cx);
    if (this.dirtyAt || this.wasHidden) this.due(cx);
    const collapsed = this.isCollapsed();
    if (!collapsed && this.context?.full === false && this.root && this.loading !== this.context) this.refresh(cx);
    const onSize = (size, cx) => {
      const width = size.width / settings().zoom;
      const changed = this.width === undefined || (width < 160) !== (this.width < 160);
      this.width = width;
      if (changed) cx.notify();
    };
    const swipe = props()?.sidebar === true ? swipeHandler(this) : null;
    if (this.width < 160) return div().id("git").size_full().on_size_change(onSize).when(Boolean(swipe), el => el.on_scroll_wheel(swipe));
    return v_flex().id("git").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(Boolean(swipe), el => el.on_scroll_wheel(swipe))
      .track_focus(this.handle)
      .on_size_change(onSize)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) {
          this.input.blur();
          this.handle.focus();
          cx.stop_propagation();
          cx.notify();
        }
      })
      .child(this.header(t, collapsed))
      .when(!collapsed && this.repo === false, el => el.child(div().px(16).h(ROW).flex().items_center().text_size(12).text_color(t.dim).child("Not a git repository")))
      .when(!collapsed && this.repo === true, el => el.child(this.body(t)));
  }
}
