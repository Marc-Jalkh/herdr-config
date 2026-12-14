import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, shared, spaces } from "herdr";
import { chipFill, letterMark } from "./spaces.js";
import { labelOf, spaceMenu } from "./switcher.js";

export function projectChip(t, maxWidth) {
  const space = spaces().find(s => s.active);
  if (!space) return null;
  const fill = chipFill(t, (shared("space.colors") ?? {})[space.id]);
  const stop = (_e, cx) => cx.stop_propagation();
  return h_flex().id("project-chip").min_w(0).flex_initial().h(28).px(6).gap(7).items_center().rounded(8)
    .when(maxWidth !== undefined, el => el.max_w(maxWidth))
    .hover(s => s.bg(t.hover)).tooltip("Double-click to rename")
    .on_mouse_down("left", stop)
    .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); spaceMenu(space.id); })
    .on_click(e => { if (e.click_count === 2) run("space.rename", { id: space.id }); })
    .child(letterMark(space.name, fill, 18, 10, 5))
    .child(div().flex_initial().min_w(24).truncate().text_size(13.5).font_medium().text_color(t.foreground).child(labelOf(space.name)))
    .when(Boolean(space.branch), el => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(space.branch)));
}
