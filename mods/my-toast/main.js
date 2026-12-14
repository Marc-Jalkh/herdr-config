import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, props, closeOverlay, run, theme } from "herdr";

const KICK = 48;
const RETRIES = 4;
const DROP = 14;
const FADE = { duration: 180, easing: "ease-out" };
const SPRING = { response: 320, damping: 1, epsilon: 0.5 };
const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

export default class Toast extends View {
  init(_props, cx) {
    this.entering = !checking();
    this.drawn = false;
    if (!this.entering) return;
    cx.spawn(async cx => {
      for (let i = 0; i < RETRIES; i++) {
        await cx.sleep(KICK);
        if (this.drawn) break;
      }
      this.entering = false;
      cx.notify();
    });
  }

  render(cx) {
    if (this.entering) this.drawn = true;
    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .relative()
      .top(this.entering ? -DROP : 0)
      .opacity(this.entering ? 0 : 1)
      .spring("top", SPRING)
      .transition("opacity", FADE)
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(14)
      .gap(12)
      .items_center()
      .rounded(14)
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(h_flex().size(28).flex_none().items_center().justify_center().rounded(8).bg(t.raised)
        .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(10).rounded_full().flex_none().bg(t[DOT[p.level] ?? "accent"])))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground)))
            .child(div().flex_none().text_size(11).text_color(t.dim).child("now")))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded_full().bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
