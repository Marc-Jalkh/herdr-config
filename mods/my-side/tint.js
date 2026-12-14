import { layout, run, shared, spaces } from "herdr";
import { chipFill } from "./spaces.js";

const BASE = "#16171b";
const FALLBACK = { gradient: ["#1d1e23cc", "#16171bc4"], angle: 160 };

const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const hex2 = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
const blend = (from, to, w) => {
  const a = channels(from);
  const b = channels(to);
  return "#" + a.map((v, i) => hex2(v + (b[i] - v) * w)).join("");
};
const desaturate = (hex, w) => {
  const [r, g, b] = channels(hex);
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return blend(hex, "#" + [y, y, y].map(hex2).join(""), w);
};

const fillOf = (t, space) => {
  if (!space) return null;
  const raw = String(chipFill(t, (shared("space.colors") ?? {})[space.id]) ?? "").toLowerCase();
  if (!/^#[0-9a-f]{6}/.test(raw)) return null;
  return desaturate(raw.slice(0, 7), 0.35);
};

export function spaceFill(t) {
  return fillOf(t, spaces().find(s => s.active));
}

export function backgroundFor(t, space) {
  const fill = fillOf(t, space);
  if (!fill) return FALLBACK;
  return { gradient: [blend(BASE, fill, 0.20) + "d0", blend(BASE, fill, 0.07) + "c8"], angle: 160 };
}

export function frameBackground(t) {
  return backgroundFor(t, spaces().find(s => s.active));
}

export function sameFrame(a, b) {
  const colors = o => (Array.isArray(o?.gradient) ? o.gradient : []).map(c => String(c).toLowerCase()).join("|");
  return colors(a) === colors(b) && Number(a?.angle) === Number(b?.angle);
}

export function pretint(t, space) {
  const wanted = backgroundFor(t, space);
  const current = layout();
  if (sameFrame(current.background, wanted)) return;
  run("layout.set", { layout: { ...current, background: wanted } });
}
