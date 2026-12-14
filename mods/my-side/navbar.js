import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, settings, shared, spaces } from "herdr";
import { icon } from "./menus.js";
import { findNode } from "./sidebar.js";
import { swipeHandler } from "./switcher.js";
import { openPeek, peekOpen } from "./peek.js";

const PRESS = { duration: 110, easing: "ease-out" };
const SPRING = { response: 240, damping: 1, epsilon: 0.5 };
const NAV = "sidebar-nav";
const INSET = 2;
const ITEMS = [
  { child: "sidebar-files", glyph: "files", label: "Files", tip: "Files" },
  { child: "sidebar-git", glyph: "git-branch", label: "Git", tip: "Source Control" },
  { child: "sidebar-prs", path: "mods/my-prs/prs.svg", label: "PRs", tip: "Pull Requests" },
];

function select(item) {
  run("layout.select", { stack: NAV, child: item.child });
  if (peekOpen()) openPeek(item.child);
}

function segment(t, item, active, count, compact) {
  return h_flex().id(`nav-${item.child}`).flex_1().min_w(0).h_full().gap(6).items_center().justify_center().rounded(8)
    .cursor_pointer().active(s => s.opacity(0.55)).transition("opacity", PRESS).tooltip(item.tip).text_size(12.5).font_medium()
    .text_color(active ? t.foreground : t.muted)
    .when(!active, el => el.hover(s => s.text_color(t.foreground)))
    .on_click(() => select(item))
    .child(item.path ? svg(item.path).size(14).flex_none() : icon(item.glyph, 14))
    .when(!compact, el => el.child(div().child(item.label)))
    .when(count > 0, el => el.child(div().text_size(11).font_normal().text_color(t.dim).child(count > 99 ? "99+" : String(count))));
}

export function navbar(t, owner, narrow) {
  const root = h_flex().id("nav-root").size_full().on_scroll_wheel(swipeHandler(owner));
  if (narrow) return root;
  const node = findNode(layout(), NAV);
  const active = node?.active ?? ITEMS[0].child;
  const at = Math.max(0, ITEMS.findIndex(item => item.child === active));
  const counts = shared("git.changes");
  const spaceId = spaces().find(s => s.active)?.id;
  const changes = Number((counts && typeof counts === "object" ? counts[spaceId] : 0) ?? 0);
  const reviewCounts = shared("prs.count");
  const reviews = Number((reviewCounts && typeof reviewCounts === "object" ? reviewCounts[spaceId] : 0) ?? 0);
  const width = owner.navWidth ?? 0;
  const segment_w = Math.max(0, (width - INSET * 2) / ITEMS.length);
  const compact = width > 0 && segment_w < 60;
  return root.px(10).items_center()
    .child(h_flex().id("nav-track").relative().flex_1().min_w(0).h(28).p(INSET).rounded(10).bg("#0000002e")
      .on_size_change((size, cx) => {
        const next = size.width / settings().zoom;
        if (Math.abs(next - (owner.navWidth ?? 0)) < 0.5) return;
        owner.navWidth = next;
        cx.notify();
      })
      .when(width > 0, el => el.child(div().id(`nav-thumb-${Math.round(width)}`).absolute().top(INSET).left(INSET + at * segment_w).w(segment_w).h(28 - INSET * 2)
        .rounded(8).bg("#ffffff1f").shadow_sm()
        .spring("left", SPRING)))
      .children(ITEMS.map(item => segment(t, item, active === item.child, item.child === "sidebar-git" ? changes : item.child === "sidebar-prs" ? reviews : 0, compact))));
}
