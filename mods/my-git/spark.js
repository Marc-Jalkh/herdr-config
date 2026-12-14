import { div } from "gpui-kit";

export const sparkle = (t, color) => {
  const ink = color && color !== t.working ? color : t.muted;
  return div().w(12).h(12).flex_none().flex().items_center().justify_center()
    .child(div().size(7).rounded_full().bg(ink)
      .loop("opacity", { from: 0.2, to: 0.9, period: 1400, easing: "ease-in-out" })
      .loop("width", { from: 5, to: 8, period: 1400 })
      .loop("height", { from: 5, to: 8, period: 1400 }));
};
