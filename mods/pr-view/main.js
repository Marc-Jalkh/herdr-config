import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { panes, focused, spaces, exec, run, theme, settings, props, shared, setShared, window, checking } from "herdr";
import { sparkle } from "./spark.js";
import { parseDiff, splitRow, flatRow } from "./diff.js";

const GH_FIELDS = "number,title,body,author,state,isDraft,headRefName,baseRefName,headRefOid,additions,deletions,changedFiles,files,reviewDecision,reviews,statusCheckRollup,url,createdAt,updatedAt,labels";
const AI_PREFIX = "pr-view.ai:";
const IMPACT_PREFIX = "pr-view.impact:";
const TABS_KEY = "pr-view.tabs";
const MAX_LINES = 1500;
const AI_TIMEOUT = 300000;
const GH_TIMEOUT = 60000;
const IMPACT_TIMEOUT = 600000;
const SCRIPT = 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; d=$(gh pr diff "$1" | head -c 180000); [ -n "$d" ] || { echo "gh pr diff returned nothing" >&2; exit 1; }; printf "%s" "$d" | claude -p --model sonnet "$2"';
const IMPACT_SCRIPT = 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; claude -p --model sonnet --allowedTools "Read" "Grep" "Glob" "Bash(gh pr view:*)" "Bash(gh pr diff:*)" "Bash(gh pr list:*)" "Bash(gh issue view:*)" "Bash(gh repo view:*)" "Bash(git log:*)" "Bash(git show:*)" "Bash(git diff:*)" "Bash(git merge-base:*)" "Bash(git rev-parse:*)" --disallowedTools "AskUserQuestion" "Write" "Edit" "NotebookEdit" -- "$2"';
const SEGMENTS = [
  { id: "walk", label: "Walkthrough" },
  { id: "impact", label: "Impact" },
  { id: "desc", label: "Description" },
  { id: "files", label: "Files" },
];
const SEVERITY = { risk: "risk", question: "question", nit: "nit" };
const PRESS = { duration: 110, easing: "ease-out" };

const brief = (text) => {
  const line = String(text ?? "").trim().split("\n").filter(Boolean).slice(0, 2).join(" ");
  return line.length > 240 ? line.slice(0, 240) + "…" : line || "Failed";
};
const ago = (ms) => {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};
const opener = (url) => {
  const platform = window()?.platform;
  if (platform === "windows") return exec("cmd", ["/c", "start", "", url], { timeout: 10000 });
  if (platform === "linux") return exec("xdg-open", [url], { timeout: 10000 });
  return exec("open", [url], { timeout: 10000 });
};
const text = (value) => (typeof value === "string" ? value.trim() : "");

const impactPrompt = (number) => [
  `Write a management-level impact briefing for GitHub pull request #${number} in the current repository.`,
  `Investigate read-only: use \`gh pr view ${number}\` and \`gh pr diff ${number}\` for the change, and \`git log\`, \`git show\` and \`git diff\` for history and context. Read, Grep and Glob are available for the code. Never modify files, branches or the pull request.`,
  "Cover these points, in plain language for a non-engineer first and with technical detail where it matters:",
  "- What changes for users and clients.",
  "- Blast radius: which parts of the system, services and teams are touched.",
  "- Risks to the API, to data and to backward compatibility.",
  "- Other pull requests, migrations, configuration or release steps that must ship together with it or before it.",
  "- A short recommendation: ship as is, ship with conditions, or hold, and why.",
  "Output rules: reply in Markdown only, with no preamble, no closing remarks and no questions. The very first line of your reply must be a level-2 heading in exactly this form, with the risk level being one of Low, Medium or High:",
  `## PR #${number} — risk: Low`,
  "(replace Low with the level you assess). Use level-3 headings for the sections that follow.",
].join("\n");

const walkthroughPrompt = (number) => `Give me a guided, code-first walkthrough of GitHub pull request #${number} in this repository. Read it with \`gh pr view ${number}\` and \`gh pr diff ${number}\`. Explain the change step by step, in the order a reviewer should read it, quoting the relevant code with file paths and line ranges. Finish with a list of risks and questions for the author.`;

function splitDiff(patch) {
  const out = new Map();
  if (!patch) return out;
  for (const chunk of patch.split(/^diff --git /m)) {
    if (!chunk.trim()) continue;
    const lines = chunk.replace(/\n$/, "").split("\n");
    const head = /^a\/(.+?) b\/(.+)$/.exec(lines[0] ?? "");
    let path = head ? head[2] : null;
    const plus = lines.find((l) => l.startsWith("+++ b/"));
    if (plus) path = plus.slice(6);
    if (!path) continue;
    const first = lines.findIndex((l) => l.startsWith("@@"));
    const body = first >= 0 ? lines.slice(first) : lines.slice(1).filter((l) => !l.startsWith("index "));
    let add = 0, del = 0;
    for (const l of body) {
      if (l.startsWith("+")) add++;
      else if (l.startsWith("-")) del++;
    }
    out.set(path, { lines: body, add, del });
  }
  return out;
}

function checkCounts(rollup) {
  const c = { pass: 0, fail: 0, wait: 0 };
  for (const item of Array.isArray(rollup) ? rollup : []) {
    const result = String(item.conclusion || item.state || "").toUpperCase();
    if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(result)) c.pass++;
    else if (["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"].includes(result)) c.fail++;
    else c.wait++;
  }
  return c;
}

function cleanImpact(output) {
  const raw = String(output ?? "").trim();
  const at = raw.search(/^## /m);
  return (at > 0 ? raw.slice(at) : raw).trim();
}

function impactRisk(body) {
  const heading = String(body ?? "").split("\n").find((l) => l.startsWith("## "));
  const m = heading ? /risk:\s*\**\s*(low|medium|high)/i.exec(heading) : null;
  return m ? m[1].toLowerCase() : null;
}

function parseAi(output) {
  const start = output.indexOf("{"), end = output.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON object in the output");
  const raw = JSON.parse(output.slice(start, end + 1));
  const list = (v) => (Array.isArray(v) ? v : []);
  const result = {
    summary: text(raw.summary),
    walkthrough: list(raw.walkthrough).filter((s) => s && (text(s.title) || text(s.detail))).map((s) => ({ title: text(s.title), detail: text(s.detail), file: text(s.file) || null })),
    assessment: list(raw.assessment).filter((s) => s && text(s.text)).map((s) => ({ severity: SEVERITY[String(s.severity).toLowerCase()] ?? "nit", text: text(s.text), file: text(s.file) || null })),
    keyFiles: list(raw.keyFiles).filter((s) => s && text(s.path)).slice(0, 5).map((s) => ({ path: text(s.path), why: text(s.why) })),
  };
  if (!result.summary && !result.walkthrough.length && !result.assessment.length && !result.keyFiles.length) throw new Error("The JSON had no usable fields");
  return result;
}

export default class PrView extends View {
  init(_props, cx) {
    const p = props()?.pr ?? {};
    this.pr = { url: p.url ?? "", number: p.number ?? 0, root: p.root ?? undefined, on: p.on ?? null };
    this.segment = "walk";
    this.data = null;
    this.diff = new Map();
    this.diffError = null;
    this.error = null;
    this.loading = true;
    this.opened = new Set();
    this.ai = { status: "idle", key: null };
    this.aiGen = 0;
    this.impact = { status: "idle", key: null };
    this.impactGen = 0;
    this.gen = 0;
    this.named = null;
    this.registered = null;
    if (checking()) return;
    this.load(cx);
  }

  ownPane() {
    const id = props()?.pane;
    if (id) return id;
    const f = focused();
    const mine = panes().filter((x) => x.mod === "pr-view");
    if (f?.pane && mine.some((x) => x.pane === f.pane)) return f.pane;
    const inTab = mine.filter((x) => x.tab === f?.tab);
    return inTab.length === 1 ? inTab[0].pane : null;
  }

  syncName(own) {
    const d = this.data;
    if (checking() || !own || !d) return;
    const title = String(d.title ?? "");
    const name = `#${d.number} ${title.length > 28 ? title.slice(0, 28).trimEnd() + "…" : title}`;
    if (this.named === name) return;
    this.named = name;
    run("pane.rename", { pane: own, name });
  }

  registerTab(own) {
    if (checking() || !own || !this.pr.url || this.registered === own) return;
    const tab = panes().find((x) => x.pane === own)?.tab;
    if (!tab) return;
    this.registered = own;
    const live = new Set(spaces().flatMap((s) => s.tabs.map((x) => x.id)));
    const old = shared(TABS_KEY);
    const map = old && typeof old === "object" && !Array.isArray(old) ? old : {};
    const next = {};
    for (const [url, id] of Object.entries(map)) if (live.has(id)) next[url] = id;
    next[this.pr.url] = tab;
    setShared(TABS_KEY, next);
  }

  load(cx) {
    const gen = ++this.gen;
    const { number, root, on } = this.pr;
    this.loading = true;
    cx.spawn(async (cx) => {
      const opts = { cwd: root, on, timeout: GH_TIMEOUT };
      const view = exec("gh", ["pr", "view", String(number), "--json", GH_FIELDS], opts);
      const patch = exec("gh", ["pr", "diff", String(number)], opts);
      let data = null, error = null;
      try {
        const r = await view;
        if (r.code !== 0) error = brief(r.stderr || r.stdout);
        else data = JSON.parse(r.stdout);
      } catch (e) {
        error = brief(e?.message ?? e);
      }
      let diff = new Map(), diffError = null;
      try {
        const r = await patch;
        if (r.code !== 0) diffError = brief(r.stderr || r.stdout);
        else diff = splitDiff(r.stdout);
      } catch (e) {
        diffError = brief(e?.message ?? e);
      }
      if (gen !== this.gen) return;
      this.loading = false;
      this.error = error;
      if (data) {
        this.data = data;
        this.diff = diff;
        this.diffError = diffError;
        this.ensureAi(cx, false);
        this.ensureImpact(cx, false);
      }
      cx.notify();
    });
    cx.notify();
  }

  aiKey() {
    return `${AI_PREFIX}${this.pr.url}:${this.data?.headRefOid ?? ""}`;
  }

  ensureAi(cx, force) {
    if (checking() || !this.data) return;
    const key = this.aiKey();
    if (!force) {
      if (this.ai.key === key && (this.ai.status === "ready" || this.ai.status === "loading")) return;
      try {
        const hit = JSON.parse(localStorage.getItem(key) ?? "null");
        if (hit?.result) {
          this.aiGen++;
          this.ai = { status: "ready", key, result: hit.result, at: hit.at };
          return;
        }
      } catch {}
    }
    this.generate(cx, key);
  }

  impactKey() {
    return `${IMPACT_PREFIX}${this.pr.url}:${this.data?.headRefOid ?? ""}`;
  }

  ensureImpact(cx, force) {
    if (checking() || !this.data) return;
    const key = this.impactKey();
    if (!force) {
      if (this.impact.key === key && (this.impact.status === "ready" || this.impact.status === "loading")) return;
      try {
        const hit = JSON.parse(localStorage.getItem(key) ?? "null");
        if (hit && typeof hit.text === "string" && hit.text.trim()) {
          this.impactGen++;
          this.impact = { status: "ready", key, text: hit.text, at: hit.at };
          return;
        }
      } catch {}
    }
    this.generateImpact(cx, key);
  }

  generateImpact(cx, key) {
    const gen = ++this.impactGen;
    const { number, root, on } = this.pr;
    this.impact = { status: "loading", key };
    cx.spawn(async (cx) => {
      let impact;
      try {
        const r = await exec("/bin/sh", ["-c", IMPACT_SCRIPT, "_", String(number), impactPrompt(number)], { cwd: root, on, timeout: IMPACT_TIMEOUT });
        const body = cleanImpact(r.stdout);
        if (r.code !== 0 || !body) {
          impact = { status: "error", key, message: String(r.stderr || r.stdout || "No output").trim().slice(0, 300) };
        } else {
          const at = Date.now();
          try { localStorage.setItem(key, JSON.stringify({ at, text: body })); } catch {}
          impact = { status: "ready", key, text: body, at };
        }
      } catch (e) {
        impact = { status: "error", key, message: String(e?.message ?? e).trim().slice(0, 300) };
      }
      if (gen !== this.impactGen) return;
      this.impact = impact;
      cx.notify();
    });
    cx.notify();
  }

  walkthroughTab() {
    const { number, root } = this.pr;
    run("tab.new", { name: `Walkthrough #${number}`, folder: root, argv: ["claude", walkthroughPrompt(number)] });
  }

  prompt() {
    const d = this.data;
    const files = this.rows().slice(0, 150).map((f) => `${f.path} (+${f.additions} -${f.deletions})`).join("\n");
    return [
      "You are helping a reviewer understand a GitHub pull request. The diff (possibly truncated) is on stdin.",
      `Title: ${d.title}`,
      `Description:\n${String(d.body ?? "").slice(0, 4000) || "(none)"}`,
      `Files changed:\n${files}`,
      "Respond with ONLY a JSON object, no markdown fences and no other text, in exactly this shape:",
      '{"summary": string, "walkthrough": [{"title": string, "detail": string, "file": string}], "assessment": [{"severity": "risk" | "question" | "nit", "text": string, "file": string}], "keyFiles": [{"path": string, "why": string}]}',
      "Rules: summary is one short paragraph on what the change does and why. walkthrough has 3 to 7 steps in the order a reviewer should read the change, each with a short title and one or two sentences of detail; file is optional and must be a path from the files list. assessment lists concrete risks (bugs, regressions, missing handling), questions for the author and nits; file is optional. keyFiles has at most 5 entries ranked most important first, with the exact path and why it matters.",
    ].join("\n\n");
  }

  generate(cx, key) {
    const gen = ++this.aiGen;
    const { number, root, on } = this.pr;
    this.ai = { status: "loading", key };
    const prompt = this.prompt();
    cx.spawn(async (cx) => {
      let ai;
      try {
        const r = await exec("/bin/sh", ["-c", SCRIPT, "_", String(number), prompt], { cwd: root, on, timeout: AI_TIMEOUT });
        if (r.code !== 0) {
          ai = { status: "error", key, message: brief(r.stderr || r.stdout), raw: String(r.stdout ?? "").slice(0, 300) };
        } else {
          try {
            const result = parseAi(r.stdout);
            const at = Date.now();
            try { localStorage.setItem(key, JSON.stringify({ at, result })); } catch {}
            ai = { status: "ready", key, result, at };
          } catch (e) {
            ai = { status: "error", key, message: brief(e?.message ?? e), raw: String(r.stdout ?? "").trim().slice(0, 300) };
          }
        }
      } catch (e) {
        ai = { status: "error", key, message: brief(e?.message ?? e), raw: "" };
      }
      if (gen !== this.aiGen) return;
      this.ai = ai;
      cx.notify();
    });
    cx.notify();
  }

  openBrowser() {
    const url = this.pr.url;
    if (!url) return;
    opener(url).catch(() => {});
  }

  rows() {
    const list = [];
    const seen = new Set();
    for (const f of this.data?.files ?? []) {
      seen.add(f.path);
      const d = this.diff.get(f.path);
      list.push({ path: f.path, additions: f.additions ?? d?.add ?? 0, deletions: f.deletions ?? d?.del ?? 0 });
    }
    for (const [path, d] of this.diff) if (!seen.has(path)) list.push({ path, additions: d.add, deletions: d.del });
    return list;
  }

  resolve(path) {
    if (!path) return null;
    const rows = this.rows();
    return rows.find((r) => r.path === path)?.path ?? rows.find((r) => r.path.endsWith("/" + path) || path.endsWith("/" + r.path))?.path ?? null;
  }

  jump(path, cx) {
    const target = this.resolve(path);
    if (!target) return;
    this.opened.add(target);
    this.segment = "files";
    cx.notify();
  }

  keyPaths() {
    const out = new Set();
    if (this.ai.status !== "ready") return out;
    for (const k of this.ai.result.keyFiles) {
      const p = this.resolve(k.path);
      if (p) out.add(p);
    }
    return out;
  }

  render(cx) {
    const own = this.ownPane();
    this.syncName(own);
    this.registerTab(own);
    const t = theme();
    const root = v_flex().id("pr-view").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13);
    if (!this.data) return root.child(this.placeholder(t, cx));
    return root.child(
      v_flex().id(`pr-scroll-${this.segment}`).flex_1().min_h(0).overflow_y_scrollbar().mode("hover")
        .child(div().w_full().flex_none().flex().justify_center()
          .child(v_flex().w_full().max_w(880).flex_none().px(24).pt(22).pb(40).gap(16)
            .child(this.header(t, cx))
            .child(this.switcher(t))
            .child(this.content(t, cx)))),
    );
  }

  placeholder(t, cx) {
    if (this.error) {
      return v_flex().flex_1().min_h(0).items_center().justify_center().gap(12).p(24)
        .child(div().max_w(520).text_size(13).text_color(t.muted).text_center().child(this.error))
        .child(this.button(t, "pr-retry", "Retry", () => this.load(cx)));
    }
    return v_flex().flex_1().min_h(0).items_center().justify_center()
      .child(h_flex().gap(6).items_center().text_size(12).text_color(t.dim).child(sparkle(t, t.dim)).child("Loading pull request"));
  }

  button(t, id, label, action) {
    return div().id(id).h(26).px(12).flex_none().flex().items_center().rounded_full().bg(t.hover).text_size(12).text_color(t.foreground)
      .cursor_pointer().hover((s) => s.bg(t.selected)).active((s) => s.opacity(0.55)).transition("opacity", PRESS)
      .on_click(() => action()).child(label);
  }

  iconButton(t, id, icon, tip, action, busy) {
    return div().id(id).size(28).flex_none().flex().items_center().justify_center().rounded(8).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).active((s) => s.opacity(0.55)).transition("opacity", PRESS)
      .tooltip(tip).on_click(() => action())
      .child(busy ? sparkle(t) : svg(icon).size(15).flex_none());
  }

  pill(t, label, color) {
    return div().flex_none().px(8).h(18).flex().items_center().rounded_full().bg(t.hover).text_size(11).text_color(color).child(label);
  }

  reviewPill(t, decision) {
    if (decision === "APPROVED") return this.pill(t, "Approved", t.done);
    if (decision === "CHANGES_REQUESTED") return this.pill(t, "Changes requested", t.blocked);
    if (decision === "REVIEW_REQUIRED") return this.pill(t, "Review required", t.working);
    return null;
  }

  statePill(t, d) {
    if (d.isDraft) return this.pill(t, "Draft", t.muted);
    if (d.state === "MERGED") return this.pill(t, "Merged", t.accent);
    if (d.state === "CLOSED") return this.pill(t, "Closed", t.blocked);
    return this.pill(t, "Open", t.done);
  }

  header(t, cx) {
    const d = this.data;
    const checks = checkCounts(d.statusCheckRollup);
    const parts = [];
    if (checks.pass) parts.push(div().text_color(t.done).child(`${checks.pass} passed`));
    if (checks.fail) parts.push(div().text_color(t.blocked).child(`${checks.fail} failed`));
    if (checks.wait) parts.push(div().text_color(t.working).child(`${checks.wait} pending`));
    const review = this.reviewPill(t, d.reviewDecision);
    const risk = this.impact.status === "ready" ? impactRisk(this.impact.text) : null;
    const riskColor = { low: t.done, medium: t.working, high: t.blocked }[risk];
    return h_flex().gap(12).items_start()
      .child(v_flex().flex_1().min_w(0).gap(8)
        .child(h_flex().gap(8).items_baseline().min_w(0)
          .child(div().flex_none().text_size(20).text_color(t.dim).child(`#${d.number}`))
          .child(div().flex_1().min_w(0).text_size(20).font_semibold().child(d.title)))
        .child(h_flex().gap(8).items_center().flex_wrap().text_size(12).text_color(t.muted)
          .child(this.statePill(t, d))
          .when(Boolean(review), (el) => el.child(review))
          .when(Boolean(risk), (el) => el.child(this.pill(t, `${risk[0].toUpperCase()}${risk.slice(1)} risk`, riskColor)))
          .child(div().child(d.author?.login ?? ""))
          .child(div().text_color(t.dim).child(`${d.headRefName} → ${d.baseRefName}`))
          .child(h_flex().gap(5).child(div().text_color(t.done).child(`+${d.additions ?? 0}`)).child(div().text_color(t.blocked).child(`−${d.deletions ?? 0}`)))
          .child(div().text_color(t.dim).child(`${d.changedFiles ?? this.rows().length} ${d.changedFiles === 1 ? "file" : "files"}`))
          .when(parts.length > 0, (el) => el.child(h_flex().gap(8).children(parts)))))
      .child(h_flex().gap(2).flex_none().items_center()
        .child(this.iconButton(t, "pr-open", "mods/pr-view/external.svg", "Open in browser", () => this.openBrowser()))
        .child(this.iconButton(t, "pr-full-walk", "mods/workspace-chrome/file-text.svg", "Full walkthrough", () => this.walkthroughTab()))
        .child(this.iconButton(t, "pr-refresh", "mods/my-prs/refresh.svg", "Refresh", () => this.load(cx), this.loading)));
  }

  switcher(t) {
    const seg = (s) => {
      const on = this.segment === s.id;
      return div().id(`pr-seg-${s.id}`).h(24).px(16).flex_none().flex().items_center().justify_center().rounded(8).text_size(12).cursor_pointer()
        .when(on, (el) => el.bg("#ffffff1f").shadow_sm().text_color(t.foreground).font_medium())
        .when(!on, (el) => el.text_color(t.muted).hover((x) => x.text_color(t.foreground)))
        .on_click((_e, cx) => { this.segment = s.id; cx.notify(); })
        .child(s.label);
    };
    return h_flex().h(28).p(2).gap(2).flex_none().self_start().rounded(10).bg("#0000002e").children(SEGMENTS.map(seg));
  }

  content(t, cx) {
    if (this.segment === "impact") return this.impactView(t, cx);
    if (this.segment === "desc") return this.description(t);
    if (this.segment === "files") return this.files(t);
    return this.walkthrough(t, cx);
  }

  card(t) {
    return v_flex().w_full().p(16).gap(12).rounded(14).bg(t.surface);
  }

  heading(t, label) {
    return div().text_size(11.5).font_medium().text_color(t.dim).child(label);
  }

  mono() {
    const family = settings().font_family;
    return (el) => (typeof family === "string" && family ? el.font_family(family) : el);
  }

  chip(t, id, path, cx) {
    const target = this.resolve(path);
    const style = this.mono();
    return style(div().id(id).max_w(420).h(20).px(8).flex_none().flex().items_center().rounded_full().bg(t.hover).text_size(11).text_color(t.muted)
      .truncate()
      .when(Boolean(target), (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(() => this.jump(path, cx)))
      .child(path));
  }

  walkthrough(t, cx) {
    const ai = this.ai;
    if (ai.status === "idle" || ai.status === "loading") {
      return this.card(t).child(h_flex().gap(8).items_center().text_size(12.5).text_color(t.muted)
        .child(sparkle(t, t.dim)).child("Claude is reading the diff…"));
    }
    if (ai.status === "error") {
      const style = this.mono();
      return this.card(t)
        .child(div().text_size(13).text_color(t.blocked).child(`Walkthrough failed: ${ai.message}`))
        .when(Boolean(ai.raw), (el) => el.child(style(div().p(10).rounded(10).bg("#0000002e").text_size(11).text_color(t.muted).child(ai.raw))))
        .child(h_flex().child(this.button(t, "pr-ai-retry", "Retry", () => this.generate(cx, this.aiKey()))));
    }
    const r = ai.result;
    const out = v_flex().w_full().gap(18);
    if (r.summary) {
      out.child(this.card(t).gap(8).child(this.heading(t, "Summary")).child(div().text_size(13.5).child(r.summary)));
    }
    if (r.walkthrough.length) {
      out.child(v_flex().gap(8).child(this.heading(t, "Walkthrough"))
        .child(this.card(t).gap(16).children(r.walkthrough.map((s, i) =>
          h_flex().gap(12).items_start()
            .child(div().size(22).flex_none().flex().items_center().justify_center().rounded_full().bg(t.hover).text_size(11).text_color(t.muted).child(String(i + 1)))
            .child(v_flex().flex_1().min_w(0).gap(4)
              .child(div().text_size(13).font_medium().child(s.title))
              .when(Boolean(s.detail), (el) => el.child(div().text_size(12.5).text_color(t.muted).child(s.detail)))
              .when(Boolean(s.file), (el) => el.child(h_flex().child(this.chip(t, `pr-step-${i}`, s.file, cx)))))))));
    }
    if (r.assessment.length) {
      const color = { risk: t.blocked, question: t.working, nit: t.muted };
      out.child(v_flex().gap(8).child(this.heading(t, "Assessment"))
        .child(this.card(t).gap(14).children(r.assessment.map((a, i) =>
          h_flex().gap(10).items_start()
            .child(h_flex().w(70).flex_none().child(this.pill(t, a.severity, color[a.severity])))
            .child(v_flex().flex_1().min_w(0).gap(4)
              .child(div().text_size(12.5).child(a.text))
              .when(Boolean(a.file), (el) => el.child(h_flex().child(this.chip(t, `pr-assess-${i}`, a.file, cx)))))))));
    }
    if (r.keyFiles.length) {
      const style = this.mono();
      const rows = this.rows();
      out.child(v_flex().gap(8).child(this.heading(t, "Start with these files"))
        .child(v_flex().w_full().gap(2).children(r.keyFiles.map((k, i) => {
          const path = this.resolve(k.path);
          const row = rows.find((x) => x.path === path);
          return h_flex().id(`pr-key-${i}`).w_full().px(12).py(8).gap(12).items_start().rounded(10)
            .when(Boolean(path), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.jump(k.path, cx)))
            .child(div().w(18).flex_none().text_size(12).text_color(t.dim).child(String(i + 1)))
            .child(v_flex().flex_1().min_w(0).gap(2)
              .child(style(div().truncate().text_size(12).child(k.path)))
              .when(Boolean(k.why), (el) => el.child(div().text_size(12).text_color(t.muted).child(k.why))))
            .when(Boolean(row), (el) => el.child(h_flex().gap(5).flex_none().text_size(11.5)
              .child(div().text_color(t.done).child(`+${row.additions}`)).child(div().text_color(t.blocked).child(`−${row.deletions}`))));
        }))));
    }
    out.child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim)
      .child(div().child(`Generated by Claude · ${ai.at ? ago(Date.now() - ai.at) : ""}`))
      .child(div().id("pr-ai-regen").text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click(() => this.ensureAi(cx, true)).child("Regenerate")));
    return out;
  }

  impactView(t, cx) {
    const im = this.impact;
    if (im.status === "idle" || im.status === "loading") {
      return this.card(t).child(h_flex().gap(8).items_center().text_size(12.5).text_color(t.muted)
        .child(sparkle(t, t.dim)).child("Running impact analysis… this reads the repo and can take a few minutes"));
    }
    if (im.status === "error") {
      const style = this.mono();
      return this.card(t)
        .child(div().text_size(13).text_color(t.blocked).child("Impact briefing failed"))
        .when(Boolean(im.message), (el) => el.child(style(div().p(10).rounded(10).bg("#0000002e").text_size(11).text_color(t.muted).child(im.message))))
        .child(h_flex().child(this.button(t, "pr-impact-retry", "Retry", () => this.generateImpact(cx, this.impactKey()))));
    }
    return v_flex().w_full().gap(18)
      .child(this.card(t).child(TextView.markdown("pr-impact-body", im.text).selectable(true).text_size(13).text_color(t.foreground)))
      .child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim)
        .child(div().child(`Impact analysis ·${im.at ? ago(Date.now() - im.at) : ""}`))
        .child(div().id("pr-impact-regen").text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click(() => this.ensureImpact(cx, true)).child("Regenerate")));
  }

  description(t) {
    const body = String(this.data.body ?? "").trim();
    if (!body) return div().px(4).text_size(12.5).text_color(t.dim).child("No description");
    return this.card(t).child(TextView.markdown("pr-body", body).selectable(true).text_size(13).text_color(t.foreground));
  }

  files(t) {
    const rows = this.rows();
    const keys = this.keyPaths();
    const style = this.mono();
    if (!rows.length) return div().px(4).text_size(12.5).text_color(t.dim).child(this.diffError ?? "No files");
    const list = v_flex().w_full().gap(2);
    for (const f of rows) {
      const open = this.opened.has(f.path);
      list.child(h_flex().id(`pr-file-${f.path}`).w_full().h(30).px(10).gap(8).items_center().flex_none().rounded(10).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (this.opened.has(f.path)) this.opened.delete(f.path);
          else this.opened.add(f.path);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(13).flex_none().text_color(t.dim))
        .child(style(div().flex_1().min_w(0).truncate().text_size(12).child(f.path)))
        .when(keys.has(f.path), (el) => el.child(svg("mods/pr-view/star.svg").size(12).flex_none().text_color(t.working).tooltip("Key file")))
        .child(h_flex().gap(5).flex_none().text_size(11.5)
          .child(div().text_color(t.done).child(`+${f.additions}`)).child(div().text_color(t.blocked).child(`−${f.deletions}`))));
      if (open) list.child(this.patch(t, f.path));
    }
    return list;
  }

  parsed(d) {
    if (d.parsed) return d.parsed;
    const hunks = d.lines[0]?.startsWith("@@");
    let result;
    if (hunks) {
      const p = parseDiff(d.lines.map((l) => (l.length > 4000 ? l.slice(0, 4000) : l)));
      let top = 0;
      for (const r of p.flat) if (r.kind === "line") top = Math.max(top, r.old ?? 0, r.next ?? 0);
      result = { ...p, chars: Math.max(3, String(top).length) };
    } else {
      const notes = d.lines.filter((l) => l !== "").map((l) => ({ kind: "note", text: l }));
      result = { split: notes, flat: notes, single: false, chars: 3 };
    }
    d.parsed = result;
    return result;
  }

  patch(t, path) {
    const style = this.mono();
    const d = this.diff.get(path);
    const size = 11.5;
    const box = v_flex().w_full().flex_none().mb(6).rounded(10).bg("#0000002e").overflow_hidden().text_size(size);
    if (!d) return box.py(8).child(div().px(12).text_size(12).text_color(t.dim).child(this.diffError ?? "No patch available"));
    const p = this.parsed(d);
    const rows = p.single ? p.flat : p.split;
    const shown = rows.slice(0, MAX_LINES);
    const body = v_flex().w_full().flex_none().py(4).children(shown.map((row) => (p.single
      ? flatRow(t, p.chars, p.single, row, size)
      : splitRow(t, p.chars, row, size))));
    box.child(style(body));
    if (rows.length > MAX_LINES) {
      box.child(div().px(12).pb(8).pt(2).text_size(11.5).text_color(t.dim).child(`Truncated: ${rows.length - MAX_LINES} more lines not shown`));
    }
    return box;
  }
}
