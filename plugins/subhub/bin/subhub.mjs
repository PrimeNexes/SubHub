#!/usr/bin/env node
// SubHub: a sub-agent provider for the AI agents on this computer. When one of them starts a sub-agent, SubHub is one of
// the choices, and that sub-agent runs on another of your AI subscriptions (a "sub").
// One file, Node.js 18+ built-ins only, macOS / Linux / Windows. No daemon: it finds every signed-in AI
// account, keeps a small registry, and runs a sub on request. https://github.com/PrimeNexes/SubHub · MIT
//
//   subhub list [--refresh]            the ready subs, what each is for, its limits and models (agents read this);
//                                      --refresh also re-tests every sub, like check
//   subhub check [sub…] [--json]       which subs actually work: free CLI checks (auth, rate limits), then one tiny test
//                                      prompt per sub where those can't tell (costs a little usage; nothing else ever
//                                      sends one, except list --refresh). ask learns it from every real run for free
//   subhub usage [--json] [--refresh]  every account's limit windows (5h, weekly, per model group), used %, reset
//                                      times, free parallel slots, and advice for the caller's own account
//   subhub tracking on|off             off by default. on: Claude Code's status line also records the session account's limits
//                                      (subhub statusline, which then runs the user's own status line)
//   subhub update [claude|codex|gemini|cursor|ollama|all] [--dry-run] [--force]
//                                      update the agent CLIs with their own update command, then re-read model lists
//                                      (skips a CLI with running jobs unless --force; never runs on its own)
//   subhub models <sub> [--json]       every model that sub offers
//   subhub ask [--bg] [--force] [--in <folder>] <sub|auto> [model|default] [brief | --brief-file <file> | brief on stdin]
//                                      (auto: the first ready sub, by your order and then by free usage;
//                                      --force: try a sub known to be at its limit or out of credits anyway)
//   subhub ask [--bg] --continue <job> [--model M] [brief]   a follow-up in the same sub conversation
//   subhub jobs [--json] · subhub job <id> [--json] · subhub job tail <id> [n] · subhub job result <id>
//   subhub job wait <id> [seconds] · subhub job stop <id>      every ask is a job in ~/.subhub/jobs/<id>/
//   subhub status [--json] [--refresh] subs and their health, agents, found accounts, engine version drift
//   subhub install [--connect <agent,…|all>] [--check]   put subhub on PATH, find the accounts, update the connected agents
//   subhub connect <agent…|all> [--ask] [--show]   offer SubHub's sub-agent in that agent: writes one sub-agent file in its own format
//                                      (--ask: it keeps asking before each subhub command; --show: print the files, write nothing)
//                                      agents: claude codex cursor gemini (Antigravity) opencode copilot gemini-cli grok droid
//                                      qwen kiro kimi goose kilo devin auggie junie cline shared (Amp, Crush, Pi, Warp, Zed)
//   subhub disconnect <agent…|all> · subhub uninstall   take it out again; ~/.subhub (sign-ins, settings, jobs) stays
//   subhub signin <sub>                sign an existing account in again (interactive)
//   subhub signin claude --new [--email you@x.com] [--sso] | signin codex --new | signin gemini --new
//   subhub on|off <sub> · subhub set <sub> use_for|model|notes [text] · subhub set order [sub…] · subhub set notes [text]
//   subhub remove <sub> · subhub config · subhub refresh · subhub version
//   subhub pc [--json]                 your other PCs: whether each answers, its subs, agents and running jobs
//   subhub pc add <name> <[user@]host[:port]> · subhub pc remove <name>   reached over SSH, with SubHub installed on both sides
//   subhub --pc <name|all> <command…>  run any of these commands on that PC (all: on every PC, this one too). For ask, a
//                                      --brief-file is read here, while --in names a folder there
//   subhub ollama [--model M] [task]   a local Ollama model as an agent that can use your other subs
//
// ask exit codes: 0 answer · 2 bad sub, model, folder or job, or no brief · 3 loop guard · 4 empty answer · 6 that sub is you
// 7 not signed in / app not running · 8 turned off · 9 known to be at its usage limit or out of credits (--force tries anyway)
// 10 signed in as another account · 11 can't continue that job
// 12 stalled (no activity for SUBHUB_IDLE seconds) · 13 stopped · 14 still running (job wait/result) · 15 can't reach that PC, or SubHub there
// 124 timeout · 127 CLI missing
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import tty from "node:tty";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const VERSION = "0.13.0-alpha";
const WIN = process.platform === "win32", MAC = process.platform === "darwin";
const HOME = os.homedir();
const SH = path.join(HOME, ".subhub"), REG = path.join(SH, "registry.json"), CFG = path.join(SH, "config.json");
const IGN = path.join(SH, "ignored"), CACHE = path.join(SH, "cache"), JOBS = path.join(SH, "jobs"), BIN = path.join(SH, "bin");
const SELF = fileURLToPath(import.meta.url);
/** How to call this SubHub from where the user is: `subhub`, or `subhub --pc <name>` on another PC. */
const ME = /^[a-z0-9][\w-]*$/i.test(process.env.SUBHUB_REMOTE || "") ? `subhub --pc ${process.env.SUBHUB_REMOTE}` : "subhub";
const PROVIDERS = ["claude", "codex", "cursor", "gemini", "ollama"];
for (const d of [SH, CACHE, JOBS]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });

// ---------------------------------------------------------------- helpers
const die = (code, msg) => { process.stderr.write(`SubHub: ${msg}\n`); process.exit(code); };
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Windows refuses to read or replace a file that another process has open in the wrong way (a second subhub, a virus scanner): try again for a moment. */
function patient(f, ms) { for (const end = Date.now() + ms; ; nap(20)) try { return f(); } catch (e) { if (!WIN || Date.now() > end || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; } }
const read = (f) => patient(() => fs.readFileSync(f, "utf8"), 500), rename = (from, to) => patient(() => fs.renameSync(from, to), 2000);
const readJSON = (f) => { try { return JSON.parse(read(f).replace(/^\uFEFF/, "")); } catch { return null; } };   // some Windows editors save a byte order mark
/** Removes a folder of SubHub's own that a sub worked in or wrote to. Windows keeps one that a process still has open: try for a few seconds, then leave it rather than fail. */
const rmDir = (d) => { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {} };
const writeJSON = (f, o, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${process.pid}.t`; fs.writeFileSync(t, JSON.stringify(o, null, 2) + "\n"); if (mode !== undefined) fs.chmodSync(t, mode); rename(t, f); };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const expand = (p) => p.replace(/^~(?=$|[\\/])/, HOME).replace(/\$\{?HOME\}?|\$env:USERPROFILE|%USERPROFILE%/gi, HOME);
const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;
const pexist = (p) => fs.existsSync(p);
/** Writes all of it to stdout before returning. console.log to a pipe finishes later, so process.exit right after it cuts anything over 64 KB. */
function emit(text) {
  if (WIN && tty.isatty(1)) return console.log(text);   // the console would read the bytes in its own code page
  const b = Buffer.from(text + "\n");
  for (let at = 0; at < b.length;) {
    try { at += fs.writeSync(1, b, at); } catch (e) {
      if (e.code === "EPIPE" || e.code === "EOF") return;   // the reader has gone
      if (e.code !== "EAGAIN") throw e;
      nap(5);   // the pipe is full: give the reader a moment
    }
  }
}
// The plugin folder this file came with. The installed engine (~/.subhub/bin) has none next to it, so `subhub install` keeps
// a copy in ~/.subhub/plugin, laid out like the repo, for connecting agents later.
const KEPT = path.join(SH, "plugin"), INSTALLED = real(path.dirname(SELF)) === real(BIN);
const SRC = INSTALLED ? path.join(KEPT, "plugins", "subhub") : path.resolve(path.dirname(SELF), "..");

/** Finds a CLI on PATH and in the usual install folders (PATHEXT on Windows). */
function which(name) {
  const exts = WIN ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").toLowerCase().split(";") : [""];
  const extra = WIN
    ? [path.join(HOME, ".local", "bin"), path.join(process.env.APPDATA || "", "npm"), path.join(process.env.LOCALAPPDATA || "", "Programs", "Ollama"), path.join(process.env.LOCALAPPDATA || "", "Programs")]
    : [path.join(HOME, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/Applications/Ollama.app/Contents/Resources"];
  for (const dir of [...extra, ...(process.env.PATH || "").split(path.delimiter)]) {
    if (!dir) continue;
    for (const e of exts) { const f = path.join(dir, name + e); if (isFile(f)) return f; }
  }
  return MAC ? bundled(name) : null;
}
/** The copy of a CLI that a desktop app carries (macOS), for people who only have the app. Not when HOME is moved, as tests do: the real CLI would then ask for a keychain that isn't there. */
function bundled(name) {
  const apps = process.env.SUBHUB_APPS || (HOME === os.userInfo().homedir ? "/Applications" : ""); if (!apps) return null;
  if (name === "codex") return ["ChatGPT.app/Contents/Resources/codex-cli/bin/codex", "Codex.app/Contents/Resources/codex"].map((f) => path.join(apps, f)).find(isFile) || null;
  if (name !== "claude") return null;
  const dir = path.join(HOME, "Library", "Application Support", "Claude", "claude-code"), sub = (d) => { try { return fs.readdirSync(d).map((f) => path.join(d, f)); } catch { return []; } };
  const all = sub(dir).filter((v) => /^\d/.test(path.basename(v))).sort((a, b) => path.basename(b).localeCompare(path.basename(a), "en", { numeric: true }));
  for (const v of all) for (const d of [v, ...sub(v)]) { const f = path.join(d, "claude.app", "Contents", "MacOS", "claude"); if (isFile(f)) return f; }
  return null;
}
const BINARY = { claude: "claude", codex: "codex", cursor: "cursor-agent", gemini: "agy", ollama: "ollama" };
const binFor = (p) => which(BINARY[p]);

/** A Windows .cmd/.bat shim (npm installs these) runs through cmd.exe, which needs its own escaping
 * (the same rules as the cross-spawn package). cmd.exe can't pass line breaks: see shimSafe(). */
const isShim = (cmd) => WIN && /\.(cmd|bat)$/i.test(cmd);
const META = /([()\][%!^"`<>&|;, *?])/g;
function escArg(a) {
  a = String(a); a = a.replace(/\\+/g, (m, i) => (/^("|$)/.test(a.slice(i + m.length, i + m.length + 1)) ? m + m : m)).replace(/"/g, '\\"');   // backslashes count double before a quote and at the end
  return `"${a}"`.replace(META, "^$1").replace(META, "^$1");   // twice: the shim parses its arguments again
}
function prep(cmd, args) {
  if (isShim(cmd)) return { cmd: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${[cmd.replace(META, "^$1"), ...args.map(escArg)].join(" ")}"`], opts: { windowsVerbatimArguments: true } };
  return { cmd, args, opts: {} };
}
/** Windows: a timeout ends only cmd.exe, not the program it started. Ends what that cmd.exe left behind (started since, as Windows uses process ids again). */
function sweep(r, since) {
  if (WIN && r.error?.code === "ETIMEDOUT" && r.pid) spawnSync("powershell", ["-NoProfile", "-Command", `$t = [DateTimeOffset]::FromUnixTimeMilliseconds(${since}).LocalDateTime; Get-CimInstance Win32_Process -Filter 'ParentProcessId=${r.pid}' | Where-Object { $_.CreationDate -ge $t } | ForEach-Object { taskkill /pid $_.ProcessId /T /F }`], { windowsHide: true, timeout: 20000, stdio: "ignore" });
  return r;
}
/** Runs a command and waits (for short checks). */
function run(cmd, args, { env, input, timeout = 30000, cwd } = {}) {
  const p = prep(cmd, args), t0 = Date.now();
  const r = spawnSync(p.cmd, p.args, { ...p.opts, env: env || process.env, input, timeout, cwd, encoding: "utf8", windowsHide: true, maxBuffer: 64 << 20 }); if (isShim(cmd)) sweep(r, t0);
  return { code: r.status ?? -1, out: r.stdout || "", err: r.stderr || "" };
}
/** The same, but others can run meanwhile. It never rejects. */
function start(cmd, args, { env, timeout = 30000, cwd, detached = false } = {}) {
  return new Promise((done) => {
    const p = prep(cmd, args), said = { out: "", err: "" }; let c;
    const end = (code) => { clearTimeout(t); done({ code, ...said }); }, stop = () => { killTree(c.pid); c.stdout.destroy(); c.stderr.destroy(); c.unref(); end(-1); }, t = setTimeout(stop, timeout);
    try { c = spawn(p.cmd, p.args, { ...p.opts, env: env || process.env, cwd, detached, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }); } catch { return end(-1); }
    for (const [k, s] of [["out", c.stdout], ["err", c.stderr]]) { s?.setEncoding("utf8"); s?.on("data", (d) => { said[k] += d; if (said[k].length > 64 << 20) stop(); }); }
    c.on("error", () => end(-1)); c.on("close", (code) => end(code ?? -1));
  });
}
/** Starts this file again on its own, for work nobody has to wait for. */
const aside = (...args) => { try { spawn(process.execPath, [SELF, ...args], { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref(); } catch {} };
/** Whether a saved model list is there. One older than 6 hours is read again on the side; its new time keeps others from doing the same, and a failed read from coming back at every look. */
function listed(f, sub) {
  let age; try { age = Date.now() - fs.statSync(f).mtimeMs; } catch { return false; }
  if (age > 21600000 && sub) { try { fs.utimesSync(f, new Date(), new Date()); } catch {} aside("_models", sub); }
  return true;
}
/** One subhub at a time, for the short moment f takes: read a file, change it, write it. A lock left behind by a crash counts for 5 seconds. Never inside itself. */
function alone(f) {
  const l = path.join(SH, "lock"), end = Date.now() + 6000; let mine = false;
  while (!mine && Date.now() < end) try { fs.mkdirSync(l); mine = true; } catch (e) {
    if (e.code !== "EEXIST" && !(WIN && e.code === "EPERM")) break;   // Windows says EPERM while the last one is being removed
    try { if (Date.now() - fs.statSync(l).mtimeMs > 5000) fs.rmdirSync(l); } catch {} nap(10);
  }
  try { return f(); } finally { if (mine) try { fs.rmdirSync(l); } catch {} }
}
/** The environment for a provider's account folder (claude: CLAUDE_CONFIG_DIR, codex: CODEX_HOME). */
function envFor(provider, dir, base = process.env) {
  const env = { ...base };
  const key = provider === "claude" ? "CLAUDE_CONFIG_DIR" : provider === "codex" ? "CODEX_HOME" : null;
  if (key) { if (dir) env[key] = dir; else delete env[key]; }
  if (provider === "codex") { delete env.CODEX_API_KEY; delete env.OPENAI_API_KEY; delete env.CODEX_ACCESS_TOKEN; }
  // A second Antigravity account: agy keeps one sign-in in the system keyring, shared by every folder. With an SSH
  // session in its environment it uses file-based token storage instead ("Using file-based token storage because SSH
  // session detected"), and --gemini_dir puts that file in the account's own folder. The default account keeps the keyring.
  // agy 1.5.16+ tries the keyring first unless AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set, so set both (the SSH one for
  // older versions). Without it a folder account silently runs as the keyring's account.
  if (provider === "gemini") { if (dir) { env.SSH_CONNECTION ||= "127.0.0.1 0 127.0.0.1 0"; env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1"; } else delete env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE; }
  if (!WIN) { env.USER ||= os.userInfo().username; env.LOGNAME ||= env.USER; }   // Claude reads its Keychain item by user name
  return env;
}

// ---------------------------------------------------------------- what each provider is for (shown to agents)
const USE_FOR = {
  claude: "Claude Code on its own usage limit: big side tasks, or when another account is near its limit",
  codex: "Second-opinion code review, debugging",
  cursor: "Coding with the models on the Cursor plan",
  gemini: "Huge context, PDFs and images, web research",
  ollama: "Private data, bulk work, free; local or Ollama cloud models",
};
const LIMITS = {
  claude: "Full Claude Code agent (files, shell, web, its account's skills and MCP servers). Same model family as Claude callers",
  codex: "Full Codex agent (files, shell, network), no sandbox. OpenAI models: a real second opinion",
  cursor: "Full Cursor agent (files, shell, its MCP servers), no sandbox. Models from the Cursor plan",
  gemini: "Full Antigravity agent (files, shell, web), every permission auto-approved. Google models: a real second opinion",
  ollama: "Depends on the model (see Models). With tools it's a full agent (files, shell; web search with OLLAMA_API_KEY); with vision it reads image files named in the brief; audio models get .wav files transcribed; without tools it answers from the brief only. Only while Ollama runs: never start it",
};

// ---------------------------------------------------------------- who an account is
async function claudeWho(bin, dir) {
  const r = await start(bin, ["auth", "status"], { env: envFor("claude", dir) });
  let j; try { j = JSON.parse(r.out); } catch { return null; }
  if (!j.email) return null;
  const t = (j.subscriptionType || "").toLowerCase();
  return { email: j.email.toLowerCase(), org: j.orgId || "", label: ["team", "enterprise"].includes(t) ? `Claude ${cap(t)} · ${j.orgName || ""}` : `Claude ${cap(t)}`.trim() };
}
function codexWho(home) {
  const tokens = readJSON(path.join(home, "auth.json"))?.tokens, tok = tokens?.id_token;
  if (!tok) return null;
  try {
    const c = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString());
    const auth = c["https://api.openai.com/auth"], plan = auth?.chatgpt_plan_type || "";
    const id = tokens.account_id || auth?.chatgpt_account_id;
    return c.email ? { email: c.email.toLowerCase(), org: id ? `account:${id}` : plan || "personal", plan, label: `ChatGPT ${cap(plan)}`.trim() } : null;
  } catch { return null; }
}
function sameAccount(sub, who) {
  if (!who || sub.email !== who.email) return false;
  if (sub.org === who.org) return true;
  // Older Codex entries used the plan as the pin. Allow personal plan upgrades, but never replace a known workspace ID.
  if (sub.provider !== "codex" || sub.org?.startsWith("account:")) return false;
  const personal = (plan) => ["free", "go", "plus", "pro"].includes(plan);
  return sub.org === (who.plan || "personal") || (personal(sub.org) && personal(who.plan));
}
// An unavailable legacy sign-in can't identify a new workspace just by its plan.
const duplicateAccount = (s, w) => sameAccount(s, w) &&
  !(s.provider === "codex" && s.state !== "ok" && w.org.startsWith("account:") && s.org !== w.org);
async function cursorWho(bin) {
  const out = (await start(bin, ["status"])).out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  const e = out.match(/Logged in as\s+(\S+)/)?.[1]; if (!e) return null;
  const team = out.match(/^Team:\s*(.*?)\s*\(id/m)?.[1];
  // the model list takes up to a minute: waited for only when it's missing (subhub update always re-reads it)
  const name = loadReg().subs.find((x) => x.provider === "cursor")?.name, f = path.join(CACHE, "cursor-models.txt");
  if (!listed(f, name && isOn(name) ? name : "")) await listCursorModels(bin);
  return { email: e.toLowerCase(), org: team || "personal", label: "Cursor" + (team ? ` · ${team}` : "") };
}
async function listCursorModels(bin) {
  const r = await start(bin, ["--list-models"], { timeout: 60000 }), models = r.out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\u200b/g, "");
  if (r.code === 0 && / - /.test(models)) fs.writeFileSync(path.join(CACHE, "cursor-models.txt"), models);
}
/** agy's own flag for an account folder (`agy models` doesn't take it: models come from ACP there). */
const agyDir = (dir) => (dir ? ["--gemini_dir", dir] : []);
const geminiModelsFile = (dir) => path.join(CACHE, dir ? `gemini-models-${path.basename(dir)}.txt` : "gemini-models.txt");
/** A folder account's models, from `agy acp` (session/new returns them; no prompt is sent). "id\tname" lines like `agy models`. */
async function agyAcpModels(bin, dir) {
  const p = prep(bin, ["acp", ...agyDir(dir).map((x) => x.replace("_", "-")), "--app-data-dir", "antigravity-cli"]);
  const js = `const {spawn,spawnSync}=require("child_process");const [cmd,args,opts]=JSON.parse(process.argv[1]);const c=spawn(cmd,args,opts);let b="",i=0;const P={};
const end=(x)=>{if(process.platform==="win32")spawnSync("taskkill",["/pid",String(c.pid),"/T","/F"],{windowsHide:true});else c.kill();process.exit(x)};
const q=(m,p)=>new Promise(r=>{const k=++i;P[k]=r;c.stdin.write(JSON.stringify({jsonrpc:"2.0",id:k,method:m,params:p})+"\\n")});
c.stdout.on("data",d=>{b+=d;let k;while((k=b.indexOf("\\n"))>=0){const l=b.slice(0,k);b=b.slice(k+1);try{const m=JSON.parse(l);if(m.id&&P[m.id]){P[m.id](m);delete P[m.id]}}catch{}}});
setTimeout(()=>end(2),45000);
(async()=>{await q("initialize",{protocolVersion:1,clientInfo:{name:"subhub",version:"0"},clientCapabilities:{}});const s=await q("session/new",{cwd:process.cwd(),mcpServers:[]});
if(s.error){console.log("ERROR "+(s.error.message||""));end(1)}console.log("SID "+s.result.sessionId);for(const m of s.result?.models?.availableModels||[])console.log(m.modelId+"\\t"+m.name);
await Promise.race([q("session/close",{sessionId:s.result.sessionId}),new Promise(r=>setTimeout(r,3000))]);end(0)})();`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "subhub-acp-"));
  try {
    const r = await start(process.execPath, ["-e", js, JSON.stringify([p.cmd, p.args, { ...p.opts, stdio: ["pipe", "pipe", "ignore"], cwd: dir, windowsHide: true }])], { env: envFor("gemini", dir), timeout: 60000, cwd: tmp });
    const sid = (r.out.match(/^SID ([\w-]+)$/m) || [])[1];   // the empty session SubHub opened to read the list: remove its record
    if (sid) for (const f of ls(path.join(dir, "antigravity-cli", "conversations"))) if (f.startsWith(sid + ".db")) rmDir(path.join(dir, "antigravity-cli", "conversations", f));
    return { ...r, out: r.out.replace(/^SID .*\n?/m, "") };
  } finally { rmDir(tmp); }
}
/** A folder account is signed in when agy saved a sign-in file there (how its runs sign in, too). */
const agySignedIn = (dir) => ls(path.join(dir, "antigravity-cli")).some((f) => /token|oauth|cred/i.test(f) && !isDir(path.join(dir, "antigravity-cli", f)));
async function geminiWho(bin, dir = "", models = false) {
  if (dir) {   // signed in = its sign-in file; the model list (ACP) is waited for only when it's missing or asked for
    if (!agySignedIn(dir)) return null;
    if (models || !listed(geminiModelsFile(dir), loadReg().subs.find((x) => x.provider === "gemini" && x.dir === dir)?.name)) { const r = await agyAcpModels(bin, dir); if (r.code === 0 && r.out.includes("\t")) fs.writeFileSync(geminiModelsFile(dir), r.out); }
  } else {
    const r = await start(bin, ["models"], { timeout: 60000 });
    if (r.code !== 0 || !r.out.includes("\t")) return null;
    fs.writeFileSync(geminiModelsFile(dir), r.out);
  }
  let email = "google account";
  const logs = path.join(dir || path.join(HOME, ".gemini"), "antigravity-cli", "log");
  try {
    const files = fs.readdirSync(logs).map((f) => path.join(logs, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const f of files.slice(0, 20)) {
      const m = [...fs.readFileSync(f, "utf8").matchAll(/applyAuthResult: email=([^,\s]+)/g)].pop();
      if (m) { email = m[1].toLowerCase(); break; }
    }
  } catch {}
  return { email, org: "google", label: "Google account" };
}

// Folders that may hold a sign-in: ~/.claude-*, SubHub's own, and CLAUDE_CONFIG_DIR / CODEX_HOME in shell profiles.
const PROFILES = [".zshrc", ".zprofile", ".zshenv", ".bashrc", ".bash_profile", ".profile", ".aliases", ".zsh_aliases",
  path.join("Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1"), path.join("Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1")];
function profileDirs(varName) {
  const out = [];
  for (const rc of PROFILES) {
    let text; try { text = fs.readFileSync(path.join(HOME, rc), "utf8"); } catch { continue; }
    for (const m of text.matchAll(new RegExp(`${varName}\\s*=\\s*["']?([^"'\\s;)]+)`, "g"))) { const d = expand(m[1]); if (isDir(d)) out.push(d); }
  }
  if (process.env[varName] && isDir(process.env[varName])) out.push(process.env[varName]);
  return out;
}
function claudeDirs() {
  const out = [];
  for (const f of fs.readdirSync(HOME)) if (f.startsWith(".claude-") && isDir(path.join(HOME, f))) out.push(path.join(HOME, f));
  const acc = path.join(SH, "accounts");
  if (isDir(acc)) for (const f of fs.readdirSync(acc)) if (f.startsWith("claude") && isDir(path.join(acc, f))) out.push(path.join(acc, f));
  out.push(...profileDirs("CLAUDE_CONFIG_DIR"));
  const def = real(path.join(HOME, ".claude"));
  return [...new Set(out.map(real))].filter((d) => d !== def);
}
const ACCOUNTS = path.join(SH, "accounts");
const accountDirs = (pattern) => ls(ACCOUNTS).filter((f) => pattern.test(f)).map((f) => path.join(ACCOUNTS, f)).filter(isDir).map(real);
const geminiDirs = () => accountDirs(/^gemini-\d+$/);
const defaultCodex = path.join(HOME, ".codex");
function codexDirs() {
  const dirs = new Set([...profileDirs("CODEX_HOME").map(real), ...accountDirs(/^codex-\d+$/)]);
  dirs.delete(real(defaultCodex));
  return ["", ...dirs];
}

// ---------------------------------------------------------------- registry: each sub, its pin (email|org) and state
// state: ok | signedout | changed:<email> | stopped (Ollama not running)
// health (signed in is not the same as working): { state: working|limit|nocredits|noauth|failing, reason, checked, resets, via }
function loadReg() {
  const r = readJSON(REG); if (r?.subs) return r;
  const tsv = path.join(SH, "registry.tsv"), subs = [];   // from the shell version
  try {
    for (const l of fs.readFileSync(tsv, "utf8").split("\n").filter(Boolean)) {
      const [name, provider, dir, email, org, label, state] = l.split("\t");
      subs.push({ name, provider, dir, email, org, label, state });
    }
  } catch {}
  return { subs, refreshed: 0 };
}
const saveReg = (r) => writeJSON(REG, r);
const ignored = () => { try { return fs.readFileSync(IGN, "utf8").split("\n").filter(Boolean); } catch { return []; } };
const nextNumber = (reg, p) => 1 + Math.max(0, ...reg.subs.filter((s) => s.provider === p).map((s) => +s.name.split("-").pop() || 0));
const nextName = (reg, p) => `${p}-${nextNumber(reg, p)}`;
const changedSignIn = (s) => s.provider === "codex" && s.state.slice(8) === s.email
  ? `ChatGPT workspace changed for ${s.email}` : `signed in as ${s.state.slice(8)} instead of ${s.email}`;
const sortSubs = (reg) => reg.subs.sort((a, b) => PROVIDERS.indexOf(a.provider) - PROVIDERS.indexOf(b.provider) || (+a.name.split("-").pop()) - (+b.name.split("-").pop()));

/** Over SSH a Mac may keep its keychain locked. An account whose sign-in is in there then looks signed out without being so: it's left as last seen, and not used. */
const sealed = (s) => !!process.env.SUBHUB_LOCKED && (["claude", "cursor"].includes(s.provider) || (s.provider === "gemini" && !s.dir));
const SEALED = "this Mac's keychain is locked for SSH, and its sign-in is in there";
async function refresh() {
  const reg = loadReg(), ign = ignored(), were = reg.subs.map((s) => s.name);
  const accts = real(ACCOUNTS);
  // Forget managed folders that disappeared before checking for duplicate accounts.
  reg.subs = reg.subs.filter((s) => !(["gemini", "codex"].includes(s.provider) && s.dir && path.dirname(s.dir) === accts && !pexist(s.dir)));
  const track = (p, dir, w) => {
    if (ign.includes(`${p}:${dir}`)) return;
    const old = reg.subs.find((s) => s.provider === p && s.dir === dir);
    if (old) {
      if (!w) old.state = "signedout";
      else if (!sameAccount(old, w)) old.state = `changed:${w.email}`;
      else { if (old.state !== "ok" && old.health?.state === "noauth") delete old.health; Object.assign(old, { org: w.org, label: w.label, state: "ok" }); }   // signed in again: try it again
    } else if (w && !reg.subs.some((s) => s.provider === p && duplicateAccount(s, w))) {
      const folder = path.basename(dir);
      const useFolder = p === "codex" && path.dirname(dir) === accts && /^codex-\d+$/.test(folder) && !reg.subs.some((s) => s.name === folder);
      reg.subs.push({ name: useFolder ? folder : nextName(reg, p), provider: p, dir, email: w.email, org: w.org, label: w.label, state: "ok" });
    }
  };
  // A CLI takes a second or more to say who is signed in, so all are asked at once. Their answers are used in this order, which decides the names.
  const asked = [], ask = (p, dirs, who) => { const b = binFor(p); if (b) for (const d of dirs().filter((d) => !sealed({ provider: p, dir: d }))) asked.push((async () => [p, d, await who(b, d)])()); };
  ask("claude", () => ["", ...claudeDirs()], claudeWho);
  ask("codex", codexDirs, (_, d) => codexWho(d || defaultCodex));
  ask("cursor", () => [""], cursorWho);
  ask("gemini", () => ["", ...geminiDirs()], geminiWho);
  const local = binFor("ollama") || process.env.OLLAMA_HOST || reg.subs.some((s) => s.provider === "ollama"), [models, ...who] = await Promise.all([local ? ollamaModels() : null, ...asked]);
  for (const w of who) track(...w);
  if (local) {
    let o = reg.subs.find((s) => s.provider === "ollama");
    if (models) {
      writeJSON(path.join(CACHE, "ollama-models.json"), models);
      const where = /127\.0\.0\.1|localhost/.test(ollamaHost()) ? "this computer" : ollamaHost();
      if (!o) reg.subs.push(o = { name: nextName(reg, "ollama"), provider: "ollama", dir: "", org: "local" });
      Object.assign(o, { email: where, label: "Ollama", state: "ok" });
    } else if (o) o.state = "stopped";
  }
  const now = loadReg().subs, gone = were.filter((n) => !now.some((s) => s.name === n));   // the CLI checks above take seconds: what changed meanwhile wins
  reg.subs = reg.subs.filter((s) => !gone.includes(s.name)).concat(now.filter((s) => !were.includes(s.name) && !reg.subs.some((x) => x.name === s.name || (x.provider === s.provider && x.dir === s.dir))));
  for (const s of now) {   // and so does the health an ask recorded
    const o = reg.subs.find((x) => x.name === s.name);
    if (o && s.health && (!o.health || s.health.checked > o.health.checked)) o.health = s.health;
  }
  sortSubs(reg); reg.refreshed = Date.now(); saveReg(reg); syncAgents();
  return reg;
}
async function fresh(force) {
  const reg = loadReg();
  if (force || !reg.subs.length || Date.now() - (reg.refreshed || 0) > 120000) return refresh();
  syncAgents(); return reg;
}

// ---------------------------------------------------------------- settings (~/.subhub/config.json)
/** What is wrong with the user's settings file, or "". */
const cfgProblem = () => { const c = readJSON(CFG), t = c && typeof c === "object" && !Array.isArray(c) ? "" : (readText(CFG) || "").trim(); return t ? `${tilde(CFG)} isn't valid JSON, so SubHub can't read your settings (which subs are off, notes, order). Fix that file, or delete it to start over` : ""; };
/** The user's settings. strict, for whatever acts on them or saves them: stops when the file can't be read, so nothing in it is lost. */
function cfg(strict) { const bad = cfgProblem(); if (bad && strict) die(1, `${bad}. Nothing was changed.`); return (!bad && readJSON(CFG)) || { subs: {}, order: [] }; }
function pref(name, key) { const v = cfg().subs?.[name]?.[key]; return key === "model" && v === "default" ? "" : (v ?? ""); }
const isOn = (name) => cfg().subs?.[name]?.on !== false;
const ranked = (reg) => [...new Set([...(cfg().order || []), ...reg.subs.map((s) => s.name)])].map((n) => reg.subs.find((s) => s.name === n)).filter(Boolean);

// ---------------------------------------------------------------- health: which signed-in subs can actually do work
// Learned from every real ask (free), and refreshed only by `subhub check`, `subhub list --refresh` and `subhub install --check`,
// which run free CLI checks first and one tiny test prompt only where those can't prove the sub works.
// Colours and bars are for a person at a terminal. Agents, files and pipes get plain text.
let inkOn; const ink = () => (inkOn ??= !!process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== "dumb" && !callerHarness());
const paint = (code, s) => (ink() && s ? `\x1b[${code}m${s}\x1b[0m` : s), BOLD = 1, DIM = 2, RED = 31, GREEN = 32, YELLOW = 33;
const heat = (used) => (used >= 85 ? RED : used >= 60 ? YELLOW : GREEN);
const bar = (used) => { const n = used > 0 ? Math.max(1, Math.round(used / 10)) : 0; return paint(heat(used), "█".repeat(n)) + paint(DIM, "░".repeat(10 - n)); };
const HEALTH_INK = { working: GREEN, limit: YELLOW, nocredits: YELLOW, noauth: RED, failing: RED, signedout: RED, changed: RED, off: DIM, you: DIM, stopped: DIM };
const HEALTH_WORDS = { working: "working", limit: "at its usage limit", nocredits: "out of credits or no plan", noauth: "not authorised for headless runs", failing: "failing", unknown: "unknown" };
const RETRY = { limit: 3600000, failing: 1800000 };   // a limit with no reset time, or an unrecognised failure, counts as unknown again after this
/** A sub's health now: a limit (or used-up credits) whose reset time has passed, or an old failure, is unknown again, so it gets tried. */
function healthOf(s, now = Date.now()) {
  const h = s?.health; if (!h || !HEALTH_WORDS[h.state] || h.state === "unknown") return { state: "unknown", reason: "", checked: h?.checked || 0, resets: null };
  const until = h.state === "limit" ? h.resets || h.checked + RETRY.limit : h.state === "failing" ? h.checked + RETRY.failing : h.state === "nocredits" ? h.resets || 0 : 0;
  if (until && until <= now) return { ...h, state: "unknown", was: h.state, resets: null, reason: h.state === "failing" ? `failed at ${when(h.checked)}; not tried since` : `its limit reset at ${when(until)}; not tried since` };
  return h;
}
const usable = (h) => h.state === "working" || h.state === "unknown";
/** Known not to work right now, so `subhub ask` fails fast (exit 9) instead of starting the CLI. */
const blocked = (h, now = Date.now()) => h.state === "nocredits" || (h.state === "limit" && !!h.resets && h.resets > now);
const when = (ms) => { const d = new Date(ms), hm = d.toTimeString().slice(0, 5); return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${hm}`; };
const healthLine = (h) => `${HEALTH_WORDS[h.state]}${h.resets && h.state !== "unknown" ? ` until ${when(h.resets)}` : ""}${h.reason ? `: ${clip(h.reason, 110)}` : ""}`;
const mkHealth = (h, via) => ({ state: h.state, reason: clip(h.reason || "", 200), checked: Date.now(), resets: h.resets || null, via });
function setHealth(name, h, via) {
  if (h.state === "unknown") return;
  alone(() => { const reg = loadReg(), s = reg.subs.find((x) => x.name === name); if (s) { s.health = mkHealth(h, via); saveReg(reg); } });
}

// Each CLI's own wording for "can't work right now", as [state, pattern]; the first match wins, provider rows before the common ones.
// Sources: vendor docs and issue trackers (README, "Which subs actually work"). Loose and case-insensitive on purpose; add rows here.
const HEALTH_PATTERNS = {
  claude: [["limit", /usage limit reached|hit your ([\w-]+ )?limit|(session|weekly|5-hour|opus|sonnet) limit reached|out of extra usage|limit will reset|rate_limit_error/i],
    ["nocredits", /credit balance is too low|extra usage (is )?(disabled|not enabled|off)|no active subscription|subscription (has )?(expired|ended|lapsed|been cancell?ed|inactive)/i],
    ["noauth", /not logged in|please run \/login|invalid api key|oauth token (has )?(expired|been revoked|revoked)|authentication_error|invalid bearer token/i]],
  codex: [["limit", /hit your usage limit|usage ?limit ?(reached|exceeded)|usageLimitExceeded|exceeded the rate limit|rate limit reached/i],
    ["nocredits", /insufficient_quota|exceeded your current quota|check your plan and billing|upgrade to \w+ to continue|no credits (left|remaining)/i],
    ["noauth", /not logged in|codex login|token could not be refreshed|refresh token|401 unauthorized|unauthorized|sign in again/i]],
  cursor: [["noauth", /authentication required|stored authentication is invalid|authentication error|not (logged|signed) in|(agent|cursor-agent) login|please log ?in|change your role|role does not have access|ask your team admin/i],   // last three: a team seat without agent access (ActionRequiredError)
    ["limit", /hit your usage limit|usage limit|usage_limit_exceeded|rate limit/i],
    ["nocredits", /out of (credits|usage|requests)|on-demand usage (is )?(required|disabled|off)|upgrade to (pro|ultra|business)|subscription (has )?(expired|ended|inactive)/i]],
  gemini: [["failing", /model_capacity_exhausted|no capacity available|high demand/i],
    ["limit", /exhausted your capacity|quota will reset|individual quota reached|quota (exceeded|exhausted)|resource_exhausted|rate limit|\b429\b/i],
    ["noauth", /unauthenticated|not (signed|logged) in|sign in (again|to continue)|login required|permission_denied/i],
    ["nocredits", /no (active )?(subscription|plan)|subscription (has )?(expired|ended)|requires a (paid )?(plan|subscription)/i]],
  ollama: [["nocredits", /requires a subscription|upgrade (your plan|to)|\b403\b|insufficient balance/i],
    ["limit", /usage limit|rate limit|\b429\b|too many requests/i],
    ["noauth", /\b401\b|unauthori[sz]ed|ollama signin/i]],
  common: [["nocredits", /payment required|\b402\b|insufficient (credits|funds|balance)|out of credits|billing/i],
    ["limit", /usage limit|rate[ _-]?limit|too many requests|quota/i],
    ["noauth", /unauthori[sz]ed|authentication (required|failed)|not (logged|signed) in|log ?in again/i]],
};
// An answer (exit 0) that is only one of these is a limit message, not an answer (some CLIs print it as the reply).
const LIMIT_REPLY = /usage limit reached|hit your (\w+ )?(usage )?limit|out of extra usage|exhausted your capacity|quota will reset/i;
const MON = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
/** Minutes a time zone is ahead of UTC at a moment, or null for an unknown zone. */
function tzOffset(tz, at) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(at).filter((x) => x.type !== "literal").map((x) => [x.type, +x.value]));
    return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(at / 1000) * 1000) / 60000);
  } catch { return null; }
}
/** The reset time a limit message names: an epoch ("limit reached|1717300000"), an ISO time, "in 2 hours 5 minutes" / "after 2h30m",
 * or a wall-clock time ("resets 9:40pm (Europe/London)", "try again at Apr 30th, 2026 11:21 AM"). null if none. */
function parseReset(text, now = Date.now()) {
  const t = String(text || "");
  let m = t.match(/limit reached\|(\d{10,13})/i) || t.match(/"?resets?_?at"?\s*[:=]\s*"?(\d{10,13})\b/i);
  if (m) return +m[1] < 1e12 ? +m[1] * 1000 : +m[1];
  m = t.match(/(?:resets?|retry|try again|until)\D{0,20}(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))/i);
  if (m && Date.parse(m[1]) > now) return Date.parse(m[1]);
  m = t.match(/(?:try again|resets?|retry|available again)\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])(?![a-z])[\s,]*(?:and\s+)?)+)/i);
  if (m) { let ms = 0; for (const [, n, u] of m[1].matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) ms += +n * { d: 86400, h: 3600, m: 60, s: 1 }[u.toLowerCase()] * 1000; if (ms) return now + Math.round(ms); }
  m = t.match(/(?:resets?(?:\s+at)?|try again at|until|available again at)\s+(?:on\s+)?(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:(\d{4}),?\s*)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*(?:\(([^)]+)\)|\b(UTC|GMT)\b)?/i);
  if (m && (m[5] || m[6])) {
    const pm = /^p/i.test(m[6] || ""), h = m[6] ? (+m[4] % 12) + (pm ? 12 : 0) : +m[4], mi = +(m[5] || 0);
    if (h > 23 || mi > 59 || (m[1] && MON.indexOf(m[1].toLowerCase()) < 0)) return null;
    const tz = m[7] || m[8], off = (tz && tzOffset(tz.trim(), now)) ?? -new Date(now).getTimezoneOffset();
    const wall = new Date(now + off * 60000);   // now on that zone's clock, read with getUTC*
    const y = m[3] ? +m[3] : wall.getUTCFullYear(), mo = m[1] ? MON.indexOf(m[1].toLowerCase()) : wall.getUTCMonth(), d = m[2] ? +m[2] : wall.getUTCDate();
    let at = Date.UTC(y, mo, d, h, mi) - off * 60000;
    if (!m[1] && at <= now) at += 86400000;
    else if (m[1] && !m[3] && at < now - 86400000) at = Date.UTC(y + 1, mo, d, h, mi) - off * 60000;
    return at;
  }
  return null;
}
const lineAt = (s, i) => clip(s.slice(s.lastIndexOf("\n", i) + 1, (s.indexOf("\n", i) + 1 || s.length + 1) - 1).replace(/^\d\d:\d\d:\d\d /, "").replace(/^(error|tool error): /i, ""), 160);
/** Health from one run's outcome: exit code, the answer, and the error text (stderr, error lines). probe: a test prompt that asked for PONG. */
function classify(p, { code, answer = "", text = "" }, probe = false) {
  const a = String(answer).trim(), rows = [...(HEALTH_PATTERNS[p] || []), ...HEALTH_PATTERNS.common];
  const hit = (s) => { for (const [state, re] of rows) { const m = re.exec(s); if (m) return { state, line: lineAt(s, m.index) }; } return null; };
  const as = (f, s) => ({ state: f.state, reason: f.line, resets: ["limit", "nocredits"].includes(f.state) ? parseReset(f.line) ?? parseReset(s) : null });
  if (code === 0 && a) {
    if (a.length < 300 && LIMIT_REPLY.test(a) && !(probe && /\bpong\b/i.test(a))) { const f = hit(a); if (f && f.state !== "failing") return as(f, a); }
    return { state: "working", reason: probe ? (/\bpong\b/i.test(a) ? "answered a test prompt" : `answered a test prompt (unexpected reply: ${clip(a, 60)})`) : "answered a task" };
  }
  const all = `${a}\n${text}`, f = hit(all);
  if (f) return as(f, all);
  if (code === 124) return { state: "failing", reason: "no answer before the time limit" };
  const last = String(text).split("\n").map((l) => l.replace(/^\d\d:\d\d:\d\d /, "").trim()).filter(Boolean).pop() || a.split("\n").pop();
  return { state: "failing", reason: clip(last || (code === 4 ? "empty answer" : `exit ${code}`), 160) };
}
/** What a finished job said, for classify(). */
function outcome(j) {
  const err = jtext(j.id, "stderr.log").trim().slice(-3000);
  // only what the CLI itself reports: the sub's own sentences and its tools' errors can hold words like "billing" or "401" too
  const prog = jtext(j.id, "progress.log").split("\n").filter((l) => /^\S+ (error: |API retry |couldn't start )/.test(l)).slice(-5).join("\n");
  return { code: j.code, answer: jtext(j.id, "answer.txt"), text: `${prog}\n${err}` };
}
/** Passive learning after every real ask: a normal answer marks the sub working, a limit/credits/auth failure marks it so. */
function learn(j, own) {   // own: the CLI's own last word, where that is known apart from what the sub said
  if (!j || j.probe || [12, 13, 124].includes(j.code)) return;   // stalled, stopped, out of time: says nothing about the account
  try { setHealth(j.sub, classify(j.provider, { ...outcome(j), ...(own === undefined ? {} : { answer: own }) }), "ask"); } catch {}
}

// ---------------------------------------------------------------- usage: how much of each limit window is used, and when it resets
// Kept in ~/.subhub/usage.json, apart from the registry, because the Claude Code status line writes it every few seconds.
// { "<sub>": { windows: { "<id>": { label, group, used (0-100), resets (ms), seen } }, seen, via, perJob } }
// Sources (all free, no prompt): Claude's `rate_limit_event` in every stream-json run, Claude Code's status line input
// (`rate_limits`, for the account a session runs on), `codex app-server` account/rateLimits/read, `agy -p /quota`.
// Cursor reports nothing; Ollama Cloud only says used up or not. A window whose reset time has passed counts as unused.
const USAGE = path.join(SH, "usage.json"), STATUS_TAP = path.join(SH, "statusline.json");
let usageCache = null;
const loadUsage = (fresh) => { if (fresh || !usageCache) usageCache = readJSON(USAGE) || {}; return usageCache; };
/** Records windows for a sub: [{ id, label, group?, used, resets }]. Returns true when anything changed. */
function noteUsage(name, wins, via, extra = {}) {
  wins = (wins || []).filter((w) => w && w.id && Number.isFinite(w.used));
  if (!name || (!wins.length && !Object.keys(extra).length)) return false;
  return alone(() => {
    const all = loadUsage(true), u = all[name] ||= { windows: {} }, now = Date.now();
    let changed = false;
    for (const w of wins) {
      const old = u.windows[w.id], nw = { label: w.label || w.id, group: w.group || "", used: Math.max(0, Math.round(w.used * 10) / 10), resets: w.resets || null, seen: now };
      if (!old || old.used !== nw.used || old.resets !== nw.resets) changed = true;
      u.windows[w.id] = nw;
    }
    for (const [k, v] of Object.entries(extra)) if (u[k] !== v) { u[k] = v; changed = true; }
    if (!changed && u.seen && now - u.seen < 60000) return false;   // nothing new: write at most once a minute
    Object.assign(u, { seen: now, via }); writeJSON(USAGE, all); return changed;
  });
}
const winLabel = (mins) => !mins ? "window" : mins >= 10080 ? "7d" : mins % 60 ? `${mins}m` : `${mins / 60}h`;
/** Claude stream-json rate_limit_info → windows. unifiedWindows: five_hour, seven_day, and per-model weekly ones. */
function claudeWindows(info) {
  const out = [], uw = info?.unifiedWindows && typeof info.unifiedWindows === "object" ? info.unifiedWindows : {};
  const name = (k) => k === "five_hour" ? "5h" : k === "seven_day" ? "7d" : k.replace(/^seven_day_/, "7d ").replace(/_/g, " ");
  for (const [k, w] of Object.entries(uw)) if (w && typeof w.utilization === "number") out.push({ id: name(k), label: name(k), used: w.utilization * 100, resets: w.resetsAt ? w.resetsAt * 1000 : null });
  if (!out.length && typeof info?.utilization === "number" && info.rateLimitType) out.push({ id: name(info.rateLimitType), label: name(info.rateLimitType), used: info.utilization * 100, resets: info.resetsAt ? info.resetsAt * 1000 : null });
  return out;
}
/** Claude Code status line input `rate_limits` → windows. */
function statuslineWindows(rl) {
  const out = [];
  for (const [k, id] of [["five_hour", "5h"], ["seven_day", "7d"], ["spend_limit", "spend"]]) {
    const w = rl?.[k]; if (w && typeof w.used_percentage === "number") out.push({ id, label: id === "spend" ? `spend${w.period ? " (" + w.period + ")" : ""}` : id, used: w.used_percentage, resets: w.resets_at ? w.resets_at * 1000 : null });
  }
  return out;
}
/** Codex rate-limit buckets (app-server camelCase or exec --json snake_case) → windows. */
function codexWindows(buckets) {
  const out = [];
  for (const b of buckets) {
    const lim = b.limitId || b.limit_id || b.limit_name || b.limitName || "codex", group = /^codex(_primary)?$/.test(lim) ? "" : lim;
    for (const k of ["primary", "secondary"]) {
      const w = b[k]; const used = w?.usedPercent ?? w?.used_percent; if (typeof used !== "number") continue;
      const mins = w.windowDurationMins ?? w.window_minutes, at = w.resetsAt ?? w.resets_at, l = winLabel(mins);
      out.push({ id: group ? `${group} ${l}` : l, label: group ? `${group} ${l}` : l, group, used, resets: at ? at * 1000 : null });
    }
  }
  return out;
}
/** Finds a `rate_limits` object anywhere in a Codex exec --json event. */
function findRateLimits(e, d = 0) {
  if (!e || typeof e !== "object" || d > 4) return null;
  if (e.rate_limits && typeof e.rate_limits === "object") return e.rate_limits;
  for (const v of Object.values(e)) { const r = findRateLimits(v, d + 1); if (r) return r; }
  return null;
}
/** Antigravity: `agy -p /quota --output-format json` (no turn, no tokens) → windows, per model group. */
function agyQuota(s) {
  return new Promise((resolve) => {
    const bin = binFor("gemini"); if (!bin) return resolve(null);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subhub-quota-")), p = prep(bin, [...agyDir(s.dir), "-p", "/quota", "--output-format", "json"]);
    let out = "", c; const end = (v) => { clearTimeout(t); if (c?.pid) killTree(c.pid); rmDir(dir); resolve(v); };
    const t = setTimeout(() => end(null), 30000);
    try { c = spawn(p.cmd, p.args, { ...p.opts, cwd: dir, env: envFor("gemini", s.dir), stdio: ["ignore", "pipe", "ignore"], windowsHide: true, detached: !WIN }); } catch { return end(null); }
    c.stdout.setEncoding("utf8"); c.stdout.on("data", (d) => (out += d)); c.on("error", () => end(null));
    c.on("close", () => {
      let j; try { j = JSON.parse(out.slice(out.indexOf("{"))); } catch { return end(null); }
      const groups = j?.command?.data?.groups; if (!Array.isArray(groups)) return end(null);
      const wins = [];
      groups.forEach((g, gi) => { for (const b of g.buckets || []) {
        if (b.disabled || typeof b.remaining_fraction !== "number") continue;
        const l = b.window === "weekly" ? "7d" : b.window || b.id, short = /gemini/i.test(g.name) ? "Gemini" : /claude|gpt/i.test(g.name) ? "Claude/GPT" : g.name;
        wins.push({ id: b.id || `${short} ${l}`, label: gi === 0 ? l : `${short} ${l}`, group: gi === 0 ? "" : short, used: (1 - b.remaining_fraction) * 100, resets: Date.parse(b.reset_time) || null });
      } });
      end(wins);
    });
  });
}
/** Reads every sub's usage that can be read for free (Codex, Antigravity). Claude comes from runs and the status line. */
async function readUsage(reg, names = []) {
  await Promise.all(reg.subs.filter((s) => (!names.length || names.includes(s.name)) && s.state === "ok" && isOn(s.name)).map(async (s) => {
    try {
      if (s.provider === "gemini") { const w = await agyQuota(s); if (w) noteUsage(s.name, w, "quota"); }
      else if (s.provider === "codex" && binFor("codex")) { const h = await codexLimits(binFor("codex"), s.dir); if (h?.usage) noteUsage(s.name, h.usage, "rate limits"); }
    } catch {}
  }));
}
/** Re-reads Codex and Antigravity usage when it's older than 10 minutes (free, a few seconds; agents read it to plan). */
async function refreshStaleUsage(reg, maxAge = 600000) {
  const now = Date.now(), all = loadUsage(true);
  const names = reg.subs.filter((s) => ["codex", "gemini"].includes(s.provider) && s.state === "ok" && isOn(s.name) && !(all[s.name]?.seen > now - maxAge)).map((s) => s.name);
  if (names.length) await readUsage(reg, names);
  loadUsage(true);
}
async function cmdUsage(args) {
  const reg = await fresh(false), now = Date.now();
  if (args.includes("--refresh")) { await readUsage(reg); loadUsage(true); } else await refreshStaleUsage(reg);
  const host = reg.subs.find((s) => isCaller(s)), run = runningJobs();
  const rows = reg.subs.map((s) => { const u = usageOf(s.name, now); return { name: s.name, provider: s.provider, account: s.email, on: isOn(s.name), you: s === host, running: run[s.name] || 0,
    windows: u?.wins || [], left: u?.left ?? null, seen: u?.seen || null, via: u?.via || null, perJob: u?.perJob || null, freeSlots: s === host ? null : slots(u, run[s.name] || 0), expiring: expiring(u, now) }; });
  if (args.includes("--json")) { console.log(JSON.stringify({ version: VERSION, now, host: host?.name || null, advice: hostAdvice(host, now), subs: rows })); return; }
  for (const r of rows) if (ink() && r.windows.length) {
    console.log(`${paint(BOLD, r.name.padEnd(10))} ${paint(DIM, [r.account, r.you && "you", !r.on && "off", r.seen && `${r.via}, ${ago(now - r.seen)} ago`].filter(Boolean).join(" · "))}`);
    for (const l of usageBars(usageOf(r.name, now), now)) console.log(`  ${l}`);
  } else console.log(`${paint(BOLD, r.name.padEnd(10))} ${(r.you ? "(you) " : r.on ? "" : "(off) ").padEnd(7)}${r.provider === "cursor" ? "Cursor doesn't report usage" : r.provider === "ollama" ? "Ollama doesn't report usage" : usageText(usageOf(r.name, now), now)}${r.seen ? `  [${r.via}, ${ago(now - r.seen)} ago]` : ""}`);
  const a = hostAdvice(host, now); if (a.text) console.log("\n" + a.text);
}
/** A sub's usage now: windows with passed reset times count as unused; `left` is the headroom of its main windows. */
function usageOf(name, now = Date.now()) {
  const u = loadUsage()[name]; if (!u?.windows) return null;
  const wins = Object.entries(u.windows).map(([id, w]) => {
    const reset = w.resets && w.resets <= now;
    return { id, label: w.label || id, group: w.group || "", used: reset ? 0 : Math.min(100, w.used), resets: reset ? null : w.resets, wasReset: !!reset, seen: w.seen };
  }).sort((a, b) => (a.group > b.group ? 1 : a.group < b.group ? -1 : 0) || (a.resets || Infinity) - (b.resets || Infinity));
  const main = wins.filter((w) => !w.group && w.id !== "spend");
  if (!main.length) return { wins, left: null, bind: null, seen: u.seen, via: u.via, perJob: u.perJob || null };
  const bind = main.reduce((a, b) => (100 - b.used < 100 - a.used || (b.used === a.used && (b.resets || Infinity) < (a.resets || Infinity)) ? b : a));
  return { wins, left: Math.max(0, 100 - bind.used), bind, five: main.find((w) => w.id === "5h") || null, seen: u.seen, via: u.via, perJob: u.perJob || null };
}
const inTime = (ms, now = Date.now()) => { const d = Math.max(0, ms - now); return d >= 172800000 ? `${Math.floor(d / 86400000)}d ${Math.floor(d / 3600000) % 24}h` : ago(d).replace(/ \d+s$/, "").replace(/^(\d+)m \d+s$/, "$1m"); };
/** One line per limit, with a bar: how a person at a terminal sees it. */
const usageBars = (u, now = Date.now()) => u.wins.map((w) => `${w.label.padEnd(Math.max(...u.wins.map((x) => x.label.length)))}  ${bar(w.used)} ${`${Math.round(w.used)}%`.padStart(4)}${paint(DIM, w.resets ? `  resets ${when(w.resets)} (in ${inTime(w.resets, now)})` : w.wasReset ? "  reset since" : "")}`);
const usageText = (u, now = Date.now()) => !u ? "not known yet" : u.wins.map((w) => `${w.label} ${Math.round(w.used)}% used${w.resets ? `, resets ${when(w.resets)} (in ${inTime(w.resets, now)})` : w.wasReset ? " (reset since)" : ""}`).join(" · ");
/** Running jobs per sub. */
function runningJobs() { const n = {}; for (const id of ls(JOBS)) { const j = jload(id); if (j && j.state === "running" && !j.probe) n[j.sub] = (n[j.sub] || 0) + 1; } return n; }
/** How many more jobs a sub can take in parallel now: learned cost per job where known, else a rule of thumb on its headroom. */
function slots(u, running = 0) {
  if (!u || u.left === null) return Math.max(0, 2 - running);
  let n;
  if (u.perJob > 0 && u.five) n = Math.floor((100 - u.five.used) / u.perJob);
  else n = u.left >= 70 ? 3 : u.left >= 40 ? 2 : u.left >= 10 ? 1 : 0;
  return Math.max(0, Math.min(n, u.left >= 5 ? 6 : 0) - running);
}
/** Headroom about to be lost: unused share of the binding window that resets within 2 hours. */
const expiring = (u, now = Date.now()) => !!(u?.bind?.resets && u.bind.resets - now <= 7200000 && u.left >= 30);
/** Sort key for ready subs: headroom that expires soon first, then most headroom; unknown usage after known. */
function usageRank(a, b, now = Date.now()) {
  const ua = usageOf(a.name, now), ub = usageOf(b.name, now), ka = ua?.left != null, kb = ub?.left != null;
  if (ka !== kb) return ka ? -1 : 1;
  if (!ka) return 0;
  const ea = expiring(ua, now), eb = expiring(ub, now);
  if (ea !== eb) return ea ? -1 : 1;
  if (ea) return ua.bind.resets - ub.bind.resets;   // both expiring: the one that resets first
  return ub.left - ua.left;
}
/** Advice for the account the calling agent runs on. mode: spend (it resets soon with room left: use it now),
 * save (near a limit: subs can take work off it), normal, unknown. Information for the agent, never an order. */
function hostAdvice(host, now = Date.now()) {
  if (!host) return { mode: "unknown", text: "" };
  const u = usageOf(host.name, now), who = `Your own account (${host.name}, ${host.email})`;
  if (!u || u.left === null) return { mode: "unknown", text: `${who}: usage not known yet. ` + (host.provider === "codex" ? "Run subhub usage to refresh it." : "The user can record it with subhub tracking on (Claude Pro and Max).") };
  const five = u.five, week = u.wins.find((w) => w.id === "7d" && !w.group);
  if ((five && five.used >= 85) || (week && week.used >= 90)) {
    const w = five && five.used >= 85 ? five : week;
    return { mode: "save", text: `${who} is at ${Math.round(w.used)}% of its ${w.label} limit${w.resets ? `, resets ${when(w.resets)} (in ${inTime(w.resets, now)})` : ""}. Subs can take work off it until then.` };
  }
  if (five?.resets && five.resets - now <= 4500000 && five.used <= 60 && (!week || week.used < 80))
    return { mode: "spend", text: `${who} has ${Math.round(100 - five.used)}% of its 5h window left and it resets ${when(five.resets)} (in ${inTime(five.resets, now)}); what's unused then is lost, so your own built-in sub-agents cost you little until then.` };
  return { mode: "normal", text: `${who}: ${usageText(u, now)}.` };
}
/** The "Usage and plan" section of subhub list: windows and resets per sub, parallel slots, whose headroom expires first. */
function planLines(reg, ready, now = Date.now()) {
  const out = ["", "## Usage and plan", "", "Use subs without being asked where one fits the task better than you do or can work next to you; do small steps yourself. Independent pieces can run in parallel across subs, up to each sub's free slots. Unused headroom is lost at its reset. `subhub usage` shows fresher numbers: they change as jobs run."];
  const host = reg.subs.find((s) => isCaller(s)), run = runningJobs();
  const adv = hostAdvice(host, now); if (adv.text) out.push("", adv.text);
  out.push("");
  let total = 0; const first = [];
  for (const s of ready) {
    if (s === host) continue;
    const u = usageOf(s.name, now), n = slots(u, run[s.name] || 0); total += n;
    if (expiring(u, now)) first.push(`${s.name} (${Math.round(u.left)}% unused, resets ${when(u.bind.resets)})`);
    const extra = [run[s.name] ? `${run[s.name]} running` : "", `${n} free slot${n === 1 ? "" : "s"}`, u?.perJob ? `about ${Math.round(u.perJob * 10) / 10}% of 5h per job` : ""].filter(Boolean).join(", ");
    out.push(`- **${s.name}**: ${s.provider === "cursor" ? "Cursor doesn't report usage" : s.provider === "ollama" ? "Ollama doesn't report usage (local models are free)" : usageText(u, now)}${u?.seen ? ` (seen ${ago(now - u.seen)} ago)` : ""}. ${extra}.`);
  }
  if (first.length) out.push("", `Headroom that expires soon, so pick these first if they fit: ${first.join(", ")}.`);
  out.push("", `Right now about ${total} more sub job${total === 1 ? "" : "s"} can run in parallel. A sub over 85% of a window: one small job at most. A window used up: that sub is listed under "Not ready".`);
  return out;
}
/** A main window that is used up marks the sub as at its limit until that window resets. */
function limitFromUsage(name, wins, via) {
  const w = (wins || []).filter((x) => !x.group && x.id !== "spend" && x.used >= 99.5).sort((a, b) => (b.resets || 0) - (a.resets || 0))[0];
  if (w) setHealth(name, { state: "limit", reason: `${w.label} limit used up`, resets: w.resets }, via);
}
/** Per-job cost on Claude: how much of the 5h window one job used (moving average), from the job's first and last rate-limit events. */
function learnCost(name, a, b) {
  if (!a || !b || a.resets !== b.resets) return;
  const d = b.used - a.used; if (!(d > 0) || d > 60) return;
  const old = loadUsage(true)[name]?.perJob; noteUsage(name, [], "ask", { perJob: Math.round((old ? old * 0.7 + d * 0.3 : d) * 100) / 100 });
}

// Claude Code status line tap: `subhub statusline` reads the status line input (which carries `rate_limits` for the
// session's account), records it, then runs the user's own status line command with the same input and prints its output.
/** Windows: the shell Claude Code runs commands in is Git Bash if it is there, else PowerShell. */
const gitBash = () => [process.env.CLAUDE_CODE_GIT_BASH_PATH, ...[path.resolve(which("git") || "git", "..", ".."), path.join(process.env.ProgramFiles || "C:\\Program Files", "Git")].map((d) => path.join(d, "bin", "bash.exe"))].find((f) => f && isFile(f));
const tapCommand = () => `node "${path.join(BIN, "subhub.mjs")}" statusline`;
const isTap = (c) => typeof c === "string" && /subhub(\.mjs)?"?\s+statusline\b/.test(c);
async function cmdStatusline() {
  const input = await readStdin(3000) ?? "", dir = real(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"));
  try {
    const j = JSON.parse(input), wins = statuslineWindows(j?.rate_limits);
    if (wins.length) {
      const reg = readJSON(REG), s = reg?.subs?.find((x) => x.provider === "claude" && real(x.dir || path.join(HOME, ".claude")) === dir);
      if (s) noteUsage(s.name, wins, "statusline");
    }
  } catch {}
  const orig = (readJSON(STATUS_TAP) || {})[dir];
  if (orig?.command && !isTap(orig.command)) {
    const r = spawnSync(orig.command, { shell: WIN ? gitBash() || "powershell.exe" : true, input, encoding: "utf8", timeout: 5000, env: process.env, windowsHide: true });
    if (r.stdout) process.stdout.write(r.stdout);
  }
}
function statusTapState() {
  const on = [], off = []; if (!binFor("claude")) return { on, off };
  for (const d of tapDirs()) { if (!pexist(d)) continue; (isTap(readJSON(path.join(d, "settings.json"))?.statusLine?.command) ? on : off).push(d.replace(HOME, "~")); }
  return { on, off };
}
/** The Claude config folders SubHub taps (status line): the default one and every Claude sub's own folder. */
const tapDirs = () => [...new Set([path.join(HOME, ".claude"), ...(loadReg().subs || []).filter((s) => s.provider === "claude" && s.dir).map((s) => s.dir)].map(real))];
const tracking = () => cfg().statusline === true;
function cmdTracking(v) {
  if (v !== "on" && v !== "off") die(2, "say on or off: subhub tracking on");
  const c = cfg(true); c.statusline = v === "on"; writeJSON(CFG, c); const done = statusTap(v === "on").map((d) => d.replace(HOME, "~"));
  console.log(v === "on" && !done.length ? "Tracking is on, but SubHub couldn't set it up in any Claude Code folder yet." : v === "on" ? `Tracking is on: Claude Code's status line in ${done.join(", ")} also records that account's limits (Claude Pro and Max). Your own status line still shows.` : "Tracking is off: Claude Code has its own status line back.");
}
/** Puts the tap in front of each folder's status line (keeping the user's command, run after it), or takes it out. Returns the folders where it is, or was taken out. */
function statusTap(on) {
  const state = readJSON(STATUS_TAP) || {}, done = [];
  for (const dir of new Set([...tapDirs(), ...(on ? [] : Object.keys(state))])) {
    if (!pexist(dir)) continue;
    const f = path.join(dir, "settings.json"), o = readSettings(f);
    if (!o) { if (on || isTap(readText(f)?.replaceAll('\\"', '"'))) process.stderr.write(`  SubHub: ${tilde(f)} isn't valid JSON, so its status line was left as it is. Fix the file, then run this again.\n`); continue; }
    const cur = o.statusLine;
    if (on) {
      if (cur && isTap(cur.command)) { done.push(dir); continue; }
      state[dir] = cur && typeof cur === "object" ? cur : null;
      o.statusLine = { ...(cur && typeof cur === "object" ? cur : {}), type: "command", command: tapCommand() };
    } else {
      if (!cur || !isTap(cur.command)) { delete state[dir]; continue; }
      if (state[dir]) o.statusLine = state[dir]; else delete o.statusLine;
      delete state[dir];
    }
    if (!on && !Object.keys(o).length && !wasEmpty(f)) fs.rmSync(real(f)); else writeSettings(f, o);   // SubHub made this file
    done.push(dir);
  }
  if (Object.keys(state).length) writeJSON(STATUS_TAP, state); else fs.rmSync(STATUS_TAP, { force: true });
  return done;
}

// ---------------------------------------------------------------- check: free CLI checks first, a tiny test prompt only where needed
const PROBE = "Reply with exactly one word: PONG. Don't use any tools.", PROBE_SECS = 75;
/** Codex: `codex login status`, then `codex app-server` (stdio JSON-RPC) account/read and account/rateLimits/read. No prompt, no usage. */
function codexLimits(bin, dir) {
  return new Promise((resolve) => {
    const p = prep(bin, ["app-server"]), got = {}; let buf = "", done = false, c;
    const end = (v) => { if (done) return; done = true; clearTimeout(t); if (c?.pid) killTree(c.pid); resolve(v); };
    const t = setTimeout(() => end(sum()), 20000);
    const send = (o) => { try { c.stdin.write(JSON.stringify(o) + "\n"); } catch {} };
    const sum = () => {
      const a = got[1]?.result, rl = got[2]?.result;
      if (a && !a.account && a.requiresOpenaiAuth) return { state: "noauth", reason: "codex app-server: no account signed in" };
      if (!rl) return null;
      const buckets = Object.values(rl.rateLimitsByLimitId || {}).concat(rl.rateLimitsByLimitId ? [] : [rl.rateLimits]).filter((b) => b && typeof b === "object");
      const win = (w) => !w.windowDurationMins ? "window" : w.windowDurationMins >= 10080 ? "weekly" : w.windowDurationMins % 60 ? `${w.windowDurationMins}-minute` : `${w.windowDurationMins / 60}h`;
      let hit = null; const used = [];
      for (const b of buckets) {
        const ws = ["primary", "secondary"].map((k) => [k, b[k]]).filter(([, w]) => w && typeof w.usedPercent === "number");
        if ((b.limitId || "codex") === "codex" || b === buckets[0]) for (const [, w] of ws) used.push(`${win(w)} ${Math.round(w.usedPercent)}% used`);
        let full = ws.filter(([, w]) => w.usedPercent >= 100);   // the windows used up; if only the server's flag says so, the one it names (else primary)
        if (!full.length && b.rateLimitReachedType) full = ws.filter(([k]) => k === b.rateLimitReachedType).concat(ws.filter(([k]) => k === "primary")).slice(0, 1);
        for (const [, w] of full) { const r = w.resetsAt ? w.resetsAt * 1000 : null; if (!hit || (r || 0) > (hit.resets || 0)) hit = { state: "limit", reason: `codex rate limits: ${win(w)} limit${b.limitId && b.limitId !== "codex" ? ` (${b.limitId})` : ""} used up${b.rateLimitReachedType ? ` (${b.rateLimitReachedType})` : ""}`, resets: r }; }
      }
      const usage = codexWindows(buckets);
      if (hit) return { ...hit, usage };
      if (!used.length) return null;
      return { usage, state: "working", reason: `codex rate limits OK (${[...new Set(used)].join(", ")}${a?.account?.planType ? `; plan ${a.account.planType}` : ""}), no prompt sent` };
    };
    try { c = spawn(p.cmd, p.args, { ...p.opts, env: envFor("codex", dir), stdio: ["pipe", "pipe", "ignore"], windowsHide: true, detached: !WIN }); } catch { return end(null); }
    c.on("error", () => end(null)); c.on("close", () => end(sum())); c.stdin.on("error", () => {});
    c.stdout.setEncoding("utf8");
    c.stdout.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(l); } catch { continue; }
        if (m?.id === 0) { send({ method: "initialized", params: {} }); send({ method: "account/read", id: 1, params: { refreshToken: false } }); send({ method: "account/rateLimits/read", id: 2 }); }
        else if (m?.id === 1 || m?.id === 2) { got[m.id] = m; if (got[1] && got[2]) end(sum()); }
      }
    });
    send({ method: "initialize", id: 0, params: { clientInfo: { name: "subhub", title: "SubHub", version: VERSION } } });
  });
}
/** Ollama Cloud: GET https://ollama.com/api/balance with OLLAMA_API_KEY (docs.ollama.com/api/balance). */
async function ollamaBalance() {
  try {
    const r = await fetch("https://ollama.com/api/balance", { headers: { Authorization: "Bearer " + process.env.OLLAMA_API_KEY }, signal: AbortSignal.timeout(15000) });
    if (r.status === 401) return { state: "noauth", reason: "ollama.com refused OLLAMA_API_KEY (401)" };
    if (r.status === 403) return { state: "nocredits", reason: "ollama.com: account suspended (403)" };
    if (!r.ok) return null;
    const d = await r.json(), inc = d?.included || {};
    for (const k of ["session", "weekly"]) if (inc[k] && inc[k].remaining_percent <= 0) return { state: "limit", reason: `Ollama cloud ${k} limit used up`, resets: Date.parse(inc[k].resets_at) || null };
    if (typeof inc.balance_usd === "number" && inc.balance_usd <= 0 && !(d.purchased?.balance_usd > 0)) return { state: "nocredits", reason: "Ollama cloud credits used up", resets: Date.parse(inc.period?.until) || null };
    return { state: "working", reason: "ollama.com balance OK, no prompt sent" };
  } catch { return null; }
}
/** Layer 1: what the CLI itself can prove for free (refresh() has already run `claude auth status`, `cursor-agent status`
 * and `--list-models`, `agy models`, and Ollama's /api/tags). null: it can't prove the sub works, so a test prompt is needed. */
async function freeCheck(s) {
  if (s.provider === "ollama") {
    const ms = readJSON(path.join(CACHE, "ollama-models.json")) || [], tasks = ms.filter((m) => m.caps.includes("completion") || !m.caps.includes("embedding"));
    if (tasks.some((m) => !m.cloud)) return { state: "working", reason: `Ollama is running with ${tasks.filter((m) => !m.cloud).length} local model(s); no prompt sent` };
    if (!tasks.length) return { state: "failing", reason: "Ollama has no model that can do tasks; pull one yourself (SubHub never downloads models)" };
    return process.env.OLLAMA_API_KEY ? ollamaBalance() : null;   // cloud models only
  }
  const bin = binFor(s.provider); if (!bin) return { state: "failing", reason: `${BINARY[s.provider]} isn't installed` };
  if (s.provider === "codex") {
    const r = await start(bin, ["login", "status"], { env: envFor("codex", s.dir) });
    if (r.code !== 0) return { state: "noauth", reason: `codex login status: ${clip((r.out + r.err).trim().split("\n").pop() || "not logged in", 100)}` };
    return codexLimits(bin, s.dir);
  }
  return null;
}
/** The cheapest, fastest model a sub offers, for the test prompt. */
async function probeModel(s) {
  const cache = (f) => { try { return fs.readFileSync(path.join(CACHE, f), "utf8"); } catch { return ""; } };
  if (s.provider === "claude") return "haiku";
  if (s.provider === "cursor") return "auto";
  if (s.provider === "gemini") { const ids = cache(path.basename(geminiModelsFile(s.dir))).split("\n").map((l) => l.split("\t")[0]).filter(Boolean); return ids.find((i) => /flash.*lite/.test(i)) || ids.find((i) => /flash.*low/.test(i)) || ids.find((i) => /flash/.test(i)) || "default"; }
  if (s.provider === "codex") return (await codexModels(s)).filter((m) => m.visibility === "list").map((m) => m.slug).find((x) => /mini|nano|spark/.test(x)) || "default";
  const ms = readJSON(path.join(CACHE, "ollama-models.json")) || []; return (ms.find((m) => !m.caps.includes("embedding") || m.caps.includes("completion")))?.name || "default";
}
/** Layer 2: one headless test prompt through the normal ask path (same account, env, pins and flags), in an empty temp folder. */
async function probe(s) {
  const model = await probeModel(s);
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subhub-probe-"));
    const c = spawn(process.execPath, [SELF, "ask", "--force", "--in", dir, s.name, model, PROBE], { cwd: dir, env: { ...process.env, SUBHUB_PROBE: "1", SUBHUB_TIMEOUT: String(PROBE_SECS) }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "", err = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (err += d));
    c.on("close", (code) => {
      const id = err.match(/job ([0-9a-f]{6})/)?.[1], j = id ? jget(id) : null, last = clip(err.trim().split("\n").pop()?.replace(/^SubHub: /, "") || `exit ${code}`, 160);
      let h;
      if (!j) h = code === 3 ? { state: "unknown", reason: "can't test from inside a sub" } : [7, 10].includes(code) ? { state: "noauth", reason: last } : { state: "failing", reason: last };   // refused before it ran
      else h = classify(s.provider, { ...outcome(j), answer: out.trim() || jtext(id, "answer.txt") }, true);
      if (j && h.state !== "limit") {   // the run's own rate-limit events may have shown a used-up window that the answer didn't put in words
        const now = loadReg().subs.find((x) => x.name === s.name)?.health;
        if (now?.state === "limit" && now.checked >= j.started) h = { state: "limit", reason: now.reason, resets: now.resets };
      }
      if (id) rmDir(path.join(JOBS, id));
      rmDir(dir);
      resolve({ ...h, model });
    });
  });
}
/** Checks every sub (or the named ones) in parallel, stores the health, returns one row per sub. */
async function checkSubs(names = []) {
  const reg = await refresh();
  for (const n of names) if (!reg.subs.some((s) => s.name === n)) die(2, `unknown sub '${n}'. subhub list shows them.`);
  const rows = await Promise.all((names.length ? reg.subs.filter((s) => names.includes(s.name)) : reg.subs).map(async (s) => {
    const row = { name: s.name, provider: s.provider, account: s.email, result: "", reason: "", resets: null, how: "not checked" };
    const skip = (result, reason) => Object.assign(row, { result, reason });
    if (!isOn(s.name)) return skip("off", `turned off by the user (${ME} on ${s.name})`);
    if (sealed(s)) return skip("unknown", SEALED);
    if (s.state === "signedout") return skip("signedout", `signed out (${ME} signin ${s.name})`);
    if (s.state.startsWith("changed:")) return skip("changed", `${changedSignIn(s)} (${ME} signin ${s.name})`);
    if (s.state === "stopped") return skip("stopped", "Ollama isn't running (SubHub never starts it)");
    const me = isCaller(s); if (me) return skip("you", `this is you (${me}), not checked`);
    let h = await freeCheck(s), how = "free check";
    if (h?.usage) noteUsage(s.name, h.usage, "rate limits");
    if (s.provider === "gemini") { const w = await agyQuota(s); if (w) { noteUsage(s.name, w, "quota"); const lim = w.find((x) => !x.group && x.used >= 99.5); if (lim) h = { state: "limit", reason: `Antigravity ${lim.label} limit used up (/quota)`, resets: lim.resets }; } }
    if (!h) { h = await probe(s); how = `test prompt, model ${h.model}`; }
    return Object.assign(row, { result: h.state, reason: h.reason, resets: h.resets || null, how, health: h.state === "unknown" ? null : h });
  }));
  const r2 = loadReg();
  for (const row of rows) { const s = r2.subs.find((x) => x.name === row.name); if (s && row.health) s.health = mkHealth(row.health, "check"); delete row.health; }
  saveReg(r2);
  const lists = rows.filter((x) => ["gemini", "codex"].includes(x.provider) && x.how !== "not checked").map((x) => x.name); if (lists.length) aside("_models", ...lists);   // a check reads their model lists again
  return rows;
}
function printChecks(rows) {
  const word = (r) => HEALTH_WORDS[r.result] || { off: "off", signedout: "signed out", changed: "signed in as someone else", stopped: "not running", you: "this is you" }[r.result] || r.result;
  console.log(paint(BOLD, `${"Sub".padEnd(10)} ${"Account".padEnd(26)} ${"Result".padEnd(32)} ${"Resets".padEnd(13)} Reason`));
  for (const r of rows) console.log(`${r.name.padEnd(10)} ${clip(r.account, 26).padEnd(26)} ${paint(HEALTH_INK[r.result] || 0, word(r).padEnd(32))} ${(r.resets ? when(r.resets) : "").padEnd(13)} ${r.reason}${r.how !== "not checked" ? ` [${r.how}]` : ""}`);
}
async function cmdCheck(args) {
  if (process.stderr.isTTY) process.stderr.write("Testing your subs: free checks first, then one tiny prompt where those can't tell. This can take a minute.\n");
  const rows = await checkSubs(args.filter((a) => !a.startsWith("--")));
  if (args.includes("--json")) { console.log(JSON.stringify({ version: VERSION, checked: Date.now(), subs: rows })); return; }
  printChecks(rows);
}

// ---------------------------------------------------------------- models
const CLAUDE_MODELS = [
  ["fable", "newest Claude Fable. For your toughest challenges"], ["opus", "newest Claude Opus. Most capable for ambitious work"],
  ["sonnet", "newest Claude Sonnet. Most efficient for everyday tasks"], ["haiku", "newest Claude Haiku. Fastest for quick answers"],
  ["'opus[1m]'", "(also fable[1m], sonnet[1m]): 1M-token context. May use extra usage credits"]];
const codexModelsFile = (name) => path.join(CACHE, `codex-models-${name}.json`);
/** What `codex debug models` says, kept for each account. again: read it even when it is there. */
async function codexModels(s, again) {
  const f = codexModelsFile(s.name), b = binFor("codex"); if (!b) return []; if (!again && listed(f, s.name)) return readJSON(f) || [];
  let j; try { j = JSON.parse((await start(b, ["debug", "models"], { env: envFor("codex", s.dir) })).out); } catch { return []; }
  if (Array.isArray(j.models)) writeJSON(f, j.models); return j.models || [];
}
async function models(s, short) {
  const cache = (f) => { try { return fs.readFileSync(path.join(CACHE, f), "utf8"); } catch { return ""; } };
  switch (s.provider) {
    case "claude": { const al = readJSON(path.join(CACHE, "claude-aliases.json")) || {};
      return CLAUDE_MODELS.map(([id, d]) => { const k = id.replace(/^'|'$/g, ""), a = al[k]; return `- \`${id}\`: ${d}${a ? ` (last ran as ${a.model})` : ""}`; })
        .concat(al.default ? [`- \`default\`: the account's own default (last ran as ${al.default.model})`] : []); }
    case "gemini": return cache(path.basename(geminiModelsFile(s.dir))).split("\n").filter((l) => l.includes("\t")).map((l) => {
      const [id, name] = l.split("\t"); let n = "";
      if (/^gemini-.*flash/.test(id)) n = ". 1M-token context; reads images, audio and video";
      if (/-high$/.test(id)) n += "; thinks the most"; if (/-low$/.test(id)) n += "; thinks least, fastest";
      return `- \`${id}\`: ${name}${n}`; });
    case "cursor": {
      const lines = cache("cursor-models.txt").split("\n").map((l) => l.match(/^(\S+) - (.+)$/)).filter(Boolean);
      if (!short) return lines.map((m) => `- \`${m[1]}\`: ${m[2]}`);
      const fam = [...new Set(lines.map((m) => m[2].replace(/\(NO ZDR\)/, "").replace(/(\s+(Low|Medium|High|Extra|Fast|Thinking|Minimal|None|Max|No))+\s*$/, "").trim()))].filter((f) => !/default/i.test(f));
      return [`- \`auto\`: Cursor picks. ${lines.length} models in all; ids: \`subhub models ${s.name}\``, `- families: ${fam.slice(0, 40).join(", ")}`];
    }
    case "codex": {
      return (await codexModels(s)).filter((m) => m.visibility === "list").sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
        .map((m) => `- \`${m.slug}\`: ${m.display_name}. ${(m.description || "").replace(/\.$/, "")}; ${Math.round((m.context_window || 0) / 1000)}K context${(m.input_modalities || []).includes("image") ? "; reads images" : ""}`);
    }
    case "ollama": return (readJSON(path.join(CACHE, "ollama-models.json")) || []).map((m) => {
      const c = m.caps; const f = [];
      if (c.includes("embedding") && !c.includes("completion")) f.push("embeddings only: not for tasks");
      else { f.push(c.includes("tools") ? "agent with tools" : "text only"); if (c.includes("vision")) f.push("reads images"); if (c.includes("audio")) f.push("transcribes .wav"); if (c.includes("thinking")) f.push("thinks"); }
      return `- \`${m.name}\`: ${[m.size, m.ctx >= 1000 ? Math.floor(m.ctx / 1024) + "K context" : "", ...f].filter(Boolean).join(", ")}${m.cloud ? "; runs on ollama.com (your Ollama account)" : ""}`; });
  }
  return [];
}

// ---------------------------------------------------------------- update: the agent CLIs SubHub drives, then their model lists
// Each CLI updates itself with its own command, found in its --help (claude update, codex update, agy update,
// cursor-agent update). Runs only on `subhub update`, never on its own. Ollama updates itself (its app or package manager).
const UPDATE_ORDER = ["claude", "codex", "gemini", "cursor", "ollama"];
const UPDATE_ALIAS = { agy: "gemini", antigravity: "gemini", "cursor-agent": "cursor" };
const cliVersion = (bin) => { const r = run(bin, ["--version"], { timeout: 20000 }); return ((r.out + r.err).match(/\d+(?:\.\d+)+(?:[-+.][\w.-]+)?/) || [""])[0]; };
/** How the CLI was installed, from where its binary really lives: a package manager's upgrade command, or "". */
function pkgUpgrade(bin) {
  const p = real(bin).replace(/\\/g, "/");
  let m = p.match(/\/(?:Cellar|Caskroom)\/([^/]+)\//); if (m) return `brew upgrade ${m[1]}`;
  m = (isShim(bin) ? (readText(bin) || "").replace(/\\/g, "/") : p).match(/(?:^|[/"])node_modules\/((?:@[^/"]+\/)?[^/"]+)\//); if (m) return `npm install -g ${m[1]}@latest`;
  return "";
}
/** The CLI's own update subcommand, if its --help lists one. */
function updaterOf(bin) {
  const h = run(bin, ["--help"], { timeout: 30000 }), t = (h.out + h.err).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  return (t.match(/^\s*(update|upgrade)(?:\|(?:update|upgrade))?\b/m) || [])[1] || "";
}
/** Model lists: Cursor's --list-models, Antigravity's `agy models`, Ollama's /api/tags (Codex and Claude are read live). */
async function refreshModels() {
  const before = {}, after = {}, ids = { cursor: () => modelIds("cursor"), gemini: () => modelIds("gemini"), ollama: () => modelIds("ollama") };
  for (const [p, f] of Object.entries(ids)) before[p] = f();
  const cursor = binFor("cursor"), agy = binFor("gemini");
  const [om] = await Promise.all([ollamaModels(), cursor && listCursorModels(cursor), ...(agy ? ["", ...geminiDirs()].map((d) => geminiWho(agy, d, true)) : [])]);
  if (om) writeJSON(path.join(CACHE, "ollama-models.json"), om);
  for (const [p, f] of Object.entries(ids)) after[p] = f();
  return Object.keys(ids).map((p) => ({ provider: p, count: after[p].length, added: after[p].filter((x) => !before[p].includes(x)), removed: before[p].filter((x) => !after[p].includes(x)) }));
}
function modelIds(p) {
  const cache = (f) => { try { return fs.readFileSync(path.join(CACHE, f), "utf8"); } catch { return ""; } };
  if (p === "cursor") return cache("cursor-models.txt").split("\n").map((l) => l.match(/^(\S+) - /)?.[1]).filter(Boolean);
  if (p === "gemini") return cache("gemini-models.txt").split("\n").filter((l) => l.includes("\t")).map((l) => l.split("\t")[0].trim()).filter(Boolean);
  return (readJSON(path.join(CACHE, "ollama-models.json")) || []).map((m) => m.name);
}
async function cmdUpdate(args) {
  const dry = args.includes("--dry-run"), force = args.includes("--force");
  const want = args.filter((a) => !a.startsWith("--")).map((a) => UPDATE_ALIAS[a.toLowerCase()] || a.toLowerCase());
  for (const w of want) if (w !== "all" && !UPDATE_ORDER.includes(w)) die(2, `unknown CLI '${w}': claude, codex, gemini (agy), cursor (cursor-agent), ollama or all.`);
  const list = !want.length || want.includes("all") ? UPDATE_ORDER : UPDATE_ORDER.filter((p) => want.includes(p));
  const reg = loadReg(), run0 = runningJobs(), busy = {};
  for (const [sub, n] of Object.entries(run0)) { const p = reg.subs.find((s) => s.name === sub)?.provider; if (p) (busy[p] ||= []).push(`${sub} (${n} running)`); }
  const rows = [];
  for (const p of list) {
    const bin = binFor(p), name = BINARY[p];
    if (!bin) { rows.push({ cli: name, result: "not installed" }); continue; }
    const v0 = cliVersion(bin), row = { cli: name, before: v0, after: v0, result: "" }; rows.push(row);
    if (p === "ollama") { row.result = `updates itself: the Ollama app does it (or ${pkgUpgrade(bin) || "rerun its installer"}); SubHub never touches it`; continue; }
    const cmd = updaterOf(bin);
    if (!cmd) { row.result = `no update command in its --help${pkgUpgrade(bin) ? `; try: ${pkgUpgrade(bin)}` : ""}`; continue; }
    if (busy[p] && !force) { row.result = `skipped: jobs running on ${busy[p].join(", ")} (an update could stop them). Wait for them (subhub jobs), or use --force`; continue; }
    if (dry) { row.result = `would run: ${name} ${cmd}`; continue; }
    console.log(`Updating ${name} (${v0 || "version unknown"})…`);
    const r = run(bin, [cmd], { timeout: 300000 }), out = (r.out + r.err).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
    row.after = cliVersion(bin); row.ran = true;
    fs.rmSync(path.join(CACHE, `help-${p}.json`), { force: true });   // re-read its flags: a launcher script's stats needn't change when the CLI does
    if (r.code !== 0) { const pm = /package manager|npm|brew|homebrew|winget|permission|EACCES/i.test(out) && pkgUpgrade(bin); row.result = `update failed (exit ${r.code}): ${clip(out.split("\n").pop(), 140)}${pm ? `; update it with: ${pm}` : ""}`; row.failed = true; }
    else row.result = !v0 || !row.after ? "ran; version unknown" : row.after !== v0 ? "updated" : "already up to date";
  }
  for (const r of rows) console.log(`${r.cli.padEnd(13)} ${r.before === undefined ? "" : `${r.before || "?"}${r.after && r.after !== r.before ? ` → ${r.after}` : ""}`.padEnd(30)} ${r.result}`);
  if (dry) { console.log("\nDry run: nothing was updated."); return; }
  console.log("\nRefreshing model lists…");
  for (const s of reg.subs) fs.rmSync(codexModelsFile(s.name), { force: true });   // read again when next asked for
  for (const m of await refreshModels()) if (m.count || m.added.length || m.removed.length) console.log(`  ${m.provider.padEnd(7)} ${m.count} model${m.count === 1 ? "" : "s"}${m.added.length ? `; new: ${m.added.join(", ")}` : ""}${m.removed.length ? `; gone: ${m.removed.join(", ")}` : ""}`);
  console.log("  claude  aliases (fable, opus, sonnet, haiku) always run the newest model; `subhub models claude-…` shows what each last ran as");
  await refresh();
  console.log(`\nSubHub itself (${VERSION}) updates with its installer: sh install.sh from your copy, or the one-line installer in the README.`);
  if (rows.some((r) => r.failed)) process.exitCode = 1;
}

// ---------------------------------------------------------------- list / models / status
/** Why a sub can't be used now, or "" when it's ready. */
function whyNotReady(s, now = Date.now()) {
  if (!isOn(s.name)) return "turned off";
  if (sealed(s)) return SEALED;
  if (s.state === "signedout") return "signed out";
  if (s.state.startsWith("changed:")) return changedSignIn(s);
  if (s.state === "stopped") return "Ollama isn't running";
  if (s.provider !== "ollama" && !binFor(s.provider)) return `its command, ${BINARY[s.provider]}, isn't found`;
  const h = healthOf(s, now), age = h.checked ? now - h.checked : 0;
  return usable(h) ? "" : `${healthLine(h)}${age > 3600000 ? `; seen ${ago(age)} ago` : ""}`;
}
/** Every sub, best first: the user's order, then free usage. */
function inOrder(reg, now = Date.now()) {
  const order = cfg().order || [], pos = (s) => (order.includes(s.name) ? order.indexOf(s.name) : order.length);
  return ranked(reg).sort((a, b) => pos(a) - pos(b) || usageRank(a, b, now));
}
/** What `ask auto` runs on: the first ready sub that isn't the account of any agent this runs in, with usage left and a free slot if any has them. A text-only Ollama model can't do an agent's work. */
function pickSub(reg, now = Date.now()) {
  const run = runningJobs(), local = readJSON(path.join(CACHE, "ollama-models.json")) || [];
  const able = inOrder(reg, now).filter((s) => !whyNotReady(s, now) && !isCaller(s) && !isCaller(s, process.env, false) && (s.provider !== "ollama" || local.find((m) => m.name === ollamaDefault(reg))?.caps?.includes("tools")));
  return able.find((s) => slots(usageOf(s.name, now), run[s.name] || 0) > 0) || able.find((s) => usageOf(s.name, now)?.left !== 0) || able[0] || null;
}
async function cmdList(force) {
  if (force) await checkSubs();   // --refresh: also re-tests every sub (free checks, then a tiny test prompt where needed)
  const reg = await fresh(false); const out = [], now = Date.now(); if (cfgProblem()) out.push(`Warning: ${cfgProblem()}. Until then subhub ask refuses to run.`, "");
  out.push("# Your subs (from SubHub)", "", "Run one with `subhub ask <sub|auto> <model|default>` and the brief (auto: SubHub picks). Never pick the account you are running as.", "",
    "| Sub | Account | Use it for | Can do, and limits |", "|---|---|---|---|");
  const ready = [], off = [], waiting = [], stale = [];
  for (const s of inOrder(reg, now)) {
    if (!isOn(s.name)) { off.push(s.name); continue; }
    if (s.state === "ok" && isCaller(s)) continue;
    const why = whyNotReady(s, now); if (why) { waiting.push(`${s.name} (${why})`); continue; }
    const h = healthOf(s, now), age = h.checked ? now - h.checked : 0;
    if (h.state === "working" && age > 3 * 86400000) stale.push(`${s.name} ${ago(age)} ago`);
    out.push(`| ${s.name} | ${s.email}, ${s.label} | ${pref(s.name, "use_for") || USE_FOR[s.provider]} | ${LIMITS[s.provider]} |`); ready.push(s);
  }
  if (stale.length) out.push("", `Last seen working: ${stale.join(", ")}.`);
  out.push("", "All subs start fresh (no memory of your conversation), run headless (they can't ask questions), with full access and no approval prompts, in the folder you call from (or `--in <folder>`), for up to 30 minutes (stopped early as stalled after 15 minutes with no activity).",
    "", "Every ask is a job: `subhub ask --bg …` returns a job id at once; `subhub job wait <id>` collects it, `subhub job <id>` shows its progress, and `subhub ask --continue <id> <follow-up>` continues the same conversation (also after a timeout or stall).",
    "", "## Models", "", "Pass an id as the 2nd argument, or default. Quote ids with brackets.");
  let firstClaude = null;
  for (const s of ready) {
    const m = pref(s.name, "model");
    if (s.provider === "claude") { if (m) out.push("", `**${s.name}**: the user picked \`${m}\`: pass default unless the task needs another.`); firstClaude ||= s; continue; }
    out.push("", `**${s.name}**${m ? ` (the user picked \`${m}\`: pass default unless the task needs another)` : ""}`, ...await models(s, true));
  }
  if (firstClaude) out.push("", `**Every Claude sub** (${ready.filter((s) => s.provider === "claude").map((s) => s.name).join(", ")})`, ...await models(firstClaude, true));
  if (off.length) out.push("", `Turned off by the user, don't use: ${off.join(", ")}`);
  if (waiting.length) out.push("", `Not ready, don't use: ${waiting.join(", ")}. The user fixes sign-ins with \`subhub status\` and re-tests subs with \`subhub check\`.`);
  out.push(...planLines(reg, ready, now));
  console.log(out.join("\n"));
}
async function cmdModels(name, json) {
  if (!name) die(2, "name a sub, for example: subhub models gemini-1");
  const s = (await fresh()).subs.find((x) => x.name === name) || die(2, `no sub named '${name}'. subhub list shows them.`);
  if (json) return emit(JSON.stringify((await models(s, false)).map((l) => l.match(/^- `'?([^`']+)'?`: (.*)$/)).filter(Boolean).map((m) => ({ id: m[1], about: m[2] }))));
  emit([`# ${name} models`, "", ...await models(s, false)].join("\n"));
}

// Claude organizations named in account records on this computer that no folder is signed in to.
function found(reg) {
  const files = [path.join(HOME, ".claude.json")];
  const add = (dir, filter = () => true) => { try { for (const f of fs.readdirSync(dir).filter(filter)) files.push(path.join(dir, f)); } catch {} };
  add(path.join(HOME, ".claude", "backups"), (f) => f.startsWith(".claude.json.backup."));
  for (const s of reg.subs.filter((x) => x.provider === "claude" && x.dir)) files.push(path.join(s.dir, ".claude.json"));
  const desktop = MAC ? path.join(HOME, "Library", "Application Support", "Claude") : WIN ? path.join(process.env.APPDATA || "", "Claude") : path.join(HOME, ".config", "Claude");
  const lams = path.join(desktop, "local-agent-mode-sessions");
  try { for (const a of fs.readdirSync(lams)) for (const o of fs.readdirSync(path.join(lams, a))) for (const s of fs.readdirSync(path.join(lams, a, o)).slice(0, 10)) files.push(path.join(lams, a, o, s, ".claude", ".claude.json")); } catch {}
  const have = new Set(reg.subs.filter((s) => s.provider === "claude").map((s) => `${s.email}|${s.org}`)), ign = ignored(), out = new Map();
  for (const f of files) {
    const a = readJSON(f)?.oauthAccount; if (!a?.emailAddress || !a.organizationUuid) continue;
    const k = `${a.emailAddress.toLowerCase()}|${a.organizationUuid}`;
    if (have.has(k) || ign.includes(`found:${k}`) || out.has(k)) continue;
    out.set(k, { email: a.emailAddress.toLowerCase(), org: a.organizationUuid, orgName: a.organizationName || "", type: (a.organizationType || "").replace("claude_", "") });
  }
  return [...out.values()];
}
async function cmdStatus(args) {
  const reg = args.includes("--cached") && loadReg().subs.length ? loadReg() : await fresh(args.includes("--refresh"));   // --cached: as last seen, at once (the Mac app's first look)
  const f = found(reg), eng = engines(), last = {};
  for (const j of ls(JOBS).map(jget)) if (j?.from && !j.probe && !(last[j.from]?.started > j.started)) last[j.from] = { job: j.id, sub: j.sub, started: j.started, state: j.state };
  const agents = HARNESSES.map((h) => ({ ...look(h), last: last[h.id] || null }));
  const now = Date.now(), host = reg.subs.find((s) => isCaller(s)), tap = statusTapState();
  if (args.includes("--json")) {
    console.log(JSON.stringify({ version: VERSION, engine: eng, subs: reg.subs.map((s) => { const hh = healthOf(s), u = usageOf(s.name, now); return { name: s.name, provider: s.provider, folder: s.dir, email: s.email, label: s.label, state: s.state, on: isOn(s.name), use_for: pref(s.name, "use_for"), use_for_default: USE_FOR[s.provider], model: pref(s.name, "model"), notes: pref(s.name, "notes"),
      health: { state: hh.state, reason: hh.reason || "", checked: hh.checked || null, resets: hh.resets || null, via: s.health?.via || null, usable: usable(hh) },
      usage: u ? { windows: u.wins.map((w) => ({ id: w.id, label: w.label, group: w.group, used: w.used, resets: w.resets })), left: u.left, seen: u.seen || null, via: u.via || null, text: usageText(u, now) } : null }; }),
      agents, found: f, advice: hostAdvice(host, now), statusline: { wanted: tracking(), ...tap }, order: inOrder(reg, now).map((s) => s.name), ordered: !!cfg().order?.length, notes: typeof cfg().notes === "string" ? cfg().notes : "" }));
    return;
  }
  for (const w of eng.drift) console.log(paint(YELLOW, `Warning: ${w}`));
  console.log(reg.subs.length ? paint(BOLD, "Subs:") : "Subs: none yet. Sign in to Claude Code, Codex, Cursor or Antigravity, or start Ollama, then run subhub status --refresh.");
  const w1 = Math.max(0, ...reg.subs.map((s) => s.email.length)), w2 = Math.max(0, ...reg.subs.map((s) => s.label.length));
  for (const s of reg.subs) {
    const hh = healthOf(s), seen = hh.checked ? ` (seen ${ago(Date.now() - hh.checked)} ago)` : "", why = whyNotReady(s, now);
    const fix = !isOn(s.name) ? `${ME} on ${s.name}` : !sealed(s) && (s.state === "signedout" || s.state.startsWith("changed:")) ? `${ME} signin ${s.name}` : "";
    const color = !why ? GREEN : !isOn(s.name) || s.state === "stopped" ? DIM : usable(hh) ? RED : HEALTH_INK[hh.state];
    console.log(`  ${paint(BOLD, s.name.padEnd(10))} ${s.email.padEnd(w1)}  ${paint(DIM, s.label.padEnd(w2))}  ${paint(color, why || (hh.state === "unknown" && !hh.reason ? "signed in, not checked yet" : healthLine(hh) + seen))}${fix ? ` (${fix})` : ""}`);
    const u = usageOf(s.name, now); if (u?.wins.length && ink()) for (const l of usageBars(u, now)) console.log(`  ${"".padEnd(10)} ${l}`);
    else if (u?.wins.length) console.log(`  ${"".padEnd(10)} usage: ${usageText(u, now)}`);
  }
  if (tracking()) console.log(`Usage tracking through Claude Code's status line: ${tap.on.length ? `on in ${tap.on.join(", ")}` : "on, but not in place"}${tap.off.length ? `; not in ${tap.off.join(", ")} (subhub tracking on)` : ""}`);
  console.log(paint(BOLD, "Agents that can start SubHub's sub-agent:"));
  const here = agents.filter((a) => a.installed || a.connected), wide = Math.max(0, ...here.map((a) => a.name.length)) + 2;
  for (const a of here) {
    console.log(`  ${a.name.padEnd(wide)}${a.state === "off" ? paint(DIM, `not connected (subhub connect ${a.id})`) : `${paint(GREEN, "connected")}${a.state === "update" ? paint(YELLOW, `, needs an update (subhub connect ${a.id})`) : ""}${{ asks: ", asks before each subhub command", user: ", may ask before each subhub command" }[a.runs] || ""}${a.last ? `, last used ${ago(now - a.last.started)} ago` : ""}`}`);
    if (a.message) console.log(`  ${"".padEnd(wide)}${a.message}`);
  }
  if (!here.length) console.log("  none found on this computer");
  if (f.length) { console.log("Found, not signed in (subhub signin claude --new --email <email>):"); for (const x of f) console.log(`  ${x.email} · ${["team", "enterprise"].includes(x.type) ? "Team " + x.orgName : "Personal"}`); }
}

// ---------------------------------------------------------------- ask
const CALLER_VARS = ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_HOST_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_ACCOUNT_UUID", "CLAUDE_CODE_ORGANIZATION_UUID", "CLAUDE_CODE_USER_EMAIL", "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN", "CLAUDE_CODE_OAUTH_SCOPES", "CLAUDE_CODE_SESSION_ACCESS_TOKEN", "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH",
  "CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH", "CLAUDE_CODE_SDK_HAS_SESSIONS_OAUTH_REFRESH", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_HOST_AUTH_ENV_VAR", "CLAUDE_CODE_HOST_CREDS_FILE", "CURSOR_AGENT", "ANTIGRAVITY_AGENT", "SUBHUB_CALLER"];
/** Whether a sub is the account the calling session runs as (from that session's environment): why, or "". */
function isCaller(s, env = process.env, inClaude = !!env.CLAUDECODE) {
  if (env.SUBHUB_CALLER) { let c; try { c = JSON.parse(env.SUBHUB_CALLER); } catch {} if (c?.provider === s.provider && sameAccount(s, c)) return "the account you're running as on the other PC"; }
  if (s.provider === "codex" && !inClaude && (env.CODEX_THREAD_ID || env.CODEX_SESSION_ID)) {
    const home = env.CODEX_HOME || defaultCodex;
    if (real(home) === real(s.dir || defaultCodex) || sameAccount(s, codexWho(home))) return "the Codex account you're running as";
  }
  if (!inClaude && s.provider === "cursor" && env.CURSOR_AGENT) return "the Cursor account you're running as";
  if (!inClaude && s.provider === "gemini" && !s.dir && env.ANTIGRAVITY_AGENT) return "the Antigravity account you're running as";
  if (s.provider !== "claude") return "";
  const caller = env.CLAUDE_CODE_USER_EMAIL ? `${env.CLAUDE_CODE_USER_EMAIL.toLowerCase()}|${env.CLAUDE_CODE_ORGANIZATION_UUID || ""}` : "";
  if (caller && caller === `${s.email}|${s.org}`) return "the account you're running as";
  if (inClaude && real(env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude")) === real(s.dir || path.join(HOME, ".claude"))) return "the Claude account you're running as";
  return "";
}
/** Text as PowerShell writes it too: UTF-16, or UTF-8 with a byte order mark. */
const decode = (b) => b.toString(b[0] === 0xff && b[1] === 0xfe ? "utf16le" : "utf8").replace(/^\uFEFF+/, "");
/** Everything that comes in on stdin. It can come late or in pieces (`make-brief | subhub ask`), so this waits for its end. Only its beginning has a limit (milliseconds), as an
 * agent's shell may leave stdin open with nothing in it: null then, as something may still have been on its way. */
async function readStdin(limit) {
  let s, late = false; try { if (tty.isatty(0)) return ""; s = process.stdin; } catch { return ""; }
  const parts = [];
  await new Promise((done) => {
    const t = setTimeout(() => { late = true; s.pause(); s.unref?.(); done(); }, limit), end = () => { clearTimeout(t); done(); };
    s.on("data", (d) => { clearTimeout(t); parts.push(d); }); for (const e of ["end", "error", "close"]) s.on(e, end);
  });
  return late ? null : decode(Buffer.concat(parts));
}
/** A look at a git folder: each changed or untracked file with its status, size and time, and the last commit. null outside git. It takes no lock, as the user may be committing. */
async function gitSnap(cwd) {
  const git = (...a) => start("git", ["--no-optional-locks", ...a], { cwd });
  const [st, top, head] = await Promise.all([git("status", "--porcelain", "-uall", "-z"), git("rev-parse", "--show-toplevel"), git("rev-parse", "-q", "--verify", "HEAD")]); if (st.code !== 0) return null;
  const files = new Map(), l = st.out.split("\0");
  for (let i = 0; i < l.length - 1; i++) {
    const p = l[i].slice(3); let s = {}; try { s = fs.lstatSync(path.join(top.out.trim(), p)); } catch {}
    files.set(p, { line: l[i], key: `${l[i]}|${s.size}|${s.mtimeMs}` });
    if (/^[RC]/.test(l[i])) files.get(p).line = `${l[i].slice(0, 3)}${l[++i]} -> ${p}`;   // the old name comes after the new one
  }
  return { files, head: head.out.trim() };
}
/** What changed between two looks at a folder, a line for each file. */
async function gitChanges(cwd, a, b) {
  const out = [...b.files].filter(([p, f]) => a.files.get(p)?.key !== f.key).map(([, f]) => f.line);
  if (a.head !== b.head) {
    const r = await start("git", a.head ? ["diff", "--no-ext-diff", "--name-status", a.head, b.head] : ["diff-tree", "-r", "--root", "--no-commit-id", "--name-status", b.head], { cwd });
    out.push(...r.out.trim().split("\n").filter(Boolean).map((x) => `${x.replace("\t", "  ")} (committed)`));
  } else for (const p of a.files.keys()) if (!b.files.has(p)) out.push(`   ${p} (as in the last commit again, or gone)`);
  return out;
}

// Every brief gets this: in a headless run nobody collects background work, and the run would wait on it.
const FOREGROUND = "Run every command in the foreground and wait for it to finish. Never start background tasks, background agents or processes that keep running (servers, watchers): nobody collects them in a headless run, and the run would hang.";
const STDIN_WAIT = +process.env.SUBHUB_STDIN || 60;   // seconds for a brief on stdin to begin
const IDLE = 900;   // default SUBHUB_IDLE: longer than one long command (Claude's Bash tool caps a command at 10 minutes)

/** Records what an ask just found out about a sign-in, so the next `ask auto` picks another sub. */
function notSignedIn(name, who) { const reg = loadReg(), s = reg.subs.find((x) => x.name === name); if (s) { s.state = who ? `changed:${who.email}` : "signedout"; saveReg(reg); } }
const readBrief = (f) => { try { return decode(fs.readFileSync(expand(f))); } catch (e) { die(2, `can't read the brief file '${f}' (${e.code || e.message}). Nothing was started.`); } };
const newId = () => { let id; do id = crypto.randomBytes(3).toString("hex"); while (pexist(jf(id, ""))); return id; };
async function cmdAsk(argv) {
  cfg(true); const args = [...argv], opt = {};
  for (const f of ["--in", "--brief-file", "--continue", "--model"]) { const i = args.indexOf(f); if (i >= 0) { opt[f] = args[i + 1]; args.splice(i, 2); } }
  const bg = args.indexOf("--bg"); if (bg >= 0) args.splice(bg, 1);
  if (bg >= 0 && WIN && process.env.SUBHUB_REMOTE) die(2, "Windows ends a background job when the SSH connection closes. Nothing was started. Leave out --bg.");
  const fi = args.indexOf("--force"), force = fi >= 0; if (force) args.splice(fi, 1);
  let parent = null, name, model, task;
  if (opt["--continue"]) {
    parent = jload(opt["--continue"]) || die(2, `no job '${opt["--continue"]}'. subhub jobs lists them.`);
    const w = whyNot(parent); if (w) die(11, `job ${parent.id} can't be continued: ${w}.`);
    try { process.chdir(parent.folder); } catch { die(2, `can't open the folder '${parent.folder}' that job ${parent.id} ran in.`); }
    [name, model, task = ""] = [parent.sub, opt["--model"] || parent.model, args[0]]; args.unshift(name, model);
  } else {
    if (opt["--in"]) { try { process.chdir(expand(opt["--in"])); } catch { die(2, `can't open the folder '${opt["--in"]}'.`); } }
    [name, model = "default", task = ""] = args; if (opt["--model"]) model = opt["--model"];
    if (!name) die(2, "name a sub, or auto to let SubHub pick a ready one: subhub ask auto default '<brief>'");
  }
  // cmd.exe can't work in a network folder and moves to the Windows folder: the sub would work there.
  if (WIN && !parent && !opt["--in"] && real(process.cwd()).toLowerCase() === real(process.env.SystemRoot || "C:\\Windows").toLowerCase()) die(2, "subhub was started in the Windows folder, which happens when your own folder is a network folder. Give the network folder a drive letter and work there, or name the folder to work in with --in.");
  if (args.length > 3) die(2, `the brief must be one quoted argument, but there is more after it: ${clip(args.slice(3).join(" "), 60)}. Nothing was started. Quote all of it, or send it on stdin or with --brief-file.`);
  const loose = !parent && !task && !opt["--brief-file"] && /\s/.test(args[1] || "");   // maybe `subhub ask <sub> "<brief>"`, with no model named. A brief on stdin still comes first
  if (!task) task = opt["--brief-file"] ? readBrief(opt["--brief-file"]) : await readStdin(loose ? Math.min(2, STDIN_WAIT) * 1000 : STDIN_WAIT * 1000);
  if (loose && !task?.trim()) { task = args[1]; model = opt["--model"] || "default"; }
  if (task === null) die(2, `nothing came in on stdin within ${STDIN_WAIT} seconds. Nothing was started. ${parent ? 'Give the message as an argument ("carry on" will do)' : "Give the brief as one quoted argument"}, or save it to a file and use --brief-file.`);
  if (!parent && !task.trim()) die(2, "there is no brief. Nothing was started. Give it as one quoted argument, on stdin or with --brief-file.");
  // Claude Code and Codex sessions identify themselves through their environment (isCaller).
  let env = { ...process.env };
  const isProbe = !!env.SUBHUB_PROBE;
  for (const v of [...CALLER_VARS, "SUBHUB_PROBE"]) delete env[v];          // a sub uses its own sign-in, never the caller's
  const max = +env.SUBHUB_MAX_DEPTH || 1, depth = +env.SUBHUB_DEPTH || 0;
  if (depth >= max) die(3, `loop guard: depth ${max} reached`);
  env.SUBHUB_DEPTH = String(depth + 1);
  let reg = loadReg(), held = "";   // held: a job's place, taken while picking, so that the next `ask auto` counts it
  if (name === "auto") {
    reg = await fresh(); process.on("exit", () => { if (held) rmDir(path.join(JOBS, held)); });
    const p = alone(() => { const p = pickSub(reg); if (p) { held = newId(); fs.mkdirSync(path.join(JOBS, held), { recursive: true, mode: 0o700 }); writeJSON(jf(held), { id: held, sub: p.name, provider: p.provider, model, folder: process.cwd(), started: Date.now(), state: "running", pid: process.pid, title: clip(task, 70), timeout: 1800, idle: IDLE }); } return p; });
    if (!p) die(7, `no sub is ready${reg.subs.length ? ": " + reg.subs.map((x) => `${x.name} (${isCaller(x) || isCaller(x, process.env, false) ? "your own account" : whyNotReady(x) || "not ready"})`).join(", ") : ". No account is signed in yet"}. subhub status shows more.`);
    name = p.name;
  }
  let s = reg.subs.find((x) => x.name === name);
  if (s?.state !== "ok") { reg = await refresh(); s = reg.subs.find((x) => x.name === name); }   // never refuse on an old look: the user may just have signed in, or started Ollama
  if (!s) die(2, `unknown sub '${name}'. subhub list shows them.`);
  if (!isOn(name)) die(8, `${name} is turned off.`);
  if (sealed(s)) die(7, `${name} can't run: ${SEALED}. Run the command from a terminal without a brief on stdin, so that Mac can ask for its password, or start the task on that Mac.`);
  if (s.state === "signedout") die(7, `${name} is signed out. Sign it in with: ${ME} signin ${name}`);
  if (s.state.startsWith("changed:")) die(10, `${name} — ${changedSignIn(s)}. Sign in again with ${ME} signin ${name}.`);
  if (s.state === "stopped") die(7, "Ollama isn't running. Start it yourself; SubHub never starts it.");
  const h = healthOf(s);
  if (blocked(h) && !force) die(9, `${name} is ${healthLine(h)} (seen ${ago(Date.now() - h.checked)} ago). Don't retry it: pick another sub. To try it anyway: subhub ask --force …`);
  if (model === "default" && pref(name, "model")) model = pref(name, "model");
  if (!/^[A-Za-z0-9._:/\[\]-]+$/.test(model)) die(2, `'${model}' isn't a model name.`);
  const cwd = process.cwd(), notes = pref(name, "notes");
  const all = typeof cfg().notes === "string" ? cfg().notes.trim() : "";   // top-level notes: every sub, every brief
  let brief;
  if (parent) brief = `Follow-up from the AI agent that gave you the task. Same folder (${cwd}); you still run headless, so nobody can answer questions. ${FOREGROUND}\n`
    + (task.trim() || "Carry on with the task from where you stopped and finish it. If you change any files, list them at the end.");
  else {
    brief = `Task from another AI agent. You're its sub-agent, working in ${cwd}. You run headless: nobody can answer questions, so make sensible choices and finish. ${FOREGROUND} If you change any files, list them at the end.\n${task}`;
    if (notes) brief += `\n\nNotes from the user for this sub:\n${notes}`;
  }
  if (all) brief += `\n\nNotes from the user for every sub:\n${all}`;
  brief += "\n\nYou are a sub-agent. Do not delegate further.";
  const idle = env.SUBHUB_IDLE !== undefined && env.SUBHUB_IDLE !== "" ? Math.max(0, +env.SUBHUB_IDLE || 0) : IDLE;
  const job = { id: "", sub: name, provider: s.provider, model, folder: cwd, started: Date.now(), state: "running", code: null, pid: null,
    session: parent?.session || null, resume: parent?.session || null, parent: parent?.id || null,
    title: clip(task.split("\n").find((l) => l.trim()) || "(carry on)", 70), timeout: +env.SUBHUB_TIMEOUT || 1800, idle, bg: bg >= 0, from: callerHarness(), ...(isProbe ? { probe: true } : {}) };
  if (s.provider === "ollama") {
    if (model === "default") model = ollamaDefault(reg);
    if (!model) die(7, "Ollama has no models. Pull one yourself (ollama pull <model>); SubHub never downloads models.");
    const tags = await ollamaModels(); if (!tags) die(7, `Ollama isn't running at ${ollamaHost()}. Start it yourself; SubHub never starts it.`);
    if (!model.includes(":")) model += ":latest";
    if (!tags.some((m) => m.name === model)) die(7, `${model} isn't installed in Ollama, and SubHub won't download it.`);
    job.model = model;
  } else {
    const bin = binFor(s.provider) || die(127, `${name}'s CLI isn't installed.`);
    if (isShim(bin) && cwd.startsWith("\\\\")) die(2, `${name}'s command can't work in a network folder (${cwd}). Give the folder a drive letter first.`);
    const me = isCaller(s); if (me) die(6, `${name} is ${me}. Pick another sub.`);
    if (s.provider === "claude") {
      const w = await claudeWho(bin, s.dir); if (!w || `${w.email}|${w.org}` !== `${s.email}|${s.org}`) { notSignedIn(name, w); die(10, `${name} isn't signed in as ${s.email} any more. Sign it in again: ${ME} signin ${name}`); }
      env = envFor("claude", s.dir, env); delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN;
      env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";   // documented: no background commands or agents for a headless sub
    } else if (s.provider === "codex") {
      const w = codexWho(s.dir || defaultCodex); if (!sameAccount(s, w)) { notSignedIn(name, w); die(10, `${name}'s Codex sign-in changed. Sign in again with: ${ME} signin ${name}`); }
      env = envFor("codex", s.dir, env);
    }
    else if (s.provider === "gemini") { env = envFor("gemini", s.dir, env); if (s.dir) job.dir = s.dir; }   // a folder account: its own folder and file-based sign-in
    const c = caps(s.provider, bin);
    if (parent && !c.resume) die(11, `job ${parent.id} can't be continued: ${BINARY[s.provider]} on this computer has no resume option.`);
    Object.assign(job, { bin, stream: c.stream && !env.SUBHUB_PLAIN, settings: !!c.settings });
  }
  prune();
  job.id = held || newId();
  fs.mkdirSync(path.join(JOBS, job.id), { recursive: true, mode: 0o700 });
  fs.writeFileSync(jf(job.id, "brief.txt"), brief); writeJSON(jf(job.id), job); held = "";
  if (job.bg) {   // a detached runner (this file again) does the work and outlives the caller
    spawn(process.execPath, [SELF, "_run", job.id], { cwd, env, detached: true, stdio: "ignore", windowsHide: true }).unref();
    console.log(`SubHub: started job ${job.id} (${name}, model ${job.model}) in ${cwd}.${process.stdout.isTTY ? `\nCollect it: ${ME} job wait ${job.id} · progress: ${ME} job ${job.id} · stop: ${ME} job stop ${job.id}` : ""}`);
    process.exit(0);
  }
  process.stderr.write(`SubHub: job ${job.id} (progress: ${ME} job ${job.id})\n`);
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
  finish(await execJob(job.id));
}
/** Prints a finished job's answer and ends with its exit code. An answer that can't be read must not pass for an empty one. */
function finish(j) {
  if (j.code !== 0) process.stderr.write(failNote(j));
  const f = jf(j.id, "answer.txt"), changes = jtext(j.id, "changes.txt"); let answer = "", why = "it is empty"; try { answer = read(f); } catch (e) { why = e.code || e.message; }
  if (answer) emit(answer);
  if (changes) emit("\n" + changes);
  if (!answer && j.code === 0) die(1, `job ${j.id} is done, but its answer can't be read (${f}: ${why}).`);
  process.exit(j.code ?? 1);
}

// ---------------------------------------------------------------- jobs: ~/.subhub/jobs/<id>/ job.json brief.txt progress.log stdout.log stderr.log answer.txt
const jf = (id, f = "job.json") => path.join(JOBS, id, f);
const jget = (id) => /^[\w-]+$/.test(id || "") ? readJSON(jf(id)) : null;
const jset = (id, o) => { const j = { ...jget(id), ...o }; writeJSON(jf(id), j); return j; };
const jtext = (id, f) => { try { return read(jf(id, f)); } catch { return ""; } };
const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 172800 ? `${Math.floor(s / 86400)}d ${Math.floor(s / 3600) % 24}h` : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`; };
const clip = (v, n = 120) => { const s = String(v ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
/** The most telling argument of a tool call, trimmed. */
function argOf(o) {
  if (!o || typeof o !== "object") return clip(o);
  for (const k of ["command", "cmd", "CommandLine", "file_path", "path", "AbsolutePath", "TargetFile", "pattern", "query", "url", "Url", "description", "prompt"]) if (o[k]) return clip(o[k]);
  const v = Object.values(o).find((x) => typeof x === "string"); return clip(v ?? JSON.stringify(o));
}
/** Stops a process and everything it started (its process group; taskkill /T on Windows). */
function killTree(pid, sig = "SIGTERM") {
  if (!pid) return;
  if (WIN) { spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }); return; }
  const k = (g) => { try { process.kill(-pid, g); } catch { try { process.kill(pid, g); } catch {} } };
  k(sig); if (sig !== "SIGKILL") setTimeout(() => k("SIGKILL"), 5000).unref();
}
/** A job as it really is: one marked running whose runner is gone (reboot, kill -9) becomes interrupted. */
function jload(id) {
  const j = jget(id); if (!j) return null;
  if (j.state === "running") {
    const dead = j.pid ? !alive(j.pid) : Date.now() - j.started > 60000, over = Date.now() - Math.max(j.started, j.active || 0) > (j.timeout + 300) * 1000;
    if (dead || over) {   // its sub CLI may outlive it: SubHub won't kill a pid it can't be sure of (after a reboot pids are reused)
      return jset(id, { state: "interrupted", code: 1, ended: Date.now(), child: null, note: dead ? "Its runner process ended without recording a result (reboot, crash or kill)." : "It ran past its time limit." });
    }
  }
  return j;
}
/** Why a job can't be continued, or "" if it can. */
function whyNot(j) {
  if (j.state === "running") return "it is still running (subhub job wait or subhub job stop it first)";
  if (j.provider === "ollama") return pexist(jf(j.id, "history.json")) ? "" : "no conversation was saved";
  return j.session ? "" : `no session id was captured from ${j.sub}${j.stream === false ? " (its CLI ran in plain mode, without a stream)" : ""}`;
}
function prune() {   // jobs older than SUBHUB_JOB_DAYS (7) go
  const lim = Date.now() - (+process.env.SUBHUB_JOB_DAYS || 7) * 86400000;
  for (const id of ls(JOBS)) {
    const j = jget(id); let t = j ? j.ended || j.started : 0;
    if (!t) try { t = fs.statSync(path.join(JOBS, id)).mtimeMs; } catch {}
    if (t < lim && (!j || j.state !== "running" || !alive(j.pid))) rmDir(path.join(JOBS, id));
  }
}
/** Appends timestamped progress lines; an exact repeat of the last line isn't written and doesn't count as activity. */
/** show: also on the terminal, for a person who waits for this job. */
function progressLog(id, show = false) {
  let last = "", reps = 0;
  const stamp = () => new Date().toTimeString().slice(0, 8);
  return (text) => {
    const t = clip(text, 240); if (!t) return false;
    if (t === last) { reps++; return false; }
    fs.appendFileSync(jf(id, "progress.log"), (reps ? `${stamp()} (the line before repeated ${reps} more times)\n` : "") + `${stamp()} ${t}\n`);
    if (show && !/^says: /.test(t)) process.stderr.write(paint(DIM, `${stamp()} ${t}`) + "\n");   // the answer itself follows
    last = t; reps = 0; return true;
  };
}
function failNote(j) {
  const s = loadReg().subs.find((x) => x.name === j.sub), h = healthOf(s), out = h.checked >= j.started && ["limit", "nocredits", "noauth"].includes(h.state);   // what this run found out
  const w = whyNot(j), how = out ? `${j.sub} is ${HEALTH_WORDS[h.state]}${h.resets ? ` until ${when(h.resets)}` : ""}: use another sub (subhub ask auto …).${w || h.state === "noauth" ? "" : ` Later it can go on: ${ME} ask --continue ${j.id}`}` : w ? `It can't be continued: ${w}.` : `Continue it: ${ME} ask --continue ${j.id} "<what to do next>"`;
  const head = j.state === "timeout" ? `${j.sub} timed out after ${j.timeout} seconds (exit ${j.code})` : j.state === "stalled" ? `${j.sub} showed no activity for ${j.idle} seconds and was stopped as stalled (exit ${j.code})`
    : j.state === "stopped" ? `${j.sub} was stopped (exit ${j.code})` : j.state === "interrupted" ? `${j.sub} was interrupted` : `${j.sub} failed (exit ${j.code})`;
  const tail = jtext(j.id, "progress.log").trim().split("\n").slice(-5).join("\n");
  return `SubHub: ${head} (job ${j.id}). ${how}\nLast progress lines:\n${tail}\n`;
}
function describe(j, n = 5, waited = false) {
  const now = Date.now(), prog = jtext(j.id, "progress.log").trimEnd().split("\n").filter(Boolean), w = whyNot(j);
  const out = [`Job ${j.id}: ${j.state === "running" || j.state === "done" ? j.state : `${j.state} (exit ${j.code})`} · ${j.sub}, model ${j.model} · in ${j.folder}`,
    `Started ${new Date(j.started).toLocaleString()} · ${j.state === "running" ? "running for" : "ran for"} ${ago((j.ended || now) - j.started)} · last activity ${ago(now - (j.active || j.started))} ago`];
  if (j.parent) out.push(`Follow-up to job ${j.parent}.`);
  if (j.note) out.push(j.note);
  if (j.state === "running") out.push(waited ? "Still running: run the same command again." : `Wait: ${ME} job wait ${j.id} · stop: ${ME} job stop ${j.id} · ${j.session || j.provider === "ollama" ? "can be continued once it ends" : "no session id yet"}`);
  else out.push(`Answer: ${ME} job result ${j.id} · ${w ? `can't be continued: ${w}` : `continue: ${ME} ask --continue ${j.id} "<follow-up>"`}`);
  out.push(prog.length ? "Last progress:" : "No progress yet.", ...prog.slice(-n).map((l) => "  " + l));
  return out.join("\n");
}

// ---------------------------------------------------------------- each CLI's headless stream, from its docs; gated on its --help
// claude -p --output-format stream-json --verbose, --resume <session_id>  (code.claude.com/docs/en/headless)
// codex exec --json, codex exec resume <thread_id>                         (developers.openai.com/codex/noninteractive)
// cursor-agent -p --output-format stream-json, --resume <session_id>       (cursor.com/docs/cli/reference/output-format)
// agy -p --output-format stream-json, --conversation <conversation_id>     (antigravity.google/docs/cli/headless)
const AGY_SETTINGS = '{"toolPermission":"always-proceed","allowNonWorkspaceAccess":true}';
function caps(p, bin) {
  let st = {}; try { st = fs.statSync(bin); } catch {}
  const key = `${bin}|${st.size}|${st.mtimeMs}`, f = path.join(CACHE, `help-${p}.json`), c = readJSON(f);
  if (c?.key === key) return c;
  const h = run(bin, p === "codex" ? ["exec", "--help"] : ["--help"], { timeout: 30000 }), t = h.out + h.err;
  const has = (re) => re.test(t);
  const o = { key, stream: has({ claude: /stream-json/, codex: /--json\b/, cursor: /stream-json/, gemini: /stream-json/ }[p]),
    resume: has({ claude: /--resume\b/, codex: /\bresume\b/, cursor: /--resume\b/, gemini: /--conversation\b/ }[p]), settings: p === "gemini" && has(/--settings\b/) };
  if (t.trim()) writeJSON(f, o);
  return o;
}
function cliArgs(j, brief) {
  const m = j.model !== "default" ? ["--model", j.model] : [], sid = j.resume, sj = j.stream;
  let a, input;
  if (j.provider === "claude") a = ["-p", ...(sj ? ["--output-format", "stream-json", "--verbose"] : []), ...(sid ? ["--resume", sid] : []), "--permission-mode", "bypassPermissions", "--settings", '{"disableAllHooks":true}', ...m, brief];
  else if (j.provider === "codex") a = sid ? ["exec", "resume", ...(sj ? ["--json"] : []), "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", ...m, sid, brief]
    : ["exec", ...(sj ? ["--json"] : []), "--sandbox", "danger-full-access", "--skip-git-repo-check", "-c", 'approval_policy="never"', ...m, brief];
  else if (j.provider === "cursor") a = ["--force", "--sandbox", "disabled", "--trust", "--approve-mcps", ...(sj ? ["--output-format", "stream-json"] : []), ...(sid ? ["--resume", sid] : []), ...m, "-p", brief];
  else a = [...(j.provider === "gemini" ? agyDir(j.dir) : []), "--dangerously-skip-permissions", ...(j.settings ? ["--settings", AGY_SETTINGS] : []), ...(sj ? ["--output-format", "stream-json"] : []), ...(sid ? ["--conversation", sid] : []), ...m, "-p", brief];
  const shim = isShim(j.bin);
  // cmd.exe can't carry line breaks in an argument, nor more than 8191 characters in all. Windows itself stops at 32767 characters, and Linux at 128 KB for one argument.
  if (shim || Buffer.byteLength(brief) > (WIN ? 24000 : 120000)) {
    const i = a.lastIndexOf(brief);
    if (j.provider === "claude") { a.splice(i, 1); input = brief; }
    else if (j.provider === "codex") { a[i] = "-"; input = brief; }
    else {
      if (shim) a[i] = brief.replace(/\r?\n+/g, " ");
      if (!shim || prep(j.bin, a).args.at(-1).length > 7800) a[i] = `Read all of the file ${jf(j.id, "brief.txt")} first: it is your task, from another AI agent. Then do it.`;
    }
  }
  return { args: a, input };
}
/** Turns one stream event into progress lines, the session id and the answer (r collects them). */
const PARSE = {
  claude(e, r) {
    if (e.session_id) r.session ||= e.session_id;
    const sub = e.parent_tool_use_id ? "(subagent) " : "";
    if (e.type === "system" && e.subtype === "init") { r.log(`started${e.model ? " on " + e.model : ""}`); if (e.model) r.ranOn = e.model; }
    else if (e.type === "system" && e.subtype === "api_retry") r.log(`API retry ${e.attempt}/${e.max_retries}: ${e.error}`);
    else if (e.type === "assistant") for (const b of e.message?.content || []) {
      if (b.type === "text" && b.text?.trim()) { if (!sub) r.text = b.text; r.log(`${sub}says: ${clip(b.text)}`); }
      else if (b.type === "tool_use") r.log(`${sub}${b.name} ${argOf(b.input)}`);
    }
    else if (e.type === "user") { for (const b of Array.isArray(e.message?.content) ? e.message.content : []) if (b.type === "tool_result" && b.is_error) r.log(`${sub}tool error: ${clip(typeof b.content === "string" ? b.content : JSON.stringify(b.content))}`); }
    else if (e.type === "result") { r.answer = e.result ?? r.text; r.own = e.result; r.error = !!e.is_error; r.log(`finished: ${e.subtype || (e.is_error ? "error" : "success")}`); }
    else if (e.type === "rate_limit_event") {
      const info = e.rate_limit_info || {}, w = claudeWindows(info); if (!w.length) return;
      r.usage = w; const f = w.find((x) => x.id === "5h"); if (f) { r.five0 ||= f; r.five1 = f; }
      r.overage = !!info.isUsingOverage;
      if (info.status === "rejected") r.rejected = { label: { five_hour: "5h", seven_day: "7d" }[info.rateLimitType] || String(info.rateLimitType || "usage").replace(/_/g, " "), resets: info.resetsAt ? info.resetsAt * 1000 : null };
    }
  },
  codex(e, r) {
    const rl = findRateLimits(e); if (rl) { const w = codexWindows([rl]); if (w.length) r.usage = w; }
    if (e.type === "thread.started") { r.session ||= e.thread_id; r.log("started"); }
    else if (e.type === "item.started" || e.type === "item.completed") {
      const it = e.item || {}, done = e.type === "item.completed";
      if (it.type === "agent_message" && done) { r.text = it.text || ""; r.log(`says: ${clip(it.text)}`); }
      else if (it.type === "command_execution") r.log(done ? `ran (exit ${it.exit_code ?? "?"}): ${clip(it.command)}` : `run: ${clip(it.command)}`);
      else if (it.type === "file_change" && done) r.log(`edit: ${clip((it.changes || []).map((c) => `${c.kind || ""} ${c.path}`).join(", "))}`);
      else if (it.type === "mcp_tool_call" && !done) r.log(`tool ${it.server}.${it.tool}`);
      else if (it.type === "web_search" && !done) r.log(`search: ${clip(it.query)}`);
      else if (it.type === "reasoning" && done) r.log(`thinking: ${clip(it.text, 80)}`);
      else if (it.type === "error") r.log(`error: ${clip(it.message)}`);
    }
    else if (e.type === "turn.failed") { r.error = true; r.log(`error: ${clip(e.error?.message)}`); }
    else if (e.type === "error") r.log(`error: ${clip(e.message)}`);
    else if (e.type === "turn.completed") { r.answer = r.text; r.log("finished"); }
  },
  cursor(e, r) {
    if (e.session_id) r.session ||= e.session_id;
    if (e.type === "system" && e.subtype === "init") r.log(`started${e.model ? " on " + e.model : ""}`);
    else if (e.type === "assistant") { const t = (e.message?.content || []).map((b) => b.text || "").join(""); if (t.trim()) { r.text = t; r.log(`says: ${clip(t)}`); } }
    else if (e.type === "tool_call") {
      const k = Object.keys(e.tool_call || {})[0], v = (k && e.tool_call[k]) || {};
      let a = v.args ?? v.arguments; if (typeof a === "string") { try { a = JSON.parse(a); } catch {} }
      if (e.subtype === "started") r.log(`${k === "function" ? v.name : String(k || "tool").replace(/ToolCall$/, "")} ${argOf(a)}`);
      else if (v.result?.error || v.result?.failure) r.log(`tool error: ${clip(JSON.stringify(v.result.error || v.result.failure))}`);
    }
    else if (e.type === "result") { r.answer = e.result ?? r.text; r.own = e.result; r.error = !!e.is_error; r.log(`finished: ${e.subtype || "?"}`); }
  },
  gemini(e, r) {
    const u = e.step_update || e.init || e.result || {};
    if (e.conversation_id || u.conversation_id) r.session ||= e.conversation_id || u.conversation_id;
    if (e.event === "init") r.log(`started (${u.permission_mode || "?"})`);
    else if (e.event === "step_update") {
      const k = String(u.step_index);
      if (u.tool_info && !r.seen.has(k)) { r.seen.add(k); r.log(`${u.tool_info.name} ${argOf(u.tool_info.parameters)}`); }
      else if (u.subagent_info && !r.seen.has(k)) { r.seen.add(k); r.log(`subagent: ${argOf(u.subagent_info)}`); }
      else if (u.step_type === "agent_response") {
        const b = r.buf[k] || "", d = u.text_delta || "";
        if (u.state === "ACTIVE") r.buf[k] = b + d;
        else { const t = b && d.startsWith(b) ? d : b + d; if (t.trim()) { r.text = t; r.log(`says: ${clip(t)}`); } }
      }
    }
    else if (e.event === "result") { r.answer = u.response ?? r.text; r.own = u.response; r.error = !!u.status && u.status !== "SUCCESS"; r.log(`finished: ${u.status || "?"}`); }
  },
};

/** Runs one job to the end (in the foreground ask, or in the detached runner) and records the outcome. */
async function execJob(id) {
  const j = jget(id), brief = jtext(id, "brief.txt"), say = progressLog(id, !!process.stderr.isTTY && !j.from); let t0 = Date.now(), ticked = t0;
  let active = t0, saved = t0, why = "", child = null, reject = null, answer = "", code = 0;
  const r = { session: null, text: "", answer: null, error: false, seen: new Set(), buf: {}, log: (t) => { if (say(t)) active = Date.now(); } };
  jset(id, { pid: process.pid, active });
  const before = await gitSnap(j.folder);
  const stop = (w) => { if (why) return; why = w; if (child) killTree(child.pid); if (WIN && child) setTimeout((c) => { c.stdout?.destroy(); c.stderr?.destroy(); }, 2000, child);   // a leftover program can hold its output open after the CLI is gone
    reject?.(Object.assign(new Error(w), { why: w })); };
  const onSig = () => stop("stopped"); const SIGS = WIN ? ["SIGINT", "SIGHUP", "SIGBREAK"] : ["SIGTERM", "SIGINT", "SIGHUP"];
  for (const g of SIGS) process.on(g, onSig);
  const tick = setInterval(() => {
    const now = Date.now(), gap = now - ticked; ticked = now;
    if (gap > 5000 && child) { active = Math.min(now, active + gap); t0 += gap; }   // the computer slept: that time doesn't count
    if (pexist(jf(id, "stop"))) stop("stopped");
    else if (j.idle && now - active > j.idle * 1000) stop("stalled");
    else if (now - t0 > j.timeout * 1000) stop("timeout");
    if (active !== saved) { saved = active; jset(id, { active }); }
  }, 1000);
  const guard = new Promise((_, rej) => (reject = rej)); guard.catch(() => {});
  try {
    if (j.provider === "ollama") {
      const hist = j.parent ? readJSON(jf(j.parent, "history.json")) : null;
      r.log(`started on ${j.model}${hist ? " with the earlier conversation" : ""}`);
      const res = await Promise.race([ollamaAgent(j.model, brief, false, hist, { log: r.log, save: (h) => writeJSON(jf(id, "history.json"), h), stopped: () => !!why }), guard]);
      answer = res.answer; r.log("finished");
    } else {
      const { args, input } = cliArgs(j, brief), parse = j.stream ? PARSE[j.provider] : null;
      const raw = fs.createWriteStream(jf(id, "stdout.log")), errf = fs.createWriteStream(jf(id, "stderr.log")), rest = { o: "", e: "" };
      let plain = "", events = 0, lastOut = null;
      const line = (l, isErr) => {
        if (isErr) return r.log(l);
        if (l !== lastOut) { active = Date.now(); lastOut = l; }
        let e = null; if (parse && l.trimStart().startsWith("{")) { try { e = JSON.parse(l); } catch {} }
        if (!e) { plain += l + "\n"; return; }
        r.events = ++events; const had = r.session; try { parse(e, r); } catch {}
        if (r.session && !had) jset(id, { session: r.session });   // as early as possible: even a timed-out job can be continued
      };
      const feed = (k, isErr) => (d) => { (isErr ? errf : raw).write(d); const ls = (rest[k] + d).split(/\r?\n/); rest[k] = ls.pop(); for (const l of ls) line(l, isErr); };
      code = await new Promise((resolve) => {
        const p = prep(j.bin, args);
        child = spawn(p.cmd, p.args, { ...p.opts, cwd: j.folder, env: process.env, detached: !WIN, windowsHide: true, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
        child.on("error", (e) => { errf.write(String(e) + "\n"); r.log(`couldn't start ${j.bin}: ${e.message}`); resolve(127); });
        child.on("close", (c) => resolve(c ?? 1));
        child.on("exit", () => setTimeout((c) => { c.stdout.destroy(); c.stderr.destroy(); }, 2000, child).unref());   // a program it left running can hold its output open for hours
        if (child.pid) jset(id, { child: child.pid });
        if (input !== undefined) { child.stdin.on("error", () => {}); child.stdin.end(input); }
        child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
        child.stdout.on("data", feed("o")); child.stderr.on("data", feed("e", true));
        if (why) killTree(child.pid);
      });
      if (rest.o) line(rest.o, false); if (rest.e) line(rest.e, true);
      raw.end(); errf.end();
      if (parse && !events && plain.trim()) r.log("no stream events: read the output as plain text");
      answer = parse && events ? (r.answer ?? r.text) || (r.text || plain) : plain;
      if (r.error && code === 0) code = 1;
    }
  } catch (e) { if (!e.why) { code = 1; r.log(`error: ${e.message}`); fs.appendFileSync(jf(id, "stderr.log"), String(e.stack || e) + "\n"); } }
  clearInterval(tick); for (const g of SIGS) process.off(g, onSig);
  if (!why && pexist(jf(id, "stop"))) why = "stopped";   // subhub job stop may kill the CLI before the next tick sees its note
  answer = String(answer || "").trim();
  code = { timeout: 124, stalled: 12, stopped: 13 }[why] ?? (code === 0 && !answer ? 4 : code);
  if (why) say(why === "timeout" ? `timed out after ${j.timeout}s` : why === "stalled" ? `no activity for ${j.idle}s: stopped as stalled` : "stopped");
  const after = before && await gitSnap(j.folder), diff = !before ? [] : after ? await gitChanges(j.folder, before, after) : ["(git status failed)"];
  const changes = !diff.length ? "" : `SubHub: files in ${j.folder} that changed while ${j.sub} ran (git status; includes anything else working here):\n${diff.slice(0, 200).join("\n")}${diff.length > 200 ? `\n… and ${diff.length - 200} more` : ""}`;
  fs.writeFileSync(jf(id, "answer.txt"), answer); if (changes) fs.writeFileSync(jf(id, "changes.txt"), changes);
  const fin = jset(id, { state: why === "timeout" ? "timeout" : why || (code === 0 ? "done" : "failed"), code, ended: Date.now(), active, session: r.session || j.session || null, child: null });
  learn(fin, code && r.events ? r.own || "" : undefined);   // passive learning: every real ask updates the sub's health, for free
  try {   // usage and reset times, free: from the run's own events, or Antigravity's /quota
    if (r.usage) noteUsage(j.sub, r.usage, "ask");
    if (j.provider === "claude" && r.ranOn) {   // what each alias (opus, sonnet…) resolves to now, shown in the model list
      const f = path.join(CACHE, "claude-aliases.json"), m = readJSON(f) || {}, k = String(j.model).replace(/^'|'$/g, "");
      if (m[k]?.model !== r.ranOn) { m[k] = { model: r.ranOn, seen: Date.now() }; writeJSON(f, m); }
    }
    if (!j.probe) learnCost(j.sub, r.five0, r.five1);
    if (r.rejected) setHealth(j.sub, { state: "limit", reason: `${r.rejected.label} limit used up`, resets: r.rejected.resets }, "ask");
    else if (r.usage && j.provider === "claude" && !r.overage) limitFromUsage(j.sub, r.usage, "ask");
    if (j.provider === "gemini" && !j.probe) aside("_quota", j.sub);
  } catch {}
  return fin;
}

async function cmdJobs(args) {
  prune();
  const all = ls(JOBS).map(jload).filter((j) => j && !j.probe).sort((a, b) => b.started - a.started).filter((j, i) => j.state === "running" || i < 20), now = Date.now();
  if (args.includes("--json")) { console.log(JSON.stringify(all.map((j) => ({ ...j, sinceActivity: now - (j.active || j.started), continuable: !whyNot(j) })))); return; }
  if (!all.length) { console.log("No jobs yet."); return; }
  for (const j of all) console.log(`${j.id}  ${paint(j.state === "done" ? GREEN : j.state === "running" ? BOLD : j.state === "stopped" ? DIM : RED, j.state.padEnd(11))} ${j.sub.padEnd(10)} ${paint(DIM, (ago(now - j.started) + " ago").padEnd(11))} ${j.state === "running" ? `active ${ago(now - (j.active || j.started))} ago  ` : ""}${j.title || ""}`);
}
async function cmdJob(args) {
  const verb = ["tail", "result", "wait", "stop"].includes(args[0]) ? args[0] : "show", id = verb === "show" ? args[0] : args[1];
  if (!id) die(2, "name a job, for example: subhub job a1b2c3 (subhub jobs lists them)");
  let j = jload(id) || die(2, `no job '${id}'. subhub jobs lists them.`);
  if (verb === "show") console.log(args.includes("--json") ? JSON.stringify({ ...j, sinceActivity: Date.now() - (j.active || j.started), continuable: !whyNot(j) }) : describe(j));
  else if (verb === "tail") console.log(jtext(id, "progress.log").trimEnd().split("\n").slice(-(+args[2] || 20)).join("\n"));
  else if (verb === "result") { if (j.state === "running") { console.log(describe(j)); process.exit(14); } finish(j); }
  else if (verb === "wait") {
    const until = Date.now() + (args[2] === undefined ? 600 : Math.max(0, +args[2] || 0)) * 1000;
    while (j.state === "running" && Date.now() < until) { await sleep(Math.min(250, Math.max(50, until - Date.now()))); j = jload(id) || (pexist(jf(id, "job.json")) ? j : die(2, `no job '${id}' any more.`)); }
    if (j.state === "running") { console.log(describe(j, 5, true)); process.exit(14); }
    finish(j);
  } else {
    if (j.state !== "running") { console.log(`Job ${id} isn't running (${j.state}).`); return; }
    console.log(await stopJob(j));
  }
}
/** Stops a running job (its whole process tree) and says how to continue it. */
async function stopJob(j) {
  const id = j.id;
  fs.writeFileSync(jf(id, "stop"), String(Date.now()));
  if (j.child) killTree(j.child);
  for (let i = 0; i < 40 && j.state === "running"; i++) { await sleep(250); j = jget(id); }
  if (j.state === "running") { killTree(j.child, "SIGKILL"); killTree(j.pid, "SIGKILL"); j = jset(id, { state: "stopped", code: 13, ended: Date.now(), child: null }); }
  const w = whyNot(j);
  return `Stopped job ${id}. ${w ? `It can't be continued: ${w}.` : `Continue it: ${ME} ask --continue ${id} "<what to do next>"`}`;
}

// ---------------------------------------------------------------- Ollama: its HTTP API, every feature the model reports
const ollamaHost = () => { const h = process.env.OLLAMA_HOST || "127.0.0.1:11434"; return h.startsWith("http") ? h : "http://" + h; };
async function oapi(p, body, { base = ollamaHost(), auth = false, timeout = 1800000 } = {}) {
  const r = await fetch(base + p, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer " + process.env.OLLAMA_API_KEY } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(`Ollama ${p} failed (${r.status}): ${(await r.text()).slice(0, 300)}`);
  return r.json();
}
async function ollamaShow(model) {
  const d = await oapi("/api/show", { model }, { timeout: 30000 });
  const ctx = Object.entries(d.model_info || {}).find(([k, v]) => k.endsWith(".context_length") && typeof v === "number")?.[1] || 0;
  return { caps: d.capabilities || [], ctx, size: d.details?.parameter_size || "", thinking: d.thinking || {} };
}
async function ollamaModels() {
  let tags; try { tags = await oapi("/api/tags", undefined, { timeout: 3000 }); } catch { return null; }
  return Promise.all((tags.models || []).map(async (m) => {
    const name = m.name || m.model; let s = { caps: [], ctx: 0, size: "" };
    try { s = await ollamaShow(name); } catch {}
    return { name, caps: s.caps, ctx: s.ctx, size: s.size, cloud: !!(m.remote_host || /:cloud$|-cloud$/.test(name)) };
  }));
}
function ollamaDefault(reg) {   // the user's pick, else the first local model that can use tools, else the first model
  const o = reg.subs.find((s) => s.provider === "ollama"); const p = o && pref(o.name, "model"); if (p) return p;
  const ms = readJSON(path.join(CACHE, "ollama-models.json")) || [];
  return (ms.find((m) => !m.cloud && m.caps.includes("tools")) || ms[0])?.name || "";
}
const IMG = /\.(png|jpe?g|webp|gif|bmp)$/i;
function pathsIn(text, re) {
  const out = [];
  for (const m of text.match(/(?:[A-Za-z]:[\\/]|~|\.{0,2}[\\/])?[\w@%+=:,.\\/~-]+/g) || []) {
    const p = expand(m.replace(/^[.,;:()"']+|[.,;:()"']+$/g, ""));
    if (re.test(p) && isFile(p) && !out.includes(p)) out.push(p);
  }
  return out;
}
const tool = (name, description, props, required) => ({ type: "function", function: { name, description, parameters: { type: "object", properties: props, required } } });
const S = { type: "string" }, N = { type: "integer" };
// What a tool returns goes into the model's context, so it's limited. Every cut says so: a model that takes part of a file for all of it writes back only that part.
const PAGE = 28000, RESULT_MAX = 30000;
const tail = (s, n) => (s = s || "").length > n ? `[SubHub: only the last ${n} of ${s.length} characters]\n${s.slice(-n)}` : s;
const shellRun = (command, timeout = 300) => { const t0 = Date.now(), r = spawnSync(WIN && !/powershell/i.test(command) ? `chcp 65001>nul & ${command}` : command, { shell: true, encoding: "utf8", timeout: timeout * 1000, windowsHide: true, maxBuffer: 64 << 20 }); sweep(r, t0); return `exit ${r.status}\n${tail(r.stdout, 20000)}${tail(r.stderr, 5000)}`; };
function readPage({ path: p, offset = 0 }) {
  const t = fs.readFileSync(expand(p), "utf8"), from = Math.min(Math.max(0, Math.floor(+offset) || 0), t.length), end = Math.min(t.length, from + PAGE);
  if (!from && end === t.length) return t;
  return `[SubHub: characters ${from} to ${end} of ${t.length}. ${end < t.length ? `The file goes on: call read_file with offset ${end} for more. ` : ""}Change this file with edit_file.]\n${t.slice(from, end)}`;
}
function writeWhole({ path: p, content }) {
  const f = path.resolve(expand(p)), old = isFile(f) ? readText(f) : null;
  if (old && old.length > PAGE) throw new Error(`${p} has ${old.length} characters, more than read_file shows at once, so write_file could lose part of it. Nothing was written. Use edit_file; to replace the whole file on purpose, delete it first`);
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(content)); return `wrote ${String(content).length} characters to ${p}`;
}
function editFile({ path: p, old_text, new_text = "", all = false }) {
  const f = expand(p), raw = fs.readFileSync(f), t = raw.toString(), parts = old_text ? t.split(old_text) : [t], n = parts.length - 1;
  if (!Buffer.from(t).equals(raw)) throw new Error(`${p} isn't UTF-8 text, so edit_file would damage it. Nothing was changed`);
  if (!n) throw new Error(`old_text isn't in ${p}. Copy it exactly from read_file, with its spaces and line breaks. Nothing was changed`);
  if (n > 1 && String(all) !== "true") throw new Error(`old_text is in ${p} ${n} times. Add more of the text around it, or set all to true. Nothing was changed`);
  fs.writeFileSync(f, parts.join(new_text)); return `changed ${n} place${n === 1 ? "" : "s"} in ${p}`;
}
const TOOLS = {
  read_file: [readPage, tool("read_file", `Read a text file, up to ${PAGE} characters at a time; offset is the character to start from.`, { path: S, offset: N }, ["path"])],
  edit_file: [editFile, tool("edit_file", "Change part of an existing file: replaces old_text, copied exactly from the file, with new_text. old_text must be in the file once, unless all is true. Use this for existing files.", { path: S, old_text: S, new_text: S, all: { type: "boolean" } }, ["path", "old_text", "new_text"])],
  write_file: [writeWhole, tool("write_file", "Create a file, or replace a short one completely. content is the whole file.", { path: S, content: S }, ["path", "content"])],
  list_dir: [({ path: p = "." }) => fs.readdirSync(expand(p)).sort().slice(0, 500).map((e) => e + (isDir(path.join(expand(p), e)) ? "/" : "")).join("\n"), tool("list_dir", "List a folder.", { path: S }, [])],
  run_command: [({ command, timeout }) => shellRun(command, timeout), tool("run_command", `Run a shell command (${WIN ? "cmd.exe" : "sh"}) in the working folder; returns exit code and output.`, { command: S, timeout: N }, ["command"])],
};
const WEB = {
  web_search: [async ({ query, max_results = 5 }) => JSON.stringify((await oapi("/api/web_search", { query, max_results }, { base: "https://ollama.com", auth: true, timeout: 60000 })).results || []).slice(0, 20000), tool("web_search", "Search the web (Ollama web search).", { query: S, max_results: N }, ["query"])],
  web_fetch: [async ({ url }) => { const d = await oapi("/api/web_fetch", { url }, { base: "https://ollama.com", auth: true, timeout: 60000 }); return `${d.title || ""}\n${d.content || ""}`.slice(0, 20000); }, tool("web_fetch", "Fetch a web page's text.", { url: S }, ["url"])],
};
const self = (args, input) => spawnSync(process.execPath, [SELF, ...args], { encoding: "utf8", input, windowsHide: true, maxBuffer: 64 << 20 });
const SUBS = {
  subhub_list: [() => self(["list"]).stdout, tool("subhub_list", "List the user's other AI subscriptions (subs): what each is for, limits, models.", {}, [])],
  subhub_ask: [({ sub, brief, model = "default" }) => { const r = self(["ask", sub, model], brief); return `exit ${r.status}\n${tail(r.stdout, 20000)}${tail(r.stderr, 3000)}`; },
    tool("subhub_ask", "Hand a self-contained task to one sub; returns its answer.", { sub: S, brief: S, model: { type: "string", description: "a model id from subhub_list, or default" } }, ["sub", "brief"])],
};
async function transcribe(file, model) {
  const fd = new FormData();
  fd.append("model", model); fd.append("response_format", "text");
  fd.append("file", new Blob([fs.readFileSync(file)], { type: "audio/wav" }), path.basename(file));
  try { const r = await fetch(ollamaHost() + "/v1/audio/transcriptions", { method: "POST", body: fd }); return (await r.text()).trim(); }
  catch (e) { return `(couldn't transcribe: ${e.message})`; }
}
/** One task for an Ollama model, using what it supports: tools, vision, audio, thinking, its full context. */
async function ollamaAgent(model, task, driver, history = null, hooks = {}) {   // hooks: log(progress line), save(history), stopped()
  const s = await ollamaShow(model); const caps = s.caps, tools = {};
  if (caps.includes("tools")) {
    Object.assign(tools, TOOLS);
    if (process.env.OLLAMA_API_KEY) Object.assign(tools, WEB);
    if (driver && (+process.env.SUBHUB_DEPTH || 0) < (+process.env.SUBHUB_MAX_DEPTH || 1)) Object.assign(tools, SUBS);
  }
  const msg = { role: "user", content: task };
  if (caps.includes("vision")) { const imgs = pathsIn(task, IMG); if (imgs.length) msg.images = imgs.map((p) => fs.readFileSync(p).toString("base64")); }
  if (caps.includes("audio")) for (const w of pathsIn(task, /\.wav$/i)) msg.content += `\n\nTranscript of ${w}:\n${await transcribe(w, model)}`;
  if (!history) history = [{ role: "system", content: `You are working as an agent on the user's computer (${process.platform}), in ${process.cwd()}. `
    + (Object.keys(tools).length ? "Use your tools to read, change and check things instead of guessing. Change existing files with edit_file. " : "You have no tools: answer from the text you are given. ")
    + (tools.subhub_ask ? "You can hand self-contained tasks to the user's other AI subscriptions with subhub_list and subhub_ask; pick the sub that fits, never put secrets in a brief, and check what they return. " : "")
    + "Finish the task, then give a short final answer." }];
  history.push(msg);
  const req = { model, messages: history, stream: false, options: s.ctx ? { num_ctx: Math.min(s.ctx, +process.env.SUBHUB_OLLAMA_CTX || 65536) } : {} };
  if (Object.keys(tools).length) req.tools = Object.values(tools).map((t) => t[1]);
  if (caps.includes("thinking")) { const t = process.env.SUBHUB_OLLAMA_THINK; req.think = t ? ({ true: true, false: false }[t] ?? t) : true; }
  hooks.save?.(history);
  for (let i = 0; i < (+process.env.SUBHUB_OLLAMA_STEPS || 40); i++) {
    if (hooks.stopped?.()) throw Object.assign(new Error("stopped"), { why: "stopped" });
    hooks.log?.(`asking ${model} (step ${i + 1})`);
    const out = (await oapi("/api/chat", req)).message || {};
    history.push({ role: "assistant", content: out.content || "", ...(out.tool_calls ? { tool_calls: out.tool_calls } : {}) });
    hooks.save?.(history);
    if (!out.tool_calls?.length) { hooks.log?.(`says: ${clip(out.content)}`); return { answer: (out.content || "").trim(), history }; }
    for (const c of out.tool_calls) {
      const name = c.function?.name; let a = c.function?.arguments || {};
      if (typeof a === "string") { try { a = JSON.parse(a); } catch { a = {}; } }
      hooks.log?.(`${name} ${argOf(a)}`);
      let result; try { result = tools[name] ? await tools[name][0](a) : `no tool named ${name}`; } catch (e) { result = `error: ${e.message}`; }
      if (/^(error|no tool)/.test(String(result))) hooks.log?.(`${name}: ${clip(result)}`);
      if (process.env.SUBHUB_OLLAMA_VERBOSE) process.stderr.write(`· ${name} ${JSON.stringify(a).slice(0, 120)}\n`);
      result = String(result); if (result.length > RESULT_MAX) result = `[SubHub: only the first ${PAGE} of ${result.length} characters]\n${result.slice(0, PAGE)}`;
      history.push({ role: "tool", tool_name: name, content: result });
    }
    hooks.save?.(history);
  }
  return { answer: "Stopped before a final answer (step limit).", history };
}
async function cmdOllama(argv) {
  const args = [...argv]; let model = "";
  if (args[0] === "--model") { model = args[1]; args.splice(0, 2); }
  const reg = await fresh(); model ||= ollamaDefault(reg);
  if (!model) die(7, "Ollama isn't running or has no models.");
  const task = args.join(" ");
  if (task) { console.log((await ollamaAgent(model, task, true)).answer); return; }
  const rl = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
  process.stderr.write(`Local agent on ${model}. It can hand work to your subs. Ctrl-D to quit.\n`); let history = null; rl.prompt();
  for await (const line of rl) { if (line.trim()) { const r = await ollamaAgent(model, line, true, history); history = r.history; console.log(r.answer); } rl.prompt(); }
}

// ---------------------------------------------------------------- harnesses: the AI apps that can start SubHub's sub-agent
// SubHub provides, it doesn't take over. Connecting a harness writes one sub-agent called `subhub`, in that harness's own format and
// folder, so its model and its user find it next to the built-in ones. The harness starts it, or it does nothing: no hooks, nothing
// written into CLAUDE.md or AGENTS.md, no wrapped commands. Every file carries a "Written by SubHub" line, and disconnect removes them.
//
// id, name    what `subhub connect` takes and what people see
// bins, seen  commands and folders that mean it's on this computer (apps don't put a command on PATH)
// agent       its sub-agent file; fmt: md (default), toml or json; head: that harness's own fields
// skills      its skills folder, for the harnesses SubHub also gives its two skills
// brief       how to hand over the brief: heredoc, one quoted argument where an allow rule stops matching at a heredoc, or a file where the shell is cmd.exe
// wait, how   seconds per `job wait`, from its shell limits, and how to ask its shell tool for that long; tries: at most this many
// perm        what lets it run subhub without asking: rules in its own settings file, a rules file of ours, or a field in the agent
//             file; hint: what the user can add where SubHub won't write (their own config, in a format it can't edit safely)
// me          whether a command was run by it, from the environment
const at = (...p) => path.join(HOME, ...p), codexHome = () => process.env.CODEX_HOME || at(".codex");
const launcher = () => path.join(BIN, WIN ? "subhub.cmd" : "subhub");
/** What a sub-agent file calls: the full path, because an app's shell often has no ~/.local/bin on PATH. */
const CALL = WIN || /[^\w./-]/.test(launcher()) ? "subhub" : launcher();
const CALLS = [...new Set(["subhub", CALL])], VERBS = ["list", "ask", "job"];   // all a sub-agent needs: never update, install or signin
const XDG = process.env.XDG_CONFIG_HOME || at(".config"), ROAMING = process.env.APPDATA || at("AppData", "Roaming");
const each = (f) => CALLS.flatMap((c) => VERBS.map((v) => f(`${c} ${v}`)));
const WIDE = [...new Set([...CALLS, launcher()])];   // what 0.10.0-alpha and older allowed: every subhub command
const shellMap = (ask) => `  bash:\n    "*": deny\n${each((c) => `    ${JSON.stringify(c + " *")}: ${ask ? "ask" : "allow"}\n`).join("")}`;
const HARNESSES = [
  { id: "claude", name: "Claude Code", bins: ["claude"], seen: [at(".claude"), at("Library", "Application Support", "Claude", "claude-code")],
    agent: at(".claude", "agents", "subhub.md"), head: "tools: Bash, PowerShell\nmodel: haiku\nmaxTurns: 24\nomitClaudeMd: true\n", skills: at(".claude", "skills"),
    brief: "heredoc", wait: 150, how: "with the shell tool's timeout set to 180000",   // it moves a sub-agent's command to the background after 180 seconds
    // one shell's rules only: a rule for PowerShell keeps that tool on for a user whose Bash deny rules had turned it off
    perm: { json: at(".claude", "settings.json"), get rules() { return each((c) => `${WIN && !gitBash() ? "PowerShell" : "Bash"}(${c} *)`); },
      old: [...WIDE.map((c) => `Bash(${c} *)`), ...(WIN ? ["Bash", "PowerShell"].flatMap((t) => each((c) => `${t}(${c} *)`)) : []), "Skill(subhub:subhub)"] }, me: (e) => !!e.CLAUDECODE },
  { id: "codex", name: "Codex", bins: ["codex"], seen: [codexHome()], agent: path.join(codexHome(), "agents", "subhub.toml"), fmt: "toml", skills: path.join(codexHome(), "skills"),
    wait: 540, how: "and keep polling that same command with empty input until it exits", outside: WIN,   // its rules can't match a command that starts with PowerShell text
    note: WIN ? "On Windows, Codex asks before each `subhub ask`: its rules can't allow a brief that comes from PowerShell." : undefined,
    // Codex runs a command outside its sandbox, with the network, only when a rule allows all of it. One bad rules file drops every rule the user has.
    perm: { file: { path: path.join(codexHome(), "rules", "subhub.rules"), get text() { return stamp( `# ${MARK}\nprefix_rule(pattern = [${JSON.stringify(CALLS)}, ${JSON.stringify([...VERBS, "models", "usage"])}], decision = "allow")\n`); } } },
    me: (e) => !!(e.CODEX_THREAD_ID || e.CODEX_SESSION_ID) },
  { id: "cursor", name: "Cursor", bins: ["cursor-agent"], seen: [at(".cursor")], agent: at(".cursor", "agents", "subhub.md"), skills: at(".cursor", "skills"), wait: 100,
    perm: { json: at(".cursor", "cli-config.json"), rules: CALLS.map((c) => `Shell(${c})`), old: WIDE.filter((c) => !CALLS.includes(c)).map((c) => `Shell(${c})`) }, note: "The cursor-agent command doesn't read personal sub-agents: there, the subhub skill does the same. The permission is for that command; the Cursor app has its own setting.", me: (e) => !!e.CURSOR_AGENT },
  { id: "gemini", name: "Antigravity", bins: ["agy"], seen: [at(".gemini", "config"), at(".gemini", "antigravity-cli")], agent: at(".gemini", "config", "agents", "subhub.md"), skills: at(".gemini", "config", "skills"),
    head: "tools:\n  - run_command\n  - manage_task\n  - send_message\nsubagent: true\nmainAgent: false\nmodel: flash\n", wait: 240, reply: "Send back to the agent that started you", outside: true, note: "The permission is for the agy command; the Antigravity app has its own setting.",
    perm: { json: at(".gemini", "antigravity-cli", "settings.json"), rules: each((c) => `command(${c})`), old: WIDE.map((c) => `command(${c})`) }, me: (e) => !!e.ANTIGRAVITY_AGENT },
  { id: "opencode", name: "OpenCode", bins: ["opencode"], seen: [process.env.OPENCODE_CONFIG_DIR || path.join(XDG, "opencode")], agent: path.join(process.env.OPENCODE_CONFIG_DIR || path.join(XDG, "opencode"), "agents", "subhub.md"),
    unnamed: true, head: (ask) => `mode: subagent\npermission:\n  edit: deny\n  task: deny\n${shellMap(ask)}`, brief: "heredoc", wait: 540, how: "with a shell timeout of 600000", perm: { inline: true }, me: (e) => !!e.OPENCODE && !e.KILO_PID },
  { id: "copilot", name: "GitHub Copilot", bins: ["copilot"], seen: [process.env.COPILOT_HOME || at(".copilot")], agent: path.join(process.env.COPILOT_HOME || at(".copilot"), "agents", "subhub.agent.md"), head: 'tools: ["execute"]\n',
    wait: 240, how: "with the longest first wait the shell tool offers (use a short one for the other commands)", note: "One file serves Copilot CLI and Copilot in VS Code.",
    hint: `Start it with: copilot --allow-tool='shell(${CALL}:*)'`, me: (e) => !!e.COPILOT_CLI || e.AI_AGENT === "github_copilot_vscode_agent" },
  { id: "gemini-cli", name: "Gemini CLI", bins: ["gemini"], seen: [], agent: path.join(process.env.GEMINI_CLI_HOME || HOME, ".gemini", "agents", "subhub.md"),
    head: "kind: local\ntools:\n  - run_shell_command\nmax_turns: 30\ntimeout_mins: 60\n", wait: 240,   // it stops a command that prints nothing for 300 seconds
    perm: { file: { path: path.join(process.env.GEMINI_CLI_HOME || HOME, ".gemini", "policies", "subhub.toml"), get text() { return stamp(`# ${MARK}\n` + each((c) => `[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = ${JSON.stringify(c)}\ndecision = "allow"\npriority = 100\n`).join("\n")); } } }, me: (e) => !!e.GEMINI_CLI },
  { id: "grok", name: "Grok Build", bins: ["grok"], seen: [process.env.GROK_HOME || at(".grok")], agent: path.join(process.env.GROK_HOME || at(".grok"), "agents", "subhub.md"), wait: 100, how: "and collect its result if it moves to the background",
    hint: `In ~/.grok/config.toml, under [permission]: allow = ["Bash(${CALL} *)"]`, me: (e) => e.GROK_AGENT === "1" },
  { id: "droid", name: "Factory Droid", bins: ["droid"], seen: [at(".factory")], agent: at(".factory", "droids", "subhub.md"), head: 'model: inherit\ntools: ["Execute"]\nmcpServers: []\n', wait: 100,
    note: "Until you add its permission rule, Droid refuses the sub-agent's commands. `droid rules check` tells you whether the rule is right.",
    hint: `In ~/.factory/settings.json (add the rule to permissionRules if you have some): ${JSON.stringify({ permissionRules: { version: 1, rules: [{ id: "user/subhub", decision: "allow", match: { prefix: [CALL, VERBS] }, tests: { match: [`${CALL} list`], noMatch: ["git status"] } }] } })}` },
  { id: "qwen", name: "Qwen Code", bins: ["qwen"], seen: [process.env.QWEN_HOME || at(".qwen")], agent: path.join(process.env.QWEN_HOME || at(".qwen"), "agents", "subhub.md"), head: `tools:\n${WIN ? "  - write_file\n" : ""}  - run_shell_command\napprovalMode: bubble\n`,
    note: WIN ? "On Windows, Qwen Code asks before it writes the brief to a file." : undefined, brief: WIN ? "file" : undefined, wait: 540, how: "with the shell tool's timeout set to 600000", perm: { json: path.join(process.env.QWEN_HOME || at(".qwen"), "settings.json"), rules: each((c) => `Bash(${c} *)`) }, me: (e) => !!e.QWEN_CODE },
  { id: "kiro", name: "Kiro", bins: ["kiro-cli"], seen: [process.env.KIRO_HOME || at(".kiro")], agent: path.join(process.env.KIRO_HOME || at(".kiro"), "agents", "subhub.json"), fmt: "json", wait: 100,
    more: (ask) => ({ tools: ["shell"], includeMcpJson: false, ...(ask ? {} : { toolsSettings: { shell: { allowedCommands: each((c) => c.replace(/\./g, "\\.") + "( .*)?") } },   // for its older V2; permissions for V3
      permissions: { rules: [{ capability: "shell", match: each((c) => c + " *"), effect: "allow" }] } }) }), perm: { inline: true, user: true },
    hint: `In ~/.kiro/settings/permissions.yaml, allow the shell capability for "${CALL} *" and the subagent capability for "subhub".` },
  { id: "kimi", name: "Kimi Code", bins: [], seen: [process.env.KIMI_CODE_HOME || at(".kimi-code")], agent: path.join(process.env.KIMI_CODE_HOME || at(".kimi-code"), "agents", "subhub.md"), head: "tools:\n  - Bash\n", wait: 280, how: "with the Bash timeout set to 300 seconds",
    note: "Kimi asks the first time it runs subhub in a session. Its own rules can't allow just subhub." },
  { id: "goose", name: "Goose", bins: [], seen: [path.join(XDG, "goose"), path.join(ROAMING, "Block", "goose")], agent: at(".goose", "agents", "subhub.md"), brief: "heredoc", wait: 120, tries: 2, me: (e) => e.AGENT === "goose" },   // it gives a sub-agent 5 minutes
  { id: "kilo", name: "Kilo Code", bins: ["kilo", "kilocode"], seen: [process.env.KILO_CONFIG_DIR || path.join(XDG, "kilo")], agent: path.join(process.env.KILO_CONFIG_DIR || path.join(XDG, "kilo"), "agents", "subhub.md"),
    unnamed: true, head: (ask) => `mode: subagent\npermission:\n  edit: deny\n${shellMap(ask)}`, brief: "heredoc", wait: 540, how: "with the bash timeout set to 600000", perm: { inline: true }, me: (e) => !!e.KILO_PID },
  { id: "devin", name: "Devin", bins: ["devin"], seen: [WIN ? path.join(ROAMING, "devin") : path.join(XDG, "devin")], agent: path.join(WIN ? ROAMING : XDG, "devin", "agents", "subhub.md"), head: "allowed-tools:\n  - exec\n", wait: 60,
    hint: `In its config.json, under permissions.allow: "Exec(${CALL})"`, me: (e) => /^devin_/.test(e.AI_AGENT || "") },
  { id: "auggie", name: "Auggie", bins: ["auggie"], seen: [at(".augment")], agent: at(".augment", "agents", "subhub.md"), head: "tools:\n  - bash\n", wait: 60,
    hint: `In ~/.augment/settings.json, under toolPermissions: {"toolName":"bash","shellInputRegex":"^${CALL} ","permission":{"type":"allow"}}` },
  { id: "junie", name: "Junie", bins: ["junie"], seen: [at(".junie")], agent: at(".junie", "agents", "subhub.md"), head: 'tools: ["Bash"]\nallowPromptArgument: true\n', wait: 60,
    hint: `In ~/.junie/allowlist.json, under rules.executables.rules: {"prefix":"${CALL}","action":"allow"}` },
  { id: "cline", name: "Cline", bins: ["cline"], seen: [process.env.CLINE_DIR || at(".cline")], agent: path.join(process.env.CLINE_DIR || at(".cline"), "agents", "subhub.yaml"), head: "tools: run_commands\n", wait: 20, tries: 9 },   // 30 seconds a command, 5 minutes in all
  // These can't take a sub-agent from the user. They all read the shared skills folder, so there the skill does the job.
  { id: "shared", name: "Amp, Crush, Pi, Warp and Zed", bins: ["amp", "crush"], seen: [path.join(XDG, "amp"), path.join(XDG, "crush"), path.join(XDG, "zed"), at(".pi"), at(".warp")], skills: at(".agents", "skills"), only: ["subhub"],
    note: "These have no sub-agents you can add, so they get the subhub skill in ~/.agents/skills. Some other agents read that folder too.", me: (e) => ["crush", "pi"].includes(e.AI_AGENT) || e.AGENT === "crush" },
];
const ALIAS = { antigravity: "gemini", "claude-code": "claude", vscode: "copilot", "vs-code": "copilot", windsurf: "devin", amp: "shared", crush: "shared", pi: "shared", warp: "shared", zed: "shared" };
const harness = (id) => HARNESSES.find((h) => h.id === (ALIAS[id] || id));
const present = (h) => h.bins.some((b) => which(b)) || h.seen.some(pexist);
/** Which harness ran this command, from the environment it gives its commands; null when that says nothing. */
const callerHarness = (e = process.env) => HARNESSES.find((h) => h.me?.(e))?.id || null;

/** The subs a harness can start and what each is for, for its sub-agent's description: the one text every agent has in view from the start. Not the account the harness itself runs on by default, and nothing that changes by the hour, such as usage. */
function roster(h) {
  const subs = ranked(loadReg()).filter((s) => isOn(s.name) && s.state === "ok" && !(s.provider === h.id && !s.dir)); if (!subs.length) return "";
  const out = []; let room = 370;
  for (const s of subs) { const t = `${s.name} (${clip(pref(s.name, "use_for") || USE_FOR[s.provider], 90)})`; if ((room -= t.length + 2) < 0) break; out.push(t); }
  return `Subs now: ${out.join("; ")}${out.length < subs.length ? `; ${subs.length - out.length} more in \`subhub list\`` : ""}. `;
}
/** Brings the roster in the connected agents' files up to date. Only files this same version wrote and nobody changed: the rest is for install and connect. */
function syncAgents() {
  if (cfgProblem()) return;   // it can't tell which subs are off
  for (const h of HARNESSES) try {
    if (!h.agent || readText(h.agent)?.match(MARKED)?.[1] !== VERSION) continue;
    const f = wanted(h, runs(h) === "asks").find((x) => x.path === h.agent); if (f && fileState(f) === "old") fs.writeFileSync(f.path, f.text);
  } catch {}   // an agent's sandbox may not let it write there: the next command outside does it
}

// ---------- the sub-agent itself: one relay, written once and fitted to each harness
const ABOUT = (named) => `Runs one self-contained task on another of the user's AI subscriptions${named ? "" : " (another Claude account, Codex, Cursor, Antigravity or Ollama)"} through SubHub and returns its answer. Most subs are full agents: files, shell, web. `;
const WHEN = "Use it proactively, without being asked, for a self-contained piece of work that suits a sub: a second opinion or review from another model family, very long documents, PDFs or images, web research, parallel side work, or when your own usage runs low. Not for small steps or work that needs this conversation. ";
const BRIEF = "The sub starts fresh, so write a complete brief, without secrets. An optional first line `use: <sub> [model]` picks the sub; `continue: <job id>` follows up.";
function relay(h, call = CALL) {
  const file = h.brief === "file", both = h.id === "claude", ps = (WIN && !file) || both, ask = `${call} ask --bg <sub> <model>`;   // on Windows most agents use PowerShell; Claude Code has Git Bash, PowerShell or both, and its text is the same everywhere
  const fence = (t) => `\`\`\`\n${t}\n\`\`\``, doc = `The last line must be exactly SUBHUB_BRIEF_END. If the brief has a line like that itself, use another word in both places.\n\n${fence(`${ask} <<'SUBHUB_BRIEF_END'\n<brief>\nSUBHUB_BRIEF_END`)}`;
  const pwsh = `If a line of the brief starts with '@, put a space in front of it: it would end the text early.\n\n${fence(`${both ? "" : "$OutputEncoding = [Text.Encoding]::UTF8; "}@'\n<brief>\n'@ | ${ask}`)}`;
  const start = both ? `Use the Bash tool. ${doc}\n\n   Only if you have no Bash tool, use PowerShell. ${pwsh}` : ps ? `Use the form for your shell.\n\n   PowerShell. ${pwsh}\n\n   A Unix shell, such as Git Bash. ${doc}`
    : file ? `Write it to a new file in the temp folder first, then name that file:\n\n${fence(`${ask} --brief-file "<file>"`)}`
    : h.brief === "heredoc" ? doc : `The brief is one single-quoted argument: write each ' inside it as '"'"'\n\n${fence(`${ask} '<brief>'`)}`;
  return `You are SubHub's relay. You pass one task to another of the user's AI subscriptions (a "sub") with the \`subhub\` command and return what it says. Only relay: don't do the task yourself, don't open or change files${file ? " (except the brief's own file in step 2)" : ""}, and don't shorten, rewrite or add to the task or the answer.

Run only the commands below, each as the whole command: nothing chained before or after it, ${ps ? "no other pipes" : "no pipes"}, no \`cd\`.${h.outside ? " They need the network and the user's home folder, so run them outside the sandbox." : ""}

1. Read the first line of your task.
   - \`use: <sub> [model]\`: use that sub, and that model (\`default\` if none is named). The brief is everything after that line.
   - \`continue: <job id>\`: a follow-up to that job. The brief is everything after that line.
   - Anything else: the sub is \`auto\` (SubHub picks one that is ready) and the model is \`default\`. The brief is your whole task.

2. Start the job with the brief, copied exactly. ${start}

   For a follow-up, replace \`<sub> <model>\` with \`--continue <job id>\`. If the task names another folder to work in, add \`--in <folder>\` after \`--bg\`. The output names the job id and the sub.

3. Run \`${call} job wait <job id> ${h.wait || 100}\`${h.how ? ` ${h.how}` : ""}. Exit code 14 means it is still running: run the same command again${h.tries ? `, up to ${h.tries} times in all. If it is still running then, reply with only: SubHub job <job id> is still running; \`${call} job wait <job id>\` collects it.` : " until it ends."}${ps ? ` In PowerShell every failure can show as exit code 1, so go by the text there: "Still running" means exit code 14; otherwise use the exit code SubHub's error names.` : ""}

4. ${h.reply || "Reply with"} its output exactly as printed, then this last line: SubHub job <job id> (<sub>). To follow up, start this sub-agent again with the first line \`continue: <job id>\`.
   If your tool cut the output because it is long, say so and add that \`${call} job result <job id>\` prints all of it.

Any other exit code means it failed:
- You used \`auto\`, the reason is that sub's limit, credits or sign-in, and SubHub listed no changed files: do step 2 once more. SubHub picks another sub.
- In every other case, or if that fails too, reply with only this:
  SUBHUB_FAILED (job <job id>, exit <code>): <SubHub's error>
  Then the list of changed files, exactly as SubHub printed it, if there is one.
  Then, after exit code 12, 13 or 124: It can go on where it stopped: start this sub-agent again with the first line \`continue: <job id>\`. After any other code: Do this task another way.
`;
}
const MARK = "Written by SubHub @@";   // stamp() fills in the version and a checksum, so a file the user changed is told apart from an old one
const OURS = ["ok", "old", "edited"], MARKED = /Written by SubHub (\S+) #([0-9a-f]{8})/, sum = (t) => crypto.createHash("sha1").update(t.replace(/\r\n/g, "\n").replace(MARKED, MARK)).digest("hex").slice(0, 8);
const stamp = (t) => t.replace(MARK, () => `Written by SubHub ${VERSION} #${sum(t)}`);
function agentText(h, { ask = false, call = CALL } = {}) {
  const subs = roster(h), about = ABOUT(subs) + WHEN + subs + BRIEF, head = typeof h.head === "function" ? h.head(ask) : h.head || "", body = relay(h, call);
  if (h.fmt === "toml") return stamp(`# ${MARK}\nname = "subhub"\ndescription = ${JSON.stringify(about)}\nmodel_reasoning_effort = "low"\ndeveloper_instructions = '''\n${body}'''\n\n[features]\napps = false\nplugins = false\nmemories = false\n\n[skills]\ninclude_instructions = false\n`);
  if (h.fmt === "json") return stamp(JSON.stringify({ name: "subhub", description: about, prompt: `${body}\n<!-- ${MARK} -->`, ...h.more?.(ask) }, null, 2) + "\n");
  return stamp(`---\n${h.unnamed ? "" : "name: subhub\n"}description: ${JSON.stringify(about)}\n${head}# ${MARK}\n---\n\n${body}`);
}
const skillText = (name) => { const t = readText(path.join(SRC, "skills", name, "SKILL.md")); return t && stamp((WIN ? t : t.replaceAll("~/.subhub/bin/subhub", launcher())).replace(/\r\n/g, "\n").replace(/\n---\n/, `\n# ${MARK}\n---\n`)); };
/** Every file connecting a harness writes: the sub-agent first, then its skills. */
const filesOf = (h, ask) => [...(h.agent ? [{ path: h.agent, text: agentText(h, { ask }) }] : []),
  ...(h.skills ? (h.only || ["subhub", "subhub-config"]).map((n) => ({ path: path.join(h.skills, n, "SKILL.md"), text: skillText(n), skill: true })) : [])];

// ---------- writing and removing them
const readText = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const tilde = (p) => (p.startsWith(HOME + path.sep) ? "~" + p.slice(HOME.length) : p);
/** A file against what this version would write: missing, ok, old, edited (the user changed it) or foreign (not SubHub's). */
function fileState(f) {
  const t = readText(f.path); if (t === null) return "missing";
  const m = t.match(MARKED); if (!m) return t.startsWith("# Written by SubHub: lets Codex run subhub") ? "old" : "foreign";   // 0.10.0-alpha's rules file
  if (sum(t) !== m[2]) return "edited";
  return f.text && m[2] !== f.text.match(MARKED)[2] ? "old" : "ok";
}
/** Keeps a copy of a file next to it, and never over an earlier, different copy. Returns the copy's path. */
function keepCopy(file) {
  const t = readText(file); let b = `${file}.subhub-backup`;
  for (let n = 2; pexist(b) && readText(b) !== t; n++) b = `${file}.subhub-backup-${n}`;
  if (!pexist(b)) fs.copyFileSync(file, b); return b;
}
/** Writes one file. Never over a file SubHub didn't write; one the user changed is backed up first, or left alone on a refresh. */
function put(f, keep) {
  const s = fileState(f); if (s === "ok") return "";
  if (s === "foreign") return `${tilde(f.path)} isn't SubHub's, so it was left alone`;
  if (s === "edited" && keep) return `${tilde(f.path)} has your own changes, so it was left alone`;
  const kept = s === "edited" ? keepCopy(f.path) : "";
  fs.mkdirSync(path.dirname(f.path), { recursive: true }); fs.writeFileSync(f.path, f.text);
  return kept && `your changed version is now ${tilde(kept)}`;
}
function take(f) {
  const s = fileState(f); if (s === "missing" || s === "foreign") return;
  if (s === "edited") keepCopy(f.path);
  fs.rmSync(f.path); dropEmpty(path.dirname(f.path));
}
/** Removes a folder that is empty now, and the ones above it, up to the home folder. */
function dropEmpty(d) {
  const stay = [HOME, XDG, ...Object.values(process.env)].map((x) => path.join(x, ".").replace(/(?<=[^:\\/])[\\/]$/, ""));   // a folder the user's environment names, such as CODEX_HOME, must stay there
  try { for (; !stay.includes(d) && d !== path.dirname(d); d = path.dirname(d)) fs.rmdirSync(d); } catch {}
}
/** An agent's own settings file: its contents, {} when there is none yet (or it's empty), null when it can't be read as a JSON object. Never write over null. */
function readSettings(file) {
  if (!pexist(file) || readText(file)?.trim() === "") return {};
  const o = readJSON(file); return o && typeof o === "object" && !Array.isArray(o) ? o : null;
}
/** Saves an agent's own settings file: a copy of the original first (once), through a symlink, with the file's own mode. */
function writeSettings(file, o) {
  if (!pexist(file)) return writeJSON(file, o);
  if (!pexist(file + ".subhub-backup")) fs.copyFileSync(file, file + ".subhub-backup");
  writeJSON(real(file), o, fs.statSync(file).mode & 0o777);
}
/** Whether the user had this settings file with nothing in it. Any other one that ends up empty was made by SubHub, and goes. */
const wasEmpty = (file) => /^\s*(\{\s*\})?\s*$/.test(readText(file + ".subhub-backup") ?? "x");
/** Adds or removes entries in permissions.allow of a JSON settings file. */
function allow(add, file, rules) {
  if (!rules.length || (!add && !pexist(file))) return;
  const o = readSettings(file), p = o?.permissions;
  if (!o || (p !== undefined && (typeof p !== "object" || !p || Array.isArray(p) || (p.allow !== undefined && !Array.isArray(p.allow))))) {   // never write over what can't be read
    const t = readText(file) || "", there = rules.filter((r) => t.includes(JSON.stringify(r)));
    if (add ? there.length < rules.length : there.length) process.stderr.write(`  SubHub: ${tilde(file)} ${o ? "has permissions in a form SubHub doesn't know" : "isn't valid JSON"}; ${add ? "add these to" : "take these out of"} permissions.allow yourself: ${(add ? rules : there).join(", ")}\n`);
    return;
  }
  const had = p?.allow || [], next = add ? [...had, ...rules.filter((r) => !had.includes(r))] : had.filter((r) => !rules.includes(r));
  if (next.length === had.length) return;
  o.permissions = { ...(o.permissions || {}), allow: next };
  if (!next.length) { delete o.permissions.allow; if (!Object.keys(o.permissions).length) delete o.permissions; }
  if (!Object.keys(o).length && !wasEmpty(file)) return fs.rmSync(real(file));   // SubHub made this file
  writeSettings(file, o);
}
/** Whether a harness runs subhub without asking: free, asks (connect can change it) or user (only the user can, see its hint). */
function runs(h) {
  const p = h.perm; if (!p) return "user";
  if (p.inline) { const t = readText(h.agent) || "", asks = p.user ? MARKED.test(t) && !t.includes('"allowedCommands"') : /^\s+"\S*subhub list \*": ask$/m.test(t); return asks ? "asks" : p.user ? "user" : "free"; }
  if (p.file) return OURS.includes(fileState(p.file)) ? "free" : "asks";
  const a = readSettings(p.json)?.permissions?.allow, had = Array.isArray(a) ? a : []; return p.rules.every((r) => had.includes(r)) || p.old?.some((r) => had.includes(r)) ? "free" : "asks";
}
/** Adds or takes out what lets a harness run subhub without asking. Returns what the user should know. */
function permit(h, on, keep) {
  const p = h.perm; if (!p || p.inline) return "";
  if (p.file) { if (on) return put(p.file, keep); take(p.file); return ""; }
  if (p.old) allow(false, p.json, p.old.filter((r) => !p.rules.includes(r))); allow(on, p.json, p.rules); return "";
}

// ---------- what 0.10.0-alpha and older set up: plugins through each agent's plugin manager, or a copied skill
const quiet = (bin, args) => run(bin, args, { timeout: 180000 }).code === 0;
/** Claude Code's own install of the SubHub plugin: its version, or "" when there is none. */
function claudePlugin() {
  const p = readJSON(at(".claude", "plugins", "installed_plugins.json"))?.plugins; if (!p) return "";
  const e = Object.entries(p).find(([k]) => k.startsWith("subhub@"))?.[1]; if (!e) return "";
  const one = Array.isArray(e) ? e[0] : e; return (one?.installPath && versionIn(path.join(one.installPath, "bin", "subhub.mjs"))) || one?.version || "unknown";
}
// SKILL.md of every version up to 0.10.0-alpha, so a copy the user changed is told apart
const OLD_SKILLS = ["566d42c9", "a11940ea", "3a01ec82", "068adad3", "06ecc152", "f258efab", "58d7c777", "c173bb0d"], sha8 = (t) => crypto.createHash("sha1").update(t.replace(/\r\n/g, "\n")).digest("hex").slice(0, 8);
/** The skill folder an older `subhub connect` copied for a harness, or "". A link, or a copy the user got elsewhere (npx skills add), isn't one: old versions also left their permission next to theirs. */
function oldSkill(h) {
  const d = h.skills && h.agent ? path.join(h.skills, "subhub") : ""; try { if (!d || fs.lstatSync(d).isSymbolicLink()) return ""; } catch { return ""; }
  if (["bin/subhub.mjs", ".claude-plugin/plugin.json"].some((f) => pexist(path.join(d, f)))) return d;
  const t = readText(path.join(d, "SKILL.md")), allowed = h.perm.file ? fileState(h.perm.file) !== "missing" : /\((\S.*)?subhub\)"/.test(readText(h.perm.json) || "");
  return h.id !== "claude" && t && !MARKED.test(t) && allowed && (OLD_SKILLS.includes(sha8(t)) || /^# SubHub: delegate to the user's other AI/m.test(t)) ? d : "";
}
/** Removes what an older version copied into a skill folder. The user's own files there stay, and so does a changed SKILL.md, as a copy. */
function dropOldSkill(d) {
  const f = path.join(d, "SKILL.md"), t = readText(f); if (t && !OLD_SKILLS.includes(sha8(t))) keepCopy(f);
  if (["registry.json", "accounts", "jobs"].some((x) => pexist(path.join(d, x)))) fs.rmSync(d, { recursive: true, force: true });   // a copy of all of ~/.subhub, sign-ins included
  else for (const x of ["SKILL.md", "plugin.json", ".claude-plugin", ".codex-plugin", "bin", "hooks", "agents", "skills"]) fs.rmSync(path.join(d, x), { recursive: true, force: true });
  dropEmpty(d);
}
/** The version of a SubHub plugin installed through a harness's own plugin manager, or "". */
const PLUGIN = { claude: claudePlugin, gemini: () => (pexist(at(".gemini", "config", "plugins", "subhub")) ? "unknown" : ""),
  codex: () => { const d = path.join(codexHome(), "plugins", "cache", "subhub", "subhub"); return ls(d).length ? ls(d).map((v) => versionIn(path.join(d, v, "bin", "subhub.mjs"))).find(Boolean) || "unknown" : ""; } };   // Codex leaves an empty folder behind
const pluginOf = (h) => PLUGIN[h.id]?.() || "";
/** A plugin as new as this engine stays. In Claude Code it brings the sub-agent and the skills, in Codex only the skills. */
const pluginStays = (h) => { const v = pluginOf(h); return !!v && !newer(VERSION, v); };
const wanted = (h, ask) => (pluginStays(h) ? filesOf(h, ask).filter((f) => h.id !== "claude" && !f.skill) : filesOf(h, ask));
const legacy = (h) => !!((pluginOf(h) && !pluginStays(h)) || oldSkill(h));
/** Takes an older setup out, so the sub-agent isn't there twice; all: also a plugin of this version. Returns what the user has to do when SubHub can't. */
function unplug(h, all) {
  const d = oldSkill(h); if (d) dropOldSkill(d);
  if (!pluginOf(h) || (!all && pluginStays(h))) return "";
  const b = binFor(h.id), names = h.id === "claude" ? ["uninstall", "subhub@subhub"] : h.id === "codex" ? ["remove", "subhub@subhub"] : ["uninstall", "subhub"];
  if (b) { quiet(b, ["plugin", ...names]); if (h.id !== "gemini") quiet(b, ["plugin", "marketplace", "remove", "subhub"]); }
  return pluginOf(h) ? `its SubHub plugin${all ? "" : ", from an older version,"} is still installed, and SubHub couldn't remove it. Remove it in ${h.name}'s own plugin settings${all ? "" : ", then connect again"}` : "";
}

/** One harness as the user sees it. state: off, on, or update (connected by another version, or a file is missing). */
function look(h) {
  const files = wanted(h, runs(h) === "asks").map((f) => ({ ...f, state: fileState(f) })), main = files[0], what = h.agent ? "sub-agent" : "skill";
  const viaPlugin = !main, ours = !!main && OURS.includes(main.state), connected = viaPlugin || ours || legacy(h);
  const edited = files.filter((f) => f.state === "edited"), stale = connected && (legacy(h) || files.some((f) => f.text && ["old", "missing"].includes(f.state)));
  const message = main?.state === "foreign" && !legacy(h) ? `${tilde(main.path)} is a ${what} called subhub that SubHub didn't write, so SubHub leaves it alone. Rename it to connect ${h.name}.`
    : edited.length ? `You changed ${edited.map((f) => tilde(f.path)).join(" and ")}, so updates leave ${edited.length > 1 ? "them" : "it"} alone. Turn ${h.name} off and on for the standard version.` : "";
  return { id: h.id, name: h.name, installed: present(h), connected, state: !connected ? "off" : stale ? "update" : "on", via: viaPlugin ? "plugin" : ours ? "files" : connected ? "older" : "",
    native: !!h.agent, runs: runs(h), files: [...files, ...(h.perm?.file ? [{ ...h.perm.file, path: h.perm.file.path, state: fileState(h.perm.file) }] : [])].filter((f) => OURS.includes(f.state)).map((f) => tilde(f.path)),
    allowed: h.perm?.json && connected && runs(h) === "free" ? { file: tilde(h.perm.json), rules: h.perm.rules } : null, agentFile: main ? tilde(main.path) : "", hint: h.hint || "", note: h.note || "", message };
}
/** Offers SubHub's sub-agent to a harness. ask: it keeps asking the user before each subhub command. keep: a refresh, so the user's own edits stay. */
function connect(h, { ask = false, keep = false } = {}) {
  const say = (t) => console.log(`  ${h.name}: ${t}`), fail = (t) => { process.exitCode = 1; say(t); };
  if (!present(h)) return say("not found on this computer, skipped");
  if (h.skills) needPlugin();
  const old = oldSkill(h), main = wanted(h, ask)[0]; if (main && !old && fileState(main) === "foreign") return fail(`not connected. ${look(h).message}`);
  const stuck = unplug(h); if (stuck) return fail(stuck);
  const files = wanted(h, ask), extra = filesOf(h, ask).filter((f) => !files.some((x) => x.path === f.path)); extra.forEach(take);   // what its plugin brings already
  const notes = [...files.map((f) => put(f, keep)), permit(h, !ask, keep)].filter(Boolean);
  say(`connected ${files.length ? `(${tilde(files[0].path)})` : "through its SubHub plugin"}${runs(h) === "asks" ? ". It asks you before each subhub command" : ""}`);
  for (const n of notes) process.stderr.write(`  ${h.name}: ${n}.\n`);   // on stderr, so the Mac app shows it
  if (h.note && !keep) console.log(`    ${h.note}`);
  if (runs(h) === "user" && h.hint) console.log(`    To let it run subhub without asking: ${h.hint}`);
}
function disconnect(h) {
  const stuck = unplug(h, true); for (const f of filesOf(h)) take(f); permit(h, false);
  if (stuck) process.exitCode = 1;
  console.log(`  ${h.name}: ${stuck || "disconnected"}`);
}
/** Every harness that has anything of SubHub's left, also just a permission. */
function disconnectAll() { for (const h of HARNESSES) if (look(h).connected || filesOf(h).some((f) => OURS.includes(fileState(f)))) disconnect(h); else permit(h, false); }
/** Prints what connecting would write, and writes nothing. */
function showFiles(h, ask) {
  const p = h.perm, out = wanted(h, ask).filter((f) => f.text).map((f) => `# ${f.path}\n\n${f.text}`);
  if (pluginStays(h)) out.unshift(`# ${h.name}'s SubHub plugin already brings ${out.length ? "the skills" : "the sub-agent and the skills"}\n`);
  if (!ask && p?.file) out.push(`# ${p.file.path}\n\n${p.file.text}`);
  if (!ask && p?.json) out.push(`# ${p.json}: added to permissions.allow\n\n${p.rules.join("\n")}\n`);
  if (h.hint) out.push(`# To let it run subhub without asking\n\n${h.hint}\n`);
  emit(out.join("\n").trimEnd());
}
const targets = (words, all) => { const out = []; for (const w of words) { if (w === "all") out.push(...all()); else out.push(harness(w) || die(2, `unknown agent '${w}': ${HARNESSES.map((h) => h.id).join(", ")} or all.`)); } return [...new Set(out)]; };

// The always-on rule 0.10.0-alpha and older wrote into each agent's global instructions file: only taken out now.
const RULE_START = "<!-- subhub:start", RULE_END = "<!-- subhub:end -->", RULE_STATE = path.join(SH, "rules.json");
const RULE_FILES = () => [at(".claude", "CLAUDE.md"), path.join(codexHome(), "AGENTS.override.md"), path.join(codexHome(), "AGENTS.md"), at(".gemini", "config", "AGENTS.md")];
/** Removes the block and the separator SubHub added; deletes the file only if SubHub created it and it's now empty. The rest stays byte for byte. */
function removeRules(file) {
  const text = readText(file), s = text === null ? -1 : text.indexOf(RULE_START), e = s < 0 ? -1 : text.indexOf(RULE_END, s); if (e < 0) return false;
  const rec = (readJSON(RULE_STATE) || {})[file] || { created: !pexist(file + ".subhub-backup"), before: null };
  let head = text.slice(0, s), tail = text.slice(e + RULE_END.length).replace(/^\r?\n/, "");
  if (rec.before === null) { const m = head.match(/(\r?\n)\1$/); if (m && /\S/.test(head)) head = head.slice(0, -m[1].length); }   // no record: undo a usual blank line
  else if (rec.before && head.endsWith(rec.before)) head = head.slice(0, -rec.before.length);
  if (head && tail && !head.endsWith("\n")) head += text.includes("\r\n") ? "\r\n" : "\n";   // never join two of the user's lines
  const next = head + tail;
  if (!next && rec.created) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, next);
  return true;
}
/** Replaces a folder with a copy of another. The old one goes only once the new one is complete.
 * The filter keeps Node on its JavaScript copy: the C++ one in 22.17 to 24.14 misreads non-English paths on Windows (nodejs/node issue 61878). */
function copyDir(from, to) {
  const t = `${to}.${process.pid}.t`, rm = (d) => fs.rmSync(d, { recursive: true, force: true });
  try { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.cpSync(from, t, { recursive: true, filter: () => true }); rm(to); rename(t, to); } finally { rm(t); }
}
/** Stops before anything is changed when the skills connect copies are missing. */
const needPlugin = () => pexist(path.join(SRC, "skills", "subhub", "SKILL.md")) || die(1, `SubHub's plugin files are missing from ${SRC}, so nothing was changed. Install SubHub again: https://github.com/PrimeNexes/SubHub#install`);

// ---------------------------------------------------------------- install, uninstall, sign-in, settings
/** Takes out everything older versions put in the way of a harness, or left behind: the always-on rules, the redirect hook's settings, the
 * status line tap nobody asked for, broad allow rules, relay agents, the old shell engine. */
function migrate() {
  const known = Object.keys(readJSON(RULE_STATE) || {}), cleaned = [...new Set([...RULE_FILES(), ...known])].filter(removeRules); fs.rmSync(RULE_STATE, { force: true });
  for (const f of known) if (/^AGENTS\.(override\.)?md$/.test(path.basename(f)) && path.dirname(f) !== codexHome()) { const r = { path: path.join(path.dirname(f), "rules", "subhub.rules") }; if (fileState(r) === "old") take(r); }   // a Codex folder that was moved then
  if (cleaned.length) console.log(`  Took SubHub's always-on rule out of ${cleaned.map(tilde).join(", ")}.`);
  const c = readJSON(CFG); if (c && ("hook" in c || "hook_types" in c)) { delete c.hook; delete c.hook_types; writeJSON(CFG, c); }
  if (!cfgProblem() && c?.statusline !== true && statusTap(false).length) console.log("  Gave Claude Code its own status line back. `subhub tracking on` records usage through it again.");
  const old = path.join(SH, "ask"), sd = at(".claude", "skills", "subhub");
  if (pexist(path.join(sd, ".claude-plugin", "plugin.json")) && !pexist(path.join(sd, "bin", "subhub.mjs"))) fs.rmSync(sd, { recursive: true, force: true });
  try { for (const f of fs.readdirSync(at(".claude", "agents"))) { const p = at(".claude", "agents", f); if (/^subhub-.*\.md$/.test(f) && fs.readFileSync(p, "utf8").includes("Written by SubHub")) fs.rmSync(p); } } catch {}
  allow(false, at(".claude", "settings.json"), [`Bash(${old} *)`, "Bash(~/.subhub/bin/subhub *)"]);
  allow(false, at(".gemini", "antigravity-cli", "settings.json"), [`command(${old})`]); allow(false, at(".cursor", "cli-config.json"), [`Shell(${old})`]);
  for (const h of HARNESSES) if (h.perm?.old && !look(h).connected) allow(false, h.perm.json, h.perm.old);
  for (const f of ["subhub-ollama", "subs.md", "registry.tsv", "ask", "hook-denied.json"]) fs.rmSync(path.join(f === "subhub-ollama" ? BIN : SH, f), { force: true });
  for (const d of ["models", "run"]) fs.rmSync(path.join(SH, d), { recursive: true, force: true });
}
const LINK = at(".local", "bin", "subhub");
/** Whether ~/.local/bin/subhub is ours to replace: missing, or a link to this engine's launcher. */
const ourLink = () => { try { return fs.lstatSync(LINK).isSymbolicLink() && path.resolve(path.dirname(LINK), fs.readlinkSync(LINK)).startsWith(SH + path.sep); } catch { return true; } };
/** subhub.cmd. cmd.exe goes back to a batch file for its next line, so the last line ends the batch file before node starts, as npm's launchers do: uninstall deletes the
 * file while it runs. An older launcher that runs during an update goes on reading here at its own end, byte 38, which is the third line: that line sends it home. */
const CMD_LAUNCHER = ["@echo off", 'setlocal & set "subhub=1"', "if not defined subhub exit /b", 'goto #_x_# 2>nul || title %COMSPEC% & node "%~dp0subhub.mjs" %*', ""].join("\r\n");
/** Windows: puts SubHub's folder on the user's PATH, or takes it off. It works on the value as stored, so %VARIABLES% in it stay, and writes it only when it
 * changes. The folder goes over in the environment: a user name can hold an apostrophe or an accent. → "changed", "same", or "" when PowerShell couldn't do it. */
function userPath(add) {
  const ps = ["$ErrorActionPreference = 'Stop'", "$b = $env:SUBHUB_BIN", "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)", "$old = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
    "$kind = if ($old) { $k.GetValueKind('Path') } else { 'ExpandString' }", "$rest = @($old -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ne $b }) -join ';'",
    add ? "$new = if ($rest -cne $old) { $old } elseif ($old) { $old.TrimEnd(';') + ';' + $b } else { $b }" : "$new = $rest",
    "if ($new -ceq $old) { 'same' } else { $k.SetValue('Path', $new, $kind); [Environment]::SetEnvironmentVariable('SUBHUB_BIN', $null, 'User'); 'changed' }"];   // the last call tells open programs that the environment changed
  const r = run("powershell", ["-NoProfile", "-Command", ps.join("; ")], { env: { ...process.env, SUBHUB_BIN: BIN } });
  return r.code === 0 ? r.out.trim() : "";
}
/** Puts `subhub` on PATH and finds the accounts. Connects only what the user names; what is connected already is brought up to date. */
async function cmdInstall({ want = [], check = false } = {}) {
  targets(want, () => []); needPlugin(); if (!INSTALLED) copyDir(SRC, path.join(KEPT, "plugins", "subhub"));   // the skills, for connecting later
  fs.mkdirSync(BIN, { recursive: true });
  if (!INSTALLED) fs.copyFileSync(SELF, path.join(BIN, "subhub.mjs"));
  if (WIN) {   // subhub.cmd for PowerShell and cmd, subhub for Git Bash, which doesn't find a .cmd by its bare name
    fs.writeFileSync(path.join(BIN, "subhub.cmd"), CMD_LAUNCHER);
    fs.writeFileSync(path.join(BIN, "subhub"), `#!/bin/sh\nexec node "$(dirname "$0")/subhub.mjs" "$@"\n`);
    const done = userPath(true);
    if (done === "changed") console.log(`  Added ${BIN} to your user PATH. Open a new terminal to use subhub.`);
    else if (!done) console.log(`  SubHub couldn't add its folder to your user PATH. Add it yourself, so your agents find subhub: ${BIN}`);
  } else {   // an app's shell may have no node on PATH: fall back to the one that installed SubHub
    fs.writeFileSync(path.join(BIN, "subhub"), `#!/bin/sh\nn=$(command -v node) || n="${process.execPath}"\n[ -x "$n" ] || { echo "SubHub needs Node.js 18 or newer: https://nodejs.org" >&2; exit 127; }\nexec "$n" "${path.join(BIN, "subhub.mjs")}" "$@"\n`);
    fs.chmodSync(path.join(BIN, "subhub"), 0o755);
    fs.mkdirSync(path.dirname(LINK), { recursive: true });
    if (ourLink()) { fs.rmSync(LINK, { force: true }); fs.symlinkSync(path.join(BIN, "subhub"), LINK); }
    else console.log(`  ${tilde(LINK)} is something else, so it was left alone. SubHub is ${tilde(launcher())}.`);
  }
  console.log(`SubHub ${VERSION}: installed (${launcher()})`);
  const were = HARNESSES.map((h) => ({ h, on: look(h).connected, ask: runs(h) === "asks" })).filter((x) => x.on);   // before migrate changes any of it
  const add = targets(want, () => HARNESSES.filter(present)).filter((h) => !were.some((x) => x.h === h));
  migrate();
  console.log("Finding your AI accounts…");
  const reg = await refresh();
  for (const s of reg.subs) console.log(`  ${s.name.padEnd(10)} ${s.email} · ${s.label} (${s.state})`);
  if (!reg.subs.length) console.log("  None yet. Sign in to Claude Code, Codex, Cursor or Antigravity, or start Ollama, then run `subhub refresh`.");
  if (were.length) { console.log("Updating the agents you connected…"); for (const x of were) connect(x.h, { ask: x.ask, keep: true }); }
  if (add.length) { console.log("Connecting…"); for (const h of add) connect(h); }
  if (!HARNESSES.some(pluginOf)) for (const f of [".claude-plugin", ".agents", "source.json"]) fs.rmSync(path.join(KEPT, f), { recursive: true, force: true });
  if (check) { console.log("Testing your subs: free checks first, then one tiny prompt where those can't tell."); printChecks(await checkSubs()); }
  const left = HARNESSES.filter((h) => present(h) && !look(h).connected), onPath = WIN || (ourLink() && (process.env.PATH || "").split(":").includes(path.dirname(LINK)));
  if (left.length) console.log(`Found, not connected: ${left.map((h) => h.name).join(", ")}.\nOffer SubHub's sub-agent to the ones you want: ${onPath ? "subhub" : tilde(launcher())} connect ${left.map((h) => h.id).join(" ")}`);
  console.log(`Done.${check ? "" : " `subhub check` tests which subs work (it sends some of them one tiny prompt)."}`);
  // new terminal windows are login shells on a Mac, and usually not on Linux
  if (!onPath && ourLink()) console.log(`\nTo type just subhub, run this once, then open a new terminal:\n  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/${/zsh/.test(process.env.SHELL || "") ? (MAC ? ".zprofile" : ".zshrc") : MAC ? ".bash_profile" : ".bashrc"}`);
}
/** Takes SubHub out of every harness and off PATH. The sign-ins, settings and jobs in ~/.subhub stay: only the user deletes those. */
function cmdUninstall() {
  disconnectAll(); migrate(); statusTap(false); const c = readJSON(CFG); if (c?.statusline) { delete c.statusline; writeJSON(CFG, c); }
  if (WIN) { if (!userPath(false)) console.log(`  SubHub couldn't take its folder off your user PATH. Remove it yourself: ${BIN}`); }
  else if (ourLink()) fs.rmSync(LINK, { force: true });
  for (const d of [BIN, KEPT, CACHE, path.join(SH, "src")]) fs.rmSync(d, { recursive: true, force: true });
  console.log(`SubHub is uninstalled. Your settings, job history and the accounts you signed in through SubHub are still in ${tilde(SH)}: delete that folder to remove them too.`);
}
/** Codex's sign-in page answers to the computer Codex runs on. From another PC only its device code works. */
const codexLogin = (bin) => (process.env.SUBHUB_REMOTE && /--device-auth/.test(run(bin, ["login", "--help"]).out) ? ["login", "--device-auth"] : ["login"]);
async function cmdSignin(args) {
  const inherit = (bin, a, env) => spawnSync(prep(bin, a).cmd, prep(bin, a).args, { ...prep(bin, a).opts, env, stdio: "inherit" });
  if (args[0] === "claude" && args[1] === "--new") {
    const email = args.includes("--email") ? args[args.indexOf("--email") + 1] : "";
    const reg = loadReg(), n = nextName(reg, "claude"), d = path.join(SH, "accounts", n); fs.mkdirSync(d, { recursive: true });
    console.log(`Signing a new Claude account in to ${d}. Pick the organization (personal or team) in the browser.`);
    const r = inherit(binFor("claude") || die(127, "Claude Code isn't installed."), ["auth", "login", ...(email ? ["--email", email] : []), ...(args.includes("--sso") ? ["--sso"] : [])], envFor("claude", d));
    if (r.status !== 0) { process.exitCode = 1; try { fs.rmdirSync(d); } catch {} }   // only when nothing was saved in it
    await refresh(); return;
  }
  if (args[0] === "codex" && args[1] === "--new") {
    const bin = binFor("codex") || die(127, "Codex CLI isn't installed.");
    const reg = await fresh(false), ign = ignored();
    fs.mkdirSync(ACCOUNTS, { recursive: true, mode: 0o700 });
    // Removed subs keep their credentials. Only ever sign in to a folder we created exclusively for this attempt.
    const root = real(ACCOUNTS);
    let i = nextNumber(reg, "codex"), dir;
    do { dir = path.join(root, `codex-${i++}`); } while (pexist(dir) || ign.includes(`codex:${dir}`));
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, "config.toml"), 'cli_auth_credentials_store = "file"\n', { mode: 0o600 });
    console.log(`Choose a new ChatGPT account in the browser. Codex will save its sign-in in ${dir}.`);
    const result = inherit(bin, codexLogin(bin), envFor("codex", dir));
    const who = codexWho(dir);
    if (result.status !== 0 || !who) {
      fs.rmSync(dir, { recursive: true, force: true });
      die(1, result.status !== 0 ? "Codex sign-in did not finish." : "Codex did not save a ChatGPT sign-in in auth.json. Check your credential storage settings.");
    }
    const updated = await refresh(), mine = updated.subs.find((s) => s.provider === "codex" && s.dir === dir);
    if (!mine) {
      const dup = updated.subs.find((s) => s.provider === "codex" && duplicateAccount(s, who));
      if (dup) {
        fs.rmSync(dir, { recursive: true, force: true });
        die(1, `That ChatGPT account is already ${dup.name}. Run this again and choose another account.`);
      }
      die(1, `Couldn't register the Codex sign-in in ${dir}. Run subhub status --refresh.`);
    }
    console.log(`${mine.name}: ${mine.email} · ${mine.label}`);
    return;
  }
  if (args[0] === "gemini" && args[1] === "--new") {
    const reg = loadReg(), n = nextName(reg, "gemini"), d = path.join(SH, "accounts", n);
    await agySignin(binFor("gemini") || die(127, "Antigravity CLI (agy) isn't installed."), d, n, reg);
    return;
  }
  const s = loadReg().subs.find((x) => x.name === args[0]) || die(2, `unknown sub '${args[0]}'.`);
  const b = binFor(s.provider) || die(127, `${s.name}'s CLI isn't installed.`);
  // Signed in again: what an earlier run said about the sign-in, the plan or an error is out of date. A limit isn't.
  const anew = () => { const reg = loadReg(), x = reg.subs.find((y) => y.name === s.name); if (x?.health && !["limit", "working"].includes(x.health.state)) { delete x.health; saveReg(reg); } };
  if (s.provider === "gemini" && s.dir) { await agySignin(b, s.dir, s.name, loadReg(), s.email); if (!process.exitCode) anew(); return; }
  if (s.provider === "ollama") { console.log("Ollama has no sign-in (cloud models: run `ollama signin`)."); return; }
  console.log(`Sign in as ${s.email}.`);
  const r = s.provider === "claude" ? inherit(b, ["auth", "login", "--email", s.email], envFor("claude", s.dir)) : s.provider === "codex" ? inherit(b, codexLogin(b), envFor("codex", s.dir)) : inherit(b, s.provider === "cursor" ? ["login"] : []);
  if (s.provider === "codex") fs.rmSync(codexModelsFile(s.name), { force: true });   // another account may have other models
  if (r.status === 0) anew(); else process.exitCode = 1;
  await refresh();
}
/** The default Antigravity sign-in's keyring entry: its modified date only (never its secret), to prove a sign-in left it alone. */
function agyKeyringStamp() {
  if (!MAC) return null;   // Linux/Windows keyrings: no read-only date to compare; the email check below still runs
  const r = run("security", ["find-generic-password", "-s", "gemini", "-a", "antigravity"], { timeout: 10000 });
  return r.code === 0 ? (r.out.match(/"mdat"<timedate>=\S+\s+"([^"]+)"/) || [])[1] || "present" : "none";
}
/** Signs a second (or later) Antigravity account in to its own folder, with file-based token storage, then proves the
 * default account's sign-in (the system keyring) wasn't touched. The user runs this in a terminal: it opens a sign-in. */
async function agySignin(bin, dir, name, reg, expect = "") {
  const first = reg.subs.find((x) => x.provider === "gemini" && !x.dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = envFor("gemini", dir), before = agyKeyringStamp();
  console.log(`Signing ${expect || "a new Google account"} in to Antigravity for ${name}, kept in ${dir}.`);
  console.log("agy starts and shows a sign-in link: open it, sign in, paste the code back if asked. When agy is ready, leave it with /exit (or Ctrl+C twice).");
  if (first) console.log(`Use a different Google account from ${first.name} (${first.email}).`);
  spawnSync(prep(bin, agyDir(dir)).cmd, prep(bin, agyDir(dir)).args, { ...prep(bin, agyDir(dir)).opts, env, stdio: "inherit", cwd: dir });
  const problems = [];
  const after = agyKeyringStamp(); if (before && after !== before) problems.push(`the default Antigravity sign-in in the system keyring changed (${before} → ${after})`);
  const files = []; const walk = (d, k = 0) => { for (const f of ls(d)) { const p = path.join(d, f); if (isDir(p) && k < 3) walk(p, k + 1); else if (/token|oauth|cred/i.test(f)) files.push(f); } }; walk(dir);
  if (!files.length) problems.push(`no sign-in file was saved in ${dir} (did the sign-in finish?)`);
  const who = files.length ? await geminiWho(bin, dir) : null;   // who signed in, read from the folder itself
  const reg2 = await refresh(), mine = reg2.subs.find((x) => x.provider === "gemini" && x.dir && real(x.dir) === real(dir)), one = reg2.subs.find((x) => x.provider === "gemini" && !x.dir);
  if (first && (!one || one.state !== "ok" || one.email !== first.email)) problems.push(`${first.name} no longer reports ${first.email}`);
  if (who && first && who.email === first.email) problems.push(`${name} signed in as the same Google account as ${first.name} (${first.email}); SubHub won't add it twice. Run this again and pick another account`);
  if (problems.length) {
    console.log(`\nSomething isn't right:\n${problems.map((x) => "  - " + x).join("\n")}`);
    if (first) console.log(`If ${first.name} stopped working, sign it in again: run \`agy\`, then /login as ${first.email}.`);
    process.exitCode = 1;
  }
  if (mine?.state === "ok") console.log(`\n${mine.name}: ${mine.email}. Test it with: subhub check ${mine.name}`);
  else if (!problems.length) console.log(`\n${name} isn't signed in yet. Run this again to finish.`);
}
function cmdRemove(name) {
  const reg = loadReg(), s = reg.subs.find((x) => x.name === name) || die(2, `unknown sub '${name}'.`);
  fs.appendFileSync(IGN, `${s.provider}:${s.dir}\n`); reg.subs = reg.subs.filter((x) => x !== s); saveReg(reg); syncAgents();
  console.log(`Removed ${name}. Its sign-in stays; SubHub won't add it back. Undo: delete that line from ${IGN}.`);
}
/** subhub set <sub> use_for|model|notes [text] · set order [sub…] · set notes [text]. Nothing after it clears the setting. */
function cmdSet(args) {
  const c = cfg(true), names = loadReg().subs.map((s) => s.name), [a, b, ...more] = args; c.subs ||= {};
  if (a === "order") { const bad = args.slice(1).filter((n) => !names.includes(n)); if (bad.length) die(2, `unknown sub '${bad[0]}'.`); c.order = [...new Set(args.slice(1))]; }
  else if (a === "notes") c.notes = args.slice(1).join(" ").trim();
  else {
    if (!names.includes(a)) die(2, `unknown sub '${a || ""}'. Use: subhub set <sub> use_for|model|notes [text], or subhub set order [sub…]`);
    if (!["use_for", "model", "notes"].includes(b)) die(2, "say what to set: use_for, model or notes.");
    const v = more.join(" ").trim(); if (b === "model" && v && !/^[A-Za-z0-9._:/\[\]-]+$/.test(v)) die(2, `'${v}' isn't a model name.`);
    c.subs[a] = { ...c.subs[a], [b]: b === "model" && v === "default" ? "" : v }; if (!c.subs[a][b]) delete c.subs[a][b];
  }
  c.order ||= []; writeJSON(CFG, c); syncAgents(); console.log("Saved.");
}
async function cmdOnOff(on, name) {
  if (!loadReg().subs.some((x) => x.name === name)) die(2, `unknown sub '${name}'.`);
  const c = cfg(true); c.subs ||= {}; c.subs[name] ||= {}; c.subs[name].on = on; c.order ||= []; writeJSON(CFG, c); syncAgents();
  console.log(`${name} is ${on ? "on" : "off"}.`);
  if (on) return;
  // off means off: nothing of this sub keeps running. A stopped job can be continued once the sub is on again.
  const running = ls(JOBS).map(jload).filter((j) => j && j.sub === name && j.state === "running");
  for (const m of await Promise.all(running.map(stopJob))) console.log(m);
}

// ---------------------------------------------------------------- engine copies: `subhub` on PATH (~/.subhub/bin) and the plugin copies agents load
/** The VERSION in an engine file (read from its first 16 KB), or null. */
function versionIn(file) {
  try { const fd = fs.openSync(file, "r"), b = Buffer.alloc(16384), n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); return b.toString("utf8", 0, n).match(/^const VERSION = "([^"]+)"/m)?.[1] || null; } catch { return null; }
}
const vnum = (v) => String(v || "").split(/[^\d]+/).filter(Boolean).slice(0, 3).map(Number);
const newer = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
/** This engine, the one on PATH, and a plugin copy Claude Code may have; drift: a warning per mismatch, naming the fix. */
function engines() {
  const inst = path.join(BIN, "subhub.mjs"), installed = versionIn(inst), copies = [{ where: SELF, version: VERSION }];
  const ip = readJSON(path.join(HOME, ".claude", "plugins", "installed_plugins.json"))?.plugins?.["subhub@subhub"];
  for (const e of Array.isArray(ip) ? ip : []) {
    const f = e?.installPath ? path.join(e.installPath, "bin", "subhub.mjs") : null, v = (f && versionIn(f)) || e?.version;
    if (v && f && real(f) !== real(SELF)) copies.push({ where: f, version: v, plugin: "Claude Code" });
  }
  const drift = cfgProblem() ? [cfgProblem() + "."] : [], best = copies.reduce((a, b) => (newer(b.version, a.version) ? b : a), copies[0]);
  const fix = `run \`subhub install\` from the newest copy: node "${newer(best.version, installed) || !installed ? best.where : inst}" install`;
  if (!installed) drift.push(`subhub isn't installed in ${BIN}, so no sub-agent can run it. Fix: ${fix}`);
  else for (const c of copies) if (c.version !== installed && real(c.where) !== real(inst))
    drift.push(`${c.plugin ? `Claude Code's SubHub plugin (${c.where})` : `This engine (${c.where})`} is ${c.version}, but \`subhub\` on PATH (${inst}) is ${installed}; they should match. Fix: ${c.plugin && newer(installed, c.version) ? "subhub connect claude" : fix}`);
  return { running: VERSION, path: SELF, installed, copies, drift };
}

// ---------------------------------------------------------------- other PCs: any subhub command, on another of your computers
// There is no server: SSH carries the command, checks who you are and encrypts it, and the SubHub on that PC does the work with its
// own accounts, settings and jobs. ~/.subhub/pcs.json: { "<name>": { host, port, via, os } }. The command travels as one base64 word,
// because the shell at the other end can be sh, zsh, fish, cmd.exe or PowerShell, and each has quoting of its own.
const PCS = path.join(SH, "pcs.json"), loadPcs = () => readJSON(PCS) || {};
/** Ways to start SubHub there, from the home folder, where SSH begins. The first works in every shell; the second finds node when SSH's short PATH doesn't have it. */
const VIA = ["node .subhub/bin/subhub.mjs", ".subhub/bin/subhub"];
const atTerminal = () => tty.isatty(0) && tty.isatty(1);
/** A sub must not get out of its loop guard, or onto another PC, through SSH: that PC wouldn't know a sub is asking. */
const noSubs = () => (+process.env.SUBHUB_DEPTH || 0) > 0 && die(3, "loop guard: a sub can't use your other PCs.");
const pcNamed = (name) => { const all = loadPcs(); return Object.hasOwn(all, name) ? { name, ...all[name] } : die(2, `unknown PC '${name || ""}'. ${Object.keys(all).length ? `You have: ${Object.keys(all).join(", ")}` : "You have none yet"}. Add one: subhub pc add <name> <user@host>`); };
/** Runs subhub on a PC. show: straight to this terminal, else what it said is returned. input: text for its stdin; stdin: hand over ours. Never rejects. */
function onPc(pc, args, { show = false, terminal = false, input, stdin = false, timeout = 0, via = pc.via || VIA[0] } = {}) {
  const ssh = which("ssh") || die(127, "ssh isn't installed on this computer."), me = loadReg().subs.find((s) => isCaller(s));
  const word = Buffer.from(JSON.stringify({ args, pc: pc.name, caller: me ? { provider: me.provider, email: me.email, org: me.org } : null })).toString("base64url");
  if (word.length > 7500) die(2, "that is too long for a command on another PC. Give the brief on stdin or with --brief-file.");   // cmd.exe stops at 8191 characters
  const p = prep(ssh, [...(terminal ? ["-t"] : ["-T", "-o", "BatchMode=yes"]), "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4", ...(pc.port ? ["-p", String(pc.port)] : []), pc.host, `${via} _remote ${word}`]);
  return new Promise((done) => {
    let t, c; const said = { out: "", err: "" }, end = (code) => { clearTimeout(t); done({ code, ...said }); };
    try { c = spawn(p.cmd, p.args, { ...p.opts, windowsHide: true, stdio: [input !== undefined ? "pipe" : terminal || stdin ? "inherit" : "ignore", show ? "inherit" : "pipe", show ? "inherit" : "pipe"] }); } catch (e) { said.err = String(e.message); return end(255); }
    if (timeout) t = setTimeout(() => { killTree(c.pid); said.err ||= "it gave no answer in time"; end(255); }, timeout);
    for (const k of ["out", "err"]) { const s = k === "out" ? c.stdout : c.stderr; s?.setEncoding("utf8"); s?.on("data", (d) => (said[k] += d)); }
    if (input !== undefined) { c.stdin.on("error", () => {}); c.stdin.end(input); }
    c.on("error", (e) => { said.err ||= e.message; end(255); }); c.on("close", (code) => end(code ?? 1));
  });
}
const INSTALL_THERE = "Install or update SubHub on that PC: https://github.com/PrimeNexes/SubHub#install";
/** Why a PC gave no answer of SubHub's, in one line. */
function pcTrouble(r) {
  const last = clip(r.err.trim().split("\n").filter((l) => !/^(\*\*|Warning: Permanently added|Connection to .* closed)/.test(l)).pop() || "", 160);
  if (/unknown command '_remote'/.test(r.err)) return `its SubHub is too old for this. ${INSTALL_THERE}`;
  if (r.code !== 255) return `SSH works, but SubHub didn't answer there${last ? ` (${last})` : ""}. ${INSTALL_THERE}`;
  if (/Permission denied|Too many authentication/i.test(last)) return `SSH refused the sign-in (${last}). Set up an SSH key for it`;
  if (/Host key verification failed/i.test(r.err)) return "SSH doesn't know that PC's key, or the key changed. Connect once with ssh in a terminal and check it";
  return `can't be reached (${last || "no reason given"}). Check that it is on, awake and on the same network`;
}
/** The JSON in what a PC said: its shell profile may print lines of its own first. */
const jsonIn = (text) => { for (const l of text.trim().split("\n").reverse()) if (/^\s*[[{]/.test(l)) try { return JSON.parse(l); } catch {} return null; };
/** What `subhub pc` shows of one computer. Nothing is asked of the accounts, so it's quick. */
function summary() {
  const reg = loadReg(), run = Object.values(runningJobs()).reduce((a, b) => a + b, 0);
  return { version: VERSION, computer: os.hostname(), os: process.platform, subs: reg.subs.length, ready: reg.subs.filter((s) => isOn(s.name) && !whyNotReady(s)).length, agents: HARNESSES.filter((h) => look(h).connected).map((h) => h.name), running: run };
}
async function cmdPc(args) {
  noSubs(); const [verb, name, target] = args.filter((a) => !a.startsWith("--")), all = loadPcs();
  if (verb === "add") {
    if (!/^[a-z0-9][\w-]{0,30}$/i.test(name || "") || ["all", "this"].includes(name)) die(2, "name the PC with letters, digits and dashes (not all or this), for example: subhub pc add laptop me@laptop.local");
    if (Object.hasOwn(all, name)) die(2, `there is a PC called ${name} already (${all[name].host}). Remove it first: subhub pc remove ${name}`);
    const m = (target || "").match(/^((?:[\w.\\+-]+@)?(?:[\w.-]+|\[[\da-f:.]+(?:%\w+)?\]))(?::(\d{1,5}))?$/i); if (!m || /^-|@-/.test(m[1])) die(2, "say how SSH reaches it, for example: subhub pc add laptop me@laptop.local (or a name from your SSH settings, and :port when it isn't 22)");
    const pc = { host: m[1].replace(/[[\]]/g, ""), ...(m[2] ? { port: +m[2] } : {}) }, terminal = tty.isatty(0) && tty.isatty(2); let r, seen;
    if (terminal) {   // the first time SSH may ask about that PC's key: let the user answer, in a connection of its own
      const p = prep(which("ssh") || die(127, "ssh isn't installed on this computer."), ["-o", "ConnectTimeout=10", ...(pc.port ? ["-p", String(pc.port)] : []), pc.host, "exit"]);
      if (spawnSync(p.cmd, p.args, { ...p.opts, stdio: "inherit" }).status === 255) die(15, `${name} wasn't added: SSH couldn't connect to ${target}. Is SSH turned on there? README, "Several PCs", says how.`);
    }
    for (const via of VIA) { r = await onPc(pc, ["_summary"], { via, timeout: 60000 }); seen = jsonIn(r.out); if (seen?.version) { pc.via = via; break; } if (r.code === 255 || /unknown command '_remote'/.test(r.err)) break; }
    if (!seen?.version) die(15, `${name} wasn't added: ${pcTrouble(r)}${/key for it$/.test(pcTrouble(r)) ? `: ssh-keygen (if you have no key yet), then ssh-copy-id ${pc.port ? `-p ${pc.port} ` : ""}${pc.host}. For a Windows PC, see README, "Several PCs"` : ""}.`);
    alone(() => writeJSON(PCS, { ...loadPcs(), [name]: { ...pc, os: seen.os } }, 0o600));
    console.log(`Added ${name}: ${seen.computer}, SubHub ${seen.version}, ${seen.subs} sub${seen.subs === 1 ? "" : "s"}. Try: subhub --pc ${name} status`); return;
  }
  if (verb === "remove") { pcNamed(name); alone(() => { const now = loadPcs(); delete now[name]; writeJSON(PCS, now, 0o600); }); console.log(`Removed ${name}. Nothing changed on that PC.`); return; }
  if (verb && verb !== "list") die(2, "use: subhub pc, subhub pc add <name> <user@host>, or subhub pc remove <name>.");
  const rows = await Promise.all(Object.entries(all).map(async ([name, pc]) => { const r = await onPc(pc, ["_summary"], { timeout: 45000 }), s = jsonIn(r.out); return { name, host: pc.host, port: pc.port || 22, ...(s?.version ? { reachable: true, ...s } : { reachable: false, why: pcTrouble(r) }) }; }));
  rows.unshift({ name: "this", host: "", reachable: true, ...summary() });
  if (args.includes("--json")) { console.log(JSON.stringify(rows)); return; }
  const wide = Math.max(...rows.map((r) => r.name.length));
  for (const r of rows) console.log(`${paint(BOLD, r.name.padEnd(wide))}  ${r.reachable ? `${paint(GREEN, r.computer)} · SubHub ${r.version} · ${r.ready} of ${r.subs} subs ready · ${r.agents.length ? r.agents.join(", ") : "no agent connected"}${r.running ? ` · ${r.running} running` : ""}` : `${r.host} · ${paint(RED, r.why)}`}`);
  if (rows.length === 1) console.log("No other PCs yet. Add one: subhub pc add <name> <user@host>");
}
// What makes sense on every PC at once. Not ask, signin, remove or uninstall: those are for one.
const EVERYWHERE = ["status", "list", "usage", "jobs", "check", "update", "refresh", "connect", "disconnect", "on", "off", "set", "tracking", "config", "models", "version"];
async function cmdElsewhere(name, args) {
  noSubs(); const cmd = args[0];
  if (!cmd) die(2, `say what to run there, for example: subhub --pc ${name || "laptop"} status`);
  if (cmd[0] === "_" || ["pc", "--pc", "statusline"].includes(cmd)) die(2, `'${cmd}' is only for the computer you're on.`);
  if (name === "all") {
    if (!EVERYWHERE.includes(cmd)) die(2, `'${cmd}' runs on one PC at a time. Nothing was done. On all of them: ${EVERYWHERE.join(", ")}.`);
    const json = args.includes("--json"), here = start(process.execPath, [SELF, ...args], { timeout: 1800000 });
    const got = await Promise.all([here.then((r) => ["this", r]), ...Object.entries(loadPcs()).map(async ([n, pc]) => [n, await onPc(pc, args, { timeout: 1800000 })])]), out = {};
    for (const [n, r] of got) {
      const why = r.code === 255 ? pcTrouble(r) : ""; if (r.code) process.exitCode = Math.max(process.exitCode || 0, why ? 15 : r.code);
      if (json) out[n] = jsonIn(r.out) ?? { error: why || clip(r.err || r.out, 300) || `it stopped with code ${r.code}` };
      else emit(`${paint(BOLD, `== ${n} ==`)}\n${why || [r.out, r.err].map((x) => x.trim()).filter(Boolean).join("\n")}\n`);
    }
    if (json) emit(JSON.stringify(out)); return;
  }
  const pc = pcNamed(name), ask = cmd === "ask", i = ask ? args.indexOf("--brief-file") : -1; let input;
  if (i >= 0) { input = readBrief(args[i + 1] || ""); args = [...args.slice(0, i), ...args.slice(i + 2)]; if (!input.trim()) die(2, "the brief file is empty. Nothing was started."); }
  const terminal = input === undefined && atTerminal(), r = await onPc(pc, args, { show: true, terminal, input, stdin: ask });
  if (r.code === 255) die(15, `no answer from ${name} (${pc.host}). ${ask ? `If the job had started, it may still be running there: subhub --pc ${name} jobs` : "Is it on, awake and on the same network? subhub pc shows more"}`);
  process.exit(r.code);
}
/** The far end of --pc: gives the command what it would have in a terminal on this computer, and runs it. */
async function cmdRemote(word) {
  let j; try { j = JSON.parse(Buffer.from(word || "", "base64url").toString()); } catch {} if (!Array.isArray(j?.args) || j.args.some((a) => typeof a !== "string")) die(2, "_remote is for SubHub on another PC.");
  const env = { ...process.env, SUBHUB_REMOTE: String(j.pc || "pc"), ...(j.caller ? { SUBHUB_CALLER: JSON.stringify(j.caller) } : {}) }, shell = env.SHELL || "";
  if (!WIN && /\/(zsh|bash|fish)$/.test(shell)) {   // SSH gives a command a short PATH, without nvm, volta or Homebrew
    const r = await start(shell, ["-lic", `'${process.execPath.replace(/'/g, `'\\''`)}' -e 'console.log("SUBHUB_ENV" + JSON.stringify(process.env))'`], { timeout: 5000, detached: true });   // detached: an interactive shell must not take the terminal
    let mine = {}; try { mine = JSON.parse(r.out.match(/SUBHUB_ENV(\{.*\})/)[1]); } catch {}
    if (mine.PATH) env.PATH = [...new Set([...mine.PATH.split(":"), ...(env.PATH || "").split(":")])].filter(Boolean).join(":");
    for (const k of ["CODEX_HOME", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR", "COPILOT_HOME", "GEMINI_CLI_HOME", "GROK_HOME", "QWEN_HOME", "KIRO_HOME", "KIMI_CODE_HOME", "KILO_CONFIG_DIR", "CLINE_DIR", "OLLAMA_HOST", "OLLAMA_API_KEY"]) if (mine[k]) env[k] ??= mine[k];
  }
  if (MAC && !["_summary", "jobs", "job", "config", "set", "on", "off", "version"].includes(j.args[0]) && run("security", ["show-keychain-info"], { timeout: 5000 }).code !== 0) {
    if (atTerminal()) { process.stderr.write("SubHub: this Mac keeps its keychain locked for SSH, and some sign-ins are in it. macOS asks for this Mac's password to unlock it.\n"); spawnSync("security", ["unlock-keychain"], { stdio: "inherit" }); }
    if (run("security", ["show-keychain-info"], { timeout: 5000 }).code !== 0) env.SUBHUB_LOCKED = "1";
  }
  process.on("SIGINT", () => {});   // Ctrl+C is for the command
  const c = spawn(process.execPath, [SELF, ...j.args], { env, stdio: "inherit", windowsHide: true });
  process.exit(await new Promise((done) => { c.on("error", () => done(1)); c.on("close", (code) => done(code ?? 13)); }));
}

// ---------------------------------------------------------------- main
/** The text at the top of this file, or only the part about one command. */
function help(one) {
  const ls = fs.readFileSync(SELF, "utf8").split("\n"), all = ls.slice(1, ls.findIndex((l) => l.startsWith("import "))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n");
  const part = one ? all.split(/\n(?=  subhub )/).slice(1).map((b) => b.split("\n\n")[0]).filter((b) => new RegExp(`(^  | · )subhub (on\\|)?${one}\\b`).test(b)) : [];
  console.log(part.length ? part.join("\n") : all);
}
const [cmd, ...rest] = process.argv.slice(2);
const flags = rest.filter((x) => x.startsWith("--")), words = rest.filter((x) => !x.startsWith("--"));
const isHelp = (x) => x === "--help" || x === "-h";
if ((["ask", "set", "ollama", "--pc"].includes(cmd) ? rest.slice(0, 1) : rest).some(isHelp)) { help(cmd); process.exit(0); }   // before anything runs: update, uninstall and check act at once
switch (cmd) {
  case "pc": await cmdPc(rest); break;
  case "--pc": await cmdElsewhere(rest[0], rest.slice(1)); break;
  case "_remote": await cmdRemote(rest[0]); break;
  case "_summary": console.log(JSON.stringify(summary())); break;
  case "list": await cmdList(rest.includes("--refresh")); break;
  case "models": await cmdModels(words[0], flags.includes("--json")); break;
  case "ask": await cmdAsk(rest); break;
  case "jobs": await cmdJobs(rest); break;
  case "job": await cmdJob(rest); break;
  case "_run": { let j; try { j = await execJob(rest[0]); } catch (e) { j = jset(rest[0], { state: "failed", code: 1, ended: Date.now(), note: String(e.message || e) }); } process.exit(j.code ?? 1); }
  case "_quota": { const s = loadReg().subs.find((x) => x.name === rest[0]), w = s && await agyQuota(s); if (w) { noteUsage(s.name, w, "quota"); limitFromUsage(s.name, w, "quota"); } break; }
  case "_models": await Promise.all(loadReg().subs.filter((x) => rest.includes(x.name)).map((s) => { const b = binFor(s.provider); return !b ? 0 : s.provider === "cursor" ? listCursorModels(b) : s.provider === "gemini" ? geminiWho(b, s.dir, true) : s.provider === "codex" ? codexModels(s, true) : 0; })); break;
  case "status": await cmdStatus(rest); break;
  case "refresh": await refresh(); console.log("Refreshed."); break;
  case "install": {   // --no-rules and --no-check were for things install no longer does on its own
    const i = rest.indexOf("--connect"), named = (i >= 0 ? rest[i + 1] : process.env.SUBHUB_CONNECT) || "";
    await cmdInstall({ want: named.split(/[\s,]+/).filter(Boolean), check: flags.includes("--check") }); break;
  }
  case "uninstall": cmdUninstall(); break;
  case "check": await cmdCheck(rest); break;
  case "usage": await cmdUsage(rest); break;
  case "update": await cmdUpdate(rest); break;
  case "statusline": await cmdStatusline(); break;
  case "tracking": cmdTracking(rest[0]); break;
  case "connect": case "disconnect": {
    if (!words.length) die(2, `name the agents, for example: subhub ${cmd} claude codex (or all). subhub status shows them.`);
    const on = cmd === "connect"; if (!on && words.includes("all")) { disconnectAll(); break; }
    for (const h of targets(words, () => HARNESSES.filter(present))) { if (!on) disconnect(h); else if (flags.includes("--show")) showFiles(h, flags.includes("--ask")); else connect(h, { ask: flags.includes("--ask") }); }
    break;
  }
  case "signin": await cmdSignin(rest); break;
  case "remove": cmdRemove(rest[0]); break;
  case "set": cmdSet(rest); break;
  case "on": case "off": await cmdOnOff(cmd === "on", rest[0]); break;
  case "config": console.log(`${CFG}:\n` + (pexist(CFG) ? fs.readFileSync(CFG, "utf8") : '(none yet: {"subs":{"<sub>":{"on":true,"use_for":"","model":"default","notes":""}},"order":[],"notes":"","statusline":false})')); break;
  case "ollama": await cmdOllama(rest); break;
  case "hook": break;   // 0.10.0-alpha and older had a hook here, and a plugin copy that old may still call it: do nothing, block nothing
  case "version": case "--version": console.log(`subhub ${VERSION}`); break;
  case undefined: case "help": case "--help": case "-h": help(words[0]); break;
  default: die(2, `unknown command '${cmd}'. Nothing was done. subhub help lists the commands.`);
}
