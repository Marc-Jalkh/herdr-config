import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, checking, keys, layout, openOverlay, props, run, setShared, shared, spaces, theme, updates, window } from "herdr";
import { AgentList, groupedBySpace } from "./agents.js";
import { SidebarMenu, formatShortcut, icon } from "./menus.js";
import { SpaceList } from "./spaces.js";
import { dock, swipeHandler } from "./switcher.js";
import { Slide } from "./slide.js";
import { projectChip } from "./projectchip.js";
import { navbar } from "./navbar.js";
import { PeekWatch, closePeek } from "./peek.js";
import { frameBackground, sameFrame, spaceFill } from "./tint.js";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, sidebarMode, rememberWidth, toggleSidebar } from "./sidebar.js";

const PRESS = { duration: 110, easing: "ease-out" };

export default class SheetSide extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu) { this.menu = new SidebarMenu(options, cx); return; }
    this.part = options?.part ?? "top";
    this.peek = options?.peek === true;
    if (this.part === "top") this.slide = new Slide();
    if (this.peek && this.part === "top") this.watch = new PeekWatch(() => false);
    const persist = !checking();
    if (this.part === "top") {
      if (!this.peek) this.spaces = new SpaceList(cx, persist);
    } else if (this.part === "foot") {
      this.scroll = ScrollHandle.new();
    } else if (this.part === "agents") {
      this.agents = new AgentList(cx, persist);
    }
  }

  hintFor(label, bound) {
    const hint = bound ? formatShortcut(keys().find(k => k.section === "global" && k.action === bound)?.keys, window()?.platform === "macos") : "";
    return hint ? `${label}  ${hint}` : label;
  }

  button(t, id, glyph, label, action, bound) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(8)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .tooltip(this.hintFor(label, bound))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(icon(glyph, 15));
  }

  top(t, narrow, mac, cx) {
    const lights = mac && !window()?.fullscreen && window()?.titlebar === "none";
    if (this.spaces) this.spaces.current(spaces(), cx);
    const row = h_flex().size_full();
    if (narrow && lights) return row;
    const label = this.peek ? "Keep sidebar open" : narrow ? "Expand sidebar" : sidebarMode() === "hide" ? "Hide sidebar" : "Fold sidebar";
    const action = this.peek ? () => { closePeek(); toggleSidebar(); } : toggleSidebar;
    const toggle = this.button(t, "sheet-sidebar-toggle", "sidebar", label, action, "layout.toggle:sidebar");
    return row.pt(11).pl(lights ? 78 : 10).pr(10).gap(4).items_center().child(toggle)
      .when(!narrow, el => { const chip = projectChip(t); return chip ? el.child(h_flex().h(28).flex_1().min_w(0).items_center().overflow_hidden().child(this.slide.slide(chip, "project-chip"))) : el; });
  }

  // "Agents 12": the window has no status row to count them. Grouped by space, no
  // "Needs you" group says how many need you, so the heading does.
  agentsTitle(t) {
    const list = agents();
    const needs = groupedBySpace() ? list.filter(a => a.status === "blocked").length : 0;
    return h_flex().gap(6).items_center().child("Agents")
      .when(list.length > 0, el => el.child(div().text_color(t.dim).opacity(0.8).child(String(list.length))))
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
  }

  collapsed(id) {
    const px = findNode(layout(), id)?.size?.px;
    return typeof px === "number" && px <= 40;
  }

  toggleSection(id, weight) {
    if (this.collapsed(id)) run("layout.resize", { id, weight });
    else run("layout.resize", { id, px: 32 });
  }

  heading(t, title, section) {
    const row = h_flex().h(30).flex_none().items_center().justify_between()
      .text_size(11.5).font_medium().text_color(t.dim);
    if (!section || this.peek) return row.child(title);
    const collapsed = this.collapsed(section.id);
    return row.child(h_flex().id(`sheet-toggle-${section.id}`).flex_1().min_w(0).h(30).gap(5).items_center().cursor_pointer()
      .hover(s => s.text_color(t.foreground))
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .on_click(() => this.toggleSection(section.id, section.weight))
      .child(svg(`mods/workspace-chrome/chevron-${collapsed ? "right" : "down"}.svg`).size(13).flex_none())
      .child(title));
  }

  footer(t, narrow, width) {
    const machine = spaces().find(s => s.active)?.machine ?? null;
    const label = machine ?? "This computer";
    const openMachines = () => openOverlay({ mod: "my-side", kind: "popup", width: 240, height: 320,
      props: { menu: "machines" } });
    const { app, mode } = updates();
    const settings = this.button(t, "sheet-settings", "settings", "Settings", () => run("app.settings"), "app.settings")
      .relative().when(Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading))), el => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent)));
    const picker = this.button(t, "sheet-machines", machine ? "server" : "monitor", label, openMachines);
    return dock(t, this, narrow, width, picker, settings);
  }

  agentList(t, narrow) {
    const grouped = groupedBySpace();
    const sort = this.button(t, "sheet-agent-sort", grouped ? "layers" : "clock",
      `Sort agents: ${grouped ? "Grouped by space" : "Priority"}`,
      () => openOverlay({ mod: "agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }));
    if (!narrow && !this.peek && this.collapsed("agents")) {
      return v_flex().size_full().min_h(0).text_size(13)
        .child(this.heading(t, this.agentsTitle(t), { id: "agents", weight: 1 }).mx(10).child(sort));
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .when(!narrow, el => el.child(this.heading(t, this.agentsTitle(t), { id: "agents", weight: 1 }).mx(10).mt(6).child(sort)))
      .when(!narrow && agents().length === 0, el => el.child(div().px(10).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child("Agents show up here once they report their status.")))
      .child(v_flex().id("sheet-agents").flex_1().min_h(0).px(narrow ? 0 : 10)
        .overflow_y_scrollbar().mode("hover").children(this.agents.rows(t, narrow)))
      .when(narrow, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("sheet-agents-expand").text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip(this.hintFor("Expand sidebar", "layout.toggle:sidebar"))
          .on_click(toggleSidebar).child("»"))));
  }

  render(cx) {
    const t = theme();
    this.slide?.sync(cx);
    if (this.menu) return this.menu.render(t);
    const root = layout();
    const node = findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = this.peek ? false : !expanded(width);
    if (this.part === "top" && !this.peek) rememberWidth(root, node);
    if (this.part === "top" && !this.peek && !checking()) this.tint(t, cx);
    const view = this.view(t, node, narrow, width, cx);
    return this.peek ? view.on_mouse_down("left", (_e, cx) => cx.stop_propagation()) : view;
  }

  tint(t, cx) {
    const fill = spaceFill(t);
    if (fill && fill !== shared("space.accent")) setShared("space.accent", fill);
    const wanted = frameBackground(t);
    const current = layout();
    if (sameFrame(current.background, wanted)) return;
    run("layout.set", { layout: { ...current, background: wanted } });
  }

  view(t, node, narrow, width, cx) {
    switch (this.part) {
      case "top": {
        const row = this.top(t, narrow, window()?.platform === "macos", cx).on_scroll_wheel(swipeHandler(this));
        return this.watch ? row.on_window_mouse_move((e, cx) => this.watch.move(e, cx)) : row;
      }
      case "navbar": return navbar(t, this, narrow);
      case "foot": return this.footer(t, narrow, width);
      case "agents": return (this.agents ? this.agentList(t, narrow) : div().size_full()).on_scroll_wheel(swipeHandler(this));
      default: return div().size_full();
    }
  }

  async close() {
    this.watch?.stop();
    this.agents?.usagePoll.stop();
    this.dockPoll?.stop();
  }
}
