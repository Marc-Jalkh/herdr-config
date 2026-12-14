import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, focused, openOverlay, panes, props, run } from "herdr";
import { baseName, copyText, fail, must, openFile, parentDir, shellQuote } from "./ops.js";

const ICONS = {
  "Open in new tab": "file-text", "Open beside terminal": "panel-right", "Open in VS Code": "square-pen", "Open in Cursor": "square-pen",
  "Insert path in terminal": "terminal", "New file…": "plus", "New folder…": "folder-plus", "Open terminal here": "terminal",
  "Show history here": "clock", "Copy path": "files", "Copy relative path": "files", "Reveal in Finder": "folder",
  "Rename…": "square-pen",
};

function iconFor(label) {
  if (label === "Move to Trash…") return "mods/my-files/icons-ui/trash.svg";
  return `mods/workspace-chrome/${ICONS[label] ?? "file-text"}.svg`;
}

export function openDialog(dialog) {
  openOverlay({ mod: "my-files", kind: "dialog", width: 360, height: 130, props: { dialog } });
}

export function menuItems(m) {
  const local = !m.on;
  const close = () => closeOverlay(props().overlay);
  const act = fn => () => { close(); fn(); };
  const dialog = (kind, extra) => act(() => openDialog({ kind, on: m.on, ...extra }));
  const open = [], make = [], copy = [], edit = [];
  const copies = [
    { label: "Copy path", task: () => copyText(m.abs) },
    ...(m.kind === "root" ? [] : [{ label: "Copy relative path", task: () => copyText(m.rel) }]),
    ...(local && m.kind !== "root" ? [{ label: "Reveal in Finder", task: () => must("open", ["-R", m.abs]) }] : []),
  ];
  if (m.kind === "file") {
    open.push({ label: "Open in new tab", action: act(() => openFile(m.abs, m.on)) });
    if (m.splitPane) open.push({ label: "Open beside terminal", action: act(() => run("pane.split", { direction: "right", pane: m.splitPane, mod: "file-view", props: { file: m.abs, on: m.on } })) });
    if (local) {
      open.push({ label: "Open in VS Code", task: () => must("code", [m.abs]) });
      open.push({ label: "Open in Cursor", task: () => must("cursor", [m.abs]) });
    }
    if (m.terminal) copy.push({ label: "Insert path in terminal", task: async () => {
      await copyText(shellQuote(m.rel));
      return () => run("terminal.paste");
    } });
  } else {
    make.push({ label: "New file…", action: dialog("newfile", { dir: m.abs }) });
    make.push({ label: "New folder…", action: dialog("newfolder", { dir: m.abs }) });
    make.push({ label: "Open terminal here", action: act(() => run("tab.new", { folder: m.abs })) });
    if (m.kind === "dir") make.push({ label: "Show history here", action: act(() => run("tab.new", { name: "History", mod: "my-git", props: { graph: { root: m.abs, on: m.on } } })) });
  }
  if (m.kind !== "root") {
    copy.push(...copies);
    edit.push({ label: "Rename…", action: dialog("rename", { dir: parentDir(m.abs), name: baseName(m.abs) }) });
    if (local) edit.push({ label: "Move to Trash…", action: dialog("trash", { dir: parentDir(m.abs), name: baseName(m.abs) }) });
  }
  return [open, make, copy, edit].filter(group => group.length)
    .flatMap(group => group.map((item, i) => (i === 0 ? { ...item, group: true } : item)))
    .map((item, i) => (item.group && i > 0 ? { ...item, separated: true } : item))
    .map(item => (item.label === "Move to Trash…" ? { ...item, destructive: true } : item));
}

export function openFilesMenu(position, menu) {
  const items = menuItems(menu);
  const height = 12 + items.length * 34 + items.filter(i => i.separated).length * 9;
  openOverlay({ mod: "my-files", kind: "popup", at: position, width: 260, height, props: { menu } });
}

export function terminalTarget() {
  const f = focused();
  const pane = f?.tab ? panes().find(p => p.tab === f.tab && p.terminal !== null) : null;
  return { terminal: f?.terminal ?? null, splitPane: pane?.pane ?? null };
}

export class FilesMenu {
  constructor(menu, cx) {
    this.menu = menu;
    this.at = 0;
    this.busy = false;
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  activate(item, cx) {
    if (this.busy) return;
    if (!item.task) {
      item.action();
      return;
    }
    this.busy = true;
    cx.spawn(async () => {
      let after;
      try { after = await item.task(); } catch (e) { fail(item.label, e); }
      closeOverlay(props().overlay);
      if (typeof after === "function") after();
    });
  }

  render(t) {
    const items = menuItems(this.menu);
    return v_flex().id("files-menu").track_focus(this.focus).w_full().min_h(0).p(6).bg(t.popover).rounded(14).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "up" || e.key === "down") this.at = (this.at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
        else if (e.key === "enter") { if (items[this.at]) this.activate(items[this.at], cx); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(items.map((item, i) => {
        const row = h_flex().id(`files-menu-${i}`).h(34).px(12).gap(8).rounded(8).items_center().flex_none()
          .text_color(item.destructive ? t.blocked : t.foreground).when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => {
            this.at = i;
            this.activate(item, cx);
            cx.notify();
          })
          .child(div().flex_1().truncate().child(item.label))
          .child(svg(iconFor(item.label)).size(15).flex_none().text_color(item.destructive ? t.blocked : t.muted));
        if (item.separated) return v_flex().flex_none().child(div().mx(12).my(4).h(1).bg(t.border)).child(row);
        return row;
      }));
  }
}
