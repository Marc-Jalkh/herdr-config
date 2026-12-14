import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { closeOverlay, props } from "herdr";
import { baseName, exists, must, openFile, signal, under } from "./ops.js";

const TITLES = { rename: "Rename", newfile: "New file", newfolder: "New folder" };

export class FilesDialog {
  constructor(dialog, cx) {
    this.d = dialog;
    this.error = null;
    this.busy = false;
    this.text = "";
    this.inputFocused = true;
    this.handle = cx.focus_handle();
    if (dialog.kind === "trash") {
      this.handle.focus();
      return;
    }
    const value = dialog.kind === "rename" ? dialog.name : "";
    this.text = value;
    this.input = InputState.new({ value, placeholder: dialog.kind === "newfolder" ? "Folder name" : "File name" });
    const dot = value.lastIndexOf(".");
    if (value) this.input.set_selected_range({ start: 0, end: dot > 0 ? dot : value.length });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.error = null; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.apply(cx));
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
  }

  apply(cx) {
    if (this.busy) return;
    const d = this.d;
    const name = this.text.trim();
    const bad = !name ? "Enter a name" : name.includes("/") ? "A name cannot contain /" : name === "." || name === ".." ? "Invalid name" : null;
    if (bad) {
      this.error = bad;
      cx.notify();
      return;
    }
    if (d.kind === "rename" && name === d.name) {
      closeOverlay(props().overlay);
      return;
    }
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const target = under(d.dir, name);
        if (await exists(target, d.on)) throw new Error(`"${name}" already exists`);
        if (d.kind === "rename") await must("mv", ["-n", under(d.dir, d.name), target], { on: d.on });
        else if (d.kind === "newfile") await must("sh", ["-c", 'set -C; : > "$1"', "new", target], { on: d.on });
        else await must("mkdir", [target], { on: d.on });
        signal({ expand: d.kind === "rename" ? null : d.dir });
        if (d.kind === "newfile") openFile(target, d.on);
        closeOverlay(props().overlay);
        return;
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.busy = false;
      }
      cx.notify();
    });
  }

  trash(cx) {
    if (this.busy) return;
    const d = this.d;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await must("trash", [under(d.dir, d.name)]);
        signal({});
        closeOverlay(props().overlay);
        return;
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.busy = false;
      }
      cx.notify();
    });
  }

  button(t, id, label, bg, fg, border, action) {
    return h_flex().id(id).h(30).px(14).items_center().rounded(10).border_1().border_color(border).bg(bg).text_color(fg)
      .text_size(12.5).font_medium().cursor_pointer().hover(s => s.opacity(0.88)).on_click(action).child(label);
  }

  render(t) {
    const d = this.d;
    const root = v_flex().id("files-dialog").track_focus(this.handle).size_full().min_h(0).p(14).gap(8).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "enter" && d.kind === "trash") this.trash(cx);
        else return;
        cx.stop_propagation();
      });
    if (d.kind === "trash") {
      return root
        .child(h_flex().items_center().gap(8)
          .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(`Move ${d.name} to Trash?`))
          .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
        .child(div().flex_1().min_h(0).text_size(12).text_color(this.error ? t.blocked : t.muted).child(this.error ?? "You can restore it from the Trash."))
        .child(h_flex().gap(8).justify_end()
          .child(this.button(t, "files-trash-cancel", "Cancel", t.raised, t.foreground, t.input, () => closeOverlay(props().overlay)))
          .child(this.button(t, "files-trash-ok", "Move to Trash", t.blocked, t.background, t.blocked, (_e, cx) => this.trash(cx))));
    }
    return root
      .child(h_flex().items_center().gap(8)
        .child(div().flex_none().text_size(14).font_semibold().child(TITLES[d.kind]))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(d.kind === "rename" ? "" : `in ${baseName(d.dir) || "/"}`))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .child(Input.new(this.input).h(32).flex_none().px(10).rounded(10).border_1().border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(div().h(16).flex_none().text_size(11.5).text_color(t.blocked).truncate().child(this.error ?? ""));
  }
}
