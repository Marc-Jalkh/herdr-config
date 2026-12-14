import { exec, readTextFile, spaces, panes, terminals, shared, setShared } from "herdr";

export const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
const SHELL_OK = /^[\w.\-]+$/;

const PROBE = [
  "for f in settings.gradle settings.gradle.kts pubspec.yaml package.json iosApp shared; do [ -e \"$f\" ] && echo \"E $f\"; done",
  "find . -maxdepth 3 \\( -name 'build.gradle' -o -name 'build.gradle.kts' \\) -not -path '*/build/*' -not -path '*/node_modules/*' -not -path '*/.git/*' -not -path '*/.gradle/*' -not -path '*/Pods/*' 2>/dev/null | sed 's/^/G /'",
  "find . -maxdepth 2 \\( -name '*.xcworkspace' -o -name '*.xcodeproj' \\) -not -path '*/Pods/*' -not -path '*.xcodeproj/*' -not -path '*/node_modules/*' -not -path '*/.git/*' 2>/dev/null | sed 's/^/X /'",
  "find . -maxdepth 2 -name project.yml -not -path '*/Pods/*' -not -path '*/node_modules/*' -not -path '*/.git/*' 2>/dev/null | sed 's/^/Y /'",
  "find . -maxdepth 2 -name bootstrap.sh -not -path '*/node_modules/*' -not -path '*/.git/*' 2>/dev/null | sed 's/^/B /'",
].join("\n");

const GRADLE_APP = /com\.android\.application|libs\.plugins\.android[.-]?application|androidApplication|android-application/i;
const GRADLE_KMP = /kotlin\(\s*["']multiplatform["']\s*\)|org\.jetbrains\.kotlin\.multiplatform|libs\.plugins\.kotlin\.?multiplatform|kotlinMultiplatform/i;

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const trimDot = (p) => (p.startsWith("./") ? p.slice(2) : p);
const depth = (p) => p.split("/").length;
const byDepth = (a, b) => depth(a) - depth(b) || a.localeCompare(b);

function blockAfter(text, re) {
  const m = re.exec(text);
  if (!m) return null;
  const start = m.index + m[0].length;
  let i = start, level = 1;
  for (; i < text.length && level > 0; i++) {
    if (text[i] === "{") level++;
    else if (text[i] === "}") level--;
  }
  return text.slice(start, level === 0 ? i - 1 : i);
}

export function flavorsOf(text) {
  const body = blockAfter(text, /productFlavors\s*\{/);
  if (!body) return [];
  const names = [];
  let level = 0, head = "";
  for (const c of body) {
    if (c === "{") {
      if (level === 0) {
        const m = /(?:create|register|maybeCreate|getByName)\(\s*["']([^"']+)["']\s*\)\s*(?:\w+\s*->)?\s*$/.exec(head) ?? /(?:^|\s)([A-Za-z_]\w*)\s*$/.exec(head);
        if (m && !names.includes(m[1])) names.push(m[1]);
      }
      level++;
      head = "";
    } else if (c === "}") {
      level--;
      head = "";
    } else if (level === 0) head += c;
  }
  return names;
}

export function appIdOf(text) {
  const re = /applicationId\s*(?:=\s*)?["']([^"']+)["']/;
  const at = text.search(/defaultConfig\s*\{/);
  const m = (at >= 0 ? re.exec(text.slice(at)) : null) ?? re.exec(text) ?? /namespace\s*(?:=\s*)?["']([^"']+)["']/.exec(text);
  return m ? m[1] : null;
}

export function gradlePath(dir) {
  const d = trimDot(dir);
  return d === "." || d === "" ? "" : ":" + d.split("/").join(":");
}

export async function detect(root) {
  const probe = await exec("sh", ["-c", PROBE], { cwd: root, timeout: 20000 });
  const lines = probe.stdout.split("\n");
  const pick = (k) => lines.filter((l) => l.startsWith(k + " ")).map((l) => l.slice(2).trim());
  const has = new Set(pick("E"));
  const gradleFiles = pick("G").map(trimDot).filter((f) => /(^|\/)build\.gradle(\.kts)?$/.test(f)).slice(0, 300);
  const texts = await Promise.all(gradleFiles.map((f) => readTextFile(`${root}/${f}`).then((x) => x ?? "").catch(() => "")));
  let kmp = false;
  const modules = [];
  gradleFiles.forEach((file, i) => {
    const text = stripComments(texts[i]);
    if (GRADLE_KMP.test(text)) kmp = true;
    if (!GRADLE_APP.test(text.split("\n").filter((l) => !/apply\s*(false|\(\s*false\s*\))/.test(l)).join("\n"))) return;
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
    const path = gradlePath(dir);
    modules.push({
      name: path ? path.slice(path.lastIndexOf(":") + 1) : baseName(root),
      path,
      dir: trimDot(dir),
      appId: appIdOf(text),
      flavors: flavorsOf(text),
    });
  });
  modules.sort((a, b) => a.path.localeCompare(b.path));
  const hasSettings = has.has("settings.gradle") || has.has("settings.gradle.kts");
  if (hasSettings && (has.has("iosApp") || has.has("shared"))) kmp = true;

  const containers = pick("X").map(trimDot);
  const workspaces = containers.filter((p) => p.endsWith(".xcworkspace")).sort(byDepth);
  const projects = containers.filter((p) => p.endsWith(".xcodeproj")).sort(byDepth);
  const container = workspaces[0] ?? projects[0] ?? null;
  let ios = null;
  if (container) ios = { kind: container.endsWith(".xcworkspace") ? "workspace" : "project", container, schemes: null, generate: null };
  else {
    const yml = pick("Y").map(trimDot).sort(byDepth)[0];
    if (yml) {
      const dir = yml.includes("/") ? yml.slice(0, yml.lastIndexOf("/")) : ".";
      const boots = pick("B").map(trimDot);
      const script = boots.includes("iosApp/bootstrap.sh") ? "iosApp/bootstrap.sh" : boots.find((b) => b.startsWith(dir + "/")) ?? null;
      ios = { kind: "generate", container: null, schemes: [], generate: { dir, script } };
    }
  }

  let flutter = false, rn = false;
  if (has.has("pubspec.yaml")) {
    const t = await readTextFile(`${root}/pubspec.yaml`).catch(() => null);
    flutter = Boolean(t && /^flutter:/m.test(t));
  }
  if (has.has("package.json")) {
    const t = await readTextFile(`${root}/package.json`).catch(() => null);
    rn = Boolean(t && /["']react-native["']\s*:/.test(t));
  }
  const runner = flutter ? "flutter" : rn ? "rn" : "native";
  const platforms = runner === "native" ? [modules.length ? "android" : null, ios ? "ios" : null].filter(Boolean) : ["android", "ios"];
  if (!platforms.length) return null;
  return { root, name: baseName(root), runner, kmp, platforms, modules: runner === "native" ? modules : [], ios: runner === "native" ? ios : null, at: Date.now() };
}

export async function listSchemes(root, ios) {
  if (!ios?.container) return [];
  const flag = ios.kind === "workspace" ? "-workspace" : "-project";
  try {
    const r = await exec("xcodebuild", ["-list", "-json", flag, ios.container], { cwd: root, timeout: 120000 });
    const j = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
    return (j.workspace ?? j.project)?.schemes ?? [];
  } catch {
    return [];
  }
}

const versionKey = (v) => v.split(".").map((n) => Number(n) || 0);
const versionCmp = (a, b) => {
  const x = versionKey(a), y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((y[i] ?? 0) !== (x[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

export async function iosDevices() {
  const r = await exec("xcrun", ["simctl", "list", "devices", "available", "-j"], { timeout: 30000 });
  const j = JSON.parse(r.stdout);
  const out = [];
  for (const [runtime, list] of Object.entries(j.devices ?? {})) {
    const m = /SimRuntime\.iOS-(.+)$/.exec(runtime);
    if (!m) continue;
    const version = m[1].replace(/-/g, ".");
    for (const d of list) if (d.isAvailable !== false) out.push({ id: d.udid, name: d.name, group: d.state === "Booted" ? "Booted" : `iOS ${version}`, version, booted: d.state === "Booted" });
  }
  out.sort((a, b) => Number(b.booted) - Number(a.booted) || versionCmp(a.version, b.version) || a.name.localeCompare(b.name));
  return out;
}

const ANDROID_LIST = [
  'sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"',
  'adb="$sdk/platform-tools/adb"; [ -x "$adb" ] || adb=adb',
  'emu="$sdk/emulator/emulator"; [ -x "$emu" ] || emu=emulator',
  '"$adb" devices -l 2>/dev/null | sed "s/^/D /"',
  'for s in $("$adb" devices 2>/dev/null | awk \'NR>1 && $1 ~ /^emulator-/ && $2=="device"{print $1}\'); do echo "N $s $("$adb" -s $s emu avd name 2>/dev/null | head -1 | tr -d \'\\r\')"; done',
  '"$emu" -list-avds 2>/dev/null | sed "s/^/A /"',
].join("\n");

export async function androidDevices() {
  const r = await exec("sh", ["-c", ANDROID_LIST], { timeout: 30000 });
  const lines = r.stdout.split("\n").map((l) => l.replace(/\r$/, ""));
  const running = new Map();
  for (const l of lines) {
    if (!l.startsWith("N ")) continue;
    const [, serial, ...rest] = l.split(" ");
    const avd = rest.join(" ").trim();
    if (serial && avd) running.set(avd, serial);
  }
  const out = [];
  const emulatorSerials = new Set(running.values());
  for (const l of lines) {
    if (!l.startsWith("D ")) continue;
    const parts = l.slice(2).trim().split(/\s+/);
    const [serial, state] = parts;
    if (!serial || state !== "device" || serial.startsWith("List") || emulatorSerials.has(serial)) continue;
    const model = (parts.find((p) => p.startsWith("model:")) ?? "").slice(6).replace(/_/g, " ");
    const isEmu = serial.startsWith("emulator-");
    out.push({ kind: "running", id: serial, name: model || serial, group: isEmu ? "Running emulators" : "Connected devices", booted: true });
  }
  const avds = lines.filter((l) => l.startsWith("A ")).map((l) => l.slice(2).trim()).filter((n) => SHELL_OK.test(n));
  for (const name of avds) out.push({ kind: "avd", id: name, name, group: running.has(name) ? "Running emulators" : "Virtual devices", booted: running.has(name) });
  const order = ["Connected devices", "Running emulators", "Virtual devices"];
  out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name));
  return out;
}

export function getAllConfig() {
  const c = shared("mobile.config");
  return c && typeof c === "object" ? c : {};
}

export function getDetect(root) {
  const all = shared("mobile.detect");
  return all && typeof all === "object" ? all[root] ?? null : null;
}

export function saveConfig(root, patch) {
  const all = getAllConfig();
  const cur = all[root] ?? {};
  const next = { ...cur, ...patch };
  if (JSON.stringify(next) === JSON.stringify(cur)) return;
  setShared("mobile.config", { ...all, [root]: next });
}

export function saveDetect(root, det) {
  const all = { ...(shared("mobile.detect") ?? {}) };
  if (det) all[root] = det;
  else delete all[root];
  setShared("mobile.detect", all);
}

export function dropDetect(root) {
  if (getDetect(root)) saveDetect(root, null);
}

export function effective(det, cfg) {
  if (!det) return null;
  const c = cfg ?? {};
  const platform = det.platforms.includes(c.platform) ? c.platform : det.platforms.includes("ios") ? "ios" : det.platforms[0];
  const mod = det.modules.find((m) => m.path === c.android?.module) ?? det.modules[0] ?? null;
  const flavor = mod && mod.flavors.includes(c.android?.flavor) ? c.android.flavor : mod?.flavors[0] ?? null;
  const schemes = det.ios?.schemes ?? [];
  const scheme = schemes.includes(c.ios?.scheme) ? c.ios.scheme : schemes[0] ?? null;
  return {
    platform,
    module: mod,
    flavor,
    androidDevice: c.android?.device ?? null,
    scheme,
    udid: c.ios?.udid ?? null,
    iosName: c.ios?.name ?? null,
  };
}

export function chooseDefaults(det, ios, android) {
  const patch = {};
  if (ios?.length) {
    const d = ios.find((x) => x.booted) ?? ios.find((x) => x.name.startsWith("iPhone")) ?? ios[0];
    patch.ios = { udid: d.id, name: d.name };
  }
  if (android?.length) {
    const d = android.find((x) => x.booted) ?? android[0];
    patch.androidDevice = { kind: d.kind, id: d.id, name: d.name };
  }
  return patch;
}

export function applyDefaults(root, det, patch) {
  const cfg = getAllConfig()[root] ?? {};
  const next = {};
  if (!cfg.platform) next.platform = det.platforms.includes("ios") ? "ios" : det.platforms[0];
  if (det.modules.length && !cfg.android?.module) {
    next.android = { ...(cfg.android ?? {}), module: det.modules[0].path, flavor: det.modules[0].flavors[0] ?? null };
  }
  if (patch.androidDevice && !(cfg.android?.device ?? next.android?.device)) {
    next.android = { ...(next.android ?? cfg.android ?? {}), device: patch.androidDevice };
  }
  const schemes = det.ios?.schemes ?? [];
  if ((schemes.length && !cfg.ios?.scheme) || (patch.ios && !cfg.ios?.udid)) {
    next.ios = { ...(cfg.ios ?? {}) };
    if (schemes.length && !next.ios.scheme) next.ios.scheme = schemes[0];
    if (patch.ios && !next.ios.udid) Object.assign(next.ios, patch.ios);
  }
  if (Object.keys(next).length) saveConfig(root, next);
}

export function targetLabel(det, eff) {
  if (!det || !eff) return "";
  if (det.runner !== "native") return det.name;
  if (eff.platform === "ios") return eff.scheme ?? "";
  if (!eff.module) return "";
  return eff.flavor ? `${eff.module.name} · ${eff.flavor}` : eff.module.name;
}

const ANDROID_ENV = [
  'sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"',
  'export PATH="$sdk/platform-tools:$sdk/emulator:$PATH"',
].join("\n");

function androidDevicePrelude(device) {
  if (device.kind === "running") {
    return [
      `serial=${q(device.id)}`,
      'adb -s "$serial" get-state >/dev/null 2>&1 || { echo "Device $serial is not connected"; exit 1; }',
    ].join("\n");
  }
  return [
    `avd=${q(device.id)}`,
    'find_serial() { for s in $(adb devices | awk \'NR>1 && $1 ~ /^emulator-/ && $2=="device"{print $1}\'); do n=$(adb -s "$s" emu avd name 2>/dev/null | head -1 | tr -d \'\\r\'); [ "$n" = "$avd" ] && { echo "$s"; return 0; }; done; return 1; }',
    'serial=$(find_serial || true)',
    'if [ -z "$serial" ]; then',
    '  nohup emulator -avd "$avd" >/dev/null 2>&1 &',
    '  adb wait-for-device',
    '  n=0',
    '  while [ -z "$serial" ]; do',
    '    n=$((n+1)); [ $n -gt 90 ] && { echo "Emulator $avd did not start"; exit 1; }',
    '    sleep 2; serial=$(find_serial || true)',
    '  done',
    'fi',
    'n=0',
    'until [ "$(adb -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d \'\\r\')" = 1 ]; do',
    '  n=$((n+1)); [ $n -gt 150 ] && { echo "Emulator $avd did not finish booting"; exit 1; }',
    '  sleep 2',
    'done',
  ].join("\n");
}

function iosPrelude(udid) {
  return [`udid=${q(udid)}`, 'xcrun simctl boot "$udid" 2>/dev/null || true', "open -a Simulator"].join("\n");
}

function androidLogLines() {
  return [
    'echo; echo "── Logs · $app · Ctrl-C to stop ──"',
    'pid=""',
    "n=0",
    'while [ -z "$pid" ] && [ $n -lt 30 ]; do',
    '  pid=$(adb -s "$serial" shell pidof -s "$app" 2>/dev/null | tr -d \'\\r\' || true)',
    '  [ -n "$pid" ] || { n=$((n+1)); sleep 0.5; }',
    "done",
    'if [ -n "$pid" ]; then',
    '  adb -s "$serial" logcat -v color --pid="$pid" || true',
    "else",
    '  echo "No process found for $app after 15 s; showing the full device log."',
    '  adb -s "$serial" logcat -v color || true',
    "fi",
  ];
}

export function wrap(root, body) {
  return [
    `cd ${q(root)} || exit 1`,
    "(",
    "set -e",
    body,
    ")",
    "rc=$?",
    'if [ $rc -ne 0 ] && [ $rc -ne 130 ]; then echo; echo "Failed (exit $rc). Press any key to close."; read -k 1 -s; fi',
    "exit $rc",
  ].join("\n");
}

export function compose(det, eff, root) {
  if (!det || !eff) return { error: "No mobile project" };
  const name = targetLabel(det, eff) || det.name;
  const platform = eff.platform;
  let body;
  if (platform === "android") {
    if (!eff.androidDevice) return { error: "Choose an Android device first" };
    const pre = `${ANDROID_ENV}\n${androidDevicePrelude(eff.androidDevice)}`;
    if (det.runner === "flutter") body = `${pre}\nflutter run -d "$serial"`;
    else if (det.runner === "rn") body = `${pre}\nnpx react-native run-android --deviceId "$serial"\nnpx react-native log-android || true`;
    else {
      if (!eff.module) return { error: "No Android application module found" };
      const flavor = eff.flavor ? cap(eff.flavor) : "";
      const task = `${eff.module.path}:install${flavor}Debug`;
      const lines = [pre, '[ -x ./gradlew ] || { echo "No ./gradlew in the repository root"; exit 1; }', `ANDROID_SERIAL="$serial" ./gradlew ${q(task)}`];
      if (eff.module.appId) {
        lines.push(`app=${q(eff.module.appId)}`);
        lines.push('adb -s "$serial" shell monkey -p "$app" -c android.intent.category.LAUNCHER 1');
        lines.push(...androidLogLines());
      }
      body = lines.join("\n");
    }
  } else {
    if (!eff.udid) return { error: "Choose an iOS simulator first" };
    const pre = iosPrelude(eff.udid);
    if (det.runner === "flutter") body = `${pre}\nflutter run -d "$udid"`;
    else if (det.runner === "rn") body = `${pre}\nnpx react-native run-ios --udid "$udid"\nnpx react-native log-ios || true`;
    else {
      const ios = det.ios;
      if (!ios || ios.kind === "generate") return { error: "Generate the Xcode project first" };
      if (!eff.scheme) return { error: "Choose an iOS scheme first" };
      const flag = ios.kind === "workspace" ? "-workspace" : "-project";
      const dd = `"$HOME/Library/Developer/Xcode/DerivedData/herdr-${baseName(root).replace(/[^\w.\-]/g, "_")}"`;
      body = [
        pre,
        `dd=${dd}`,
        `xcodebuild ${flag} ${q(ios.container)} -scheme ${q(eff.scheme)} -configuration Debug -destination "id=$udid" -derivedDataPath "$dd" build`,
        'app=$(ls -td "$dd"/Build/Products/Debug-iphonesimulator/*.app 2>/dev/null | head -1)',
        '[ -n "$app" ] || { echo "No .app found in Debug-iphonesimulator"; exit 1; }',
        'xcrun simctl install "$udid" "$app"',
        'bid=$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")',
        'exe=$(plutil -extract CFBundleExecutable raw "$app/Info.plist")',
        'xcrun simctl spawn "$udid" log stream --level debug --style compact --predicate "process == \\"$exe\\"" &',
        "lp=$!",
        "trap 'kill $lp 2>/dev/null' EXIT INT TERM",
        'echo; echo "── Logs · $bid · Ctrl-C to stop ──"',
        "set +e",
        'xcrun simctl launch --console-pty --terminate-running-process "$udid" "$bid"',
        "st=$?",
        "set -e",
        "sleep 1",
        'kill $lp 2>/dev/null || true',
        'echo; echo "App exited (status $st). Press any key to close."',
        "read -k 1 -s",
      ].join("\n");
    }
  }
  return { name: `▶ ${name}`, script: wrap(root, body), argv: ["zsh", "-lc", wrap(root, body)] };
}

export function composeGenerate(det, root) {
  const g = det?.ios?.generate;
  if (!g) return null;
  const dir = g.dir === "." ? "" : g.dir;
  const cmd = g.script ? `./${baseName(g.script)}` : "xcodegen generate";
  const body = dir ? `cd ${q(dir)}\n${cmd}` : cmd;
  const script = wrap(root, body);
  return { name: "Generate project", argv: ["zsh", "-lc", script] };
}

export function runEntry(root) {
  const all = shared("mobile.run");
  return all && typeof all === "object" ? all[root] ?? null : null;
}

export function isAlive(root) {
  const e = runEntry(root);
  if (!e) return false;
  return terminals().some((t) => t.address === e.terminal && t.state === "live");
}

export function setRun(root, entry) {
  setShared("mobile.run", { ...(shared("mobile.run") ?? {}), [root]: entry });
}

export function spaceCwd() {
  const space = spaces().find((s) => s.active);
  if (!space || space.machine) return null;
  const order = new Map(space.tabs.map((t, i) => [t.id, i]));
  const mine = panes().filter((p) => order.has(p.tab) && p.terminal !== null && p.cwd);
  mine.sort((a, b) => order.get(a.tab) - order.get(b.tab));
  return mine[0]?.cwd ?? null;
}

export async function repoRoot(cwd) {
  try {
    const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 8000 });
    const top = r.stdout.trim();
    return r.code === 0 && top ? top : null;
  } catch {
    return null;
  }
}
