import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { sparkle } from "./spark.js";
import { spaces, run, exec, notify, openOverlay, checking, home } from "herdr";
import {
  spaceCwd, repoRoot, detect, listSchemes, iosDevices, androidDevices, getDetect, getAllConfig, saveConfig,
  saveDetect, dropDetect, applyDefaults, chooseDefaults, effective, targetLabel, compose, composeGenerate,
  runEntry, isAlive, setRun,
} from "./mobile.js";

const PRESS = { duration: 110, easing: "ease-out" };
const TAB_HEIGHT = 35;
const stop = (_e, cx) => cx.stop_propagation();

async function newTab(args) {
  const argv = ["do", "tab.new", "--name", args.name, "--argv", JSON.stringify(args.argv), "--space", args.space, "--folder", args.folder, "--focus", String(args.focus)];
  for (const bin of ["herdr-app", `${home()}/.local/bin/herdr-app`]) {
    try {
      const r = await exec(bin, argv, { timeout: 15000 });
      return JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
    } catch {}
  }
  return null;
}

export class MobileToolbar {
  constructor() {
    this.roots = new Map();
    this.resolving = new Set();
    this.inflight = new Set();
    this.negative = new Set();
    this.root = null;
    this.vm = null;
    this.mode = "none";
  }

  sync(cx) {
    this.vm = null;
    this.root = null;
    if (checking()) return null;
    const cwd = spaceCwd();
    if (!cwd) return null;
    const root = this.roots.get(cwd);
    if (root === undefined) {
      this.resolve(cwd, cx);
      return null;
    }
    if (root === null) return null;
    this.root = root;
    const det = getDetect(root);
    if (!det) {
      if (!this.negative.has(root)) this.detect(root, cx);
      return null;
    }
    const eff = effective(det, getAllConfig()[root]);
    this.vm = { root, det, eff, alive: isAlive(root), label: targetLabel(det, eff) };
    return this.vm;
  }

  resolve(cwd, cx) {
    if (this.resolving.has(cwd)) return;
    this.resolving.add(cwd);
    cx.spawn(async (cx) => {
      const root = await repoRoot(cwd);
      this.resolving.delete(cwd);
      if (this.roots.size > 100) this.roots.clear();
      this.roots.set(cwd, root);
      if (root) cx.notify();
    });
  }

  detect(root, cx) {
    if (this.inflight.has(root)) return;
    this.inflight.add(root);
    cx.spawn(async (cx) => {
      try {
        const det = await detect(root);
        if (!det) {
          this.negative.add(root);
          return;
        }
        saveDetect(root, det);
        const listable = det.ios && det.ios.kind !== "generate";
        const [schemes, ios, android] = await Promise.all([
          listable ? listSchemes(root, det.ios) : null,
          det.platforms.includes("ios") ? iosDevices().catch(() => []) : [],
          det.platforms.includes("android") ? androidDevices().catch(() => []) : [],
        ]);
        let full = det;
        if (schemes) {
          full = { ...det, ios: { ...det.ios, schemes } };
          saveDetect(root, full);
        }
        applyDefaults(root, full, chooseDefaults(full, ios, android));
      } catch {
        this.negative.add(root);
      } finally {
        this.inflight.delete(root);
        cx.notify();
      }
    });
  }

  refresh() {
    if (!this.root) return;
    this.negative.delete(this.root);
    dropDetect(this.root);
  }

  async start() {
    const vm = this.vm;
    if (!vm) return;
    const space = spaces().find((s) => s.active);
    if (!space) return;
    let job;
    if (vm.det.runner === "native" && vm.eff.platform === "ios" && vm.det.ios?.kind === "generate") job = composeGenerate(vm.det, vm.root);
    else job = compose(vm.det, vm.eff, vm.root);
    if (!job || job.error) {
      notify({ title: "Run", body: job?.error ?? "Nothing to run", level: "warning" });
      return;
    }
    const prev = runEntry(vm.root);
    if (vm.alive && prev) run("terminal.kill", { terminal: prev.terminal });
    const out = await newTab({ name: job.name, argv: job.argv, folder: vm.root, space: space.id, focus: false });
    if (!out || out.error || !out.terminal) {
      notify({ title: "Run", body: out?.error ?? "Could not open the run tab", level: "error" });
      return;
    }
    setRun(vm.root, { terminal: out.terminal, tab: out.tab ?? null });
  }

  generate() {
    const vm = this.vm;
    const space = spaces().find((s) => s.active);
    const job = composeGenerate(vm?.det, vm?.root);
    if (!job || !space) return;
    newTab({ name: job.name, argv: job.argv, folder: vm.root, space: space.id, focus: true });
  }

  stopRun() {
    const vm = this.vm;
    const entry = vm && runEntry(vm.root);
    if (vm?.alive && entry) run("terminal.kill", { terminal: entry.terminal });
  }

  command(name, cx) {
    if (name === "mobile-refresh") this.refresh();
    else if (!this.vm) notify({ title: "Mobile", body: "This space is not a mobile app project", level: "info" });
    else if (name === "mobile-run") cx.spawn(async () => { await this.start(); });
    else if (name === "mobile-stop") this.stopRun();
    else if (name === "mobile-target") this.pick("target");
    else if (name === "mobile-device") this.pick("device");
  }

  pick(mode) {
    if (!this.vm) return;
    openOverlay({ mod: "mobile-run", kind: "dialog", width: 540, frame: "none", props: { mode, root: this.vm.root } });
  }

  fit(room) {
    this.mode = "none";
    const vm = this.vm;
    if (!vm) return 0;
    this.status = false;
    const guess = (s, per, max) => Math.min(max, Math.ceil(String(s).length * per));
    const { generating, targetText, device } = this.texts(vm);
    const native = vm.det.runner === "native";
    const half = (s) => Math.min(150, 35 + guess(s, 6.6, 150));
    const seg = (s) => 20 + 12 + 5 + guess(s, 6.6, 150);
    const run = 60;
    const platform = vm.det.platforms.length > 1 ? 4 + seg("Android") + 2 + seg("iOS") : 0;
    const status = vm.alive ? 18 + 12 + 6 + guess(device ? `Running on ${device}` : "Running", 6.3, 180) : 0;
    let scheme = 0;
    if (generating) scheme = 4 + half(targetText);
    else if (native) scheme = 4 + half(targetText) + 14 + half(device || "Choose device");
    else scheme = 4 + half(device || "Choose device");
    const total = (parts) => {
      const w = parts.filter((n) => n > 0);
      return w.reduce((a, b) => a + b, 0) + 8 * (w.length - 1) + 10;
    };
    const full = total([status, run, platform, scheme]);
    const minStatus = total([status, run, platform]);
    const min = total([run, platform]);
    if (room - full >= 260) {
      this.mode = "full";
      this.status = status > 0;
      return full;
    }
    if (status > 0 && room - minStatus >= 200) {
      this.mode = "min";
      this.status = true;
      return minStatus;
    }
    if (room - min >= 200) {
      this.mode = "min";
      return min;
    }
    return 0;
  }

  texts(vm) {
    const { det, eff } = vm;
    const native = det.runner === "native";
    const generating = native && eff.platform === "ios" && det.ios?.kind === "generate";
    const iosLoading = native && eff.platform === "ios" && det.ios?.schemes === null;
    const targetText = generating ? "Generate project" : iosLoading ? "Loading schemes…" : vm.label || "Choose target";
    const device = eff.platform === "ios" ? eff.iosName : eff.androidDevice?.name;
    return { native, generating, targetText, device };
  }

  pill(t, id, icon, text, max, color, tip, onClick) {
    return h_flex().id(id).h(24).px(8).gap(6).flex_none().max_w(max).items_center().rounded_full()
      .text_size(12).text_color(color).hover((s) => s.bg(t.selected)).cursor_pointer()
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .accessibility_label(tip).tooltip(tip).on_mouse_down("left", stop).on_click(onClick)
      .child(div().flex_none().flex().items_center().text_color(t.dim).child(icon))
      .child(div().min_w(0).truncate().child(text));
  }

  view(t, tip) {
    const vm = this.vm;
    if (!vm || this.mode === "none") return null;
    const { det, eff, root } = vm;
    const { native, generating, targetText, device } = this.texts(vm);
    const deviceIcon = eff.platform === "ios" ? "mods/my-tabs/run-iphone.svg" : "mods/my-tabs/run-android.svg";
    const iconButton = (id, icon, size, tipText, enabled, color, onClick) => div().id(id).size(28).flex_none().flex().items_center().justify_center()
      .rounded(8).text_color(color).accessibility_label(tipText).tooltip(tipText).on_mouse_down("left", stop)
      .when(enabled, (el) => el.hover((s) => s.bg(t.hover)).cursor_pointer().active(s => s.opacity(0.55)).transition("opacity", PRESS).on_click(onClick))
      .when(!enabled, (el) => el.opacity(0.4))
      .child(svg(icon).size(size).flex_none());
    const segment = (id, label, icon, on) => h_flex().id(id).h(24).px(10).gap(5).items_center().rounded_full().text_size(12).cursor_pointer()
      .when(on, (el) => el.bg(t.raised).text_color(t.foreground).font_medium().shadow_sm())
      .when(!on, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
      .active(s => s.opacity(0.55)).transition("opacity", PRESS)
      .on_mouse_down("left", stop).on_click(() => saveConfig(root, { platform: id.slice(7) }))
      .child(svg(icon).size(12).flex_none())
      .child(div().child(label));
    const tab = vm.alive ? runEntry(root)?.tab : null;
    const status = h_flex().id("mobile-status").h(24).px(9).gap(6).flex_none().items_center().rounded_full().bg(t.selected)
      .when(tab, (el) => el.cursor_pointer().on_mouse_down("left", stop).on_click(() => run("tab.select", { id: tab })))
      .tooltip("Show run output").accessibility_label("Show run output")
      .child(sparkle(t, t.working))
      .child(div().min_w(0).max_w(180).truncate().text_size(11.5).text_color(t.muted).child(device ? `Running on ${device}` : "Running"));
    const half = (id, icon, text, color, tipText, onClick) => this.pill(t, id, svg(icon).size(13), text, 150, color, tipText, onClick);
    const capsule = h_flex().h(28).flex_none().items_center().p(2).gap(2).rounded_full().bg(t.hover)
      .when(native, (el) => el.child(half("mobile-target", "mods/my-tabs/run-scheme.svg", targetText, t.muted,
        generating ? "Generate the Xcode project" : "Choose target", () => (generating ? this.generate() : this.pick("target")))))
      .when(native && !generating, (el) => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(10).flex_none().text_color(t.dim)))
      .when(!generating, (el) => el.child(half("mobile-device", deviceIcon, device || "Choose device", t.foreground, "Choose device", () => this.pick("device"))));
    return h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center().gap(8).mr(10)
      .when(this.status, (el) => el.child(status))
      .child(h_flex().h(28).flex_none().items_center().gap(4)
        .child(iconButton("mobile-run", vm.alive ? "mods/my-tabs/run-restart.svg" : "mods/my-tabs/run-play.svg", 14,
          vm.alive ? tip("Run again", "my-tabs.mobile-run") : tip("Run", "my-tabs.mobile-run"), true, t.foreground,
          (_e, cx) => cx.spawn(async () => { await this.start(); })))
        .child(iconButton("mobile-stop", "mods/my-tabs/run-stop.svg", 12, tip("Stop", "my-tabs.mobile-stop"), vm.alive,
          vm.alive ? t.foreground : t.dim, () => this.stopRun())))
      .when(det.platforms.length > 1, (el) => el.child(h_flex().h(28).flex_none().items_center().p(2).gap(2).rounded_full().bg(t.hover)
        .child(segment("mobile-android", "Android", "mods/my-tabs/run-android.svg", eff.platform === "android"))
        .child(segment("mobile-ios", "iOS", "mods/my-tabs/run-iphone.svg", eff.platform === "ios"))))
      .when(this.mode === "full", (el) => el.child(capsule));
  }
}
