import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { keys, openOverlay, panes, run, shared, spaces, terminals, theme, window } from "herdr";
import { Poll, group, who } from "./usage.js";
import { formatShortcut, icon } from "./menus.js";
import { EMOJI, chipFill, letterMark, tone } from "./spaces.js";
import { pretint } from "./tint.js";

const PRESS = { duration: 110, easing: "ease-out" };
const SPRING = { response: 320, damping: 1, epsilon: 0.5 };
const GESTURE = 40;
const WHEEL = 60;
const WHEEL_GAP = 300;
const WHEEL_LOCK = 350;
const STALE = 400;
const LOUD = new Set(["blocked", "done", "working"]);

const mac = () => window()?.platform === "macos";

export const bound = action =>
  formatShortcut(keys().find(k => k.section === "global" && k.action === action)?.keys, mac());

export const withHint = (label, action) => {
  const hint = action ? bound(action) : "";
  return hint ? `${label}  ${hint}` : label;
};

export const spaceMenu = id =>
  openOverlay({ mod: "my-side", kind: "popup", width: 240, height: 270, props: { menu: "space", space: id } });

const neighbour = step => {
  const list = spaces();
  const at = list.findIndex(s => s.active);
  if (at < 0 || list.length < 2) return null;
  return list[(at + step + list.length) % list.length];
};

const selectSpace = id => {
  pretint(theme(), spaces().find(s => s.id === id));
  run("space.select", { id });
};

const stepSpace = step => {
  const target = neighbour(step);
  if (target) pretint(theme(), target);
  run(step > 0 ? "space.next" : "space.prev");
};

export const labelOf = name => {
  const emoji = EMOJI.exec(name)?.[0];
  return emoji ? name.slice(emoji.length).trimStart() || name : name;
};

export function swipeHandler(owner) {
  return (e, cx) => {
    const s = owner.swipeState || (owner.swipeState = { live: false, armed: false, phased: false, sum: 0, at: 0, wheelAt: 0, lock: 0 });
    const phase = e.touch_phase;
    const now = Date.now();
    if (phase === "started") {
      s.live = true;
      s.armed = true;
      s.phased = true;
      s.sum = 0;
    } else if (phase === "ended" || phase === "cancelled") {
      s.live = false;
      s.armed = false;
      s.phased = true;
      s.sum = 0;
      return;
    } else if (s.live && now - s.at > STALE) {
      s.live = false;
      s.armed = false;
    }
    const { x, y } = e.delta;
    if (Math.abs(x) <= Math.abs(y)) return;
    cx.stop_propagation();
    s.at = now;
    if (s.live) {
      if (!s.armed) return;
      s.sum += x;
      if (Math.abs(s.sum) < GESTURE) return;
      s.armed = false;
      stepSpace(s.sum < 0 ? 1 : -1);
      s.sum = 0;
      return;
    }
    if (s.phased && !e.delta_lines) return;
    if (now < s.lock) return;
    if (now - s.wheelAt > WHEEL_GAP) s.sum = 0;
    s.wheelAt = now;
    s.sum += x;
    if (Math.abs(s.sum) < WHEEL) return;
    stepSpace(s.sum < 0 ? 1 : -1);
    s.sum = 0;
    s.lock = now + WHEEL_LOCK;
  };
}

function spaceTerminals(space) {
  const tabs = new Set(space.tabs.map(tab => tab.id));
  const all = terminals();
  const byAddress = new Map(all.map(k => [k.address, k]));
  const seen = new Set();
  const items = [];
  const add = (address, program) => {
    if (!address || address.includes("/") || seen.has(address)) return;
    seen.add(address);
    items.push({ name: who(program ?? byAddress.get(address)?.program), address });
  };
  for (const p of panes()) if (p.terminal && tabs.has(p.tab)) add(p.terminal, p.program);
  for (let i = 0; i < items.length; i++) {
    for (const k of all) if (k.parent === items[i].address && k.state === "live") add(k.address);
  }
  return items;
}

function chip(t, s, i, colors, owner) {
  const on = s.active;
  const hint = i < 9 ? bound(`space.select:${i + 1}`) : "";
  const heading = hint ? `${s.name}  ${hint}` : s.name;
  const usage = owner.hoveredSpace === s.id ? group(spaceTerminals(s)) : "";
  const tip = usage ? `${heading}\n${usage}` : heading;
  const loud = LOUD.has(s.status);
  return h_flex().id(`dock-${s.id}`).relative().size(30).flex_none().items_center().justify_center().rounded(10)
    .when(!on, el => el.hover(h => h.bg(t.hover)))
    .cursor_pointer().active(s => s.opacity(0.55)).transition("opacity", PRESS).tooltip(tip)
    .on_hover((over, cx) => {
      if (!owner.dockPoll) owner.dockPoll = new Poll();
      if (over) {
        owner.hoveredSpace = s.id;
        owner.dockPoll.start(cx);
      } else if (owner.hoveredSpace === s.id) {
        owner.hoveredSpace = null;
        owner.dockPoll.stop();
      }
      cx.notify();
    })
    .on_click(() => selectSpace(s.id))
    .on_mouse_down("right", () => spaceMenu(s.id))
    .child(letterMark(s.name, chipFill(t, colors[s.id]), 22, 11.5, 6).opacity(on ? 1 : 0.65))
    .when(loud, el => el.child(div().absolute().top(2).right(2).size(7).rounded_full().bg(tone(t, s.status))));
}

function nav(t, id, glyph, label, action, w, h) {
  return h_flex().id(id).w(w).h(h).flex_none().items_center().justify_center().rounded(8)
    .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
    .active(s => s.opacity(0.55)).transition("opacity", PRESS)
    .tooltip(withHint(label, action))
    .on_click((_e, cx) => { cx.stop_propagation(); stepSpace(action === "space.next" ? 1 : -1); })
    .child(icon(glyph, 13));
}

const CHIP = 30;
const GAP = 2;

export function dock(t, owner, narrow, width, machine, settings) {
  const list = spaces();
  const colors = shared("space.colors") ?? {};
  const activeAt = list.findIndex(s => s.active);
  const swipe = swipeHandler(owner);

  if (narrow) {
    const current = list[activeAt];
    const row = h_flex().id("dock-rail").size_full().items_center().justify_center().relative().pt(8).pb(8)
      .on_scroll_wheel(swipe);
    if (!current) return row;
    const mark = h_flex().id("dock-rail-mark").size(30).flex_none().items_center().justify_center().rounded(10)
      .tooltip(current.name).cursor_pointer().hover(s => s.bg(t.hover))
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .on_mouse_down("right", () => spaceMenu(current.id))
      .on_click(() => stepSpace(1))
      .child(letterMark(current.name, chipFill(t, colors[current.id]), 22, 11.5, 6));
    return width >= 60
      ? row.gap(2).child(nav(t, "dock-prev", "chevron-left", "Previous space", "space.prev", 16, 28))
        .child(mark)
        .child(nav(t, "dock-next", "chevron-right", "Next space", "space.next", 16, 28))
      : row.child(mark);
  }

  const key = `${activeAt}:${list.length}:${list[activeAt]?.id}`;
  if (owner.dockKey !== key) {
    owner.dockKey = key;
    if (activeAt >= 0) owner.scroll.scroll_to_item(activeAt + 1);
  }

  const plus = h_flex().id("dock-new").size(28).flex_none().items_center().justify_center().rounded(8)
    .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
    .active(s => s.opacity(0.55)).transition("opacity", PRESS)
    .tooltip(withHint("New space", "space.new")).on_click(() => run("space.new")).child(icon("plus", 15));

  const side = (id, justify) => h_flex().id(id).w(58).h_full().flex_none().gap(2).items_center()
    .when(justify === "end", el => el.justify_end());

  return h_flex().id("dock").size_full().relative().px(10).pt(8).pb(8).gap(2).items_center()
    .on_scroll_wheel(swipe)
    .child(side("dock-left", "start").child(machine))
    .child(h_flex().id("dock-middle").flex_1().min_w(0).h_full().items_center().justify_center()
      .child(h_flex().id("dock-strip").relative().min_w(0).max_w_full().h_full().gap(GAP).items_center().overflow_x_scroll()
        .track_scroll(owner.scroll).on_scroll_wheel(swipe)
        .when(activeAt >= 0, el => el.child(div().absolute().top(0).left(activeAt * (CHIP + GAP)).size(CHIP).rounded(10).bg(t.selected)
          .spring("left", { response: 240, damping: 1, epsilon: 0.5 })))
        .children(list.map((s, i) => chip(t, s, i, colors, owner)))))
    .child(side("dock-right", "end").child(plus).child(settings));
}
