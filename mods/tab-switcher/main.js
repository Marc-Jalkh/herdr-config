import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, checking, run, closeOverlay, props, theme, shared, setShared, settings, exec } from "herdr";

const PRESS = { duration: 110, easing: "ease-out" };
const VISIBLE = 5;
const CARD_W = 232;
const CARD_H = 198;
const PREVIEW_H = 142;
const SHOW_LINES = 20;
const KEEP_LINES = 24;
const LOAD_TABS = 12;
const RECENT_MAX = 30;
const IDLE_COMMIT = 1200;
const LINE_H = 6.5;

function previewPanes(tabPanes) {
  const terms = tabPanes.filter(p => p.terminal);
  if (!terms.length) return tabPanes.slice(0, 1);
  const lead = terms.find(p => p.program?.agent) ?? terms[0];
  const second = terms.find(p => p !== lead);
  return second ? [lead, second] : [lead];
}

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

function switchTo(id) {
  const space = spaces().find(s => s.tabs.some(tab => tab.id === id));
  if (!space) return;
  if (!space.active) run("space.select", { id: space.id });
  run("tab.select", { id });
}

export default class TabSwitcher extends View {
  init(_props, cx) {
    this.h = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.done = false;
    this.armed = undefined;
    this.timer = null;
    this.ctrl = false;
    this.previews = new Map();
    this.loaded = null;
    if (!checking()) this.h.focus();
  }

  load(session, allPanes, cx) {
    const key = session.list.join(",");
    if (key === this.loaded) return;
    this.loaded = key;
    const addresses = [];
    for (const id of session.list.slice(0, LOAD_TABS)) {
      for (const p of previewPanes(allPanes.filter(x => x.tab === id))) {
        if (p.terminal && !addresses.includes(p.terminal)) addresses.push(p.terminal);
      }
    }
    cx.spawn(async (cx) => {
      const results = await Promise.all(addresses.map(async (address) => {
        try {
          const r = await exec("hc", ["read", address], { timeout: 1500 });
          const lines = String(r.stdout ?? "").split("\n").map(l => l.replace(/\s+$/, ""));
          while (lines.length && lines[lines.length - 1] === "") lines.pop();
          return [address, lines.slice(-KEEP_LINES).map(l => l.slice(0, 140))];
        } catch {
          return [address, []];
        }
      }));
      if (this.loaded !== key) return;
      for (const [address, lines] of results) this.previews.set(address, lines);
      cx.notify();
    });
  }

  previewBox(t, pane) {
    if (!pane?.terminal) {
      return div().flex_1().min_w(0).h_full().flex().items_center().justify_center().px(6).text_size(11).text_color(t.dim)
        .child(div().truncate().child(pane?.program?.name ?? pane?.title ?? ""));
    }
    const lines = (this.previews.get(pane.terminal) ?? []).slice(-SHOW_LINES);
    return v_flex().flex_1().min_w(0).h_full().justify_end().overflow_hidden()
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(6.5).line_height(1).text_color(t.foreground).opacity(0.85)
      .children(lines.map((l, k) => div().h(LINE_H).flex_none().whitespace_nowrap().overflow_hidden().child(l === "" ? " " : l)));
  }

  finish(id, close = true) {
    if (this.done) return;
    this.done = true;
    this.timer?.cancel();
    this.timer = null;
    if (id) {
      const stored = shared("recent.tabs");
      const recent = Array.isArray(stored) ? stored : [];
      setShared("recent.tabs", [id, ...recent.filter(x => x !== id)].slice(0, RECENT_MAX));
    }
    setShared("recent.session", null);
    if (close && !checking()) closeOverlay(props().overlay);
  }

  commit(index) {
    const session = shared("recent.session");
    if (!session) return this.finish(null);
    this.finish(session.list[index ?? session.index]);
  }

  cancel() {
    const session = shared("recent.session");
    if (!session) return this.finish(null);
    switchTo(session.origin);
    this.finish(session.origin);
  }

  async close() {
    if (this.done) return;
    const session = shared("recent.session");
    this.finish(session ? session.list[session.index] : null, false);
  }

  arm(session, cx) {
    if (session.index === this.armed) return;
    this.armed = session.index;
    this.scroll.scroll_to_item(session.index);
    this.timer?.cancel();
    const index = session.index;
    this.timer = cx.timer.after(IDLE_COMMIT, () => {
      this.timer = null;
      if (this.done || this.ctrl) return;
      const now = shared("recent.session");
      if (now && now.index === index) this.commit();
    });
  }

  render(cx) {
    const t = theme();
    const session = shared("recent.session");
    if (checking()) return div();
    if (!session) {
      this.finish(null);
      return div();
    }
    this.arm(session, cx);
    const allPanes = panes();
    const allSpaces = spaces();
    const rows = session.list.map((id, i) => {
      const space = allSpaces.find(s => s.tabs.some(tab => tab.id === id));
      const tab = space?.tabs.find(x => x.id === id);
      return tab ? { id, i, tab, space } : null;
    }).filter(Boolean);
    this.load(session, allPanes, cx);
    return v_flex().id("recent-tabs").track_focus(this.h).w_full().min_h(0).bg(t.popover).rounded(14).text_size(13)
      .on_modifiers_changed((e, cx) => {
        if (e.modifiers.control) { this.ctrl = true; return; }
        this.commit();
        cx.stop_propagation();
        cx.notify();
      })
      .on_key_down((e, cx) => {
        if (e.modifiers.control) this.ctrl = true;
        if (e.key === "escape") this.cancel();
        else if (e.key === "enter") this.commit();
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().id("recent-strip").w_full().p(12).gap(10).overflow_x_scroll().track_scroll(this.scroll)
        .children(rows.map(({ id, i, tab, space }) => {
          const tabPanes = allPanes.filter(p => p.tab === id);
          const lead = tabPanes.find(p => p.program?.agent) ?? tabPanes[0];
          const program = lead?.program;
          const shown = previewPanes(tabPanes);
          const selected = i === session.index;
          const boxes = [];
          shown.forEach((p, k) => {
            if (k > 0) boxes.push(div().w(1).h_full().flex_none().bg(t.border));
            boxes.push(this.previewBox(t, p));
          });
          return v_flex().id(`recent-tab-${id}`).w(CARD_W).h(CARD_H).flex_none().rounded(10).border(2).border_color(selected ? t.accent : "#00000000").when(selected, el => el.bg(t.selected))
            .overflow_hidden().text_color(t.foreground).hover(s => s.bg(t.hover)).cursor_pointer()
            .active(s => s.opacity(0.55)).transition("opacity", PRESS)
            .on_click((_e, cx) => {
              setShared("recent.session", { ...session, index: i });
              switchTo(id);
              this.commit(i);
              cx.notify();
            })
            .child(h_flex().w_full().h(PREVIEW_H).flex_none().p(6).rounded(8).bg(t.background).overflow_hidden()
              .children(boxes))
            .child(v_flex().w_full().flex_1().min_h(0).px(8).py(4).gap(1).justify_center()
              .child(h_flex().w_full().gap(6).items_center()
                .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
                .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(label(tab, lead)))
                .when(tab.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
                .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status]))))
              .child(div().w_full().truncate().text_size(11).text_color(t.dim).child(space.name)));
        })));
  }
}
