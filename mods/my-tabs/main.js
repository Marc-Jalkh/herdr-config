import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, checking, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings, keys, nextCommand } from "herdr";
import { projectChip } from "./projectchip.js";
import { Poll, group, who } from "./usage.js";
import { Slide } from "./slide.js";
import { sparkle } from "./spark.js";
import { MobileToolbar } from "./mobile-toolbar.js";
import { PeekWatch, closePeek, isCollapsed, peekOpen } from "./peek.js";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";

const PRESS = { duration: 110, easing: "ease-out" };
const SLOT_GAP = 2;
const SLIDE = { response: 220, damping: 1, epsilon: 0.5 };
const RECENT_MAX = 30;
const SWITCHER_CARDS = 5;

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}


// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;
const TAB_BODY = 30;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class Tabs extends View {
  init(_props, cx) {
    // Opened as the popup listing tabs scrolled out of view.
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    if (!checking()) closePeek();
    this.peek = new PeekWatch(() => window()?.visible !== false);
    this.press = null;
    this.drag = null;
    this.session = 0;
    this.hovered = null;
    this.usagePoll = new Poll();
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.slide = new Slide();
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
    this.mobile = new MobileToolbar();
    if (!checking()) cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const name = String(c).split(".").pop();
        if (name === "recent") this.recent(1);
        else if (name === "recent-back") this.recent(-1);
        else this.mobile.command(name, cx);
        cx.notify();
      }
    });
  }

  trackRecent() {
    if (checking()) return;
    const all = spaces().flatMap(s => s.tabs.map(tab => tab.id));
    const existing = new Set(all);
    const stored = shared("recent.tabs");
    const base = Array.isArray(stored) ? stored : [];
    let next = existing.size ? base.filter(id => existing.has(id)) : base;
    const current = focused()?.tab;
    if (current && current !== this.lastTab && !shared("recent.session")) {
      this.lastTab = current;
      if (existing.has(current)) next = [current, ...next.filter(id => id !== current)];
    }
    next = next.slice(0, RECENT_MAX);
    if (next.length !== base.length || next.some((id, i) => id !== base[i])) setShared("recent.tabs", next);
  }

  switchTo(id) {
    const space = spaces().find(s => s.tabs.some(tab => tab.id === id));
    if (!space) return;
    if (!space.active) run("space.select", { id: space.id });
    run("tab.select", { id });
  }

  recent(step) {
    let session = shared("recent.session");
    if (!session) {
      const current = focused()?.tab;
      if (!current) return;
      const all = spaces().flatMap(s => s.tabs.map(tab => tab.id));
      const existing = new Set(all);
      const stored = shared("recent.tabs");
      const recent = (Array.isArray(stored) ? stored : []).filter(id => existing.has(id) && id !== current);
      const rest = all.filter(id => id !== current && !recent.includes(id));
      const list = [current, ...recent, ...rest].slice(0, RECENT_MAX);
      if (list.length < 2) return;
      session = { list, index: 0, origin: current };
      setShared("recent.session", session);
      const shown = Math.min(list.length, SWITCHER_CARDS);
      openOverlay({ mod: "tab-switcher", kind: "dialog", width: shown * 232 + (shown - 1) * 10 + 24 + 12, height: 146 + 52 + 24 + 12 });
    }
    const n = session.list.length;
    const index = (session.index + step + n) % n;
    setShared("recent.session", { ...session, index });
    this.switchTo(session.list[index]);
  }

  async close() {
    if (this.menu) return;
    this.peek?.stop();
    this.usagePoll?.stop();
    closePeek();
  }

  // The scroll position only settles after layout: look once things have moved.
  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, cx => {
      this.measuring = null;
      // Size observers schedule a fresh measurement when the strip gets space.
      const next = this.hidden(), key = e => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  // Tabs at least partly scrolled out of view on each side, nearest first.
  hidden() {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  dragLayout(dx) {
    const { id, index } = this.press;
    const pitch = this.shown.map(tab => this.widths.get(tab.id));
    if (pitch.some(w => w === undefined) || this.shown[index]?.id !== id) return null;
    const pos = [0];
    for (const w of pitch) pos.push(pos[pos.length - 1] + w + SLOT_GAP);
    const own = pitch[index];
    const clamped = Math.max(-pos[index], Math.min(pos[pos.length - 1] - SLOT_GAP - pos[index] - own, dx));
    const centre = pos[index] + own / 2 + clamped;
    let target = 0;
    pitch.forEach((w, j) => { if (j !== index && pos[j] + w / 2 < centre) target++; });
    return { dx: clamped, target };
  }

  dragMove(e, cx) {
    const dx = (e.position.x - this.press.startX) / settings().zoom;
    if (!this.drag && Math.abs(dx) <= 4) return;
    const next = this.dragLayout(dx);
    if (!next) return;
    const was = this.drag;
    if (was && was.dx === next.dx && was.target === next.target) return;
    this.drag = { id: this.press.id, index: this.press.index, dx: next.dx, target: next.target, settled: false, key: "" };
    cx.notify();
  }

  endDrag(cx) {
    this.drag = null;
    this.session++;
    cx.notify();
  }

  release(cx) {
    const press = this.press;
    this.press = null;
    if (!press) return;
    const drag = this.drag;
    if (!drag) {
      run("tab.select", { id: press.id });
      return;
    }
    if (drag.target === drag.index) {
      this.drag = null;
      cx.notify();
      return;
    }
    const step = drag.target > drag.index ? 1 : -1;
    let snap = 0;
    for (let j = drag.index + step; step > 0 ? j <= drag.target : j >= drag.target; j += step) {
      snap += step * ((this.widths.get(this.shown[j].id) ?? 0) + SLOT_GAP);
    }
    const settled = { ...drag, dx: snap, settled: true, key: this.shown.map(tab => tab.id).join(",") };
    this.drag = settled;
    run("tab.move", { id: drag.id, index: drag.target + 1 });
    cx.timer.after(400, cx => { if (this.drag === settled) this.endDrag(cx); });
    cx.notify();
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The first space follows the saved layout clicks. Only a space switch
  // restores a panel from the tab row's own store.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    const stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const tabs = (spaces().find(s => s.active)?.tabs ?? []).filter(tab => this.menu.ids.includes(tab.id));
    const pick = tab => { close(); run("tab.select", { id: tab.id }); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(6).bg(t.popover).rounded(14).text_size(13)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(34).px(12).gap(8).rounded(8).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .active(s => s.opacity(0.55)).transition("opacity", PRESS)
          .on_click(() => pick(tab))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
          .when(tab.status === "working", el => el.child(sparkle(t)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded_full().flex_none().bg(t[tab.status])))
          .child(div().size(15).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(15).text_color(t.muted) : image(program.icon).size(15))));
      }));
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    this.trackRecent();
    this.slide.sync(cx);
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (this.drag && (!shown.some(tab => tab.id === this.drag.id) || (this.drag.settled && shown.map(tab => tab.id).join(",") !== this.drag.key))) {
      this.drag = null;
      this.press = null;
      this.session++;
    }
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    if (peekOpen() && !isCollapsed()) closePeek();
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    const lights = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && Boolean(root?.traffic_lights);
    const sidebarPx = sidebar?.hidden ? 0 : sidebar?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const showToggle = Boolean(sidebar) && (Boolean(sidebar.hidden) || (lights && !expanded(sidebarPx)));
    const togglePad = showToggle ? Math.max(0, (lights ? 78 : 10) - sidebarPx) : 0;
    const lightsPadding = showToggle ? togglePad : lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - sidebarPx)
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = showToggle ? 34 : 0;
    const compact = rowWidth - (showToggle ? lightsPadding : Math.max(10, lightsPadding)) - 12 - captions - restore - 28 < 90;
    const left = showToggle ? lightsPadding : Math.max(compact ? 4 : 10, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const folded = Boolean(sidebar) && isCollapsed();
    const chipRoom = folded && !compact && rowWidth - left - right - restore - captionWidth - 28 > 420 ? 178 : 0;
    this.mobile.sync(cx);
    const roomBeforeMobile = rowWidth - left - right - restore - captionWidth - 28 - chipRoom;
    const tabRoom = roomBeforeMobile - this.mobile.fit(roomBeforeMobile);
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0);
    const iconWidths = enabled.filter(panel => panel === "files" || panel === "changes").length * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const mac = w?.platform === "macos";
    const bindings = keys().filter(k => k.section === "global");
    const shortcut = action => formatShortcut(bindings.find(k => k.action === action)?.keys, mac);
    const tip = (label, action) => { const hint = shortcut(action); return hint ? `${label}  ${hint}` : label; };
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28, hint = label) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? 9999 : 8).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .accessibility_label(label).tooltip(hint).on_mouse_down("left", stop).on_click(action).child(icon);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const ink = c.active ? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const position = c.settled ? 0 : shown.filter(x => !x.settled).findIndex(x => x.id === c.id) + 1;
      const hint = position >= 1 && position <= 9 ? shortcut(`tab.select:${position}`) : "";
      const showClose = c.active || this.hovered === c.id;
      const usage = this.hovered === c.id ? group(allPanes.filter(p => p.tab === c.id && p.terminal).map(p => ({ name: who(p.program), address: p.terminal }))) : "";
      const heading = hint ? `${name}  ${hint}` : name;
      const drag = this.drag;
      const dragged = drag?.id === c.id;
      const gap = (this.widths.get(drag?.id) ?? 0) + SLOT_GAP;
      const shift = !drag || dragged ? 0
        : drag.target > drag.index && i > drag.index && i <= drag.target ? -gap
        : drag.target < drag.index && i >= drag.target && i < drag.index ? gap : 0;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_BODY).pl(squeeze ? 6 : 10).pr(squeeze ? 6 : 6).gap(squeeze ? 4 : 6).rounded(10).items_center().flex_none().text_size(12.5)
        .tooltip(usage ? `${heading}\n${usage}` : heading)
        .active(s => s.opacity(0.55)).transition("opacity", PRESS)
        .when(c.active, el => el.bg(t.selected).shadow_sm().font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - 4))))
        .when(!c.active, el => el.hover(s => s.bg(t.hover)))
        .when(dragged, el => el.bg(t.selected).shadow_md())
        .text_color(ink)
        .on_hover((hovered, cx) => {
          const next = hovered ? c.id : this.hovered === c.id ? null : this.hovered;
          if (next === this.hovered) return;
          this.hovered = next;
          if (hovered) this.usagePoll.start(cx);
          else if (!next) this.usagePoll.stop();
          cx.notify();
        })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.press = { id: c.id, startX: e.position.x, index: i };
          this.drag = null;
          if (e.click_count === 2) run("tab.rename", { id: c.id });
        })
        .on_mouse_up("left", (_e, cx) => this.release(cx))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && !c.active && c.status === "working", el => el.child(sparkle(t)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded_full().flex_none().bg(t[c.status])))
        .when(!squeeze, el => el.child(h_flex().id(`close-${c.id}`).size(16).flex_none().items_center().justify_center().rounded_full()
          .when(showClose, b => b.text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
            .active(s => s.opacity(0.55)).transition("opacity", PRESS)
            .accessibility_label("Close tab").tooltip(tip("Close tab", "tab.close"))
            .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
            .child(svg("mods/pane/close.svg").size(11)))));
      return h_flex().id(`tab-slot-${c.id}-${this.session}`).h(TAB_HEIGHT).items_center().flex_none().mr(SLOT_GAP)
        .relative().left(dragged ? drag.dx : shift)
        .when(!dragged || drag.settled, el => el.spring("left", SLIDE))
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .child(tab);
    };
    this.shown = shown;
    const ids = new Set(shown.map(tab => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id)), hiddenRight = this.edges.right.filter(id => ids.has(id));
    // How many tabs are off that side; a click lists them.
    const more = (side, hidden) => div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center().when(side === "left", el => el.mr(4)).when(side === "right", el => el.ml(4).mr(6))
      .child(h_flex().id(`more-${side}`).h(22).px(7).items_center().rounded_full().text_size(11.5).font_medium()
        .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .active(s => s.opacity(0.55)).transition("opacity", PRESS)
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "my-tabs", kind: "popup", width: 220,
          height: Math.min(310, hidden.length * 31 + 10), props: { hidden } }))
        .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = side => div().absolute().top(0).h_full().w(36).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, enabled, cx);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(TAB_BODY).px(9).gap(6).flex_none().items_center().rounded(10)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected).shadow_sm()).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .active(s => s.opacity(0.55)).transition("opacity", PRESS)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label));
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move((e, cx) => {
        if (this.press) {
          if (e.pressed_button !== "left") {
            const dragging = Boolean(this.drag);
            this.press = null;
            this.drag = null;
            if (dragging) cx.notify();
          } else this.dragMove(e, cx);
        }
        this.peek.move(e, cx);
      })
      .on_mouse_up("left", (_e, cx) => this.release(cx))
      .on_window_mouse_up("left", (_e, cx) => this.release(cx))
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.measure(cx); })
      .when(showToggle, el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center().mr(8)
        .child(Button.new("sidebar-toggle").size(26).flex_none().flex().items_center().justify_center().rounded(8)
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .active(s => s.opacity(0.55)).transition("opacity", PRESS)
          .accessibility_label("Expand sidebar").tooltip(tip(sidebar?.hidden ? "Show sidebar" : "Expand sidebar", "layout.toggle:sidebar")).on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .when(chipRoom > 0, el => { const chip = projectChip(t, 170); return chip ? el.child(h_flex().h(TAB_HEIGHT).self_end().flex_initial().min_w(0).items_center().mr(8).overflow_hidden().child(this.slide.slide(chip, "project-chip"))) : el; })
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_initial().min_w(0).h_full().overflow_hidden()
        .child(this.slide.slide(h_flex().h_full().flex_initial().min_w(0), "tab-strip")
          .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
            .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
            .children(shown.map(item))))
        .when(hiddenLeft.length > 0, el => el.child(fade("left")))
        .when(hiddenRight.length > 0, el => el.child(fade("right"))))
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }), false, undefined, tip("New tab", "tab.new"))))
      .child(div().flex_1())
      .when(this.mobile.mode !== "none", el => { const bar = this.mobile.view(t, tip); return bar ? el.child(bar) : el; })
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
