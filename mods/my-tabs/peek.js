import { closeOverlay, layout, openOverlay, setShared, shared, settings } from "herdr";
import { DEFAULT_SIDEBAR_WIDTH, expanded, findNode, sidebarWidthKey } from "./sidebar.js";

const KEY = "sidebar.peek";
const INSET = 6;
const REACH = 24;
const EDGE = 4;
const DWELL = 120;
const GRACE = 300;

export const isCollapsed = () => {
  const sidebar = findNode(layout(), "sidebar");
  return Boolean(sidebar) && (Boolean(sidebar.hidden) || !expanded(sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH));
};

export const peekOpen = () => Boolean(shared(KEY));

const cardWidth = () => {
  const remembered = shared(sidebarWidthKey());
  return expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH;
};

const peekRight = () => INSET + cardWidth() + REACH;

export function closePeek() {
  const id = shared(KEY);
  if (!id) return;
  setShared(KEY, null);
  closeOverlay(id);
}

const spacer = (id, px) => ({ id, type: "row", children: [], size: { px } });

function rename(node, nav) {
  const next = { ...node, id: `peek-${node.id}` };
  delete next.window_drag;
  if (next.content?.mod) next.content = { ...next.content, props: { ...next.content.props, peek: true } };
  if (node.type === "stack") {
    const active = (nav && node.id === "sidebar-nav" ? nav : node.active) ?? node.children?.[0]?.id;
    const child = node.children.find(c => c.id === active) ?? node.children[0];
    const shown = { ...rename(child, nav), size: { weight: 1 } };
    const rows = [];
    if (node.header?.content?.mod) {
      const content = { ...node.header.content, props: { ...node.header.content.props, peek: true } };
      rows.push({ id: `peek-${node.id}-header`, type: "block", content, size: { px: node.header.height ?? 30 } });
    }
    rows.push(shown);
    delete next.active;
    delete next.header;
    next.type = "column";
    next.children = rows;
    return next;
  }
  if (next.children) next.children = next.children.map(child => rename(child, nav));
  return next;
}

export function peekTree(nav) {
  const source = findNode(JSON.parse(JSON.stringify(layout())), "sidebar");
  if (!source) return null;
  const card = rename(source, nav);
  delete card.hidden;
  delete card.min;
  delete card.max;
  Object.assign(card, {
    size: { weight: 1 },
    resizable: false,
    background: "chrome",
    radius: 12,
    shadow: "lg",
    border: { width: 1, color: "border" },
  });
  return {
    id: "peek-frame",
    type: "row",
    children: [
      spacer("peek-left", INSET),
      { id: "peek-column", type: "column", size: { weight: 1 }, children: [spacer("peek-top", INSET), card, spacer("peek-bottom", INSET)] },
      spacer("peek-right", REACH),
    ],
  };
}

export function openPeek(nav) {
  const tree = peekTree(nav);
  if (!tree) return;
  const id = openOverlay({ kind: "window", key: "sidebar-peek", at: { x: 0, y: 0 }, width: peekRight(), height: 1, frame: "none", layout: tree });
  setShared(KEY, id);
}

export class PeekWatch {
  constructor(canOpen) {
    this.canOpen = canOpen;
    this.x = null;
    this.dwell = null;
    this.grace = null;
  }

  stop() {
    this.dwell?.cancel();
    this.grace?.cancel();
    this.dwell = null;
    this.grace = null;
  }

  move(e, cx) {
    const x = e.position.x / (settings().zoom ?? 1);
    this.x = x;
    if (peekOpen()) {
      this.dwell?.cancel();
      this.dwell = null;
      if (x <= peekRight()) {
        this.grace?.cancel();
        this.grace = null;
      } else if (!this.grace) {
        this.grace = cx.timer.after(GRACE, () => {
          this.grace = null;
          if (this.x > peekRight()) closePeek();
        });
      }
      return;
    }
    this.grace?.cancel();
    this.grace = null;
    if (!this.canOpen() || e.pressed_button || x > EDGE || !isCollapsed()) {
      this.dwell?.cancel();
      this.dwell = null;
      return;
    }
    if (!this.dwell) {
      this.dwell = cx.timer.after(DWELL, () => {
        this.dwell = null;
        if (this.x <= EDGE && !peekOpen() && isCollapsed()) openPeek();
      });
    }
  }
}
