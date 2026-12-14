import { exec, notify, run, setShared, shared, spaces } from "herdr";

export const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
export const baseName = path => path.split("/").pop();
export const parentDir = path => path.slice(0, path.lastIndexOf("/")) || "/";

export const state = globalThis[Symbol.for("my-files.state")] ??= { pending: null, opened: null };

export function openFile(abs, on) {
  state.opened = abs;
  const space = spaces().find(s => s.active);
  if (!space) return;
  const key = JSON.stringify([on, abs]);
  const known = (shared("file-view.tabs") ?? {})[key];
  if (known && space.tabs.some(t => t.id === known)) {
    run("tab.select", { id: known });
    return;
  }
  state.pending = { key, space: space.id, before: new Set(space.tabs.map(t => t.id)) };
  run("tab.new", { name: baseName(abs), space: space.id, mod: "file-view", props: { file: abs, on } });
}

export function signal(extra) {
  setShared("my-files.signal", { at: Date.now(), ...extra });
}

export function shellQuote(text) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

export async function must(command, args, options) {
  const r = await exec(command, args, options);
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || `${command} failed`);
  return r;
}

export async function exists(path, on) {
  const r = await exec("sh", ["-c", '[ -e "$1" ] || [ -L "$1" ]', "exists", path], { on });
  return r.code === 0;
}

export function copyText(text) {
  return must("sh", ["-c", 'printf %s "$1" | pbcopy', "copy", text]);
}

export function fail(label, error) {
  notify({ title: `${label.replace("…", "")} failed`, body: String(error?.message ?? error), level: "error" });
}

const GIT_INNER = /^(?:HEAD|index|ORIG_HEAD|MERGE_HEAD|packed-refs|refs\/.+)$/;

export function relevant(paths, root) {
  const prefix = root.endsWith("/") ? root : root + "/";
  return paths.some(p => {
    if (p === root || p === prefix) return true;
    const rel = p.startsWith(prefix) ? p.slice(prefix.length) : p;
    if (rel === ".git") return false;
    if (!rel.startsWith(".git/")) return true;
    const inner = rel.slice(5);
    return !inner.endsWith(".lock") && GIT_INNER.test(inner);
  });
}
