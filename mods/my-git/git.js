import { exec, setShared } from "herdr";

export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
export const LITERAL = "--literal-pathspecs";

export function tail(text, lines = 4) {
  return String(text ?? "").trim().split("\n").slice(-lines).join("\n");
}

export async function must(ctx, args, timeout) {
  const r = await exec("git", args, { cwd: ctx.cwd, on: ctx.on, timeout });
  if (r.code !== 0) throw new Error(tail(r.stderr || r.stdout) || `exit code ${r.code}`);
  return r;
}

const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();
const STATUS = [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"];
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

export async function sharedStatus(root, on, after, cx, current) {
  const repo = JSON.stringify([on, root]);
  for (;;) {
    if (!current()) return null;
    let scan = scans.get(repo);
    if (scan?.status?.code === 0 && Date.now() < scan.pollAt && scan.started >= after) return scan.status;
    if (!scan || scan.pollAt || scan.task.is_done()) {
      const next = {};
      next.task = cx.spawn(async cx => {
        next.started = Date.now();
        try {
          next.status = await exec("git", STATUS, { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue;
    if (scan.status?.code !== 0) return scan.status ?? { code: -1, stdout: "", stderr: String(scan.error) };
    if (scan.started >= after) return scan.status;
  }
}

export function signal() {
  setShared("my-git.signal", { at: Date.now() });
}

export function splitPath(path) {
  const i = path.lastIndexOf("/");
  return i < 0 ? { name: path, dir: "" } : { name: path.slice(i + 1), dir: path.slice(0, i) };
}

export function letterColor(t, letter) {
  if (letter === "A" || letter === "?") return t.ansi2;
  if (letter === "D" || letter === "U") return t.ansi1;
  return t.blocked;
}

export function parseStatus(out) {
  const parts = out.split("\0");
  const staged = [], changes = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const x = entry[0], y = entry[1], path = entry.slice(3);
    let orig = null;
    if (x === "R" || x === "C" || y === "R" || y === "C") orig = parts[++i] || null;
    if (x === "!") continue;
    if (x === "?") {
      changes.push({ path, letter: "?", untracked: true });
      continue;
    }
    const conflict = x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
    if (conflict) {
      changes.push({ path, letter: "U", conflict: true });
      continue;
    }
    if (x !== " ") staged.push({ path, orig, letter: x });
    if (y !== " ") changes.push({ path, orig, letter: y });
  }
  return { staged, changes };
}
