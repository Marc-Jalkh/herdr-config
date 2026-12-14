import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, exec, run, theme, settings, window, props, layout, shared, setShared, checking } from "herdr";
import { swipeHandler } from "./swipe.js";
import { Slide } from "./slide.js";
import { sparkle } from "./spark.js";

const FIELDS = "number,title,author,isDraft,headRefName,url,reviewDecision,updatedAt";
const ROW = 28;
const INTERVAL = 120000;
const HIDDEN = 30000;
const TIMEOUT = 30000;
const KEEP_LIMIT = 8;
const SECTIONS = [
  { id: "branch", title: "This branch" },
  { id: "review", title: "Review requested" },
  { id: "mine", title: "My pull requests" },
];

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

function ago(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return months < 12 ? `${months}mo` : `${Math.floor(days / 365)}y`;
}

function brief(text) {
  const line = String(text ?? "").trim().split("\n").filter(Boolean).slice(0, 2).join(" ");
  return line.length > 220 ? line.slice(0, 220) + "…" : line || "gh failed";
}

function opener(url) {
  const platform = window()?.platform;
  if (platform === "windows") return exec("cmd", ["/c", "start", "", url], { timeout: 10000 });
  if (platform === "linux") return exec("xdg-open", [url], { timeout: 10000 });
  return exec("open", [url], { timeout: 10000 });
}

const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

export default class Prs extends View {
  init(_props, cx) {
    this.cache = new Map();
    this.roots = new Map();
    this.slide = new Slide();
    this.open = { branch: true, review: true, mine: true };
    this.hiddenSince = 0;
    if (checking()) return;
    cx.timer.every(5000, cx => this.tick(cx));
  }

  isShown() {
    if (window()?.visible === false) return false;
    if (props()?.sidebar !== true) return true;
    const root = layout();
    if (findNode(root, "sidebar")?.hidden) return false;
    const nav = findNode(root, "sidebar-nav");
    if (nav && (nav.active ?? "sidebar-files") !== "sidebar-prs") return false;
    return !(this.width < 160);
  }

  tick(cx) {
    this.due(cx);
  }

  due(cx) {
    const context = this.context;
    if (!context || this.loading === context) return;
    if (!this.isShown()) {
      if (!this.hiddenSince) this.hiddenSince = Date.now();
      return;
    }
    const now = Date.now();
    const away = this.hiddenSince ? now - this.hiddenSince : 0;
    this.hiddenSince = 0;
    if (!context.at || away > HIDDEN || now - context.at >= INTERVAL) this.refresh(cx);
  }

  remember() {
    const root = this.root;
    if (!root || this.repo !== true) return;
    this.cache.delete(root);
    this.cache.set(root, { branch: this.branch, detached: this.detached, sections: this.sections, error: this.error });
    while (this.cache.size > KEEP_LIMIT) this.cache.delete(this.cache.keys().next().value);
  }

  visit(loc, key) {
    this.context = { key, cwd: loc.cwd, on: loc.on, space: loc.space, at: 0 };
    this.root = this.roots.get(key) ?? null;
    this.repo = null;
    this.branch = null;
    this.detached = false;
    this.sections = null;
    this.error = null;
    const hit = this.root ? this.cache.get(this.root) : null;
    if (hit) {
      this.repo = true;
      this.branch = hit.branch;
      this.detached = hit.detached;
      this.sections = hit.sections;
      this.error = hit.error;
      this.publishCount();
    }
  }

  publishCount() {
    if (props()?.sidebar !== true || checking()) return;
    const id = this.context?.space;
    if (id === undefined || this.repo !== true) return;
    const review = this.sections?.review;
    if (!review?.items) return;
    const old = shared("prs.count");
    const map = old && typeof old === "object" && !Array.isArray(old) ? old : {};
    const live = new Set(spaces().map(s => s.id));
    const next = {};
    for (const [key, value] of Object.entries(map)) if (live.has(key)) next[key] = value;
    next[id] = review.items.length;
    const same = map === old && Object.keys(next).length === Object.keys(map).length && Object.keys(next).every(key => map[key] === next[key]);
    if (!same) setShared("prs.count", next);
  }

  refresh(cx) {
    const loc = location(), key = JSON.stringify(loc);
    if (key !== this.context?.key) this.visit(loc, key);
    const context = this.context;
    context.at = Date.now();
    if (!loc.cwd) {
      this.repo = false;
      return;
    }
    if (this.loading === context) return;
    this.loading = context;
    cx.spawn(async cx => {
      try {
        await this.load(context);
      } catch (e) {
        if (this.context === context) {
          this.repo = true;
          this.error = brief(e?.message ?? e);
          this.sections = null;
        }
      } finally {
        if (this.loading === context) this.loading = null;
        cx.notify();
      }
    });
    cx.notify();
  }

  async load(context) {
    const { cwd, on } = context;
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on, timeout: 10000 }).catch(() => null);
    if (this.context !== context) return;
    if (!top || top.code !== 0) {
      this.repo = false;
      this.root = null;
      this.error = null;
      this.sections = null;
      return;
    }
    const root = top.stdout.trim();
    this.roots.set(context.key, root);
    const gh = async args => {
      try {
        const r = await exec("gh", ["pr", "list", "--state", "open", ...args, "--json", FIELDS], { cwd: root, on, timeout: TIMEOUT });
        if (r.code !== 0) return { error: brief(r.stderr || r.stdout) };
        const list = JSON.parse(r.stdout);
        if (!Array.isArray(list)) return { error: "Unexpected gh output" };
        return { items: list };
      } catch (e) {
        return { error: brief(e?.message ?? e) };
      }
    };
    const branchPromise = exec("git", ["branch", "--show-current"], { cwd: root, on, timeout: 10000 })
      .then(r => (r.code === 0 ? r.stdout.trim() : ""))
      .catch(() => "");
    const reviewPromise = gh(["--search", "review-requested:@me", "--limit", "30"]);
    const minePromise = gh(["--author", "@me", "--limit", "30"]);
    const branch = await branchPromise;
    const branchResult = branch ? await gh(["--head", branch, "--limit", "20"]) : null;
    const [review, mine] = await Promise.all([reviewPromise, minePromise]);
    if (this.context !== context) return;
    const sections = { review, mine };
    if (branchResult) sections.branch = branchResult;
    const present = Object.values(sections);
    this.repo = true;
    this.root = root;
    this.branch = branch;
    this.detached = !branch;
    this.sections = sections;
    this.error = present.every(s => s.error) ? present[0].error : null;
    this.remember();
    this.publishCount();
  }

  openUrl(url) {
    if (!url) return;
    opener(url).catch(() => {});
  }

  openPr(p, e) {
    if (!p.url) return;
    if (e?.modifiers?.platform) {
      this.openUrl(p.url);
      return;
    }
    const now = Date.now();
    this.opening ??= new Map();
    if (now - (this.opening.get(p.url) ?? 0) < 2500) return;
    const old = shared("pr-view.tabs");
    const map = old && typeof old === "object" && !Array.isArray(old) ? old : {};
    const id = map[p.url];
    if (id && spaces().some(s => s.tabs.some(tab => tab.id === id))) {
      run("tab.select", { id });
      return;
    }
    this.opening.set(p.url, now);
    run("tab.new", { name: `#${p.number}`, mod: "pr-view", props: { pr: { url: p.url, number: p.number, root: this.root ?? this.context?.cwd, on: this.context?.on ?? null } } });
  }

  iconButton(t, id, label, action, spinning) {
    return h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(8)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(spinning ? sparkle(t) : svg("mods/my-prs/refresh.svg").size(14).flex_none());
  }

  header(t) {
    return h_flex().h(34).flex_none().px(10).gap(6).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child("Pull requests"))
      .child(this.iconButton(t, "prs-refresh", "Refresh", cx => this.refresh(cx), this.loading === this.context && Boolean(this.context)));
  }

  pill(t, label, color) {
    return div().flex_none().px(6).h(16).flex().items_center().rounded_full().bg(t.hover).text_size(10).text_color(color).child(label);
  }

  review(t, decision) {
    if (decision === "APPROVED") return this.pill(t, "Approved", t.done);
    if (decision === "CHANGES_REQUESTED") return this.pill(t, "Changes requested", t.blocked);
    if (decision === "REVIEW_REQUIRED") return this.pill(t, "Review required", t.working);
    return null;
  }

  sectionRow(t, id, title, open, toggle, extra) {
    return h_flex().id(id).h(ROW).flex_none().px(8).gap(5).items_center().rounded(10).cursor_pointer()
      .text_size(11.5).font_medium().text_color(t.dim).hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => toggle(cx))
      .child(icon(`chevron-${open ? "down" : "right"}`, 13))
      .child(div().flex_1().min_w(0).truncate().child(title))
      .when(Boolean(extra), el => el.child(extra));
  }

  prRow(t, section, p) {
    const review = this.review(t, p.reviewDecision);
    return v_flex().id(`pr-${section}-${p.url}`).h(48).flex_none().px(8).gap(2).justify_center().rounded(10).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click(e => this.openPr(p, e))
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`#${p.number}`))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(p.title)))
      .child(h_flex().gap(6).items_center().min_w(0).text_size(11).text_color(t.muted)
        .child(div().min_w(0).truncate().child(p.author?.login ?? ""))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(p.headRefName ?? ""))
        .when(p.isDraft, el => el.child(this.pill(t, "Draft", t.muted)))
        .when(Boolean(review), el => el.child(review))
        .child(div().flex_none().text_color(t.dim).child(ago(p.updatedAt))));
  }

  body(t) {
    const line = (text, tip) => div().h(ROW).px(8).flex().items_center().min_w(0).truncate().text_size(12).text_color(t.dim)
      .when(Boolean(tip), el => el.tooltip(tip)).child(text);
    const list = [];
    if (this.error) {
      list.push(line(this.error, this.error));
    } else if (!this.sections) {
      if (this.loading === this.context) list.push(line("Loading…"));
    } else {
      for (const sec of SECTIONS) {
        if (sec.id === "branch" && (this.detached || !this.sections.branch)) continue;
        const data = this.sections[sec.id];
        const items = data?.items;
        const open = this.open[sec.id];
        const pill = items ? this.pill(t, String(items.length), t.dim) : null;
        list.push(this.sectionRow(t, `prs-${sec.id}`, sec.title, open, cx => { this.open[sec.id] = !this.open[sec.id]; cx.notify(); }, pill));
        if (!open) continue;
        if (data?.error) list.push(line(data.error, data.error));
        else if (items && !items.length) list.push(line("No open pull requests"));
        else if (items) list.push(...items.map(p => this.prRow(t, sec.id, p)));
      }
    }
    return this.slide.slide(v_flex().id("prs-body").flex_1().min_h(0).px(2).pb(10).overflow_y_scrollbar().mode("hover")
      .children(list), "prs-body");
  }

  render(cx) {
    const t = theme();
    this.slide.sync(cx);
    const loc = location(), key = JSON.stringify(loc);
    if (key !== this.context?.key) this.visit(loc, key);
    if (!checking()) this.due(cx);
    const onSize = (size, cx) => {
      const width = size.width / settings().zoom;
      const changed = this.width === undefined || (width < 160) !== (this.width < 160);
      this.width = width;
      if (changed) cx.notify();
    };
    const swipe = props()?.sidebar === true ? swipeHandler(this) : null;
    if (this.width < 160) return div().id("prs").size_full().on_size_change(onSize).when(Boolean(swipe), el => el.on_scroll_wheel(swipe));
    return v_flex().id("prs").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(Boolean(swipe), el => el.on_scroll_wheel(swipe))
      .on_size_change(onSize)
      .child(this.header(t))
      .when(this.repo === false, el => el.child(div().px(16).h(ROW).flex().items_center().text_size(12).text_color(t.dim).child("Not a git repository")))
      .when(this.repo !== false, el => el.child(this.body(t)));
  }
}
