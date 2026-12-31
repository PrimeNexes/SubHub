#!/usr/bin/env node
// Checks for bugs that lost data, used the wrong account, or left something of SubHub's in someone else's files. Each check has its own throwaway home and stand-in CLIs, so
// they all run at the same time and finish in seconds. Nothing real is touched. The full walk-through is test/smoke.mjs.
//   node test/safety.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const WIN = process.platform === "win32";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE = path.join(ROOT, "plugins", "subhub", "bin", "subhub.mjs");
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "subhub-safety-")));
const T0 = Date.now(), LIMIT = 90000;   // no single command may take longer than this
const mk = (p, s, mode) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); if (mode) fs.chmodSync(p, mode); return p; };
const rd = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const json = (f) => JSON.parse(rd(f));

// ---------- stand-in CLIs. claude answers with the account of its folder; every plugin command is logged, and fails unless ~/plugins-work exists: then it removes the plugin
const STANDIN = mk(path.join(TMP, "standin.mjs"), `
import fs from "node:fs"; import path from "node:path";
const [tool, ...a] = process.argv.slice(2), home = process.env.HOME || process.env.USERPROFILE, dir = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
if (a[0] === "plugin") {
  fs.appendFileSync(path.join(home, "plugin-calls.log"), tool + " " + a.join(" ") + "\\n"); if (!fs.existsSync(path.join(home, "plugins-work"))) process.exit(1);
  const list = path.join(home, ".claude", "plugins", "installed_plugins.json"), rm = (...p) => fs.rmSync(path.join(home, ...p), { recursive: true, force: true });
  if (tool === "claude" && a[1] === "uninstall") fs.writeFileSync(list, JSON.stringify({ version: 2, plugins: {} }));
  if (tool === "codex" && a[1] === "remove") { if (a[2] !== "subhub@subhub") { console.error("Error: plugin requires --marketplace unless passed as <plugin>@<marketplace>"); process.exit(1); } rm(".codex", "plugins", "cache", "subhub", "subhub"); }   // the real one leaves the empty folder above it
  if (tool === "agy" && a[1] === "uninstall") rm(".gemini", "config", "plugins", "subhub");
  process.exit(0);
}
if (tool === "security") process.exit(0);   // an open keychain
if (tool === "ssh") {   // the "PC" is the throwaway home named after the @. As over SSH: its shell, starting in its home, with none of the caller's own variables
  fs.appendFileSync(path.join(home, "ssh-calls.log"), JSON.stringify(a) + "\\n"); const there = path.join(home, "..", a.at(-2).split("@")[1]);
  if (!fs.existsSync(there)) { console.error("ssh: connect to host port 22: No route to host"); process.exit(255); }
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|SUBHUB|CODEX|SHELL$|path$)/i.test(k)));
  const PATH = path.join(there, ".local", "bin") + path.delimiter + process.env.PATH; console.log("Welcome to this PC");
  process.exit((await import("node:child_process")).spawnSync(a.at(-1), { shell: true, cwd: there, stdio: "inherit", env: { ...env, PATH, HOME: there, USERPROFILE: there } }).status ?? 1);
}
if (tool !== "claude") process.exit(1);
const who = JSON.parse(fs.readFileSync(path.join(dir, "who.json"), "utf8"));
if (a[0] === "auth" && process.env.STANDIN_SLOW) await new Promise((r) => setTimeout(r, +process.env.STANDIN_SLOW));
if (a[0] === "auth") { console.log(JSON.stringify(who)); process.exit(0); }
if (a.includes("--help")) { console.log("options"); process.exit(0); }
const big = +(process.env.STANDIN_BIG || 0);
if (a.includes("-p")) process.stdout.write(big ? "x".repeat(big - 3) + "END" : "ran as " + who.email);
`);
const who = (dir, email) => mk(path.join(dir, "who.json"), JSON.stringify({ loggedIn: true, email, orgId: "org-" + email, orgName: "o", subscriptionType: "max" }));
const cli = (H, n) => WIN ? mk(path.join(H, ".local", "bin", n + ".cmd"), `@echo off\r\nnode "${STANDIN}" ${n} %*\r\n`) : mk(path.join(H, ".local", "bin", n), `#!/bin/sh\nexec "${process.execPath}" "${STANDIN}" ${n} "$@"\n`, 0o755);
let homes = 0;
function home(more = "") {
  const H = path.join(TMP, "h" + ++homes + more); who(path.join(H, ".claude"), "main@x.com");
  for (const n of ["claude", "codex", "cursor-agent", "agy", "ollama"]) cli(H, n);
  return H;
}
// a variable that says who is calling, or where an agent keeps its files, must not reach the engine: it would leave the throwaway home
const DROP = /^(CLAUDE|CODEX|SUBHUB|OLLAMA|ANTHROPIC|OPENAI|AGY_|XDG_|OPENCODE|KILO|COPILOT|GEMINI|ANTIGRAVITY|CURSOR|GROK|QWEN|KIRO|KIMI|CLINE|AI_AGENT$|AGENT$)/i;
// Windows: without PowerShell on PATH, install can't add a throwaway folder to the real user PATH (a throwaway home doesn't redirect that)
const PATHS = (process.env.PATH || "").split(path.delimiter).filter((d) => !/WindowsPowerShell/i.test(d)).join(path.delimiter);
/** feed: what comes in on stdin, as [milliseconds to wait, text] parts. slow: starts reading the output late. */
function sh(H, args, { env = {}, engine = ENGINE, cwd = H, slow = false, feed } = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k) && !/^path$/i.test(k)));
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [engine, ...args], { cwd, windowsHide: true, stdio: [feed ? "pipe" : "ignore", "pipe", "pipe"], env: { ...base, HOME: H, USERPROFILE: H, APPDATA: path.join(H, "AppData", "Roaming"), LOCALAPPDATA: path.join(H, "AppData", "Local"), PATH: path.join(H, ".local", "bin") + path.delimiter + PATHS, OLLAMA_HOST: "127.0.0.1:9", ...env } });
    const timer = setTimeout(() => { err += `\n(killed after ${LIMIT / 1000}s)`; c.kill("SIGKILL"); }, LIMIT);
    if (feed) { c.stdin.on("error", () => {}); (async () => { for (const [ms, text] of feed) { await new Promise((q) => setTimeout(q, ms)); c.stdin.write(text); } c.stdin.end(); })(); }
    const out = []; let err = ""; c.stderr.on("data", (d) => (err += d));
    // A slow reader listens from the start and only pauses: when a program ends, Node throws away what it had already read for nobody (on Windows with Node 18, all of it).
    c.stdout.on("data", (d) => out.push(d)); if (slow) { c.stdout.pause(); setTimeout(() => c.stdout.resume(), 1500); }
    c.on("close", (code) => { clearTimeout(timer); resolve({ code, out: Buffer.concat(out).toString(), err, bytes: c.stdout.bytesRead }); });
  });
}
const installed = (H) => path.join(H, ".subhub", "bin", "subhub.mjs");
const BACKUP = ".subhub-backup", json2 = (o) => JSON.stringify(o, null, 2) + "\n";
/** Saves a time-consuming look at every account: the engine trusts a registry this fresh. */
const known = (H) => mk(path.join(H, ".subhub", "registry.json"), JSON.stringify({ refreshed: Date.now(), subs: [{ name: "claude-1", provider: "claude", dir: "", email: "main@x.com", org: "org-main@x.com", label: "Claude Max", state: "ok" }] }));
const agentsOf = async (H, opt) => Object.fromEntries(JSON.parse((await sh(H, ["status", "--json"], opt)).out).agents.map((a) => [a.id, a]));
/** Everything in a home except ~/.subhub, SubHub's backups and the stand-ins' log: files with their contents, links, and folders (their names end in /). */
function tree(H) {
  const out = {}, walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name), r = path.relative(H, p).split(path.sep).join("/"); if (r === ".subhub" || r === "plugin-calls.log" || r.endsWith(BACKUP)) continue;
    if (e.isSymbolicLink()) out[r] = "link to " + fs.readlinkSync(p); else if (e.isDirectory()) { out[r + "/"] = "folder"; walk(p); } else out[r] = rd(p);
  } };
  walk(H); return out;
}
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort(), files = (l) => l.filter((f) => !f.endsWith("/")), same = (a, b) => [...a].sort().join("\n") === [...b].sort().join("\n");
const fromHome = (l) => l.map((f) => f.replace(/^~[\\/]/, "").split(path.sep).join("/"));

// ---------- what connecting each harness may write, spelled out here apart from the engine: [its sub-agent file, the file with the rule that lets it run
// subhub, its skills folder]. ROOTS: an app's own folder, where that isn't the one above its agents folder
const WRITES = {
  claude: [".claude/agents/subhub.md", ".claude/settings.json", ".claude/skills"], codex: [".codex/agents/subhub.toml", ".codex/rules/subhub.rules", ".codex/skills"],
  cursor: [".cursor/agents/subhub.md", ".cursor/cli-config.json", ".cursor/skills"], gemini: [".gemini/config/agents/subhub.md", ".gemini/antigravity-cli/settings.json", ".gemini/config/skills"],
  opencode: [".config/opencode/agents/subhub.md"], copilot: [".copilot/agents/subhub.agent.md"], "gemini-cli": [".gemini/agents/subhub.md", ".gemini/policies/subhub.toml"], grok: [".grok/agents/subhub.md"],
  droid: [".factory/droids/subhub.md"], qwen: [".qwen/agents/subhub.md", ".qwen/settings.json"], kiro: [".kiro/agents/subhub.json"], kimi: [".kimi-code/agents/subhub.md"], goose: [".goose/agents/subhub.md"],
  kilo: [".config/kilo/agents/subhub.md"], devin: [WIN ? "AppData/Roaming/devin/agents/subhub.md" : ".config/devin/agents/subhub.md"], auggie: [".augment/agents/subhub.md"], junie: [".junie/agents/subhub.md"],
  cline: [".cline/agents/subhub.yaml"], shared: [null, null, ".agents/skills"],
};
const IDS = Object.keys(WRITES), INLINE = ["opencode", "kilo"], ROOTS = { gemini: ".gemini/antigravity-cli", goose: ".config/goose", shared: ".pi" };
/** The app is on this computer: its own folder has something in it (Gemini CLI: its command). */
const onHere = (H, id) => { mk(path.join(H, ROOTS[id] || path.posix.dirname(path.posix.dirname(WRITES[id][0])), "own.txt"), "mine\n"); if (id === "gemini-cli") cli(H, "gemini"); };
const writes = (id) => { const [agent, , skills] = WRITES[id]; return [...(agent ? [agent] : []), ...(skills ? (id === "shared" ? ["subhub"] : ["subhub", "subhub-config"]).map((n) => `${skills}/${n}/SKILL.md`) : [])]; };
const rulesOf = (id) => (WRITES[id][1] ? [WRITES[id][1]] : []);
/** A home with every harness on it, without a sub-agent, skill or rule yet. */
function everyApp() { const H = home(); known(H); for (const id of IDS) onHere(H, id); return H; }
const MINE = { model: "opus", permissions: { allow: ["Bash(ls)"], deny: ["Bash(rm *)"] }, statusLine: { type: "command", command: "echo MYLINE", padding: 1 } };
const OWN = { ".claude/CLAUDE.md": "# My rules\r\n\r\nUse tabs.", ".codex/AGENTS.md": "# Codex rules\nBe brief.\n", ".codex/AGENTS.override.md": "Only this.", ".gemini/config/AGENTS.md": "# Mine\n", ".gemini/GEMINI.md": "# Mine\n", ".config/opencode/AGENTS.md": "# Mine\n" };
/** A home where one harness is in use: the user's own files sit next to everything SubHub writes. */
function inUse(id) {
  const H = home(), [agent, perm, skills] = WRITES[id], put = (f, s) => mk(path.join(H, f), s); known(H); onHere(H, id);
  for (const [f, s] of Object.entries(OWN)) put(f, s);
  if (agent) put(path.posix.dirname(agent) + "/mine" + path.posix.extname(agent), "mine\n"); if (skills) put(skills + "/mine/SKILL.md", "mine\n");
  if (perm) put(perm.endsWith(".json") ? perm : path.posix.dirname(perm) + "/mine" + path.posix.extname(perm), perm.endsWith(".json") ? json2(MINE) : "# mine\n");
  return H;
}

// ---------- strict readers for the little of YAML and TOML that SubHub writes. They throw on anything a real parser could refuse or read another way
/** The front matter between two --- lines: one `key: value`, list item or nested key per line. */
function yaml(text) {
  const head = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1]; if (head === undefined) throw new Error("no front matter between two --- lines");
  const scalar = (v) => { if (/^["[{]/.test(v)) return JSON.parse(v); if (/: |:$| #|^[\s'&*!|>%@`?,\]}-]|\s$|\t/.test(v)) throw new Error("needs quotes: " + v); return v === "true" ? true : v === "false" ? false : v; };
  const root = {}, open = [{ at: 0, o: root }]; let wait = null;   // wait: a key whose block starts on the next line
  for (const l of head.split("\n")) {
    if (/^\s*# /.test(l)) continue;
    const [, pad, item, key, value] = l.match(/^( *)(?:- (.+)|("(?:[^"\\]|\\.)*"|[\w-]+):(?: (.+))?)$/) || []; if (pad === undefined) throw new Error("can't read: " + l);
    const at = pad.length;
    if (wait) { if (at <= wait.at) throw new Error(`${wait.key} has no value`); open.push({ at, o: (wait.o[wait.key] = item ? [] : {}) }); wait = null; }
    while (at < open.at(-1).at) open.pop();
    const o = open.at(-1).o; if (at !== open.at(-1).at || Array.isArray(o) !== !!item) throw new Error("odd indentation: " + l);
    if (item) { o.push(scalar(item)); continue; }
    const k = key[0] === '"' ? JSON.parse(key) : key; if (k in o) throw new Error("twice: " + l);
    if (value === undefined) wait = { at, o, key: k }; else o[k] = scalar(value);
  }
  if (wait) throw new Error(`${wait.key} has no value`);
  return root;
}
/** Comments, [tables], [[lists of tables]], and keys with a string, number, true, false or '''block'''. */
function toml(text) {
  const out = {}; let at = out; text = text.replace(/^(\w+) = '''\n([\s\S]*?)'''$/gm, (_, k, v) => `${k} = ${JSON.stringify(v)}`); if (text.includes("'''")) throw new Error("''' inside a ''' block");
  for (const l of text.split("\n")) {
    if (!l || l.startsWith("# ")) continue;
    const [, list, table, key, value] = l.match(/^(?:\[\[(\w+)\]\]|\[(\w+)\]|(\w+) = (.+))$/) || []; if ((!list && !table && !key) || table in out || (key && key in at)) throw new Error("can't read: " + l);
    if (list) (out[list] ||= []).push((at = {})); else if (table) at = out[table] = {}; else at[key] = JSON.parse(value);
  }
  return out;
}
const MARK = /Written by SubHub (\S+) #([0-9a-f]{8})/, sum = (t) => crypto.createHash("sha1").update(t.replace(/\r\n/g, "\n").replace(MARK, "Written by SubHub @@")).digest("hex").slice(0, 8);
/** The same file as an older version would have left it: other contents, and a checksum that fits them. */
const older = (t) => { const n = t + "\n"; return n.replace(MARK, () => `Written by SubHub 0.10.9 #${sum(n)}`); };
/** What is wrong with a sub-agent file, or "". */
function badAgent(id, file, text) {
  const own = /\.(toml|json)$/.exec(file)?.[1]; let o; try { o = own === "toml" ? toml(text) : own ? JSON.parse(text) : yaml(text); } catch (e) { return `${file}: ${e.message}`; }
  const body = o.developer_instructions || o.prompt || text.slice(text.indexOf("\n---\n") + 5), about = o.description || "";
  return [(INLINE.includes(id) ? o.name !== undefined : o.name !== "subhub") && "its name isn't subhub", !/^[ ]*"?description"?( =|:) "/m.test(text) && "its description isn't in double quotes", (about.length < 80 || about.length >= 1024) && `its description is ${about.length} characters`,
    MARK.exec(text)?.[2] !== sum(text) && "its checksum doesn't fit", !/subhub(\.cmd)? ask --bg <sub> <model>/.test(body) && "it doesn't say how to ask", !/subhub(\.cmd)? job wait <job id> \d+`/.test(body) && "it doesn't say how to wait"].filter(Boolean).map((x) => `${file}: ${x}`).join("; ");
}
/** The commands a harness may run without asking because of SubHub, as its own rules put them; [] when it has none. */
function allowed(H, id) {
  const [agent, perm] = WRITES[id], text = rd(path.join(H, perm || agent || "none")) || "", kiro = (o) => [...(o.toolsSettings?.shell.allowedCommands || []), ...(o.permissions?.rules || []).flatMap((r) => r.match)];
  if (INLINE.includes(id)) return Object.entries(yaml(text).permission.bash).filter(([, v]) => v === "allow").map(([k]) => k);
  if (id === "kiro") return kiro(JSON.parse(text)); if (id === "gemini-cli") return (toml(text).rule || []).filter((r) => r.decision === "allow" && r.toolName === "run_shell_command").map((r) => r.commandPrefix);
  if (id === "codex") return text.split("\n").filter((l) => l && !l.startsWith("# ")).flatMap((l) => { const [a, b = [""]] = JSON.parse(l.match(/^prefix_rule\(pattern = (\[.*\]), decision = "allow"\)$/)[1]); return [a].flat().flatMap((x) => [b].flat().map((y) => `${x} ${y}`)); });
  return perm ? (JSON.parse(text).permissions?.allow || []).filter((r) => r.includes("subhub")) : [];
}

// ---------- what 0.9.0-alpha and 0.10.0-alpha left behind, word for word (git show c903fd3, 8e3b537 and c49bad8:plugins/subhub/bin/subhub.mjs)
const RULE_TAIL = ["- If a sub fails, stalls or reports a usage limit, try one other sub once, then do the work yourself. Never retry the same sub in a loop.",
  "- If you are running as a sub yourself (the brief says you are a sub-agent, or SUBHUB_DEPTH is set), don't delegate.", "- Run `subhub` as the whole command, with nothing chained before or after it.", "<!-- subhub:end -->"];
const RULES = {
  "0.9.0-alpha": ["## Use the user's other AI subscriptions (SubHub) first",
    "- Before starting a built-in sub-agent, or doing delegable side work (wide file reads, research, reviews, independent edits, parallel pieces), hand the work to a ready sub with `subhub ask` (details in the subhub skill). This saves this account's usage. Run `subhub list` once per task, not before every step.",
    "- Do it yourself or with built-in sub-agents only when `subhub list` shows no ready sub, the task is a few tool calls, the work needs this conversation's context that can't be put in a brief, or the brief would have to contain secrets.",
    "- Plan with the \"Usage and plan\" part of `subhub list` (or `subhub usage`): it shows every account's limit windows and reset times, including your own. Spread independent pieces across subs in parallel up to each sub's free slots, use subs whose headroom resets soonest first, and follow its advice for your own account: near its limit, delegate everything; resetting soon with room left, use it now. Aim to keep every ready sub fully used."],
  "0.10.0-alpha": ["## The user's other AI subscriptions (SubHub): there if you want them",
    "- You can hand work to another subscription (a \"sub\") with `subhub ask` (details in the subhub skill). It's your choice: use one when you think it helps, for example for parallel or side work, a second opinion from another model family, very long documents, or when this account is near its limit. Doing the work yourself or with built-in sub-agents is always fine. If the user asks for a sub, use one.",
    "- If you use subs: run `subhub list` once per task, not before every step. Its \"Usage and plan\" part shows every account's limits, reset times and free slots, including your own. Never put secrets in a brief."],
};
const RELAY = "- In Claude Code, the simplest way to use a sub is the Agent tool with subagent_type `subhub:relay`: it passes your prompt to a sub and returns the answer.";
/** Puts the always-on rule in a file as those versions did: after what was there, recorded in rules.json; then whatever the user wrote after it. */
function oldRule(H, file, v, after = "", { record = true, relay = false } = {}) {
  const f = path.join(H, file), was = rd(f), text = was ?? "", eol = text.includes("\r\n") ? "\r\n" : "\n", before = !text ? "" : /\r?\n$/.test(text) ? eol : eol + eol, state = path.join(H, ".subhub", "rules.json");
  const block = [`<!-- subhub:start v${v}: written by SubHub, removed by subhub disconnect -->`, ...RULES[v].slice(0, 2), ...(relay ? [RELAY] : []), ...RULES[v].slice(2), ...RULE_TAIL];
  if (was !== null) mk(f + BACKUP, was); mk(f, text + before + block.join(eol) + eol + after);
  if (record) mk(state, json2({ ...JSON.parse(rd(state) || "{}"), [f]: { created: was === null, before } }));
}
const OLD_SKILL = `---\nname: subhub\ndescription: Hand work to the user's other AI subscriptions (other Claude accounts, Codex, Cursor, Antigravity/Gemini, Ollama local or cloud models) through SubHub.\nallowed-tools: Bash(subhub *)\n---\n\n# SubHub: delegate to the user's other AI subscriptions\n\nAlways run the command as plain \`subhub …\`, one command per call.\n`;
/** What \`subhub install\` of an old version did to a home, with its plugins copied in (its plugin managers had refused them). */
function oldInstall(H, v, { rules = true } = {}) {
  const at = (...p) => path.join(H, ...p), S = at(".subhub"), run = path.join(S, "bin", WIN ? "subhub.cmd" : "subhub"), engine = `#!/usr/bin/env node\nconst VERSION = "${v}";\n`, tap = `node "${path.join(S, "bin", "subhub.mjs")}" statusline`, line = {};
  const add = (f, list, more = (o) => o) => { const was = rd(at(f)), o = more(JSON.parse(was || "{}")), first = was ?? (list.length > 1 ? json2({ permissions: { allow: [list[0]] } }) : null); if (first !== null) mk(at(f + BACKUP), first);   // one rule at a time: a file they made was backed up too
    if (list.length) o.permissions = { ...o.permissions, allow: [...(o.permissions?.allow || []), ...list] }; mk(at(f), json2(o)); };
  const tapped = (d) => (o) => { line[at(d)] = o.statusLine || null; return { ...o, statusLine: { ...o.statusLine, type: "command", command: tap } }; };
  for (const [f, s] of Object.entries({ "bin/subhub.mjs": engine, "agents/relay.md": "---\nname: relay\n---\n", "hooks/hooks.json": "{}", ".claude-plugin/plugin.json": json2({ name: "subhub", version: v }), "skills/subhub/SKILL.md": OLD_SKILL })) mk(at(".claude/skills/subhub", f), s);
  for (const d of [".codex/skills", ".cursor/skills", ".gemini/config/skills"]) mk(at(d, "subhub", "SKILL.md"), OLD_SKILL);
  add(".claude/settings.json", ["Bash(subhub *)", `Bash(${run} *)`, "Skill(subhub:subhub)"], tapped(".claude")); for (const d of fs.readdirSync(H).filter((f) => f.startsWith(".claude-"))) add(`${d}/settings.json`, [], tapped(d));
  add(".gemini/antigravity-cli/settings.json", ["command(subhub)", `command(${run})`]); add(".cursor/cli-config.json", ["Shell(subhub)", `Shell(${run})`]);
  for (const f of ["plugin.json", ".codex-plugin/plugin.json"]) mk(at(".claude/skills/subhub", f), json2({ name: "subhub", version: v }));
  mk(at(".codex/rules/subhub.rules"), "# Written by SubHub: lets Codex run subhub without asking.\n" + ["subhub", run].map((r) => `prefix_rule(pattern = [${JSON.stringify(r)}], decision = "allow")`).join("\n") + "\n");
  mk(path.join(S, "statusline.json"), json2(line)); mk(path.join(S, "ask"), `#!/bin/sh\n# Old name for subhub, kept so older sessions keep working.\nexec "${run}" ask "$@"\n`, 0o755);
  mk(path.join(S, "bin", "subhub.mjs"), engine); mk(run, "#!/bin/sh\n", 0o755); mk(path.join(S, "config.json"), json2({ subs: { "claude-1": { on: true, notes: "Mine." } }, order: ["claude-1"], hook: true, hook_types: ["general-purpose"] })); mk(path.join(S, "hook-denied.json"), '{"a":1}');
  if (v !== "0.9.0-alpha") { for (const d of [".claude-plugin", ".agents/plugins"]) mk(path.join(S, "plugin", d, "marketplace.json"), json2({ name: "subhub" })); mk(path.join(S, "plugin", "source.json"), json2({ source: "" })); }
  if (!WIN) fs.symlinkSync(run, at(".local/bin/subhub"));
  if (rules) for (const f of [".claude/CLAUDE.md", ".codex/AGENTS.md", ".gemini/config/AGENTS.md"]) oldRule(H, f, v);
}
/** Claude Code's record of a SubHub plugin it installed itself. */
const claudePlugin = (H, v, at) => mk(path.join(H, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "subhub@subhub": [{ scope: "user", installPath: at, version: v }] } }));

const CHECKS = {
  async "ask runs on the sub's account, not the caller's CLAUDE_CONFIG_DIR"(ok) {
    const H = home(), work = path.join(H, ".claude-work"); who(work, "work@x.com");
    const subs = JSON.parse((await sh(H, ["status", "--json", "--refresh"])).out).subs, main = subs.find((s) => s.email === "main@x.com").name, other = subs.find((s) => s.email === "work@x.com").name;
    for (const [what, env] of [["exported in the shell", { CLAUDE_CONFIG_DIR: work }], ["from a Claude Code session", { CLAUDE_CONFIG_DIR: work, CLAUDECODE: "1" }]]) {
      const r = await sh(H, ["ask", main, "default", "hi"], { env }); ok(r.code === 0 && r.out.trim() === "ran as main@x.com", `default Claude sub, folder ${what}`, r.out + r.err);
    }
    let r = await sh(H, ["ask", "--bg", main, "default", "hi"], { env: { CLAUDE_CONFIG_DIR: work } });
    r = await sh(H, ["job", "wait", r.out.match(/job (\w+)/)?.[1], "60"]); ok(r.out.trim() === "ran as main@x.com", "the same with --bg", r.out + r.err);
    r = await sh(H, ["ask", other, "default", "hi"]); ok(r.out.trim() === "ran as work@x.com", "a folder sub still runs in its own folder", r.out + r.err);
  },

  async "connecting a harness writes its own sub-agent file and nothing else"(ok) {
    const H0 = home(); known(H0); const table = Object.keys(await agentsOf(H0)); ok(same(table, IDS), "this file knows every harness in the engine's table", table);
    await Promise.all(IDS.map(async (id) => {
      const H = inUse(id), [agent, perm] = WRITES[id], t0 = tree(H), c = await sh(H, ["connect", id]), t1 = tree(H), a = (await agentsOf(H))[id], got = files(diff(t0, t1));
      ok(c.code === 0 && same(got, [...writes(id), ...rulesOf(id)]) && same(fromHome([...a.files, ...(a.allowed ? [a.allowed.file] : [])]), [...writes(id), ...rulesOf(id)]), `${id}: writes only the files status --json names`, JSON.stringify([got, a.files, c.out, c.err]));
      ok(a.connected && a.state === "on" && a.via === "files" && a.native === !!agent && a.runs === (perm || INLINE.includes(id) ? "free" : "user") && fromHome([a.agentFile])[0] === writes(id)[0], `${id}: status says it's connected, and whether it asks`, JSON.stringify(a));
      const bad = [agent && badAgent(id, agent, t1[agent] || ""), ...writes(id).filter((f) => f.endsWith("SKILL.md")).map((f) => { try { const o = yaml(t1[f]); return o.name === f.split("/").at(-2) && o.description.length < 1024 && MARK.exec(t1[f])[2] === sum(t1[f]) ? "" : `${f}: name, description or checksum`; } catch (e) { return `${f}: ${e.message}`; } })].filter(Boolean).join("; ");
      ok(!bad, `${id}: its files parse, with a short quoted description`, bad);
      if (perm?.endsWith(".json")) { const o = JSON.parse(t1[perm]), rest = { ...o, permissions: { ...o.permissions, allow: o.permissions.allow.filter((r) => !r.includes("subhub")) } }; ok(json2(rest) === json2(MINE), `${id}: the user's own settings and status line stay`, t1[perm]); }
      let rules = [], why = ""; try { rules = allowed(H, id); } catch (e) { why = e.message; }
      if (id !== "cursor") ok(!why && (rules.length > 0) === (!!perm || INLINE.includes(id) || id === "kiro") && rules.every((r) => /subhub(\\?\.cmd)? (list|ask|job|models|usage)\b/.test(r)), `${id}: may run list, ask and job without asking, never update, signin or uninstall`, why || JSON.stringify(rules));   // Cursor's rules name the command only
      const d = await sh(H, ["disconnect", id]), left = diff(t0, tree(H)); ok(d.code === 0 && !left.length, `${id}: disconnect puts everything back exactly`, JSON.stringify([left, d.out, d.err]));
    }));
  },
  async "every connected agent knows the subs it can use, and that list stays current"(ok) {
    const H = everyApp(), reg = path.join(H, ".subhub", "registry.json"), s = (name, provider, dir = "") => ({ name, provider, dir, email: name + "@x.com", org: name, label: "L", state: "ok" });
    const save = (subs) => mk(reg, JSON.stringify({ refreshed: Date.now(), subs })), all = [s("claude-1", "claude"), s("claude-2", "claude", path.join(H, ".claude-work")), s("codex-1", "codex"), s("gemini-1", "gemini"), { ...s("cursor-1", "cursor"), state: "signedout" }];
    const native = IDS.filter((id) => WRITES[id][0]), text = (id) => rd(path.join(H, WRITES[id][0])), has = (id) => ["claude-1", "claude-2", "codex-1", "gemini-1", "cursor-1"].filter((n) => text(id).includes(n + " (")).join();
    save(all); await sh(H, ["connect", "all"]); const own = { claude: "claude-2,codex-1,gemini-1", codex: "claude-1,claude-2,gemini-1", gemini: "claude-1,claude-2,codex-1" }, bad = native.filter((id) => has(id) !== (own[id] || "claude-1,claude-2,codex-1,gemini-1"));
    ok(!bad.length && native.every((id) => text(id).includes("Use it proactively, without being asked")), "each names the ready subs, not its own account or a signed-out one, and says to use them unasked", JSON.stringify(bad.map((id) => [id, has(id)])));
    const fine = async (what, want) => { const a = await agentsOf(H), w = native.filter((id) => badAgent(id, WRITES[id][0], text(id)) || a[id].state !== "on" || !want(text(id), id)); ok(!w.length, what, JSON.stringify(w.map((id) => [id, a[id].state, badAgent(id, WRITES[id][0], text(id))]))); };
    await sh(H, ["set", "claude-2", "use_for", `Say "hi": it's\nC:\\x`]); await fine("set use_for shows in every agent at once, whatever is in it", (t) => t.includes("claude-2 (Say") && !t.includes("Claude Code on its own usage limit: big side tasks, or when another account is near its limit); codex"));
    await sh(H, ["off", "claude-2"]); await fine("an off sub is gone from every agent", (t) => !t.includes("claude-2 ("));
    await sh(H, ["on", "claude-2"]); await sh(H, ["remove", "claude-2"]); await fine("and so is a removed one", (t) => !t.includes("claude-2 ("));
    save(Array.from({ length: 30 }, (_, i) => s("codex-" + (i + 1), "codex", path.join(H, "c" + i)))); await sh(H, ["list"]); await fine("with 30 subs the description stays short and says there are more", (t) => /\d+ more in `subhub list`/.test(t));
    const f = path.join(H, WRITES.claude[0]), mine = text("claude").replace("SubHub's relay", "my relay"), old = older(text("codex")); mk(f, mine); mk(path.join(H, WRITES.codex[0]), old); await sh(H, ["off", "codex-1"]);
    ok(text("claude") === mine && text("codex") === old, "a file the user changed, or another version wrote, is left for connect and install");
    const cfg = path.join(H, ".subhub", "config.json"), was = text("cursor"); mk(cfg, "{oops"); await sh(H, ["list"]); ok(text("cursor") === was, "settings that can't be read change nothing");
  },
  async "connect all, --ask, --show and off again on a new computer"(ok) {
    const H = everyApp(), t0 = tree(H), all = IDS.flatMap(writes), rules = IDS.flatMap(rulesOf);
    let r = await sh(H, ["connect", "all", "--show"]); ok(r.code === 0 && !diff(t0, tree(H)).length && !fs.existsSync(path.join(H, ".subhub", "plugin")) && all.concat(rules).every((f) => r.out.includes("# " + path.join(H, f))), "connect --show prints every file and writes nothing", JSON.stringify([diff(t0, tree(H)), all.concat(rules).filter((f) => !r.out.includes("# " + path.join(H, f))), r.err]));
    r = await sh(H, ["connect", "all", "--ask"]); let t = tree(H), a = await agentsOf(H); const asks = IDS.filter((id) => a[id].runs === "asks");
    ok(r.code === 0 && same(files(diff(t0, t)), all) && same(asks, IDS.filter((id) => WRITES[id][1] || INLINE.includes(id) || id === "kiro")) && [...INLINE, "kiro"].every((id) => !allowed(H, id).length), "connect all --ask connects them all, without a rule that lets them run subhub", JSON.stringify([files(diff(t0, t)).filter((f) => !all.includes(f)), asks, r.out, r.err]));
    r = await sh(H, ["install"]); a = await agentsOf(H); ok(r.code === 0 && same(IDS.filter((id) => a[id].runs === "asks"), asks) && !diff(t, tree(H)).filter((f) => f !== ".local/bin/subhub").length, "install keeps them asking", JSON.stringify([diff(t, tree(H)), r.err]));
    r = await sh(H, ["connect", "all"]); t = tree(H); a = await agentsOf(H); ok(r.code === 0 && !IDS.some((id) => a[id].runs === "asks" || a[id].state !== "on") && rules.every((f) => t[f]?.includes("subhub")), "connect without --ask lets them run it", JSON.stringify([r.out, r.err]));
    await sh(H, ["connect", "all"]); ok(!diff(t, tree(H)).length, "connecting again changes nothing", diff(t, tree(H)));
    r = await sh(H, ["disconnect", "all"]); const left = diff(t0, tree(H)).filter((f) => f !== ".local/bin/subhub");
    ok(r.code === 0 && !files(left).length, "disconnect all removes every file", JSON.stringify([left, r.out, r.err])); ok(!left.filter((f) => f.endsWith("/")).length, "disconnect all leaves no empty folders behind", left);
    const H2 = home(); known(H2); const b0 = tree(H2); r = await sh(H2, ["connect", "kimi"]); ok(/not found on this computer/.test(r.out) && !diff(b0, tree(H2)).length, "an app that isn't on this computer is skipped", r.out + r.err);
    r = await sh(H2, ["connect"]); const u = await sh(H2, ["connect", "claude", "nope"]); ok(r.code === 2 && u.code === 2 && /unknown agent 'nope'/.test(u.err) && !diff(b0, tree(H2)).length, "connect without a name, or with one SubHub doesn't know, writes nothing (exit 2)", r.err + u.err);
    r = await sh(H2, ["install", "--connect", "claude,nope"]); ok(r.code === 2 && !diff(b0, tree(H2)).length && !fs.existsSync(installed(H2)), "install with a name SubHub doesn't know stops before it changes anything", JSON.stringify([r.code, diff(b0, tree(H2)), fs.existsSync(installed(H2))]));
  },
  async "a file called subhub that isn't SubHub's stays the user's"(ok) {
    const go = async (what, list) => {   // everything that writes or removes, one after another
      const H = everyApp(), own = () => list.forEach((f) => mk(path.join(H, f), `mine: ${f}\n`)), lost = {}; own(); const t0 = tree(H); let first;
      for (const args of [["connect", "all"], ["connect", "all", "--ask"], ["install", "--connect", "all"], ["disconnect", ...IDS], ["uninstall"]]) {
        const r = await sh(H, args), t = tree(H), gone = list.filter((f) => t[f] !== t0[f]); first ||= { ...r, wrote: files(diff(t0, t)) }; if (gone.length) { lost[args.slice(0, 3).join(" ")] = gone; own(); }
      }
      ok(!Object.keys(lost).length, `${what}: kept by connect, --ask, install, disconnect and uninstall`, JSON.stringify(lost)); return first;
    };
    const [r] = await Promise.all([go("their own sub-agent", IDS.map((id) => writes(id)[0])), go("their own skills", ["claude", "codex", "cursor", "gemini"].flatMap((id) => writes(id).slice(1))), go("their own rules file", IDS.flatMap(rulesOf).filter((f) => !f.endsWith(".json")))]);
    ok(r.code === 1 && IDS.every((id) => r.out.split("\n").some((l) => /not connected/.test(l) && fromHome(l.split(" ")).includes(writes(id)[0]))) && !/: connected/.test(r.out), "connect says it wasn't connected, and why (exit 1)", r.out);
    ok(!r.wrote.length, "a harness that wasn't connected got nothing else either", r.wrote);
  },
  async "a file the user changed survives updates"(ok) {
    const H = everyApp(), all = IDS.flatMap(writes), rules = IDS.flatMap(rulesOf).filter((f) => !f.endsWith(".json")), now = () => Object.fromEntries(all.concat(rules).map((f) => [f, rd(path.join(H, f))]));
    await sh(H, ["connect", "all"]); const std = now(); for (const f of all) mk(path.join(H, f), older(std[f]));
    let a = await agentsOf(H), r = await sh(H, ["install"]); ok(IDS.every((id) => a[id].connected && a[id].state === "update") && r.code === 0 && !diff(std, now()).length, "files an older version wrote are out of date, and install brings them up to date", JSON.stringify([IDS.filter((id) => a[id].state !== "update"), diff(std, now()), r.err]));
    for (const f of all.concat(rules)) mk(path.join(H, f), std[f].replace(/subhub/, "subhub (mine)")); const mine = now(); a = await agentsOf(H);
    ok(IDS.every((id) => a[id].connected && /You changed/.test(a[id].message)), "status says which files the user changed", JSON.stringify(IDS.filter((id) => !/You changed/.test(a[id].message))));
    r = await sh(H, ["install"]); let now1 = now(); ok(r.code === 0 && all.every((f) => now1[f] === mine[f]) && /has your own changes/.test(r.err), "install leaves them alone", all.filter((f) => now1[f] !== mine[f]));
    ok(rules.every((f) => now1[f] === mine[f]), "install leaves a rules file the user changed alone too", rules.filter((f) => now1[f] !== mine[f])); for (const f of rules) mk(path.join(H, f), mine[f]);
    r = await sh(H, ["connect", "all"]); now1 = now(); ok(r.code === 0 && all.every((f) => now1[f] === std[f] && rd(path.join(H, f + BACKUP)) === mine[f]), "connect puts the standard ones back and keeps theirs as .subhub-backup", all.filter((f) => now1[f] !== std[f] || rd(path.join(H, f + BACKUP)) !== mine[f]));
    ok(rules.every((f) => now1[f] === std[f] && rd(path.join(H, f + BACKUP)) === mine[f]), "a rules file they changed is backed up the same way", rules.filter((f) => rd(path.join(H, f + BACKUP)) !== mine[f]));
    const two = path.join(H, all[0]); mk(two, std[all[0]].replace(/subhub/, "subhub (second)")); await sh(H, ["connect", "claude"]); ok(rd(two + BACKUP) === mine[all[0]] && /second/.test(rd(two + BACKUP + "-2")), "a second changed version doesn't replace the first backup", rd(two + BACKUP + "-2")); fs.rmSync(two + BACKUP + "-2");
    for (const f of all) { fs.rmSync(path.join(H, f + BACKUP)); mk(path.join(H, f), mine[f]); } r = await sh(H, ["disconnect", "all"]); ok(all.every((f) => !fs.existsSync(path.join(H, f)) && rd(path.join(H, f + BACKUP)) === mine[f]), "disconnect removes them, with a backup", all.filter((f) => rd(path.join(H, f + BACKUP)) !== mine[f]));
  },

  async "connect never replaces a settings file it can't read"(ok) {
    const bad = '{\n  "model": "opus",\n  "permissions": { "deny": ["Bash(rm *)"] },\n}\n', H = home(), f = path.join(H, ".claude", "settings.json");
    mk(f, bad); let r = await sh(H, ["connect", "claude"]);
    ok(rd(f) === bad && /isn't valid JSON/.test(r.err), "a trailing comma: file left as it was, with a warning", rd(f) + r.err);
    r = await sh(H, ["tracking", "on"]); ok(rd(f) === bad && /isn't valid JSON/.test(r.err), "tracking on leaves it as it was too", rd(f) + r.err); await sh(H, ["tracking", "off"]);
    r = await sh(H, ["disconnect", "claude"]); ok(rd(f) === bad, "and so does disconnect", rd(f));
    const H2 = home(), f2 = path.join(H2, ".claude", "settings.json"), orig = "\uFEFF" + JSON.stringify({ model: "opus", hooks: { a: 1 } });
    mk(f2, orig, 0o600); await sh(H2, ["connect", "claude"]);
    ok(json(f2).model === "opus" && json(f2).hooks.a === 1 && !json(f2).statusLine && json(f2).permissions.allow.includes("Bash(subhub ask *)"), "a byte order mark: settings kept and SubHub's added", rd(f2));
    ok(rd(f2 + BACKUP) === orig, "the original is backed up first");
    if (!WIN) ok((fs.statSync(f2).mode & 0o777) === 0o600, "the file keeps its mode");
  },
  async "tracking backs up every Claude folder, keeps symlinks, and goes again"(ok) {
    const H = home(), work = path.join(H, ".claude-work"), bare = path.join(H, ".claude-bare"), f = path.join(work, "settings.json"), orig = '{\n  "model": "haiku"\n}\n'; who(work, "work@x.com"); who(bare, "bare@x.com"); mk(f, orig);
    const dot = mk(path.join(H, "dotfiles", "settings.json"), json2(MINE)), link = path.join(H, ".claude", "settings.json"), mine = WIN ? mk(link, json2(MINE)) : dot; if (!WIN) fs.symlinkSync(dot, link);
    await sh(H, ["status", "--refresh"]); const t0 = tree(H); await sh(H, ["connect", "claude"]); ok(json(mine).statusLine.command === "echo MYLINE" && rd(f) === orig, "connect leaves every status line alone", rd(mine) + rd(f));
    if (!WIN) ok(fs.lstatSync(link).isSymbolicLink() && json(dot).permissions.allow.length > 1, "a symlinked settings.json stays a link to the changed file", rd(dot));
    const on = await sh(H, ["tracking", "on"]); ok(on.code === 0 && [mine, f, path.join(bare, "settings.json")].every((x) => /subhub\.mjs" statusline$/.test(json(x).statusLine?.command)) && json(mine).statusLine.padding === 1 && json(f).model === "haiku" && rd(f + BACKUP) === orig, "tracking on taps every Claude folder's status line, after a backup", on.out + on.err + rd(f));
    await sh(H, ["disconnect", "claude"]); ok(/statusline$/.test(json(f).statusLine?.command), "disconnecting Claude Code leaves tracking to the user");
    await sh(H, ["tracking", "off"]); const left = files(diff(t0, tree(H))); ok(!left.filter((x) => !x.startsWith(".claude-bare")).length, "tracking off puts every settings file back", JSON.stringify(left)); ok(!left.includes(".claude-bare/settings.json"), "and leaves none where there was none", rd(path.join(bare, "settings.json")));
  },

  async "an update from 0.9.0 or 0.10.0 cleans up after it"(ok) {
    await Promise.all(Object.keys(RULES).map(async (v) => {
      const H = home(), at = (f) => path.join(H, f), four = ["claude", "codex", "cursor", "gemini"]; who(at(".claude-work"), "work@x.com"); who(at(".claude-bare"), "bare@x.com");
      const own = { ".claude/CLAUDE.md": "# My rules\n\nUse tabs.\n", ".codex/AGENTS.md": "# Codex rules\r\n\r\nBe brief.\r\n", ".codex/AGENTS.override.md": "One line, no newline", ".claude/agents/mine.md": "mine\n", ".claude/skills/mine/SKILL.md": "mine\n", ".codex/rules/default.rules": "# mine\n",
        ".claude/settings.json": json2(MINE), ".claude-work/settings.json": json2({ model: "haiku" }), ".cursor/cli-config.json": json2({ permissions: { allow: ["Shell(ls)"], deny: [] }, version: 1 }), ".gemini/antigravity-cli/settings.json": json2({ trustedWorkspaces: ["/x"] }) };
      for (const [f, s] of Object.entries(own)) mk(at(f), s); oldInstall(H, v); oldRule(H, ".codex/AGENTS.override.md", v);
      const later = { ".claude/CLAUDE.md": "\n## Added later\nMore.\n", ".codex/AGENTS.md": "\r\nAdded later, no newline" }; for (const [f, s] of Object.entries(later)) { fs.appendFileSync(at(f), s); own[f] += s; }
      const user = tree(H); for (const f of Object.keys(user)) if (f in own) user[f] = own[f]; else if (/subhub/.test(f) || f === ".gemini/config/AGENTS.md" || f === ".claude-bare/settings.json") delete user[f];   // the home without SubHub
      const r = await sh(H, ["install", "--no-rules", "--no-check"]), t = tree(H), want = four.flatMap((id) => [...writes(id), ...rulesOf(id)]).concat(WIN ? [] : ".local/bin/subhub"), got = files(diff(user, t)).filter((f) => f !== ".claude-bare/settings.json");
      ok(r.code === 0 && same(got, want), `${v}: nothing of it is left, and only the new files are there`, JSON.stringify([got.filter((f) => !want.includes(f)), want.filter((f) => !got.includes(f)), r.out, r.err]));
      ok(Object.keys(later).concat(".codex/AGENTS.override.md").every((f) => t[f] === own[f]) && t[".gemini/config/AGENTS.md"] === undefined, `${v}: the always-on rule is out, the user's own lines (LF and CRLF, before and after it) byte for byte`, JSON.stringify([t[".claude/CLAUDE.md"], t[".codex/AGENTS.md"], t[".codex/AGENTS.override.md"]]));
      const s = JSON.parse(t[".claude/settings.json"]), broad = ["Bash(subhub *)", `Bash(${at(".subhub/bin/subhub") + (WIN ? ".cmd" : "")} *)`, "Skill(subhub:subhub)"];
      ok(json2(s.statusLine) === json2(MINE.statusLine) && t[".claude-work/settings.json"] === own[".claude-work/settings.json"] && !fs.existsSync(at(".subhub/statusline.json")), `${v}: every Claude folder has its own status line back`, t[".claude/settings.json"] + t[".claude-work/settings.json"]);
      ok(t[".claude-bare/settings.json"] === undefined, `${v}: a settings.json that only held SubHub's status line is gone`, t[".claude-bare/settings.json"]);
      ok(s.model === "opus" && s.permissions.deny.length === 1 && s.permissions.allow[0] === "Bash(ls)" && !s.permissions.allow.some((x) => broad.includes(x)) && s.permissions.allow.includes("Bash(subhub ask *)") && !allowed(H, "codex").includes("subhub "), `${v}: its broad allow rules are now narrow ones`, JSON.stringify([s.permissions, t[".codex/rules/subhub.rules"]]));
      ok(json2(json(at(".subhub/config.json"))) === json2({ subs: { "claude-1": { on: true, notes: "Mine." } }, order: ["claude-1"] }) && !["ask", "rules.json", "hook-denied.json", "plugin/source.json", "plugin/.claude-plugin", "plugin/.agents"].some((f) => fs.existsSync(at(".subhub/" + f))), `${v}: its hook settings and leftovers are gone from ~/.subhub, the user's settings stay`, rd(at(".subhub/config.json")) + fs.readdirSync(at(".subhub")));
      const a = await agentsOf(H); ok(IDS.every((id) => a[id].connected === four.includes(id)) && four.every((id) => a[id].state === "on" && a[id].via === "files" && a[id].runs === "free") && !fs.existsSync(at("plugin-calls.log")), `${v}: the agents it had are still connected, no others, and no plugin manager was called`, JSON.stringify(IDS.filter((id) => a[id].connected).map((id) => a[id])));
      const un = await sh(H, ["uninstall"]), left = files(diff(user, tree(H))).filter((f) => f !== ".claude-bare/settings.json"); ok(un.code === 0 && !left.length, `${v}: uninstall leaves the home as if SubHub had never been there`, JSON.stringify([left, un.err]));
    }));
    const N = home(), n0 = tree(N); oldInstall(N, "0.10.0-alpha", { rules: false }); await sh(N, ["install"]); await sh(N, ["uninstall"]); ok(!files(diff(n0, tree(N))).length, "settings files that only the older version made are gone after uninstall, not left as {}", files(diff(n0, tree(N))));
    const H = home(" in a folder with spaces"), t0 = tree(H); oldInstall(H, "0.10.0-alpha", { rules: false }); await sh(H, ["install"]); const t = tree(H), wide = /subhub(\.cmd)?( \*)?\)/;   // there, and on Windows, the sub-agent calls plain subhub; the old rules had the full path too
    const list = (f) => JSON.parse(t[f]).permissions.allow, kept = [...list(".claude/settings.json").filter((r) => wide.test(r)), ...[".cursor/cli-config.json", ".gemini/antigravity-cli/settings.json"].flatMap((f) => list(f).filter((r) => /[\\/]/.test(r)))];
    ok(!kept.length, "a home with a space in its path: the old rules with the full path go too", kept); await sh(H, ["uninstall"]); ok(!files(diff(t0, tree(H))).length, "and uninstall leaves none of them", files(diff(t0, tree(H))));
  },
  async "skills the user got elsewhere are theirs"(ok) {
    const H = home(), at = (f) => path.join(H, f); known(H); mk(at(".agents/skills/subhub/SKILL.md"), OLD_SKILL); mk(at(".agents/skills/subhub/note.md"), "mine\n"); mk(at(".cursor/skills/subhub/SKILL.md"), OLD_SKILL); fs.mkdirSync(at(".claude/skills"), { recursive: true });
    if (!WIN) fs.symlinkSync(at(".agents/skills/subhub"), at(".claude/skills/subhub"));   // what \`npx skills add\` leaves
    const t0 = tree(H); let r = await sh(H, ["install"]); const left = files(diff(t0, tree(H))).filter((f) => f !== ".local/bin/subhub");
    ok(r.code === 0 && !left.length && !/Updating the agents/.test(r.out), "install connects nothing because of them, and leaves them alone", JSON.stringify([left, r.out]));
    const C = home(), c = path.join(C, ".cursor", "skills", "subhub"); known(C); mk(path.join(c, "SKILL.md"), OLD_SKILL); mk(path.join(c, "note.md"), "mine\n"); mk(path.join(C, ".cursor", "cli-config.json"), json2({ permissions: { allow: ["Shell(subhub)"] } }));
    r = await sh(C, ["install"]); ok(r.code === 0 && MARK.test(rd(path.join(c, "SKILL.md"))) && rd(path.join(c, "note.md")) === "mine\n" && rd(path.join(c, "SKILL.md" + BACKUP)) === OLD_SKILL, "one an old connect copied is replaced: the user's own file next to it stays, and a changed SKILL.md is kept as a copy", JSON.stringify([fs.readdirSync(c), r.out, r.err]));
  },
  async "settings SubHub can't read are never guessed or written over"(ok) {
    const H = home(), f = path.join(H, ".subhub", "config.json"), bad = '{\n  "subs": { "claude-1": { "on": false } },\n  "notes": "Mine.",\n}\n'; known(H); mk(f, bad);
    for (const a of [["ask", "auto", "default", "hi"], ["ask", "claude-1", "default", "hi"], ["set", "notes", "x"], ["on", "claude-1"], ["tracking", "on"]]) { const r = await sh(H, a); ok(r.code === 1 && /config\.json isn't valid JSON/.test(r.err) && rd(f) === bad && !r.out, `config.json with a typo: ${a.slice(0, 2).join(" ")} stops and says so`, `${r.code} ${r.out}${r.err}`); }
    let r = await sh(H, ["status"]); ok(r.code === 0 && /Warning: .*config\.json isn't valid JSON/.test(r.out), "status still works, with a warning", r.out + r.err);
    const X = home(), s = path.join(X, ".claude", "settings.json"); known(X);
    for (const p of [{ allow: { a: 1 } }, { allow: "Bash(ls)" }, ["Bash(ls)"]]) { const was = json2({ permissions: p }); mk(s, was); const st = await sh(X, ["status"]), c = await sh(X, ["connect", "claude"]); ok(st.code === 0 && c.code === 0 && rd(s) === was && /yourself/.test(c.err), `permissions as ${JSON.stringify(p)}: left as they are`, st.err + c.err + rd(s)); await sh(X, ["disconnect", "claude"]); ok(rd(s) === was, "and after disconnect too", rd(s)); }
  },
  async "ask auto never runs on the caller's own account, or on one that just signed out"(ok) {
    const H = home(), work = path.join(H, ".claude-work"), sub = (name, dir, email) => ({ name, provider: "claude", dir, email, org: "org-" + email, label: "Claude Max", state: "ok" }); who(work, "work@x.com");
    const reg = path.join(H, ".subhub", "registry.json"), set = (order, subs) => { mk(reg, JSON.stringify({ refreshed: Date.now(), subs })); mk(path.join(H, ".subhub", "config.json"), JSON.stringify({ subs: {}, order })); };
    const jwt = "x." + Buffer.from(JSON.stringify({ email: "cx@x.com", "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "a1" } })).toString("base64url") + ".x"; mk(path.join(H, ".codex", "auth.json"), JSON.stringify({ tokens: { id_token: jwt, account_id: "a1" } }));
    set(["codex-1"], [sub("claude-1", "", "main@x.com"), sub("claude-2", work, "work@x.com"), { name: "codex-1", provider: "codex", dir: "", email: "cx@x.com", org: "account:a1", label: "ChatGPT Plus", state: "ok" }]);
    let r = await sh(H, ["ask", "auto", "default", "hi"], { env: { CLAUDECODE: "1", CODEX_THREAD_ID: "t" } }); ok(r.code === 0 && r.out.trim() === "ran as work@x.com", "Codex started from Claude Code: neither of their accounts", r.out + r.err);
    set(["claude-2"], [sub("claude-1", "", "main@x.com"), sub("claude-2", work, "work@x.com")]); fs.writeFileSync(path.join(work, "who.json"), "{}");
    r = await sh(H, ["ask", "auto", "default", "hi"]); const again = await sh(H, ["ask", "auto", "default", "hi"]); ok(r.code === 10 && again.code === 0 && again.out.trim() === "ran as main@x.com", "a sub that signed out a moment ago fails once, then auto takes another", `${r.code} ${again.code} ${again.out}${again.err}`);
  },
  async "a brief that wasn't quoted as one argument starts nothing"(ok) {
    const H = home(); known(H); let r = await sh(H, ["ask", "--bg", "claude-1", "default", "Dont", "edit files, report only"]); ok(r.code === 2 && /one quoted argument/.test(r.err) && !fs.existsSync(path.join(H, ".subhub", "jobs", "x")) && !(fs.existsSync(path.join(H, ".subhub", "jobs")) && fs.readdirSync(path.join(H, ".subhub", "jobs")).length), "words after the brief: exit 2, no job", r.out + r.err);
  },
  async "the accounts list keeps what changed while it was being read"(ok) {
    const H = home(), work = path.join(H, ".claude-work"); who(work, "work@x.com"); await sh(H, ["refresh"]);
    const slow = sh(H, ["refresh"], { env: { STANDIN_SLOW: "1500" } }); await new Promise((r) => setTimeout(r, 700)); await sh(H, ["remove", "claude-2"]); await slow;
    const subs = json(path.join(H, ".subhub", "registry.json")).subs.map((s) => s.name); ok(same(subs, ["claude-1"]), "a sub removed during a refresh stays removed", subs);
    mk(path.join(H, ".subhub", "registry.json"), JSON.stringify({ refreshed: 1, subs: [{ name: "claude-1", provider: "claude", dir: "", email: "main@x.com", org: "org-main@x.com", label: "Claude Max", state: "ok", health: { state: "noauth", reason: "Not logged in", checked: Date.now() } }] }));
    const quick = JSON.parse((await sh(H, ["status", "--json", "--cached"])).out).subs[0]; ok(quick.health.state === "noauth" && json(path.join(H, ".subhub", "registry.json")).refreshed === 1, "status --cached answers without looking the accounts up again", JSON.stringify(quick.health));
    await sh(H, ["signin", "claude-1"]); const h = json(path.join(H, ".subhub", "registry.json")).subs[0].health; ok(!h, "signing in again clears what an earlier run said about the sign-in", JSON.stringify(h));
  },
  async "the old always-on rule comes out of any file it was put in"(ok) {
    const H = home(), at = (f) => path.join(H, f), V = "0.10.0-alpha", C = ".claude/CLAUDE.md", X = ".codex/AGENTS.md", G = ".gemini/config/AGENTS.md"; known(H);
    mk(at(C), "Use tabs."); oldRule(H, C, V, "Added later\n", { relay: true }); mk(at(X), "Be brief."); oldRule(H, X, V, "Added later\r\n".trim()); mk(at(G), "# Mine\n\n\n"); oldRule(H, G, V, "", { record: false });
    const r = await sh(H, ["install"]), lines = (f) => (rd(at(f)) || "").split(/\r?\n/);
    ok(r.code === 0 && ![C, X, G].some((f) => /subhub/i.test(rd(at(f)))) && r.out.includes("always-on rule"), "taken out, and install says so", r.out + r.err);
    ok(lines(C).includes("Use tabs.") && lines(C).includes("Added later") && lines(X).includes("Be brief."), "a line before it and one after it stay two lines", JSON.stringify([rd(at(C)), rd(at(X))]));
    ok(rd(at(G)) === "# Mine\n\n\n", "without a record of what was added, the user's own blank lines stay", JSON.stringify(rd(at(G))));
    const M = home(), moved = "cxhome/AGENTS.md"; known(M); mk(path.join(M, moved), "Mine.\n"); oldRule(M, moved, V); mk(path.join(M, "cxhome/rules/subhub.rules"), '# Written by SubHub: lets Codex run subhub without asking.\nprefix_rule(pattern = ["subhub"], decision = "allow")\n');
    await sh(M, ["install"]); ok(rd(path.join(M, moved)) === "Mine.\n" && !fs.existsSync(path.join(M, "cxhome/rules")), "in a Codex folder that CODEX_HOME moved, also when it isn't set now", rd(path.join(M, moved)));
    const H2 = home(), one = path.join(H2, ".claude", "CLAUDE.md"), half = "Mine\n<!-- subhub:start v0.10.0-alpha -->\nno end\n"; known(H2); mk(one, half); await sh(H2, ["install"]); ok(rd(one) === half, "a block without its end is left alone", rd(one));
  },
  async "plugins from the agents' own plugin managers are taken out first"(ok) {
    const plug = path.join(ROOT, "plugins", "subhub"), ver = json(path.join(plug, "plugin.json")).version, calls = (H) => (rd(path.join(H, "plugin-calls.log")) || "").split("\n").filter(Boolean), three = ["claude", "codex", "gemini"];
    const H = home(); known(H); claudePlugin(H, ver, plug); const t0 = tree(H); let r = await sh(H, ["connect", "claude"]), a = (await agentsOf(H)).claude;
    ok(r.code === 0 && same(files(diff(t0, tree(H))), [".claude/settings.json"]) && a.connected && a.state === "on" && a.via === "plugin" && a.runs === "free" && !a.files.length && !calls(H).length, "Claude Code with this version's plugin: connected through it, no files written", JSON.stringify([diff(t0, tree(H)), a, r.out]));
    const X = home(), cache = path.join(X, ".codex", "plugins", "cache", "subhub", "subhub", ver); known(X); mk(path.join(cache, "bin", "subhub.mjs"), `const VERSION = "${ver}";\n`); const x0 = tree(X); r = await sh(X, ["connect", "codex"]); a = (await agentsOf(X)).codex;
    ok(r.code === 0 && same(files(diff(x0, tree(X))), [WRITES.codex[0], WRITES.codex[1]]) && a.state === "on" && !calls(X).length, "Codex with this version's plugin: only the sub-agent and its rule, since the plugin has the skills", JSON.stringify([diff(x0, tree(X)), a, r.out]));
    mk(path.join(X, "plugins-work"), ""); mk(path.join(X, "new", "bin", "subhub.mjs"), 'const VERSION = "99.0.0";\n'); claudePlugin(X, "99.0.0", path.join(X, "new")); r = await sh(X, ["connect", "claude"]); a = (await agentsOf(X)).claude; ok(r.code === 0 && a.via === "plugin" && a.state === "on" && !calls(X).length, "a newer plugin than this engine is left in place", JSON.stringify([calls(X), a, r.out]));
    r = await sh(X, ["disconnect", "claude", "codex"]); a = await agentsOf(X); ok(r.code === 0 && !a.claude.connected && !a.codex.connected && !fs.existsSync(path.join(X, ".codex", "plugins", "cache", "subhub", "subhub")) && same(calls(X).filter((c) => !/marketplace/.test(c)), ["claude plugin uninstall subhub@subhub", "codex plugin remove subhub@subhub"]), "disconnect has their own CLIs remove the plugins", JSON.stringify([calls(X), r.out]));
    const old = (H) => { known(H); mk(path.join(H, "old", "bin", "subhub.mjs"), 'const VERSION = "0.10.0-alpha";\n'); claudePlugin(H, "0.10.0-alpha", path.join(H, "old")); mk(path.join(H, ".codex", "plugins", "cache", "subhub", "subhub", "0.10.0-alpha", "bin", "subhub.mjs"), 'const VERSION = "0.10.0-alpha";\n'); mk(path.join(H, ".gemini", "config", "plugins", "subhub", "x"), "x"); return H; };
    const O = old(home()); mk(path.join(O, "plugins-work"), ""); a = await agentsOf(O); ok(three.every((id) => a[id].connected && a[id].state === "update" && a[id].via === "older"), "an older plugin: connected, needs an update", JSON.stringify(three.map((id) => a[id])));
    r = await sh(O, ["install"]); a = await agentsOf(O);
    ok(r.code === 0 && three.every((id) => a[id].state === "on" && a[id].via === "files") && same(calls(O), ["claude plugin uninstall subhub@subhub", "claude plugin marketplace remove subhub", "codex plugin remove subhub@subhub", "codex plugin marketplace remove subhub", "agy plugin uninstall subhub"]), "install has their own CLIs remove it, installs none, and writes the files", JSON.stringify([calls(O), r.out, r.err]));
    r = await sh(O, ["connect", "codex"]); ok(r.code === 0, "the empty folder Codex leaves behind isn't taken for the plugin", r.out);
    const P = home(); known(P); const p0 = tree(P); claudePlugin(P, ver, plug); await sh(P, ["connect", "claude", "codex"]); fs.rmSync(path.join(P, ".claude", "plugins"), { recursive: true }); for (const f of writes("codex")) fs.rmSync(path.join(P, f)); r = await sh(P, ["disconnect", "all"]);
    ok(r.code === 0 && !files(diff(p0, tree(P))).length, "disconnect all also takes out a permission whose sub-agent is already gone", JSON.stringify(diff(p0, tree(P))));
    const N = old(home()), n0 = tree(N); r = await sh(N, ["connect", ...three]); a = await agentsOf(N);
    ok(r.code === 1 && r.out.match(/plugin.* still installed.*plugin settings/g)?.length === 3 && !files(diff(n0, tree(N))).length && three.every((id) => a[id].via === "older"), "one that can't be removed: nothing is written, and it says what to do (exit 1)", JSON.stringify([diff(n0, tree(N)), r.out]));
  },

  async "the installed copy can connect agents and uninstall itself"(ok) {
    const H = home(); who(path.join(H, ".claude-work"), "work@x.com"); for (const d of [".claude", ".claude-work"]) mk(path.join(H, d, "settings.json"), json2(MINE)); const t0 = tree(H), r0 = await sh(H, ["install", "--connect", "codex,cursor antigravity"]), engine = installed(H), S = path.join(H, ".subhub"), cs = path.join(H, ".claude", "skills", "subhub");
    let a = await agentsOf(H, { engine }); ok(r0.code === 0 && fs.existsSync(engine) && ["codex", "cursor", "gemini"].every((id) => a[id].state === "on") && !a.claude.connected, "installed, with the agents named by --connect and no others", r0.out + r0.err);
    mk(path.join(S, "accounts", "codex-2", "auth.json"), "SECRET"); await sh(H, ["set", "notes", "Mine."], { engine });
    for (const id of ["cursor", "codex", "gemini", "claude"]) {
      const off = await sh(H, ["disconnect", id], { engine }), gone = !writes(id).some((f) => fs.existsSync(path.join(H, f))), on = await sh(H, ["connect", id], { engine });
      ok(off.code === 0 && gone && on.code === 0 && writes(id).every((f) => MARK.test(rd(path.join(H, f)))), `${id}: off and on again puts the files back`, on.out + on.err);
    }
    await sh(H, ["disconnect", "claude"], { engine }); fs.cpSync(S, cs, { recursive: true });   // 0.10.0-alpha and older could copy all of ~/.subhub, sign-ins included
    a = await agentsOf(H, { engine }); await sh(H, ["connect", "claude"], { engine }); ok(a.claude.via === "older" && same(fs.readdirSync(cs), ["SKILL.md"]) && MARK.test(rd(path.join(cs, "SKILL.md"))), "claude: a copy of ~/.subhub left by an older version is cleaned out", fs.readdirSync(cs));
    const again = await sh(H, ["install"], { engine }); ok(again.code === 0, "install works from the installed copy", again.out + again.err);
    const kept = path.join(S, "plugin"); fs.renameSync(kept, kept + "-away"); const t1 = tree(H), no = await sh(H, ["connect", "cursor"], { engine }); ok(no.code === 1 && /plugin files are missing/.test(no.err) && !diff(t1, tree(H)).length, "without the kept plugin it stops with a clear message and changes nothing", no.err); fs.renameSync(kept + "-away", kept);
    await sh(H, ["tracking", "on"], { engine }); const un = await sh(H, ["uninstall"], { engine }), left = files(diff(t0, tree(H)));
    ok(un.code === 0 && !left.length, "uninstall takes SubHub out of every agent and off PATH", JSON.stringify([left, un.out, un.err]));
    ok(rd(path.join(S, "accounts", "codex-2", "auth.json")) === "SECRET" && json(path.join(S, "config.json")).notes === "Mine." && json(path.join(S, "registry.json")).subs.length === 2 && !["bin", "plugin", "cache", "statusline.json"].some((f) => fs.existsSync(path.join(S, f))), "the sign-ins, settings and accounts stay in ~/.subhub, the program goes", fs.readdirSync(S));
    if (!WIN) { const O = home(), l = mk(path.join(O, ".local", "bin", "subhub"), "#!/bin/sh\necho mine\n", 0o755), i = await sh(O, ["install"]), was = rd(l); await sh(O, ["uninstall"]); ok(i.code === 0 && /left alone/.test(i.out) && was === rd(l) && /mine/.test(was), "a subhub on PATH that isn't SubHub's is left alone", i.out + i.err); }
  },

  async "long answers arrive whole through a pipe"(ok) {
    const H = home(), size = 400000; await sh(H, ["status", "--refresh"]);
    const whole = (r) => r.code === 0 && r.out.length === size + 1 && r.out.endsWith("END\n");
    const a = await sh(H, ["ask", "claude-1", "default", "hi"], { env: { STANDIN_BIG: size }, slow: true }), id = a.err.match(/job (\w+)/)?.[1];
    ok(whole(a), "ask, with a slow reader", `${a.out.length} ${a.err}`);
    const t0 = Date.now(), timed = async (p) => { const r = await p; return { ...r, ms: Date.now() - t0 }; }, info = (r) => `${r.out.length} characters of ${r.bytes} bytes read, exit ${r.code}, after ${r.ms} ms ${r.err}`;
    const [c, ...b] = await Promise.all([sh(H, ["job", "wait", id, "5"]), ...[1, 2, 3].map(() => sh(H, ["job", "result", id], { slow: true }))].map(timed));
    ok(b.every(whole), "job result", b.map(info).join("; ")); ok(whole(c), "job wait", info(c));
    const J = path.join(H, ".subhub", "jobs", id); fs.rmSync(path.join(J, "answer.txt")); mk(path.join(J, "changes.txt"), " M made.txt"); const gone = await sh(H, ["job", "result", id]);
    ok(gone.code === 1 && /^\s+M made\.txt\s*$/.test(gone.out) && /answer can't be read .*ENOENT/.test(gone.err), "an answer that can't be read is an error, and the changed files are still named", `${gone.code} ${gone.out} ${gone.err}`);
  },

  async "a brief on stdin arrives whole, or not at all"(ok) {
    const H = home(); await sh(H, ["status", "--refresh"]); const jobs = path.join(H, ".subhub", "jobs"), idOf = (r) => r.err.match(/job (\w+)/)?.[1], brief = (r) => rd(path.join(jobs, idOf(r) || "none", "brief.txt")) || "", ask = (feed, ...a) => sh(H, ["ask", ...a], { feed });
    const big = "word ".repeat(60000) + "END", [late, long, none] = await Promise.all([ask([[700, "PART ONE\n"], [700, "PART TWO"]], "claude-1", "default"), ask([[0, big]], "claude-1", "default"), ask([[300, ""]], "claude-1", "default")]);
    ok(late.code === 0 && brief(late).includes("PART ONE\nPART TWO"), "one that comes late and in parts", late.err + brief(late)); ok(long.code === 0 && brief(long).includes(big), "one of 300,000 characters", `${long.err} ${brief(long).length}`);
    ok(none.code === 2 && /there is no brief/.test(none.err) && fs.readdirSync(jobs).length === 2, "none: nothing is started", none.err);
  },

  async "an Ollama sub can't cut off a file it only read in part"(ok) {
    const H = home(), W = path.join(H, "w"), big = path.join(W, "big.js"), small = path.join(W, "small.js");
    const text = Array.from({ length: 900 }, (_, i) => `export const oldName${i} = ${i}; // padding padding padding`).join("\n");
    mk(big, text); mk(small, "const a = 1;\nconst b = 1;\n"); mk(path.join(W, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    let plan = [], got = [];   // each request: the next tool call of the plan, given the last result
    const srv = http.createServer((q, s) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => {
      const j = b ? JSON.parse(b) : {}, out = (o) => s.end(JSON.stringify(o));
      if (q.url === "/api/tags") return out({ models: [{ name: "m:latest" }] });
      if (q.url === "/api/show") return out({ capabilities: ["completion", "tools"], details: {}, model_info: { "general.architecture": "x", "x.context_length": 32768 } });
      const last = j.messages[j.messages.length - 1]; if (last.role === "tool") got.push(last.content);
      const step = plan[got.length]; if (!step) return out({ message: { content: "done" } });
      const [name, args] = typeof step === "function" ? step(last.content) : step; out({ message: { content: "", tool_calls: [{ function: { name, arguments: args } }] } });
    }); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const env = { OLLAMA_HOST: "127.0.0.1:" + srv.address().port }; await sh(H, ["status", "--refresh"], { env });
    const go = async (steps) => { plan = steps; got = []; return sh(H, ["ask", "--in", W, "ollama-1", "default", "work"], { env }); };
    await go([["read_file", { path: big }], (r) => ["write_file", { path: big, content: r.replaceAll("oldName", "newName") }]]);
    ok(rd(big) === text && /^error: .*Nothing was written/.test(got[1]), "write_file refuses to replace a file longer than one read", got[1]);
    ok(got[0].startsWith(`[SubHub: characters 0 to 28000 of ${text.length}. The file goes on: call read_file with offset 28000`), "read_file says the file goes on, and where", got[0].slice(0, 120));
    await go([["read_file", { path: big, offset: 28000 }]]); ok(got[0].endsWith(text.slice(28000)), "read_file reads the rest from an offset", got[0].slice(0, 100));
    await go([["edit_file", { path: big, old_text: "oldName899 =", new_text: "$& =" }]]); ok(rd(big) === text.replace("oldName899 =", () => "$& ="), "edit_file changes one place and keeps the rest", got[0]);
    await go([["edit_file", { path: small, old_text: "= 1", new_text: "= 2" }], ["edit_file", { path: small, old_text: "nope", new_text: "x" }], ["edit_file", { path: path.join(W, "latin1.txt"), old_text: "caf", new_text: "x" }]]);
    ok(/2 times/.test(got[0]) && /isn't in/.test(got[1]) && /isn't UTF-8/.test(got[2]) && rd(small) === "const a = 1;\nconst b = 1;\n", "edit_file refuses text that is there twice, missing, or not UTF-8", got.join(" | "));
    await go([["edit_file", { path: small, old_text: "= 1", new_text: "= 2", all: true }], ["write_file", { path: path.join(W, "new", "n.txt"), content: "hi" }], ["read_file", { path: small }]]);
    ok(got[2] === "const a = 2;\nconst b = 2;\n" && rd(path.join(W, "new", "n.txt")) === "hi", "edit_file all, write_file for new files, short files read whole", got.join(" | "));
    await go([["run_command", { command: `node -e "console.log('y'.repeat(50000))"` }]]); ok(/only the last 20000 of 5000\d characters/.test(got[0]), "a cut command output says so", got[0].slice(0, 100));
    srv.close();
  },
};

CHECKS["other PCs"] = async (ok) => {
  const H = home(), B = home(), b = path.basename(B), log = () => rd(path.join(H, "ssh-calls.log")) || ""; cli(H, "ssh"); cli(B, "security"); known(H); who(path.join(B, ".claude"), "b@x.com");
  let r = await sh(H, ["pc", "add", "two", "me@" + b]); ok(r.code === 15 && /didn't answer there/.test(r.err) && !rd(path.join(H, ".subhub", "pcs.json")), "a PC without SubHub isn't added, and says why", r.out + r.err);
  mk(installed(B), rd(ENGINE)); r = await sh(H, ["pc", "add", "two", "me@" + b + ":2200"]); ok(r.code === 0 && /^Added two: /m.test(r.out) && json(path.join(H, ".subhub", "pcs.json")).two.port === 2200 && /"-p","2200"/.test(log()), "pc add", r.out + r.err);
  const n = log(); for (const bad of [["x", "-oProxyCommand=x"], ["x", "me@-oProxyCommand=x"], ["all", "me@" + b], ["__proto__", "me@" + b], ["x", "a b"]]) { r = await sh(H, ["pc", "add", ...bad]); ok(r.code === 2, `pc add refuses ${bad.join(" ")}`, r.out + r.err); } ok(log() === n, "and starts no ssh for them");
  r = await sh(H, ["--pc", "two", "status", "--json"]); const s = JSON.parse(r.out.split("\n").find((l) => l[0] === "{")); ok(s.subs.length === 1 && s.subs[0].email === "b@x.com", "--pc runs on the other PC, with its accounts", r.out + r.err);
  const brief = `it's "two" $HOME %PATH% ^ & | end\nline 2`, job = () => fs.readdirSync(path.join(B, ".subhub", "jobs")).map((d) => rd(path.join(B, ".subhub", "jobs", d, "brief.txt"))).filter((t) => t.includes(brief)).length;
  r = await sh(H, ["--pc", "two", "ask", "claude-1", "default", brief]); ok(r.code === 0 && /ran as b@x.com/.test(r.out) && job() === 1 && /subhub --pc two job/.test(r.err), "ask there: the brief arrives letter for letter", r.out + r.err);
  r = await sh(H, ["--pc", "two", "ask", "claude-1", "default"], { feed: [[50, brief]] }); ok(r.code === 0 && job() === 2, "and so does one on stdin", r.out + r.err);
  mk(path.join(H, "brief.md"), brief); r = await sh(H, ["--pc", "two", "ask", "--brief-file", path.join(H, "brief.md"), "claude-1"]); ok(r.code === 0 && job() === 3, "and one in a file on this PC", r.out + r.err);
  r = await sh(H, ["--pc", "two", "off", "claude-1"]); ok(r.code === 0 && json(path.join(B, ".subhub", "config.json")).subs["claude-1"].on === false && !rd(path.join(H, ".subhub", "config.json")), "off there changes that PC only", r.out + r.err);
  r = await sh(H, ["--pc", "two", "ask", "claude-1", "default", "x"]); ok(r.code === 8, "exit codes come back", r.code + r.err); await sh(H, ["--pc", "two", "on", "claude-1"]);
  who(path.join(B, ".claude"), "main@x.com"); fs.rmSync(path.join(B, ".subhub", "registry.json")); await sh(H, ["--pc", "two", "refresh"]);
  r = await sh(H, ["--pc", "two", "ask", "claude-1", "default", "x"], { env: { CLAUDECODE: "1" } }); ok(r.code === 6, "the caller's own account is refused on the other PC too", r.code + r.out + r.err);
  await sh(H, ["pc", "add", "gone", "me@" + b]); const pcs = json(path.join(H, ".subhub", "pcs.json")); pcs.gone.host = "me@nowhere"; mk(path.join(H, ".subhub", "pcs.json"), JSON.stringify(pcs));
  r = await sh(H, ["pc", "--json"]); const rows = Object.fromEntries(JSON.parse(r.out).map((x) => [x.name, x])); ok(rows.this.reachable && rows.two.reachable && rows.two.ready === 1 && !rows.gone.reachable && /No route/.test(rows.gone.why), "pc shows every PC, also one that is off", r.out + r.err);
  r = await sh(H, ["--pc", "all", "version"]); ok(r.code === 15 && /== this ==\nsubhub /.test(r.out) && /== two ==[\s\S]*\nsubhub /.test(r.out) && /== gone ==\ncan't be reached/.test(r.out), "--pc all runs on each, and tells which didn't answer", r.out + r.err);
  const calls = log(); r = await sh(H, ["--pc", "all", "uninstall"]); ok(r.code === 2, "--pc all refuses uninstall", r.out + r.err); r = await sh(H, ["--pc", "two", "status"], { env: { SUBHUB_DEPTH: "1" } }); ok(r.code === 3 && log() === calls, "a sub can't reach other PCs", r.out + r.err);
  r = await sh(H, ["pc", "remove", "two"]); ok(r.code === 0 && !json(path.join(H, ".subhub", "pcs.json")).two && fs.existsSync(installed(B)), "pc remove forgets it and changes nothing there", r.out + r.err);
  // a Mac's locked keychain: the account isn't taken for signed out
  fs.rmSync(path.join(H, ".claude", "who.json")); r = await sh(H, ["status", "--json", "--refresh"], { env: { SUBHUB_LOCKED: "1" } }); ok(JSON.parse(r.out).subs[0].state === "ok", "with a locked keychain an account stays as last seen", r.out);
  r = await sh(H, ["ask", "claude-1", "default", "x"], { env: { SUBHUB_LOCKED: "1" } }); ok(r.code === 7 && /keychain/.test(r.err), "and isn't used", r.out + r.err);
};

let failures = 0, passed = 0;
await Promise.all(Object.entries(CHECKS).map(async ([name, check]) => {
  const lines = [], ok = (cond, what, extra = "") => { lines.push(`${cond ? "PASS" : "FAIL"}  ${what}${cond ? "" : "  " + String(extra).slice(0, 900)}`); if (cond) passed++; else failures++; };
  try { await check(ok); } catch (e) { ok(false, "the check itself broke", e.stack); }
  console.log(`${name}\n${lines.map((l) => "  " + l).join("\n")}`);
}));
console.log(`\n${failures ? `${failures} FAILED` : "All passed"}, ${passed} checks (${process.platform}, node ${process.version}, ${((Date.now() - T0) / 1000).toFixed(1)}s)`);
if (!process.env.SUBHUB_KEEP) fs.rmSync(TMP, { recursive: true, force: true });
process.exitCode = failures ? 1 : 0;
