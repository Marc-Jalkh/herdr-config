import { exec, window } from "herdr";

const EVERY = 2000;
const STALE = 6000;
const RATE_MAX_AGE = 10000;
const TOKEN = /(?:^|\s)HC_TERMINAL_ID=(t\d+)(?=\s|$)/g;
const ROW = /^\s*(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+)\s+(.*)$/;
const RUSAGE = [
  "import ctypes, sys",
  'lib = ctypes.CDLL("/usr/lib/libproc.dylib")',
  "class R(ctypes.Structure):",
  '    _fields_ = [("uuid", ctypes.c_uint8*16)] + [(n, ctypes.c_uint64) for n in ("user","system","pkg_idle","intr","pageins","wired","resident","footprint","start","exit","diskr","diskw")]',
  "out = []",
  "for p in sys.argv[1:]:",
  "    r = R()",
  "    if lib.proc_pid_rusage(int(p), 2, ctypes.byref(r)) == 0:",
  '        out.append("%s %d %d %d" % (p, r.footprint, r.diskr, r.diskw))',
  'print("\\n".join(out))',
].join("\n");

let flight = null;
let cache = { at: 0, data: null };
let previous = new Map();

function nameOf(rest) {
  const comm = rest.slice(0, 16).trimEnd();
  if (comm.length < 16) return base(comm);
  const argv0 = rest.slice(17).split(" ")[0] ?? "";
  return base(argv0) || base(comm);
}

function base(path) {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

export function parse(text) {
  const found = new Map();
  for (const raw of String(text ?? "").split("\n")) {
    const m = ROW.exec(raw);
    if (!m) continue;
    const rest = m[4];
    let id = null;
    TOKEN.lastIndex = 0;
    for (let t = TOKEN.exec(rest); t; t = TOKEN.exec(rest)) id = t[1];
    if (!id) continue;
    const cpu = Number(m[2]);
    const rss = Number(m[3]);
    if (!Number.isFinite(cpu) || !Number.isFinite(rss)) continue;
    let list = found.get(id);
    if (!list) found.set(id, list = []);
    list.push({ pid: m[1], name: nameOf(rest) || "?", cpu, mem: rss * 1024 });
  }
  return found;
}

export function parseRusage(text) {
  const out = new Map();
  for (const raw of String(text ?? "").split("\n")) {
    const f = raw.trim().split(/\s+/);
    if (f.length !== 4) continue;
    const [foot, read, write] = f.slice(1).map(Number);
    if (![foot, read, write].every(Number.isFinite)) continue;
    out.set(f[0], { foot, read, write });
  }
  return out;
}

function rateOf(now, then, key, cur) {
  if (!then || now - then.at > RATE_MAX_AGE || now <= then.at) return null;
  const delta = cur - then[key];
  return delta >= 0 ? delta * 1000 / (now - then.at) : null;
}

function addRate(a, b) {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}

export function build(found, rusage, now) {
  const next = new Map();
  const out = {};
  for (const [id, list] of found) {
    const e = { cpu: 0, mem: 0, read: null, write: null, n: 0 };
    const procs = [];
    for (const p of list) {
      const r = rusage.get(p.pid);
      const then = previous.get(p.pid);
      const mem = r && r.foot > 0 ? r.foot : p.mem;
      const read = r ? rateOf(now, then, "read", r.read) : null;
      const write = r ? rateOf(now, then, "write", r.write) : null;
      if (r) next.set(p.pid, { at: now, read: r.read, write: r.write });
      e.cpu += p.cpu;
      e.mem += mem;
      e.read = addRate(e.read, read);
      e.write = addRate(e.write, write);
      e.n += 1;
      procs.push({ name: p.name, cpu: p.cpu, mem, read, write });
    }
    procs.sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
    out[id] = { ...e, top: procs.slice(0, 3) };
  }
  previous = next;
  return out;
}

export function memText(bytes) {
  const mb = bytes / 1048576;
  if (mb >= 1000) return `${(mb / 1024).toFixed(1)} GB`;
  return `${Math.round(mb)} MB`;
}

export function cpuText(cpu) {
  if (cpu > 0 && cpu < 0.5) return "<1%";
  return `${Math.round(cpu)}%`;
}

export function rateText(bps) {
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  const kb = bps / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB/s`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB/s`;
}

function diskText(u) {
  if (u.read === null && u.write === null) return "—";
  return `↓${rateText(u.read ?? 0)} ↑${rateText(u.write ?? 0)}`;
}

function lineText(name, u) {
  return `${name} — CPU ${cpuText(u.cpu)} · Mem ${memText(u.mem)} · Disk ${diskText(u)}`;
}

export function refresh() {
  if (Date.now() - cache.at < EVERY - 100) return Promise.resolve(false);
  if (flight) return flight;
  flight = exec("ps", ["-Eww", "-A", "-o", "pid=,%cpu=,rss=,comm=,command="], { timeout: 8000 })
    .then(async r => {
      if (r.code !== 0 && !r.stdout) return false;
      const found = parse(r.stdout);
      const pids = [...found.values()].flat().map(p => p.pid);
      let rusage = new Map();
      if (pids.length) {
        try {
          const g = await exec("/usr/bin/python3", ["-I", "-c", RUSAGE, ...pids], { timeout: 8000 });
          if (g.code === 0) rusage = parseRusage(g.stdout);
        } catch {}
      }
      const now = Date.now();
      cache = { at: now, data: build(found, rusage, now) };
      return true;
    })
    .catch(() => false)
    .finally(() => { flight = null; });
  return flight;
}

export function usageOf(address) {
  if (!address || String(address).includes("/")) return null;
  if (!cache.data || Date.now() - cache.at > STALE) return null;
  return cache.data[address] ?? null;
}

export function summary(u) {
  const disk = u.read === null && u.write === null ? "" : ` · ${rateText((u.read ?? 0) + (u.write ?? 0))}`;
  return `${cpuText(u.cpu)} · ${memText(u.mem)}${disk}`;
}

export function details(u) {
  const rows = u.top.map(p => lineText(p.name, p));
  if (u.n > 1) rows.push(`${lineText("Total", u)}${u.n > u.top.length ? ` · ${u.n} processes` : ""}`);
  return rows.join("\n");
}

export function who(program) {
  const key = program?.key;
  if (key && !["program", "agent", "shell"].includes(key)) return key;
  return program?.name || "terminal";
}

export function measure(cx) {
  if (window()?.visible === false) return;
  cx.spawn(async (cx) => {
    await refresh();
    cx.notify();
  });
}

export function group(items) {
  const rows = [];
  const sum = { cpu: 0, mem: 0, read: null, write: null };
  for (const item of items) {
    const u = usageOf(item.address);
    if (!u) continue;
    rows.push(lineText(item.name, u));
    sum.cpu += u.cpu;
    sum.mem += u.mem;
    sum.read = addRate(sum.read, u.read);
    sum.write = addRate(sum.write, u.write);
  }
  if (rows.length > 1) rows.push(lineText("Total", sum));
  return rows.join("\n");
}

export class Poll {
  constructor() { this.task = null; }

  start(cx) {
    if (this.task) return;
    measure(cx);
    this.task = cx.timer.every(EVERY, (cx) => measure(cx));
  }

  stop() {
    if (!this.task) return;
    this.task.cancel();
    this.task = null;
  }
}
