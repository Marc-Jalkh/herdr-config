import { div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { closeOverlay, exec, notify, openOverlay, props, run, setShared } from "herdr";
import { READ, must, signal, tail } from "./git.js";

const close = () => closeOverlay(props().overlay);

export function openBranches(ctx, at) {
  openOverlay({ mod: "my-git", kind: "popup", at, width: 280, height: 320, props: { branches: ctx } });
}

export function openConfirm(confirm) {
  openOverlay({ mod: "my-git", kind: "dialog", width: 340, height: 130, props: { confirm } });
}

export function openCommitMenu(commitMenu, at) {
  const items = commitMenuItems(commitMenu);
  const height = 12 + items.length * 34 + items.filter(i => i.separated).length * 9;
  openOverlay({ mod: "my-git", kind: "popup", at, width: 290, height, props: { commitMenu } });
}

function button(t, id, label, bg, fg, border, action) {
  return h_flex().id(id).h(30).px(14).items_center().rounded(10).border_1().border_color(border).bg(bg).text_color(fg)
    .text_size(12.5).font_medium().cursor_pointer().hover(s => s.opacity(0.88)).on_click(action).child(label);
}

export class BranchPicker {
  constructor(ctx, cx) {
    this.ctx = ctx;
    this.text = "";
    this.at = 0;
    this.error = null;
    this.busy = false;
    this.local = [];
    this.remote = [];
    this.focused = true;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Filter or new branch" });
    this.input.on("change", (_e, cx) => {
      this.text = this.input.value();
      this.at = 0;
      this.error = null;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.activate(cx));
    this.input.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.input.focus();
    cx.timer.after(200, () => this.input.focus());
    cx.spawn(async cx => {
      try {
        const r = await exec("git", [...READ, "for-each-ref", "--format=%(HEAD)%09%(refname)", "refs/heads", "refs/remotes"], { cwd: ctx.cwd, on: ctx.on });
        if (r.code !== 0) throw new Error(tail(r.stderr));
        const remote = [];
        for (const line of r.stdout.split("\n")) {
          const [head, ref] = line.split("\t");
          if (!ref) continue;
          if (ref.startsWith("refs/heads/")) this.local.push({ name: ref.slice(11), current: head === "*" });
          else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) remote.push(ref.slice(13));
        }
        const names = new Set(this.local.map(b => b.name));
        this.remote = remote.filter(n => !names.has(n.slice(n.indexOf("/") + 1)));
        this.local.sort((a, b) => Number(b.current) - Number(a.current));
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  release() {
    this.input.release();
  }

  items() {
    const q = this.text.trim().toLowerCase();
    const match = n => !q || n.toLowerCase().includes(q);
    return [
      ...this.local.filter(b => match(b.name)).map(b => ({ kind: "local", name: b.name, current: b.current })),
      ...this.remote.filter(match).map(name => ({ kind: "remote", name })),
    ];
  }

  go(args, cx) {
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await must(this.ctx, args);
        signal();
        close();
        return;
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.busy = false;
      }
      cx.notify();
    });
  }

  activate(cx) {
    if (this.busy) return;
    const items = this.items();
    const item = items[this.at];
    if (item) {
      if (item.current) close();
      else this.go(item.kind === "remote" ? ["switch", "--track", item.name] : ["switch", item.name], cx);
      return;
    }
    const name = this.text.trim();
    if (!name) {
      this.error = "Type a branch name above";
      cx.notify();
      return;
    }
    this.go(["switch", "-c", name], cx);
  }

  render(t) {
    const items = this.items();
    const rows = [], index = [];
    const label = text => div().h(22).flex_none().px(8).flex().items_center().text_size(11).text_color(t.dim).child(text);
    items.forEach((item, i) => {
      if (item.kind === "remote" && (i === 0 || items[i - 1].kind === "local")) rows.push(label("Remote"));
      index[i] = rows.length;
      rows.push(h_flex().id(`git-branch-${i}`).h(28).flex_none().px(8).gap(7).items_center().rounded(6).cursor_pointer()
        .text_color(item.kind === "remote" ? t.muted : t.foreground)
        .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.at = i; this.activate(cx); })
        .child(item.current ? svg("mods/workspace-chrome/check.svg").size(13).flex_none() : div().w(13).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(item.name)));
    });
    if (!items.length) rows.push(div().h(28).px(8).flex().items_center().text_size(12).text_color(t.dim).child(this.local.length || this.remote.length ? "No matching branches" : "Loading…"));
    const create = this.at >= items.length;
    const name = this.text.trim();
    return v_flex().id("git-branches").track_focus(this.handle).size_full().min_h(0).p(8).gap(6).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => {
        const count = items.length + 1;
        if (e.key === "escape") close();
        else if (e.key === "up" || e.key === "down") {
          this.at = (this.at + (e.key === "down" ? 1 : count - 1)) % count;
          if (index[this.at] !== undefined) this.scroll.scroll_to_item(index[this.at]);
          cx.notify();
        } else return;
        cx.stop_propagation();
      })
      .child(Input.new(this.input).h(30).flex_none().px(10).rounded(10).border_1().border_color(this.focused ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(v_flex().id("git-branch-list").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll).children(rows))
      .when(Boolean(this.error), el => el.child(div().flex_none().px(8).text_size(11.5).text_color(t.blocked).child(this.error)))
      .child(h_flex().id("git-branch-create").h(28).flex_none().px(8).gap(7).items_center().rounded(6).cursor_pointer()
        .when(create, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.at = items.length; this.activate(cx); })
        .child(svg("mods/workspace-chrome/plus.svg").size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().child(name ? `Create branch “${name}”` : "Create branch…")));
  }
}

const COMMIT_ICONS = {
  "Copy hash": "files", "Show": "search", "Create branch here…": "git-branch", "Checkout this commit (detached)…": "circle-check",
  "Cherry-pick": "plus", "Revert": "minus", "Reset soft to here": "clock", "Reset mixed to here": "clock", "Reset hard to here…": "x",
};

export function commitMenuItems(m) {
  const ctx = { cwd: m.cwd, on: m.on };
  const reset = mode => ({ label: `Reset ${mode} to here`, git: ["reset", `--${mode}`, m.hash] });
  return [
    { label: "Copy hash", task: async () => {
      const r = await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "copy", m.hash]);
      if (r.code !== 0) throw new Error(tail(r.stderr));
    } },
    { label: "Show", action: () => (m.inGraph
      ? setShared("my-git.graph.select", { hash: m.hash, at: Date.now() })
      : run("tab.new", { name: "History", mod: "my-git", props: { graph: { root: m.cwd, on: m.on, select: m.hash } } })) },
    { label: "Create branch here…", action: () => openOverlay({ mod: "my-git", kind: "dialog", width: 340, height: 150, props: { branchHere: { hash: m.hash, cwd: m.cwd, on: m.on } } }), separated: true },
    { label: "Checkout this commit (detached)…", action: () => openConfirm({
      title: `Checkout ${m.hash}?`,
      body: "HEAD will be detached at this commit.",
      label: "Checkout",
      command: "git", args: ["checkout", "--detach", m.hash], cwd: ctx.cwd, on: ctx.on,
    }) },
    { label: "Cherry-pick", git: ["cherry-pick", m.hash], separated: true },
    { label: "Revert", git: ["revert", "--no-edit", m.hash] },
    { ...reset("soft"), separated: true },
    reset("mixed"),
    { label: "Reset hard to here…", action: () => openConfirm({
      title: `Reset hard to ${m.hash}?`,
      body: "Uncommitted changes are lost.",
      label: "Reset",
      command: "git", args: ["reset", "--hard", m.hash], cwd: ctx.cwd, on: ctx.on,
    }) },
  ].map(item => (item.git ? { ...item, task: () => must(ctx, item.git) } : item));
}

export class CommitMenu {
  constructor(menu, cx) {
    this.m = menu;
    this.at = 0;
    this.busy = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  release() {}

  activate(item, cx) {
    if (this.busy) return;
    if (item.action) {
      close();
      item.action();
      return;
    }
    this.busy = true;
    cx.spawn(async () => {
      let failure = null;
      try { await item.task(); } catch (e) { failure = String(e?.message ?? e); }
      signal();
      close();
      if (failure) notify({ title: `git ${item.label.toLowerCase()} failed`, body: failure, level: "error" });
    });
  }

  render(t) {
    const items = commitMenuItems(this.m);
    return v_flex().id("git-commit-menu").track_focus(this.handle).w_full().min_h(0).p(6).bg(t.popover).rounded(14).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if (e.key === "up" || e.key === "down") this.at = (this.at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
        else if (e.key === "enter") this.activate(items[this.at], cx);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(items.map((item, i) => {
        const danger = item.label === "Reset hard to here…";
        const row = h_flex().id(`git-commit-menu-${i}`).h(34).px(12).gap(8).rounded(8).items_center().flex_none()
          .text_color(danger ? t.blocked : t.foreground).when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => { this.at = i; this.activate(item, cx); })
          .child(div().flex_1().truncate().child(item.label))
          .child(svg(`mods/workspace-chrome/${COMMIT_ICONS[item.label] ?? "git-branch"}.svg`).size(15).flex_none().text_color(danger ? t.blocked : t.muted));
        if (item.separated) return v_flex().flex_none().child(div().mx(12).my(4).h(1).bg(t.border)).child(row);
        return row;
      }));
  }
}

export class BranchHere {
  constructor(ctx, cx) {
    this.c = ctx;
    this.text = "";
    this.error = null;
    this.busy = false;
    this.focused = true;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "New branch name" });
    this.input.on("change", (_e, cx) => {
      this.text = this.input.value();
      this.error = null;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.apply(cx));
    this.input.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.input.focus();
    cx.timer.after(200, () => this.input.focus());
  }

  release() {
    this.input.release();
  }

  apply(cx) {
    const name = this.text.trim();
    if (this.busy) return;
    if (!name) {
      this.error = "Type a branch name";
      cx.notify();
      return;
    }
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await must({ cwd: this.c.cwd, on: this.c.on }, ["branch", name, this.c.hash]);
        signal();
        close();
        return;
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.busy = false;
      }
      cx.notify();
    });
  }

  render(t) {
    return v_flex().id("git-branch-here").track_focus(this.handle).size_full().min_h(0).p(14).gap(8).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(`Create branch at ${this.c.hash.slice(0, 7)}`))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .child(Input.new(this.input).h(30).flex_none().px(10).rounded(10).border_1().border_color(this.focused ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(div().flex_1().min_h(0).text_size(11.5).text_color(t.blocked).child(this.error ?? ""))
      .child(h_flex().gap(8).justify_end()
        .child(button(t, "git-branch-here-cancel", "Cancel", t.raised, t.foreground, t.input, () => close()))
        .child(button(t, "git-branch-here-ok", this.busy ? "Creating…" : "Create", t.solid, t.solid_foreground, t.solid, (_e, cx) => this.apply(cx))));
  }
}

export class Confirm {
  constructor(confirm, cx) {
    this.c = confirm;
    this.busy = false;
    this.error = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  release() {}

  apply(cx) {
    if (this.busy) return;
    const c = this.c;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec(c.command, c.args, { cwd: c.cwd, on: c.on });
        if (r.code !== 0) throw new Error(tail(r.stderr || r.stdout) || `exit code ${r.code}`);
        signal();
        close();
        return;
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.busy = false;
      }
      cx.notify();
    });
  }

  render(t) {
    const c = this.c;
    return v_flex().id("git-confirm").track_focus(this.handle).size_full().min_h(0).p(14).gap(8).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if (e.key === "enter") this.apply(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(c.title))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().flex_1().min_h(0).text_size(12).text_color(this.error ? t.blocked : t.muted).child(this.error ?? c.body))
      .child(h_flex().gap(8).justify_end()
        .child(button(t, "git-confirm-cancel", "Cancel", t.raised, t.foreground, t.input, () => close()))
        .child(button(t, "git-confirm-ok", c.label, t.blocked, t.background, t.blocked, (_e, cx) => this.apply(cx))));
  }
}
