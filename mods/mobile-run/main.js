import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, checking } from "herdr";
import { getDetect, getAllConfig, saveConfig, dropDetect, effective, iosDevices, androidDevices } from "./mobile.js";

const H = { head: 26, row: 32 };
const selectable = (r) => r && r.kind === "row";

export default class MobileRun extends View {
  init(_p, cx) {
    const p = props() ?? {};
    this.mode = p.mode === "device" ? "device" : "target";
    this.root = p.root;
    this.loading = this.mode === "device";
    this.error = null;
    this.devices = [];
    this.rows = [];
    this.at = -1;
    this.gen = 0;
    this.input = InputState.new({ placeholder: this.mode === "device" ? "Choose device" : "Choose target", value: "" });
    this.input.on("change", (_e, cx) => { this.build(); this.refit(); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.activate(this.at, cx));
    this.input.focus();
    cx.timer.after(250, () => this.input.focus());
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.build();
    this.refit();
    if (this.mode === "device" && !checking()) this.load(cx);
  }

  async close() {
    this.gen++;
    this.input.release();
    this.scroll.release();
  }

  state() {
    const det = getDetect(this.root);
    const cfg = getAllConfig()[this.root];
    return { det, cfg, eff: effective(det, cfg) };
  }

  refit() {
    const i = this.rows.findIndex((r) => r.current);
    this.at = i >= 0 ? i : this.rows.findIndex(selectable);
    this.scroll.scroll_to_item(Math.max(0, this.at - 1));
  }

  load(cx) {
    const { eff } = this.state();
    if (!eff) return;
    const gen = ++this.gen;
    this.loading = true;
    this.error = null;
    cx.spawn(async (cx) => {
      let list = [];
      let failed = null;
      try {
        list = eff.platform === "ios" ? await iosDevices() : await androidDevices();
      } catch (e) {
        failed = String(e?.message ?? e);
      }
      if (gen !== this.gen) return;
      this.devices = list;
      this.error = failed;
      this.loading = false;
      this.build();
      this.refit();
      cx.notify();
    });
  }

  terms() {
    return this.input.value().toLowerCase().split(/\s+/).filter(Boolean);
  }

  build() {
    const { det, cfg, eff } = this.state();
    const terms = this.terms();
    const match = (...parts) => {
      const hay = parts.filter(Boolean).join(" ").toLowerCase();
      return terms.every((x) => hay.includes(x));
    };
    const rows = [];
    if (!det || !eff) {
      this.rows = rows;
      return;
    }
    if (this.mode === "target") {
      if (eff.platform === "ios") {
        for (const s of det.ios?.schemes ?? []) {
          if (!match(s)) continue;
          rows.push({ kind: "row", id: `s-${s}`, title: s, sub: "", current: s === eff.scheme, pick: () => saveConfig(this.root, { ios: { ...(cfg?.ios ?? {}), scheme: s } }) });
        }
      } else {
        for (const m of det.modules) {
          const flavors = m.flavors.length ? m.flavors : [null];
          for (const f of flavors) {
            const title = f ? `${m.name} · ${f}` : m.name;
            if (!match(title, m.path, m.appId)) continue;
            rows.push({
              kind: "row", id: `m-${m.path}-${f ?? ""}`, title, sub: m.appId ?? m.path,
              current: m.path === eff.module?.path && f === eff.flavor,
              pick: () => saveConfig(this.root, { android: { ...(cfg?.android ?? {}), module: m.path, flavor: f } }),
            });
          }
        }
      }
    } else {
      let group = null;
      for (const d of this.devices) {
        if (!match(d.name, d.group, d.id)) continue;
        if (d.group !== group) {
          group = d.group;
          rows.push({ kind: "head", text: group });
        }
        const current = eff.platform === "ios" ? d.id === eff.udid : d.id === eff.androidDevice?.id;
        rows.push({
          kind: "row", id: `d-${d.id}`, title: d.name, sub: d.booted ? "Booted" : d.kind === "running" ? d.id : "", current, booted: d.booted,
          pick: () => (eff.platform === "ios"
            ? saveConfig(this.root, { ios: { ...(cfg?.ios ?? {}), udid: d.id, name: d.name } })
            : saveConfig(this.root, { android: { ...(cfg?.android ?? {}), device: { kind: d.kind, id: d.id, name: d.name } } })),
        });
      }
    }
    this.rows = rows;
  }

  activate(index, cx) {
    const r = this.rows[index];
    if (!selectable(r)) return;
    r.pick();
    closeOverlay(props().overlay);
  }

  move(step, cx) {
    const idx = this.rows.map((r, i) => (selectable(r) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return;
    const cur = idx.indexOf(this.at);
    const next = idx[(cur + step + idx.length) % idx.length];
    this.at = next;
    this.scroll.scroll_to_item(this.rows[next - 1]?.kind === "head" ? next - 1 : next);
    cx.notify();
  }

  rowView(t, r, i) {
    if (r.kind === "head") return div().flex_none().h(H.head).px(16).pt(8).text_size(11).font_semibold().text_color(t.dim).child(r.text.toUpperCase());
    const sel = i === this.at;
    return h_flex().id(`mr-${i}`).flex_none().h(H.row).mx(6).px(10).gap(10).items_center().rounded(8).cursor_pointer()
      .when(sel, (el) => el.bg(t.selected))
      .when(!sel, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.activate(i, cx))
      .child(div().flex_none().w(14).text_size(12).text_color(t.accent).child(r.current ? "✓" : ""))
      .child(div().flex_none().max_w(300).truncate().text_size(13.5).font_medium().text_color(t.foreground).child(r.title))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(r.booted ? t.done : sel ? t.muted : t.dim).child(r.sub));
  }

  status() {
    const { det, eff } = this.state();
    if (!det || !eff) return "Detecting…";
    if (this.mode === "device") {
      if (this.loading) return "Loading devices…";
      if (this.error) return this.error;
      return `${this.rows.filter(selectable).length} ${eff.platform === "ios" ? "simulators" : "devices"}`;
    }
    if (eff.platform === "ios" && det.ios?.schemes === null) return "Loading schemes…";
    const total = eff.platform === "ios" ? det.ios?.schemes?.length ?? 0 : det.modules.reduce((n, m) => n + Math.max(1, m.flavors.length), 0);
    return `${this.rows.filter(selectable).length} of ${total} ${eff.platform === "ios" ? "schemes" : "targets"} in ${det.name}`;
  }

  action(t) {
    const run = this.mode === "device" ? (cx) => this.load(cx) : () => { dropDetect(this.root); closeOverlay(props().overlay); };
    return div().id("mr-action").flex_none().h(20).px(8).rounded_full().flex().items_center().cursor_pointer().text_size(11).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { run(cx); cx.notify(); })
      .child(this.mode === "device" ? "↻ Reload devices" : "↻ Refresh detection");
  }

  render(cx) {
    const t = theme();
    const rows = this.rows;
    const empty = rows.length === 0;
    const listH = empty ? 0 : Math.min(340, 12 + rows.slice(0, 10).reduce((a, r) => a + H[r.kind], 0));
    const message = !empty ? null : this.loading ? "Loading devices…" : this.error ?? "No Results";
    return v_flex().id("mobile-panel").track_focus(this.handle).w_full().bg(t.popover).rounded(14).border_1().border_color(t.border).overflow_hidden().shadow_lg().text_size(13).text_color(t.foreground)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); return; }
        if (k === "down" || (k === "n" && e.modifiers.control)) this.move(1, cx);
        else if (k === "up" || (k === "p" && e.modifiers.control)) this.move(-1, cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().flex_none().h(48).px(16).gap(10).items_center()
        .child(svg("mods/workspace-chrome/search.svg").size(18).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(17).text_color(t.foreground)))
      .child(div().flex_none().h(1).bg(t.border))
      .when(listH > 0, (el) => el.child(
        v_flex().id("mr-list").flex_none().h(listH).py(6).overflow_y_scroll().track_scroll(this.scroll)
          .children(rows.map((r, i) => this.rowView(t, r, i)))))
      .when(listH === 0, (el) => el.child(div().flex_none().h(64).flex().items_center().justify_center().text_size(13).text_color(this.error ? t.blocked : t.dim).child(message)))
      .child(div().flex_none().h(1).bg(t.border))
      .child(h_flex().flex_none().h(28).px(12).gap(12).items_center().text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(this.status()))
        .child(this.action(t))
        .child(div().flex_none().child("↩ Select")));
  }
}
