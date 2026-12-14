import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { openOverlay, run, shared, spaces } from "herdr";

const STRONG = { ansi6: "#2aa5b8", ansi3: "#e8893a", ansi4: "#0a7aff", ansi5: "#7a5af0", ansi2: "#30a46c", ansi1: "#e0457b" };
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const fillOf = (t, color) => STRONG[color ?? "ansi6"]
  || (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : t[color ?? "ansi6"] ?? t.ansi6);

const mark = (name, fill, size, text, radius) => h_flex().size(size).flex_none().rounded(radius).bg(fill)
  .items_center().justify_center().text_size(text).font_semibold()
  .text_color(/^#[0-9a-f]{6}$/i.test(fill) && !Object.values(STRONG).includes(fill) && luminance(fill) > 0.18 ? "#1b1b1b" : "#ffffff")
  .child(EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?"));

const labelOf = name => {
  const emoji = EMOJI.exec(name)?.[0];
  return emoji ? name.slice(emoji.length).trimStart() || name : name;
};

export function projectChip(t, maxWidth) {
  const space = spaces().find(s => s.active);
  if (!space) return null;
  const fill = fillOf(t, (shared("space.colors") ?? {})[space.id]);
  const stop = (_e, cx) => cx.stop_propagation();
  return h_flex().id("project-chip").min_w(0).flex_initial().h(28).px(6).gap(7).items_center().rounded(8)
    .when(maxWidth !== undefined, el => el.max_w(maxWidth))
    .hover(s => s.bg(t.hover)).tooltip("Double-click to rename")
    .on_mouse_down("left", stop)
    .on_mouse_down("right", (_e, cx) => {
      cx.stop_propagation();
      openOverlay({ mod: "my-side", kind: "popup", width: 240, height: 270, props: { menu: "space", space: space.id } });
    })
    .on_click(e => { if (e.click_count === 2) run("space.rename", { id: space.id }); })
    .child(mark(space.name, fill, 18, 10, 5))
    .child(div().flex_initial().min_w(24).truncate().text_size(13.5).font_medium().text_color(t.foreground).child(labelOf(space.name)))
    .when(Boolean(space.branch), el => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(space.branch)));
}
