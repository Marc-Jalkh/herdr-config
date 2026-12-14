// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, ScrollHandle, VirtualListScrollHandle, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, nextCommand, exec, readTextFile, watchFolder, theme, settings, window, props, layout, run, setShared, shared, checking } from "herdr";
import { under, baseName, state, openFile, relevant } from "./ops.js";
import { FilesMenu, openFilesMenu, openDialog, terminalTarget } from "./menus.js";
import { FilesDialog } from "./dialog.js";
import { swipeHandler } from "./swipe.js";
import { Slide } from "./slide.js";
import { fileIcon, folderIcon } from "./filetype.js";

const PRESS = { duration: 110, easing: "ease-out" };

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location(memory) {
  const space = spaces().find(s => s.active), f = focused();
  const all = panes();
  const pane = f?.pane ? all.find(p => p.pane === f.pane) : null;
  const modPane = Boolean(memory && pane && pane.terminal === null);
  if (modPane && memory.has(space?.id)) return memory.get(space.id);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  let cwd = pane?.cwd || f?.cwd;
  if (modPane) {
    const tabs = (space?.tabs ?? []).map(tab => tab.id);
    const active = space?.tabs?.find(tab => tab.active)?.id;
    const own = p => p.terminal && p.cwd && tabs.includes(p.tab);
    cwd = all.find(p => own(p) && p.tab === active)?.cwd ?? all.find(own)?.cwd ?? space?.folder;
  }
  const loc = { cwd: cwd || space?.folder, on, space: space?.id };
  if (memory && space) memory.set(space.id, loc);
  return loc;
}
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000, ROW = 28, INDENT = 14, KEEP = 8, WATCHED_POLL = 60000, POLL = 10000;
const sameEntries = (a, b) => a && a.length === b.length && a.every((e, i) => e.name === b[i].name && e.dir === b[i].dir);
const markOf = xy => xy === "??" ? "?" : xy.includes("U") || xy === "AA" || xy === "DD" ? "U" : xy.includes("A") ? "A" : xy.includes("D") ? "D" : xy.includes("R") ? "R" : "M";
const nameTone = (t, mark) => mark === "U" ? t.blocked : mark === "D" ? t.muted : mark === "A" || mark === "?" ? t.ansi2 : null;
const tint = (color, alpha) => (/^#[0-9a-f]{6}$/i.test(color) ? color + alpha.toString(16).padStart(2, "0") : color);

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu) { this.menu = new FilesMenu(options.menu, cx); return; }
    if (options?.dialog) { this.dialog = new FilesDialog(options.dialog, cx); return; }
    this.saved = new Map();
    this.rev = 0; this.flatRev = -1; this.flatCache = []; this.byPath = new Map(); this.focusSet = 0;
    this.treeScroll = VirtualListScrollHandle.new();
    this.slide = new Slide();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {}; this.dirtyDirs = new Set();
    this.filterOpen = false; this.filterText = ""; this.filterAt = 0; this.filterCache = null; this.filterFetching = null; this.filterError = null;
    this.reloadWanted = false;
    if (options?.sidebar === true) {
      this.signalAt = shared("my-files.signal")?.at;
      this.filterScroll = ScrollHandle.new();
      this.treeFocus = cx.focus_handle();
      this.treeFocused = false;
      this.cursor = null; this.flat = []; this.scrollTo = null; this.revealedFor = null; this.activeAbs = null;
      this.typeBuf = ""; this.typeAt = 0;
      this.filterFocused = false;
      this.filterInput = InputState.new({ placeholder: "Filter" });
      this.filterInput.on("change", (_e, cx) => {
        this.filterText = this.filterInput.value();
        this.filterAt = 0;
        this.filterScroll.scroll_to_item(0);
        cx.notify();
      });
      this.filterInput.on("submit", (_e, cx) => this.openHighlighted(cx));
      this.filterInput.on("focus", (_e, cx) => { this.filterFocused = true; cx.notify(); });
      this.filterInput.on("blur", (_e, cx) => { this.filterFocused = false; cx.notify(); });
    }
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(2000, cx => this.refreshIfDue(cx));
    if (this.treeFocus) cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") {
          if (!this.cursor) this.cursor = this.flat[0]?.path ?? null;
          this.treeFocus.focus();
          this.setFocused(true);
          this.scrollTo = this.cursor;
          cx.notify();
        }
      }
    });
  }

  setFocused(value) {
    this.treeFocused = value;
    this.focusSet = Date.now();
  }

  touch() {
    this.rev++;
  }

  locKey() {
    const loc = this.locate(), memo = this.locMemo;
    if (memo && memo.cwd === loc.cwd && memo.on === loc.on && memo.space === loc.space) return memo.key;
    this.locMemo = { cwd: loc.cwd, on: loc.on, space: loc.space, key: JSON.stringify(loc) };
    return this.locMemo.key;
  }

  isShown() {
    if (window()?.visible === false) return false;
    if (props()?.sidebar !== true) return true;
    const root = layout();
    if (findNode(root, "sidebar")?.hidden) return false;
    const nav = findNode(root, "sidebar-nav");
    if (nav && (nav.active ?? "sidebar-files") !== "sidebar-files") return false;
    return !(this.width < 160);
  }

  keep(key) {
    if (!this.entries.get("")) {
      const old = this.saved.get(key);
      if (old) { this.saved.delete(key); this.saved.set(key, { ...old, file: this.file }); }
      return;
    }
    this.saved.delete(key);
    this.saved.set(key, {
      folders: this.folders, file: this.file, code: this.code, entries: this.entries, marks: this.marks, dirtyDirs: this.dirtyDirs,
      repo: this.repo, limited: this.limited, filterCache: this.filterCache, cursor: this.cursor, sig: this.context?.sig,
    });
    this.code = null;
    while (this.saved.size > KEEP) {
      const oldest = this.saved.keys().next().value;
      this.saved.get(oldest)?.code?.release();
      this.saved.delete(oldest);
    }
  }

  async close() {
    this.treeFocus?.release();
    this.treeScroll?.release();
    this.filterInput?.release();
    this.code?.release();
    for (const entry of this.saved.values()) entry.code?.release();
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || !this.isShown()) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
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
          if (paths.length && context.watch === watch && this.current(context) && relevant(paths, root)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) {
          context.watch = null;
          context.pollAt = Math.min(context.pollAt ?? 0, Date.now() + POLL);
        }
      }
    });
  }

  locate() {
    if (props()?.sidebar !== true) return location();
    this.lastBySpace ??= new Map();
    return location(this.lastBySpace);
  }

  current(context) {
    return this.context === context && this.locKey() === context.key;
  }

  openFile(path, cx) {
    openFile(under(this.root, path), this.on);
    cx.notify();
  }

  resolveTab() {
    const pending = state.pending;
    if (!pending) return;
    const space = spaces().find(s => s.id === pending.space);
    if (!space) { state.pending = null; return; }
    const tab = space.tabs.find(t => !pending.before.has(t.id) && panes().some(p => p.tab === t.id && p.mod === "file-view"));
    if (!tab) return;
    state.pending = null;
    const live = new Set(spaces().flatMap(s => s.tabs.map(t => t.id)));
    const next = {};
    for (const [key, id] of Object.entries(shared("file-view.tabs") ?? {})) if (live.has(id)) next[key] = id;
    next[pending.key] = tab.id;
    setShared("file-view.tabs", next);
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return false;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    const next = entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
    if (sameEntries(this.entries.get(path), next)) return false;
    this.entries.set(path, next);
    this.touch();
    return true;
  }

  refresh(cx) {
    const loc = this.locate(), { cwd, on } = loc, next = JSON.stringify(loc);
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.keep(this.context.key);
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      const context0 = this.context = { key: next, cwd, on, dirtyAt: 0, sig: saved?.sig ?? null }; this.root = cwd; this.on = on;
      this.entries = saved?.entries ?? new Map(); this.folders = saved?.folders ?? new Set();
      this.pending = new Set(); this.marks = saved?.marks ?? {}; this.dirtyDirs = saved?.dirtyDirs ?? new Set(); this.show(null); this.error = null; this.limited = saved?.limited ?? false;
      this.loading = false; this.repo = saved?.repo ?? false;
      this.filterCache = saved?.filterCache ?? null; this.filterFetching = null; this.filterError = null;
      this.cursor = saved?.cursor ?? null; this.revealedFor = null;
      this.touch();
      if (saved?.file && saved.code) {
        this.file = saved.file; this.code = saved.code; saved.code = null;
      } else if (saved?.file) this.show(saved.file, cx);
      this.quiet = !saved?.entries;
      if (this.quiet) {
        cx.timer.after(400, cx => {
          if (this.context !== context0 || !this.quiet) return;
          this.quiet = false;
          cx.notify();
        });
      }
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    const watching = !on;
    const poll = watching ? WATCHED_POLL : POLL;
    context.pollAt = now + poll;
    context.watchAt = now + POLL;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      let changed = false;
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          try { if (await this.loadFolder(path, context)) changed = true; }
          catch (e) {
            if (!path || props()?.sidebar !== true) throw e;
            this.folders.delete(path);
            this.entries.delete(path);
            this.touch();
            changed = true;
          }
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        if (this.repo !== (top?.code === 0)) changed = true;
        this.repo = top?.code === 0;
        const marks = {}, dirtyDirs = new Set();
        let sig = "";
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = watching ? Math.max(pollAt, Date.now() + WATCHED_POLL) : pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) sig = status.stdout;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            const rel = entry.slice(3);
            marks[under(root, rel)] = markOf(xy);
            for (let cut = rel.lastIndexOf("/"); cut > 0; cut = rel.lastIndexOf("/", cut - 1)) dirtyDirs.add(under(root, rel.slice(0, cut)));
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        if (context.sig !== sig) {
          context.sig = sig;
          this.marks = marks; this.dirtyDirs = dirtyDirs;
          changed = true;
        }
        if (this.error !== null) changed = true;
        this.error = null;
      } catch (e) {
        if (this.current(context)) { this.error = String(e); changed = true; }
      }
      finally {
        if (this.context === context) this.loading = false;
        if (changed || !this.entries.get("")?.length) cx.notify();
      }
    });
  }

  ensureLoaded(path, cx) {
    if (this.entries.has(path) || this.pending.has(path)) return;
    const context = this.context;
    this.pending.add(path);
    cx.spawn(async cx => {
      try { await this.loadFolder(path, context); }
      catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
    });
  }

  toggle(path, cx) {
    this.touch();
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      this.ensureLoaded(path, cx);
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  flatten(prefix, depth, out) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = entry.dir && this.folders.has(path);
      out.push({ path, entry, depth, open });
      if (open) this.flatten(path, depth + 1, out);
    }
    return out;
  }

  settleCursor() {
    if (!this.cursor || this.flat.some(r => r.path === this.cursor)) return;
    let path = this.cursor;
    while (path.includes("/")) {
      path = path.slice(0, path.lastIndexOf("/"));
      if (this.flat.some(r => r.path === path)) { this.cursor = path; return; }
    }
    this.cursor = null;
  }

  badge(t, mark) {
    return div().flex_none().w(14).text_size(11).font_semibold().text_center().font_family(settings().font_family)
      .text_color(mark === "U" ? t.blocked : t.dim).child(mark);
  }

  dot(t) {
    return div().flex_none().w(14).flex().items_center().justify_center().child(div().size(5).rounded_full().bg(t.dim).opacity(0.7));
  }

  rowEl(item, t, sidebar) {
    const { path, entry, depth, open } = item, abs = under(this.root, path), mark = this.marks[abs];
    const isCursor = sidebar && this.cursor === path, hot = isCursor && this.treeFocused;
    const active = sidebar && !entry.dir && this.activeAbs === abs;
    const guides = [];
    for (let k = 0; k < depth; k++) guides.push(div().w(INDENT).h_full().flex_none().child(div().ml(5).w(1).h_full().bg(t.border)));
    return h_flex().id(`file-${path}`).h(ROW).flex_none().pl(8).pr(8).items_center().rounded(10).cursor_pointer()
      .when(active, el => el.bg(t.selected))
      .when(hot, el => el.bg(tint(t.accent, 0x40)))
      .hover(s => s.bg(hot ? tint(t.accent, 0x50) : t.hover))
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .when(sidebar, el => el.drag_paths([abs], { on: this.on }))
      .child(h_flex().h_full().flex_none().children(guides))
      .child(h_flex().flex_1().min_w(0).h_full().gap(6).items_center()
        .child(entry.dir ? svg(`mods/my-files/chevron-${open ? "down" : "right"}.svg`).size(10).flex_none().text_color(t.dim) : div().w(10).flex_none())
        .child(h_flex().size(16).flex_none().justify_center().items_center().child(image(entry.dir ? folderIcon(entry.name, open) : fileIcon(entry.name)).size(14).flex_none().opacity(0.8)))
        .child(div().flex_1().min_w(0).truncate().when(Boolean(nameTone(t, mark)), el => el.text_color(nameTone(t, mark))).child(entry.name))
        .when(Boolean(mark), el => el.child(this.badge(t, mark)))
        .when(!mark && entry.dir && this.dirtyDirs.has(abs), el => el.child(this.dot(t))));
  }

  flatList(sidebar) {
    if (this.flatRev !== this.rev) {
      this.flatCache = this.flatten("", 0, []);
      this.byPath = new Map(this.flatCache.map(item => [item.path, item]));
      this.flatRev = this.rev;
    }
    this.flat = this.flatCache;
    if (sidebar) this.settleCursor();
    return this.flat;
  }

  pressRow(path, sidebar, cx) {
    const item = this.byPath.get(path);
    if (!item) return;
    if (sidebar) { this.cursor = path; this.treeFocus.focus(); this.setFocused(true); }
    if (item.entry.dir) this.toggle(path, cx);
    else if (sidebar) this.openFile(path, cx);
    else this.show(path, cx);
    cx.notify();
  }

  reveal(at) {
    const view = this.treeScroll.viewport_size().height, off = this.treeScroll.offset().y, top = at * ROW;
    if (top < off) this.treeScroll.scroll_to_item(at, "top");
    else if (top + ROW > off + view) this.treeScroll.scroll_to_item(Math.max(0, at - Math.max(1, Math.floor(view / ROW)) + 1), "top");
  }

  moveCursor(index, cx) {
    const row = this.flat[Math.max(0, Math.min(this.flat.length - 1, index))];
    if (!row) return;
    this.cursor = row.path;
    this.scrollTo = row.path;
    cx.notify();
  }

  treeKey(e, cx) {
    const m = e.modifiers ?? {};
    if (m.control || m.alt || m.platform) return;
    const flat = this.flat, k = e.key;
    if (!flat.length) return;
    const found = flat.findIndex(r => r.path === this.cursor), i = found < 0 ? 0 : found, row = flat[i];
    if (k === "down") this.moveCursor(found < 0 ? 0 : i + 1, cx);
    else if (k === "up") this.moveCursor(found < 0 ? 0 : i - 1, cx);
    else if (k === "home") this.moveCursor(0, cx);
    else if (k === "end") this.moveCursor(flat.length - 1, cx);
    else if (k === "pagedown") this.moveCursor(i + 10, cx);
    else if (k === "pageup") this.moveCursor(i - 10, cx);
    else if (k === "right") {
      if (!row.entry.dir) return;
      if (!row.open) this.toggle(row.path, cx);
      else if (flat[i + 1]?.depth > row.depth) this.moveCursor(i + 1, cx);
    } else if (k === "left") {
      if (row.entry.dir && row.open) this.toggle(row.path, cx);
      else if (row.path.includes("/")) {
        const parent = row.path.slice(0, row.path.lastIndexOf("/"));
        const at = flat.findIndex(r => r.path === parent);
        if (at >= 0) this.moveCursor(at, cx);
      }
    } else if (k === "enter" || k === "space" || k === " ") {
      if (found < 0) return;
      if (row.entry.dir) this.toggle(row.path, cx);
      else if (props()?.sidebar === true) this.openFile(row.path, cx);
    } else if (k === "escape") {
      this.setFocused(false);
      run("pane.go", { direction: "right" });
    } else if (k === "/" ) {
      if (!this.filterOpen) this.toggleFilter(cx);
    } else if (k.length === 1) {
      const now = Date.now();
      this.typeBuf = now - this.typeAt > 700 ? k.toLowerCase() : this.typeBuf + k.toLowerCase();
      this.typeAt = now;
      const from = this.typeBuf.length > 1 ? i : i + 1;
      for (let n = 0; n < flat.length; n++) {
        const at = (from + n) % flat.length;
        if (flat[at].entry.name.toLowerCase().startsWith(this.typeBuf)) { this.moveCursor(at, cx); break; }
      }
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  activeFile() {
    const f = focused();
    if (!f?.tab || !panes().some(p => p.tab === f.tab && p.mod === "file-view")) return null;
    for (const [key, id] of Object.entries(shared("file-view.tabs") ?? {})) {
      if (id !== f.tab) continue;
      try {
        const [on, abs] = JSON.parse(key);
        if ((on ?? null) === (this.on ?? null)) return abs;
      } catch {}
    }
    return null;
  }

  syncActive(cx) {
    const abs = this.activeFile();
    this.activeAbs = abs;
    if (!abs || abs === this.revealedFor || !this.root || !this.context) return;
    this.revealedFor = abs;
    const prefix = under(this.root, "");
    if (!abs.startsWith(prefix)) return;
    const parts = abs.slice(prefix.length).split("/").filter(Boolean);
    let path = "";
    for (const part of parts.slice(0, -1)) {
      path = path ? `${path}/${part}` : part;
      this.folders.add(path);
      this.ensureLoaded(path, cx);
    }
    this.touch();
    this.cursor = parts.join("/");
    this.scrollTo = this.cursor;
  }

  reload(cx) {
    this.reloadWanted = true;
    this.filterCache = null;
    this.tryReload(cx);
  }

  tryReload(cx) {
    if (!this.reloadWanted || !this.context || this.loading) return;
    this.reloadWanted = false;
    this.context.catchUp = true;
    this.refresh(cx);
  }

  takeSignal(cx) {
    const sig = shared("my-files.signal");
    if (!sig || sig.at === this.signalAt) return;
    this.signalAt = sig.at;
    const prefix = this.root ? under(this.root, "") : null;
    if (sig.expand && prefix && sig.expand.startsWith(prefix)) {
      let path = "";
      for (const part of sig.expand.slice(prefix.length).split("/").filter(Boolean)) {
        path = path ? `${path}/${part}` : part;
        this.folders.add(path);
      }
      this.touch();
    }
    this.reload(cx);
  }

  collapseAll(cx) {
    this.folders.clear();
    for (const key of [...this.entries.keys()]) if (key !== "") this.entries.delete(key);
    this.touch();
    cx.notify();
  }

  toggleFilter(cx) {
    if (this.filterOpen) {
      this.filterOpen = false;
      this.filterText = "";
      this.filterAt = 0;
      this.filterInput.set_value("");
      this.filterInput.blur();
      this.treeFocus.focus();
      this.setFocused(true);
    } else {
      this.filterOpen = true;
      this.filterInput.focus();
      cx.timer.after(60, () => this.filterInput.focus());
    }
    cx.notify();
  }

  loadFilter(cx) {
    const context = this.context;
    if (!context?.cwd || this.filterCache || this.filterFetching === context.key) return;
    const { cwd, on, key } = context;
    this.filterFetching = key;
    this.filterError = null;
    cx.spawn(async cx => {
      try {
        let files = null;
        const git = await exec("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd, on, timeout: 30000 }).catch(() => null);
        if (git?.code === 0) files = git.stdout.split("\0");
        else {
          const found = await exec("find", [".", "-type", "f", "-not", "-path", "*/.git/*", "-not", "-path", "*/node_modules/*", "-print0"], { cwd, on, timeout: 60000 });
          if (found.code !== 0 && !found.stdout) throw new Error(found.stderr);
          files = found.stdout.split("\0").map(p => (p.startsWith("./") ? p.slice(2) : p));
        }
        const list = files.filter(Boolean).slice(0, 20000).map(rel => ({ rel, lower: rel.toLowerCase() }));
        if (this.current(context)) this.filterCache = { key, list };
      } catch {
        if (this.current(context)) this.filterError = "Cannot list files";
      } finally {
        if (this.filterFetching === key) this.filterFetching = null;
        cx.notify();
      }
    });
  }

  filterWords() {
    return this.filterText.trim().toLowerCase().split(/\s+/).filter(Boolean);
  }

  filterResults() {
    const list = this.filterCache?.list;
    if (!list) return [];
    const words = this.filterWords(), query = words.join(" ");
    if (!words.length) return [];
    if (this.memo?.list === list && this.memo.query === query) return this.memo.out;
    const hits = [];
    for (const entry of list) {
      if (!words.every(w => entry.lower.includes(w))) continue;
      const base = entry.lower.slice(entry.lower.lastIndexOf("/") + 1);
      let rank = 3;
      if (words.every(w => base.includes(w))) rank = base.startsWith(words[0]) ? 0 : base === words.join("") ? 0 : 1;
      else if (words.some(w => base.includes(w))) rank = 2;
      hits.push({ entry, rank });
      if (hits.length >= 3000) break;
    }
    hits.sort((a, b) => a.rank - b.rank || a.entry.rel.length - b.entry.rel.length);
    const out = hits.slice(0, 200).map(h => h.entry);
    this.memo = { list, query, out };
    return out;
  }

  matchMask(text, words) {
    const lower = text.toLowerCase(), mask = new Array(text.length).fill(false);
    for (const w of words) {
      const at = lower.lastIndexOf(w);
      if (at >= 0) for (let i = at; i < at + w.length; i++) mask[i] = true;
    }
    return mask;
  }

  highlighted(text, mask, offset, t, strong) {
    const parts = [];
    let i = 0;
    while (i < text.length) {
      const on = mask[offset + i];
      let j = i;
      while (j < text.length && mask[offset + j] === on) j++;
      const chunk = text.slice(i, j).replace(/ /g, "\u00a0");
      parts.push(div().flex_none().child(chunk).when(on, el => el.text_color(t.accent).font_semibold()));
      i = j;
    }
    return parts;
  }

  openHighlighted(cx) {
    const entry = this.filterResults()[this.filterAt];
    if (entry) this.openFile(entry.rel, cx);
  }

  filterKey(e, cx) {
    const count = this.filterResults().length;
    if (e.key === "escape") this.toggleFilter(cx);
    else if ((e.key === "up" || e.key === "down") && count) {
      this.filterAt = (this.filterAt + (e.key === "down" ? 1 : count - 1)) % count;
      this.filterScroll.scroll_to_item(this.filterAt);
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  rowMenu(e, kind, rel, cx) {
    cx.stop_propagation();
    const abs = rel ? under(this.root, rel) : this.root;
    openFilesMenu(e.position, { kind, abs, rel, root: this.root, on: this.on, ...terminalTarget() });
  }

  collapsed() {
    return false;
  }

  tool(t, id, icon, label, active, action) {
    return h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(8).cursor_pointer().tooltip(label)
      .text_color(active ? t.foreground : t.dim).when(active, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => action(cx))
      .child(svg(icon).size(14).flex_none());
  }

  filterRow(t, i, entry, words) {
    const abs = under(this.root, entry.rel), mark = this.marks[abs];
    const cut = entry.rel.lastIndexOf("/") + 1, name = entry.rel.slice(cut), dir = cut ? entry.rel.slice(0, cut - 1) : "";
    const nameMask = this.matchMask(name, words), dirMask = this.matchMask(dir, words);
    return h_flex().id(`found-${entry.rel}`).h(ROW).flex_none().px(8).gap(7).items_center().rounded(10).cursor_pointer()
      .when(i === this.filterAt, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover))
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .drag_paths([abs], { on: this.on })
      .on_mouse_down("right", (e, cx) => this.rowMenu(e, "file", entry.rel, cx))
      .on_click((_e, cx) => this.openFile(entry.rel, cx))
      .child(h_flex().size(16).flex_none().justify_center().items_center().child(image(fileIcon(name)).size(14).flex_none().opacity(0.8)))
      .child(h_flex().flex_1().min_w(0).gap(7).items_center().overflow_hidden()
        .child(h_flex().flex_none().max_w(180).overflow_hidden().children(this.highlighted(name, nameMask, 0, t)))
        .child(h_flex().flex_1().min_w(0).overflow_hidden().text_size(11).text_color(t.dim).children(this.highlighted(dir, dirMask, 0, t))))
      .when(Boolean(mark), el => el.child(this.badge(t, mark)));
  }

  filterPanel(t) {
    if (this.filterError) return div().p(8).text_size(12).text_color(t.dim).child(this.filterError);
    if (!this.filterCache) return div().p(8).text_size(12).text_color(t.dim).child("Loading files…");
    const results = this.filterResults(), words = this.filterWords();
    if (!results.length) return div().p(8).text_size(12).text_color(t.dim).child("No matching files");
    return v_flex().id("files-results").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.filterScroll).p(6)
      .children(results.map((entry, i) => this.filterRow(t, i, entry, words)));
  }

  tree(t, sidebar) {
    const flat = this.flatList(sidebar);
    if (sidebar && this.scrollTo) {
      const at = flat.findIndex(r => r.path === this.scrollTo);
      if (at >= 0) { this.reveal(at); this.scrollTo = null; }
      else if (this.entries.size && !this.pending.size) this.scrollTo = null;
    }
    const note = Boolean(this.error) || !this.entries.get("")?.length;
    const list = v_virtual_list("files-tree-list", flat.length, ROW, i => flat[i].path,
      range => flat.slice(range.start, range.end).map(item => this.rowEl(item, t, sidebar)))
      .track_scroll(this.treeScroll)
      .on_item_click((path, cx) => this.pressRow(path, sidebar, cx))
      .when(sidebar, el => el.on_item_secondary_click((path, e, cx) => {
        const item = this.byPath.get(path);
        if (item) this.rowMenu(e, item.entry.dir ? "dir" : "file", path, cx);
      }));
    return this.slide.slide(v_flex().id("files-tree-focus").flex_1().min_h(0)
      .when(sidebar, el => el.track_focus(this.treeFocus).on_key_down((e, cx) => this.treeKey(e, cx)))
      .when(sidebar && flat.length === 0, el => el.on_mouse_down("right", (e, cx) => this.rowMenu(e, "root", "", cx)))
      .when(flat.length > 0, el => el.child(v_flex().id("files-tree").relative().flex_1().min_h(0).px(6).pt(6)
        .when(sidebar, el => el.on_mouse_down("right", (e, cx) => this.rowMenu(e, "root", "", cx)))
        .child(list.size_full())
        .child(Scrollbar.vertical("files-tree-list").absolute().inset_0())))
      .when(note && Boolean(this.error || !this.loading || !this.quiet), el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
      .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))), "files-tree-focus");
  }

  sidebarHeader(t, collapsed) {
    const row = h_flex().h(34).flex_none().px(10).gap(6).items_center();
    if (collapsed) return row.child(div().text_size(11.5).font_medium().text_color(t.dim).child("Files"));
    if (this.file) {
      return row.text_size(12).text_color(t.dim)
        .child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←"))
        .child(div().flex_1().min_w(0).truncate().child(this.file));
    }
    const glyph = svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim);
    const field = this.filterOpen
      ? h_flex().id("files-filter").flex_1().min_w(0).h(28).px(8).gap(6).items_center().rounded(10).bg(t.hover)
        .border_1().border_color(this.filterFocused ? t.accent : t.hover)
        .on_key_down((e, cx) => this.filterKey(e, cx))
        .child(glyph)
        .child(Input.new(this.filterInput).flex_1().min_w(0).text_size(12.5).text_color(t.foreground))
        .child(h_flex().id("files-filter-clear").size(16).flex_none().items_center().justify_center().rounded_full().cursor_pointer()
          .text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Close filter")
          .on_click((_e, cx) => this.toggleFilter(cx))
          .child(svg("mods/workspace-chrome/x.svg").size(11).flex_none()))
      : h_flex().id("files-filter-open").flex_1().min_w(0).h(28).px(8).gap(6).items_center().rounded(10).bg(t.hover)
        .border_1().border_color(t.hover).cursor_pointer().text_size(12.5).text_color(t.dim)
        .hover(s => s.text_color(t.muted))
        .active(s => s.opacity(0.55)).transition("opacity", PRESS)
        .on_click((_e, cx) => this.toggleFilter(cx))
        .child(glyph)
        .child(div().child("Filter"));
    return row.child(field)
      .child(h_flex().gap(2).flex_none().items_center()
        .child(this.tool(t, "files-new", "mods/my-files/file-plus.svg", "New file…", false, () => this.root && openDialog({ kind: "newfile", dir: this.root, on: this.on })))
        .child(this.tool(t, "files-collapse", "mods/my-files/collapse-all.svg", "Collapse all folders", false, cx => this.collapseAll(cx)))
        .child(this.tool(t, "files-refresh", "mods/my-files/refresh.svg", "Refresh", false, cx => this.reload(cx))));
  }

  render(cx) {
    if (this.menu) return this.menu.render(theme());
    if (this.dialog) return this.dialog.render(theme());
    this.resolveTab();
    this.slide.sync(cx);
    if (this.treeFocus && Date.now() - this.focusSet > 400) this.treeFocused = this.treeFocus.is_focused();
    if (props()?.sidebar === true) this.takeSignal(cx);
    if (this.locKey() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    this.tryReload(cx);
    const t = theme();
    const filtering = props()?.sidebar === true && this.filterOpen;
    const searching = filtering && this.filterText.trim() !== "";
    if (searching) this.loadFilter(cx);
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    const sidebar = props()?.sidebar === true;
    if (sidebar) this.syncActive(cx);
    const onSize = (size, cx) => {
      const width = size.width / settings().zoom;
      const changed = this.width === undefined || (width < 160) !== (this.width < 160);
      this.width = width;
      if (changed) cx.notify();
    };
    const swipe = sidebar ? swipeHandler(this) : null;
    if (sidebar && this.width < 160) return div().id("files").size_full().on_size_change(onSize).when(sidebar, el => el.on_scroll_wheel(swipe));
    const collapsed = sidebar && this.collapsed();
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(sidebar, el => el.on_size_change(onSize).on_scroll_wheel(swipe))
      .when(!bare, el => el.rounded(14).bg(t.background).border_1().border_color(t.border))
      .child(sidebar ? this.sidebarHeader(t, collapsed) : h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? "")))
      .when(!collapsed && searching, el => el.child(this.filterPanel(t)))
      .when(!collapsed && !searching && !this.file, el => el.child(this.tree(t, sidebar)))
      .when(!collapsed && Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
