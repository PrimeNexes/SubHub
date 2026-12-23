#!/usr/bin/env node
// Smoke test for the subhub engine on macOS, Linux and Windows. Runs the real engine against stand-in CLIs
// (claude, codex, cursor-agent, agy) and a stand-in Ollama server, in a throwaway home. Nothing real is touched.
//   node test/smoke.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const WIN = process.platform === "win32";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE = path.join(ROOT, "plugins", "subhub", "bin", "subhub.mjs");
const H = fs.mkdtempSync(path.join(os.tmpdir(), "subhub-smoke-"));
const BINDIR = path.join(H, ".local", "bin");
let failures = 0; const T0 = Date.now();
const ok = (cond, name, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`); if (!cond) failures++; };
const mk = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };

// ---------- throwaway home
const who = (dir, email, org, orgName, type) => mk(path.join(dir, "who.json"), JSON.stringify({ loggedIn: true, email, orgId: org, orgName, subscriptionType: type }));
who(path.join(H, ".claude"), "Main@x.com", "org-main", "main's Organization", "max");
who(path.join(H, ".claude-acct2"), "second@x.com", "org-second", "second's", "pro");
who(path.join(H, ".claude-team"), "main@x.com", "org-team", "Acme", "team");
who(path.join(H, ".claude-dup"), "second@x.com", "org-second", "second's", "pro");
fs.mkdirSync(path.join(H, ".claude-out"), { recursive: true });                              // signed out: skipped
mk(path.join(H, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "main@x.com", organizationUuid: "org-beta", organizationName: "Beta Corp", organizationType: "claude_team" } }));
function codexAuth(email, plan, account_id) {
  const payload = Buffer.from(JSON.stringify({ email, "https://api.openai.com/auth": { chatgpt_plan_type: plan } })).toString("base64url");
  return JSON.stringify({ tokens: { id_token: `h.${payload}.s`, account_id } });
}
mk(path.join(H, ".codex", "auth.json"), codexAuth("cx@x.com", "plus"));
mk(path.join(H, ".gemini", "antigravity-cli", "log", "a.log"), "applyAuthResult: email=G@x.com, authMethod=consumer\n");
mk(path.join(H, ".cursor", "cli-config.json"), JSON.stringify({ permissions: { allow: ["Shell(ls)"], deny: [] }, version: 1 }, null, 2));
mk(path.join(H, ".gemini", "antigravity-cli", "settings.json"), JSON.stringify({ trustedWorkspaces: ["/x"] }));

// ---------- stand-in CLIs: one node script, a launcher per name
const STANDIN = path.join(H, "standin.mjs");
mk(STANDIN, `
import fs from "node:fs"; import path from "node:path"; import { spawn } from "node:child_process";
const [tool, ...a] = process.argv.slice(2); const home = process.env.HOME || process.env.USERPROFILE;
const j = (o) => console.log(JSON.stringify(o));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// --help: each CLI's documented stream and resume flags (STANDIN_OLD: an older CLI without them)
const HELP = { claude: "--output-format <format> text, json or stream-json\\n--resume [value]", codex: "Commands:\\n  resume\\n--json  Print events to stdout as JSONL",
  "cursor-agent": "--output-format <format> text | json | stream-json\\n--resume [chatId]", agy: "--conversation  Resume\\n--output-format (text, json, stream-json)\\n--settings" };
if (a.includes("--help")) { if (!process.env.STANDIN_OLD) console.log(HELP[tool] + "\\nCommands:\\n  update          Update to the latest version"); process.exit(0); }
// --version and update: update logs the call, bumps the version, and (agy) adds a model
const VERF = path.join(home, ".standin", "version-" + tool);
if (a[0] === "--version") { console.log(\`\${tool} \${fs.existsSync(VERF) ? fs.readFileSync(VERF, "utf8").trim() : "1.0.0"}\`); process.exit(0); }
if (a[0] === "update") { fs.mkdirSync(path.dirname(VERF), { recursive: true }); fs.appendFileSync(path.join(home, ".standin", "calls.log"), tool + " update\\n"); fs.writeFileSync(VERF, "1.1.0"); console.log("Updated to 1.1.0"); process.exit(0); }
// health modes (working, limit, credits, noauth, garbage): <CLAUDE_CONFIG_DIR or ~/.claude>/standin-mode for claude, ~/.standin/<tool> for the rest
const modeOf = (f) => { try { return fs.readFileSync(f, "utf8").trim(); } catch { return ""; } };
const mode = modeOf(tool === "claude" ? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "standin-mode") : path.join(home, ".standin", tool));
const logCall = (what) => { fs.mkdirSync(path.join(home, ".standin"), { recursive: true }); fs.appendFileSync(path.join(home, ".standin", "calls.log"), what + "\\n"); };
if (tool === "claude") {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  if (a[0] === "auth") { const f = path.join(dir, "who.json"); if (fs.existsSync(f)) { process.stdout.write(fs.readFileSync(f)); process.exit(0); } j({ loggedIn: false }); process.exit(1); }
  if (a[0] === "plugin") process.exit(1);
} else if (tool === "codex") {
  ${codexAuth}
  const chome = process.env.CODEX_HOME || path.join(home, ".codex");
  if (process.env.STANDIN_REQUIRE_SUB_AUTH && (process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY || process.env.CODEX_ACCESS_TOKEN)) process.exit(1);
  if (a[0] === "login" && a[1] === "status") { const out = mode === "loggedout" || !fs.existsSync(path.join(chome, "auth.json")); console.log(out ? "Not logged in" : "Logged in using ChatGPT"); process.exit(out ? 1 : 0); }
  if (a[0] === "login") {   // interactive sign-in into CODEX_HOME: STANDIN_LOGIN_EMAIL decides who signs in; unset = interrupted (Ctrl-C), STANDIN_LOGIN_QUIT = closed without finishing (exit 0)
    if (process.env.STANDIN_LOGIN_QUIT) process.exit(0);
    if (!process.env.STANDIN_LOGIN_EMAIL) { console.log("Login cancelled"); process.exit(130); }
    fs.writeFileSync(path.join(chome, "auth.json"), codexAuth(process.env.STANDIN_LOGIN_EMAIL, "pro", process.env.STANDIN_LOGIN_ID));
    console.log("Successfully logged in"); process.exit(0);
  }
  if (a[0] === "app-server") {   // stdio JSON-RPC: initialize, account/read, account/rateLimits/read
    logCall("codex app-server");
    const win = (pct, mins, s) => ({ usedPercent: pct, windowDurationMins: mins, resetsAt: Math.floor(Date.now() / 1000) + s });
    let buf = ""; process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m.id === 0) j({ id: 0, result: { userAgent: "standin" } });
      else if (m.id === 1) j({ id: 1, result: { account: { type: "chatgpt", email: "cx@x.com", planType: "plus" }, requiresOpenaiAuth: true } });
      else if (m.id === 2) { if (mode === "credits") j({ id: 2, error: { code: -32603, message: "rate limits unavailable" } });
        else { const r = { limitId: "codex", primary: win(mode === "limit" ? 100 : 25, 300, 7200), secondary: win(10, 10080, 400000), rateLimitReachedType: mode === "limit" ? "primary" : null }; j({ id: 2, result: { rateLimits: r, rateLimitsByLimitId: { codex: r } } }); } } } });
    process.stdin.on("end", () => process.exit(0));
    await new Promise(() => {});
  }
  if (a[0] === "debug") { j({ models: [{ slug: "gpt-6-astra", display_name: "GPT-6-Astra", description: "Frontier.", context_window: 272000, visibility: "list" }, { slug: "x", visibility: "hide" }] }); process.exit(0); }
  if (a[0] === "plugin") process.exit(1);
} else if (tool === "cursor-agent") {
  if (a[0] === "status") { console.log("Logged in as cur@x.com\\nTeam: Acme Team (id 1)"); process.exit(0); }
  if (a[0] === "--list-models") { console.log("Available models\\n\\nauto - Auto (default)\\ngpt-5.3-codex-high - Codex 5.3 High\\nclaude-opus-5-thinking-high - Claude Opus 5 1M Thinking"); process.exit(0); }
} else if (tool === "agy") {
  // a second account: --gemini_dir <folder> (or acp --gemini-dir) with AGY_CLI_FORCE_FILE_TOKEN_STORAGE set (agy 1.5.16+ ignores the SSH hint); signed in when <folder>/antigravity-cli/oauth-token exists
  const gi = a.findIndex((x) => x === "--gemini_dir" || x === "--gemini-dir"), gdir = gi >= 0 ? a[gi + 1] : "";
  if (gi >= 0) a.splice(gi, 2);
  const gsigned = !gdir || (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE && fs.existsSync(path.join(gdir, "antigravity-cli", "oauth-token")));
  globalThis.GDIR = gdir;
  if (a[0] === "acp") {   // ACP: initialize, session/new with the account's models; no prompt
    logCall("agy acp " + (gdir ? "dir" : "default")); let buf = "";
    process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m.method === "initialize") j({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
      else if (m.method === "session/new") j(gsigned ? { jsonrpc: "2.0", id: m.id, result: { sessionId: "s1", models: { availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }, { modelId: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" }] } } } : { jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } }); } });
    await new Promise(() => {});
  }
  if (gdir && !a.length) {   // interactive sign-in: STANDIN_LOGIN_EMAIL decides who signs in; unset = gave up
    if (process.env.STANDIN_LOGIN_EMAIL && process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE) { fs.mkdirSync(path.join(gdir, "antigravity-cli", "log"), { recursive: true }); fs.writeFileSync(path.join(gdir, "antigravity-cli", "oauth-token"), "x"); fs.writeFileSync(path.join(gdir, "antigravity-cli", "log", "cli-0.log"), "applyAuthResult: email=" + process.env.STANDIN_LOGIN_EMAIL + ", tier=pro\\n"); }
    process.exit(0);
  }
  if (gdir && !gsigned && a.includes("-p")) { console.log("Authentication required. Please visit the URL to log in:"); process.exit(1); }
  if (a[0] === "models") { console.log("gemini-3.8-flash-high\\tGemini 3.8 Flash (High)\\ngemini-3.8-flash-low\\tGemini 3.8 Flash (Low)" + (fs.existsSync(VERF) ? "\\ngemini-4-pro\\tGemini 4 Pro" : "")); process.exit(0); }
  if (a.includes("/quota")) {   // agy -p /quota --output-format json: no turn, no tokens
    logCall("agy quota"); const at = (h) => new Date(Date.now() + h * 3600000).toISOString().replace(/\\.\\d+Z$/, "Z");
    j({ conversation_id: "", status: "SUCCESS", response: "", command: { name: "usage", data: { groups: [
      { name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.9, reset_time: at(100) }, { id: "gemini-5h", window: "5h", remaining_fraction: mode === "quota0" ? 0 : 0.6, reset_time: at(1) }] },
      { name: "Claude and GPT models", buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0, reset_time: at(50) }, { id: "3p-5h", window: "5h", disabled: true }] }] } } });
    process.exit(0);
  }
  if (a[0] === "plugin") process.exit(1);
}
// a sub run: the brief is the last argument, or stdin (Windows shims: claude, and codex with "-")
const val = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : ""; };
const last = a[a.length - 1] || "";
const brief = tool === "claude" && !last.includes("sub-agent") || last === "-" ? fs.readFileSync(0, "utf8") : last;
const resumed = tool === "codex" ? (a[1] === "resume" ? a[a.length - 2] : "") : tool === "agy" ? val("--conversation") : val("--resume");
const stream = tool === "codex" ? a.includes("--json") : val("--output-format") === "stream-json";
const sid = resumed || tool + "-sess-" + process.pid;
let n = 0;
const RESET = Math.floor(Date.now() / 1000) + 7200, rl = (u) => j({ type: "rate_limit_event", session_id: sid, rate_limit_info: { status: "allowed", resetsAt: RESET, rateLimitType: "five_hour", utilization: u,
  unifiedWindows: { five_hour: { utilization: u, resetsAt: RESET, status: "allowed" }, seven_day: { utilization: 0.05, resetsAt: RESET + 400000, status: "allowed" } } } });
const E = {
  claude: { start: () => { j({ type: "system", subtype: "init", session_id: sid, model: "m" }); rl(0.2); }, tool: (x) => j({ type: "assistant", session_id: sid, parent_tool_use_id: null, message: { content: [{ type: "tool_use", name: "Bash", input: { command: x } }] } }),
    end: (t) => { rl(0.26); j({ type: "result", subtype: "success", is_error: false, result: t, session_id: sid }); } },
  codex: { start: () => j({ type: "thread.started", thread_id: sid }), tool: (x) => j({ type: "item.started", item: { id: "i" + ++n, type: "command_execution", command: x, status: "in_progress" } }),
    end: (t) => { j({ type: "item.completed", item: { id: "m", type: "agent_message", text: t } }); j({ type: "turn.completed", usage: {} }); } },
  "cursor-agent": { start: () => j({ type: "system", subtype: "init", session_id: sid, model: "m" }), tool: (x) => j({ type: "tool_call", subtype: "started", call_id: "c" + ++n, tool_call: { shellToolCall: { args: { command: x } } }, session_id: sid }),
    end: (t) => { j({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: t }] }, session_id: sid }); j({ type: "result", subtype: "success", is_error: false, result: t, session_id: sid }); } },
  agy: { start: () => j({ event: "init", conversation_id: sid, init: { cwd: process.cwd(), permission_mode: "always-proceed" } }),
    tool: (x) => j({ event: "step_update", step_update: { conversation_id: sid, step_index: ++n, state: "ACTIVE", step_type: "tool", tool_info: { name: "run_command", parameters: { CommandLine: x } } } }),
    end: (t) => { j({ event: "step_update", step_update: { conversation_id: sid, step_index: ++n, state: "DONE", step_type: "agent_response", text_delta: t } }); j({ event: "result", result: { conversation_id: sid, status: "SUCCESS", response: t } }); } },
};
const plain = { start() {}, tool: (x) => process.stderr.write("running " + x + "\\n"), end: (t) => console.log(t) };
const out = stream && !brief.includes("NOSTREAM") ? E[tool] : plain;
logCall(tool + " run" + (tool === "claude" ? " " + (process.env.CLAUDE_CONFIG_DIR || "-") : ""));
// each CLI's own wording (from its docs and issue trackers) for a limit, used-up credits, and a headless auth failure
const MSG = {
  limit: { claude: "You've hit your 5-hour limit · resets 9:40pm (UTC)", codex: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again in 2 hours 5 minutes.",
    "cursor-agent": "Error: You've hit your usage limit for this model. Try again in 3 hours.", agy: "RESOURCE_EXHAUSTED (429): You have exhausted your capacity on this model. Your quota will reset after 2h30m." },
  credits: { claude: "Credit balance is too low", codex: "Quota exceeded. Check your plan and billing details.", "cursor-agent": "You're out of usage. Upgrade to Pro to keep going.", agy: "This model requires a paid plan: no active subscription" },
  noauth: { claude: "Not logged in · Please run /login", codex: "401 Unauthorized: Your access token could not be refreshed.", "cursor-agent": "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY.", agy: "UNAUTHENTICATED: not signed in" },
  role: { "cursor-agent": "ActionRequiredError: Change your role to use agents Your role does not have access to agents. Please ask your team admin to upgrade your role to use agents." },
};
if (mode === "limitquiet") { E.claude.start(); j({ type: "rate_limit_event", session_id: sid, rate_limit_info: { status: "rejected", resetsAt: RESET, rateLimitType: "five_hour", utilization: 1.1, unifiedWindows: { five_hour: { utilization: 1.1, resetsAt: RESET } } } }); j({ type: "result", subtype: "success", is_error: false, result: "Sorry, I can't do that right now.", session_id: sid }); }
else if (mode === "garbage") { console.log("%%%% ?? <<<>>> 0xdeadbeef"); process.stderr.write("panic: core dumped at 0xdeadbeef\\n"); process.exitCode = 3; }
else if (MSG[mode]) {
  const msg = MSG[mode][tool];
  if (stream && tool === "claude") { E.claude.start(); j({ type: "result", subtype: "success", is_error: true, result: msg, session_id: sid }); }
  else if (stream && tool === "codex") { E.codex.start(); j({ type: "error", message: msg }); j({ type: "turn.failed", error: { message: msg } }); }
  else process.stderr.write(msg + "\\n");
  process.exitCode = 1;
}
else if (brief.includes("one word: PONG")) { out.start(); out.end("PONG"); }
else { out.start();
if (brief.includes("SLEEP")) setTimeout(() => {}, 600000);
else if (brief.includes("REPEAT")) setInterval(() => process.stderr.write("root agent idle; waiting for 1 background task(s) to finish\\n"), 200);
else if (brief.includes("SPAWN")) { const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: "ignore" }); fs.writeFileSync("grandchild.pid", String(c.pid)); out.tool("long command"); setTimeout(() => {}, 600000); }
else {
  if (brief.includes("SLOW")) for (const s of "ABCDEF") { out.tool("step " + s); await sleep(400); }
  if (brief.includes("EDIT")) fs.writeFileSync("made.txt", "hi");
  const r = resumed ? " resumed:" + resumed : "";
  out.end(tool === "agy" ? "gemini ran: " + brief.split("\\n")[1] + r + (globalThis.GDIR ? " [dir=" + globalThis.GDIR + " ssh=" + (process.env.SSH_CONNECTION ? "yes" : "no") + "]" : " [default ssh=" + (process.env.SSH_CONNECTION ? "yes" : "no") + "]") : JSON.stringify({ tool, argv: a, resumed, dir: process.env.CLAUDE_CONFIG_DIR || "default", token: process.env.CLAUDE_CODE_OAUTH_TOKEN || "none", bg: process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS || "", codexHome: process.env.CODEX_HOME || "" }));
}
}
`);
const launcher = (name, pre = "") => WIN ? mk(path.join(BINDIR, name + ".cmd"), `@echo off\r\n${pre ? `set ${pre}\r\n` : ""}node "${STANDIN}" ${name} %*\r\n`)
  : (mk(path.join(BINDIR, name), `#!/bin/sh\n${pre ? `export ${pre}\n` : ""}exec node "${STANDIN}" ${name} "$@"\n`), fs.chmodSync(path.join(BINDIR, name), 0o755));
for (const name of ["claude", "codex", "cursor-agent", "agy"]) launcher(name);


// ---------- stand-in Ollama server (Ollama's documented /api endpoints)
const chats = [];
const MODELS = { "agent:8b": [["completion", "vision", "tools", "thinking", "audio"], 131072, "8B"], "textonly:3b": [["completion"], 8192, "3B"], "big:cloud": [["completion", "tools"], 262144, "480B"] };
const server = http.createServer((req, res) => {
  let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => {
    const send = (o, raw) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(raw ?? JSON.stringify(o)); };
    if (req.url === "/api/tags") return send({ models: Object.keys(MODELS).map((n) => ({ name: n, ...(n.includes("cloud") ? { remote_host: "https://ollama.com" } : {}) })) });
    if (req.url === "/v1/audio/transcriptions") return send(null, "move the meeting to thursday");
    const b = JSON.parse(body || "{}");
    if (req.url === "/api/show") { const [caps, ctx, size] = MODELS[b.model]; return send({ capabilities: caps, details: { parameter_size: size }, model_info: { "general.architecture": "x", "x.context_length": ctx } }); }
    if (req.url === "/api/chat") {
      const user = b.messages.filter((m) => m.role === "user").pop(), last = b.messages[b.messages.length - 1];
      chats.push({ model: b.model, tools: (b.tools || []).map((t) => t.function.name).sort(), think: b.think, num_ctx: b.options?.num_ctx, images: (user.images || []).length, text: user.content, users: b.messages.filter((m) => m.role === "user").map((m) => m.content) });
      if (last.role === "tool") return send({ message: { role: "assistant", content: `DONE ${last.tool_name}: ${last.content.slice(0, 200).replace(/\n/g, " | ")}` }, done: true });
      const want = (t) => (b.tools || []).some((x) => x.function.name === t);
      if (user.content.includes("WRITEFILE") && want("write_file")) return send({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "write_file", arguments: { path: "ollama.txt", content: "hello" } } }] }, done: true });
      if (user.content.includes("HANDOFF") && want("subhub_ask")) return send({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "subhub_ask", arguments: { sub: "gemini-1", brief: "say PONG" } } }] }, done: true });
      return send({ message: { role: "assistant", content: "ANSWER " + user.content.split("\n")[1] }, done: true });
    }
    res.writeHead(404); res.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

// ---------- running the engine (async, so the stand-in server keeps answering)
const baseEnv = { ...process.env, HOME: H, USERPROFILE: H, PATH: BINDIR + path.delimiter + process.env.PATH, OLLAMA_HOST: `127.0.0.1:${server.address().port}`, SUBHUB_MARKET: ROOT };
for (const v of ["CLAUDECODE", "CLAUDE_CODE_USER_EMAIL", "CLAUDE_CODE_ORGANIZATION_UUID", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "CODEX_THREAD_ID", "CODEX_SESSION_ID", "SUBHUB_DEPTH", "SUBHUB_HOOK", "OLLAMA_API_KEY"]) delete baseEnv[v];
const sh = (args, { env = {}, input, cwd = WORK } = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [ENGINE, ...args], { env: { ...baseEnv, ...env }, cwd, windowsHide: true });
  let out = "", err = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (err += d));
  if (input !== undefined) c.stdin.end(input); else c.stdin.end();
  c.on("close", (code) => resolve({ code, out, err }));
});
const WORK = path.join(H, "work"); fs.mkdirSync(WORK);
const git = (a) => spawnSync("git", a, { cwd: WORK, encoding: "utf8" });
const haveGit = git(["init", "-q"]).status === 0;
if (haveGit) { fs.writeFileSync(path.join(WORK, "a.txt"), "a"); git(["add", "."]); git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "i"]); }

// 1. discovery
let r = await sh(["status", "--json", "--refresh"]);
let st = {}; try { st = JSON.parse(r.out); } catch {}
const subs = Object.fromEntries((st.subs || []).map((s) => [s.name, s]));
ok(subs["claude-1"]?.email === "main@x.com" && subs["claude-1"].folder === "", "default Claude sign-in is claude-1", r.out + r.err);
ok(Object.values(subs).some((s) => s.email === "second@x.com" && s.folder.endsWith(".claude-acct2")), "~/.claude-acct2 found");
ok(Object.values(subs).some((s) => s.email === "main@x.com" && /Team · Acme/.test(s.label)), "team organization on the same email is its own sub");
ok(Object.values(subs).filter((s) => s.email === "second@x.com").length === 1, "duplicate folder skipped");
ok(subs["codex-1"]?.email === "cx@x.com" && subs["cursor-1"]?.email === "cur@x.com" && subs["gemini-1"]?.email === "g@x.com", "codex, cursor, gemini found", JSON.stringify(Object.keys(subs)));
ok(subs["ollama-1"]?.state === "ok", "ollama found through its API");
ok((st.found || []).some((f) => f.orgName === "Beta Corp"), "unsigned team organization listed under found");
ok((st.agents || []).filter((a) => a.installed).length === 4, "four agents detected");

// 2. list and models
r = await sh(["list"]);
ok(r.out.includes("| claude-2 |") && r.out.includes("**Every Claude sub**"), "list has the table and Claude models");
ok(/`agent:8b`: 8B, 128K context, agent with tools, reads images, transcribes \.wav, thinks/.test(r.out), "ollama models show their capabilities", r.out.split("**ollama-1**")[1]?.slice(0, 300));
ok(/`textonly:3b`: 3B, 8K context, text only/.test(r.out) && /big:cloud.*ollama\.com/.test(r.out), "text-only and cloud models labelled");
r = await sh(["models", "codex-1"]); ok(r.out.includes("gpt-6-astra") && !r.out.includes("`x`"), "codex models from its catalog");

// 3. ask
const claude2 = Object.values(subs).find((s) => s.email === "second@x.com").name;
r = await sh(["ask", claude2, "opus", "do the thing"], { env: { CLAUDE_CODE_OAUTH_TOKEN: "leak" } });
let j = {}; try { j = JSON.parse(r.out.split("\n")[0]); } catch {}
ok(r.code === 0 && j.argv?.includes("bypassPermissions") && j.argv?.includes("opus") && j.dir.endsWith(".claude-acct2"), "ask runs the Claude sub in its own folder", r.out + r.err);
ok(j.token === "none", "caller's token is not passed to the sub");
r = await sh(["ask", claude2, "default", "hi"], { env: { CLAUDE_CODE_USER_EMAIL: "Second@x.com", CLAUDE_CODE_ORGANIZATION_UUID: "org-second" } });
ok(r.code === 6, "a session can't use its own account (exit 6)", r.err);
r = await sh(["ask", "claude-1", "default", "hi"], { env: { CLAUDECODE: "1" } });
ok(r.code === 6, "a Claude session on the default folder can't use claude-1 (exit 6)", r.err);
r = await sh(["ask", "gemini-1", "x;y", "hi"]); ok(r.code === 2, "bad model name refused (exit 2)");
r = await sh(["ask", "gemini-1", "default"], { input: "from\nSTDIN brief" }); ok(r.out.includes("gemini ran"), "brief from stdin", r.out + r.err);
fs.writeFileSync(path.join(H, "brief.txt"), "from\nFILE brief"); r = await sh(["ask", "gemini-1", "default", "--brief-file", path.join(H, "brief.txt")]); ok(r.code === 0 && r.out.includes("gemini ran"), "brief from --brief-file");
if (haveGit) { r = await sh(["ask", "gemini-1", "default", "x\nEDIT please"]); ok(/changed while gemini-1 ran[\s\S]*made\.txt/.test(r.out), "files changed in a git repo are listed", r.out); }
r = await sh(["ask", "cursor-1", "auto", "hi"]); ok(r.code === 0 && r.out.includes("cursor-agent"), "cursor sub runs");
r = await sh(["ask", "codex-1", "default", "hi"]); ok(r.code === 0 && r.out.includes("exec"), "codex sub runs");
r = await sh(["ask", "gemini-1", "default", "x\nSLEEP"], { env: { SUBHUB_TIMEOUT: "2" } }); ok(r.code === 124, "timeout stops the sub (exit 124)", `${r.code} ${r.err}`);

// 4. pins, on/off, loop guard
who(path.join(H, ".claude-acct2"), "other@x.com", "o", "other", "pro");
r = await sh(["ask", claude2, "default", "hi"]); ok(r.code === 10, "a changed sign-in stops the sub (exit 10)", r.err);
who(path.join(H, ".claude-acct2"), "second@x.com", "org-second", "second's", "pro");
await sh(["off", "gemini-1"]); r = await sh(["ask", "gemini-1", "default", "hi"]); ok(r.code === 8, "turned-off sub refused (exit 8)"); await sh(["on", "gemini-1"]);
r = await sh(["ask", "gemini-1", "default", "hi"], { env: { SUBHUB_DEPTH: "1" } }); ok(r.code === 3, "loop guard (exit 3)");

// 5. Ollama
r = await sh(["ask", "ollama-1", "agent:8b", "x\nWRITEFILE please"]); ok(r.out.includes("DONE write_file") && fs.existsSync(path.join(WORK, "ollama.txt")), "Ollama model with tools works as an agent", r.out + r.err);
fs.writeFileSync(path.join(WORK, "pic.png"), "PNG"); fs.writeFileSync(path.join(WORK, "note.wav"), "RIFF");
chats.length = 0; r = await sh(["ask", "ollama-1", "agent:8b", `x\nDescribe ${path.join(WORK, "pic.png")} and ${path.join(WORK, "note.wav")}`]);
ok(chats[0]?.images === 1 && chats[0]?.text.includes("move the meeting") && chats[0]?.think === true && chats[0]?.num_ctx === 65536, "image attached, audio transcribed, thinking on, context raised", JSON.stringify(chats[0]));
chats.length = 0; r = await sh(["ask", "ollama-1", "textonly:3b", "x\nWRITEFILE"]); ok(chats[0]?.tools.length === 0 && chats[0]?.num_ctx === 8192 && chats[0]?.think === undefined, "text-only model gets no tools", JSON.stringify(chats[0]));
chats.length = 0; await sh(["ask", "ollama-1", "agent:8b", "x\nhi"], { env: { OLLAMA_API_KEY: "k" } }); ok(chats[0]?.tools.includes("web_search"), "web search tools only with OLLAMA_API_KEY");
r = await sh(["ollama", "--model", "agent:8b", "HANDOFF to a sub"]); ok(r.out.includes("DONE subhub_ask") && r.out.includes("gemini ran"), "subhub ollama: a local model hands work to another sub", r.out + r.err);
r = await sh(["ask", "ollama-1", "nope:1b", "hi"]); ok(r.code === 7, "model that isn't installed refused (exit 7)");

// 5b. jobs: progress, background runs, follow-ups, stalls, stop, interrupted runners, plain-mode fallback, pruning
const JW = path.join(H, "jobwork"); fs.mkdirSync(JW);
const JOBS = path.join(H, ".subhub", "jobs");
const jobOf = (r) => (r.err + r.out).match(/job ([0-9a-f]{6})/)?.[1];
const meta = (id) => { try { return JSON.parse(fs.readFileSync(path.join(JOBS, id, "job.json"), "utf8")); } catch { return {}; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const pause = (ms) => new Promise((res) => setTimeout(res, ms));
r = await sh(["ask", "--in", JW, claude2, "opus", "first task"]);
let id = jobOf(r), m = meta(id); j = {}; try { j = JSON.parse(r.out.trim()); } catch {}
ok(r.code === 0 && j.tool === "claude" && r.err.trim().split("\n").length === 1 && !/Bash|started/.test(r.out), "foreground ask prints only the answer (one stderr line)", JSON.stringify(r));
ok(j.argv?.includes("stream-json") && j.bg === "1", "Claude runs in stream-json mode, background tasks off", JSON.stringify(j.argv));
ok(m.state === "done" && m.code === 0 && m.sub === claude2 && m.folder === fs.realpathSync(JW) && m.session?.startsWith("claude-sess-") && m.stream === true && m.pid > 0 && m.ended >= m.started, "job folder and metadata written", JSON.stringify(m));
ok(["brief.txt", "progress.log", "answer.txt", "stdout.log", "stderr.log"].every((f) => fs.existsSync(path.join(JOBS, id, f))) && /started on m/.test(fs.readFileSync(path.join(JOBS, id, "progress.log"), "utf8")), "job folder has brief, progress, raw output and answer");
if (!WIN) ok((fs.statSync(path.join(JOBS, id)).mode & 0o777) === 0o700, "job folder is private (0700)");
ok(/foreground and wait/.test(fs.readFileSync(path.join(JOBS, id, "brief.txt"), "utf8")), "brief tells the sub not to start background tasks");
{ const cf = path.join(H, ".subhub", "config.json"), c0 = fs.existsSync(cf) ? fs.readFileSync(cf, "utf8") : null;
  mk(cf, JSON.stringify({ ...JSON.parse(c0 || "{}"), notes: "ALLSUBS-STYLE" }));
  let q = await sh(["ask", "gemini-1", "default", "first"]); const j1 = jobOf(q);
  const b1 = j1 ? fs.readFileSync(path.join(JOBS, j1, "brief.txt"), "utf8") : "";
  ok(q.code === 0 && /Notes from the user for every sub:\nALLSUBS-STYLE/.test(b1), "top-level notes go into every sub's brief", q.err + b1);
  q = await sh(["ask", "--continue", j1, "more"]); const j2 = jobOf(q);
  ok(j2 && /ALLSUBS-STYLE/.test(fs.readFileSync(path.join(JOBS, j2, "brief.txt"), "utf8")), "top-level notes go into follow-ups too", q.err);
  if (c0 === null) fs.rmSync(cf); else fs.writeFileSync(cf, c0); }
r = await sh(["ask", "--continue", id, "follow up"]); let j2 = {}; try { j2 = JSON.parse(r.out.trim()); } catch {}
const c1 = jobOf(r);
ok(r.code === 0 && j2.resumed === m.session && j2.argv.includes("--resume") && j2.argv.includes("opus") && j2.dir.endsWith(".claude-acct2") && meta(c1).parent === id, "continue: Claude gets --resume <session>, same account and model", JSON.stringify(j2));
r = await sh(["ask", "--continue", c1, "--model", "haiku", "again"]); try { j2 = JSON.parse(r.out.trim()); } catch { j2 = {}; }
ok(r.code === 0 && j2.resumed === m.session && j2.argv.includes("haiku"), "a follow-up can be continued again, with another model", JSON.stringify(j2));
for (const [sub, flag] of [["codex-1", "resume"], ["cursor-1", "--resume"]]) {
  const a = await sh(["ask", "--in", JW, sub, "default", "x"]), aid = jobOf(a), s0 = meta(aid).session;
  const b = await sh(["ask", "--continue", aid, "more"]); let o = {}; try { o = JSON.parse(b.out.trim()); } catch {}
  ok(a.code === 0 && s0 && b.code === 0 && o.resumed === s0 && o.argv.includes(flag) && (sub !== "codex-1" || (o.argv[0] === "exec" && o.argv[1] === "resume")), `continue: ${sub} resumes its session (${flag})`, JSON.stringify([a.err, s0, b.out, b.err]));
}
r = await sh(["ask", "--in", JW, "gemini-1", "default", "x\nhello"]); id = jobOf(r);
ok(r.out.trim().startsWith("gemini ran") && meta(id).session?.startsWith("agy-sess-"), "Antigravity stream-json answer and conversation id", r.out + r.err);
r = await sh(["ask", "--continue", id, "and then"]); ok(r.code === 0 && r.out.includes(`resumed:${meta(id).session}`), "continue: Antigravity gets --conversation <id>", r.out + r.err);
r = await sh(["ask", "--in", JW, "ollama-1", "agent:8b", "x\nFIRSTQ"]); id = jobOf(r);
chats.length = 0; r = await sh(["ask", "--continue", id, "SECONDQ"]);
ok(r.code === 0 && fs.existsSync(path.join(JOBS, id, "history.json")) && chats[0]?.users.length === 2 && chats[0].users[0].includes("FIRSTQ") && chats[0].users[1].includes("SECONDQ"), "continue: Ollama reloads the saved conversation", JSON.stringify(chats[0]?.users));
// background run, progress while it runs, wait
let t1 = Date.now(); r = await sh(["ask", "--bg", "--in", JW, "gemini-1", "default", "x\nSLOW"]); id = jobOf(r);
ok(r.code === 0 && id && Date.now() - t1 < 4000 && /job wait/.test(r.out), "--bg returns at once with the job id", r.out + r.err);
let seen = false;
for (let i = 0; i < 40 && !seen; i++) { await pause(150); const t = await sh(["job", "tail", id]); seen = /run_command step [A-E]/.test(t.out) && meta(id).state === "running"; }
ok(seen, "progress lines appear while the sub runs", fs.existsSync(path.join(JOBS, id, "progress.log")) ? fs.readFileSync(path.join(JOBS, id, "progress.log"), "utf8") : "no progress.log");
r = await sh(["job", id]); ok(/running|done/.test(r.out) && /last activity \d+s ago/.test(r.out) && /Last progress/.test(r.out), "job shows state and time since last activity", r.out);
r = await sh(["job", "wait", id, "30"]); ok(r.code === 0 && r.out.includes("gemini ran"), "job wait returns the answer", r.out + r.err);
r = await sh(["job", "result", id]); ok(r.code === 0 && r.out.includes("gemini ran"), "job result prints the answer");
r = await sh(["jobs", "--json"]); let list = []; try { list = JSON.parse(r.out); } catch {}
ok(list.some((x) => x.id === id && x.state === "done" && x.continuable === true), "jobs --json lists recent jobs");
r = await sh(["ask", "--bg", "--in", JW, "gemini-1", "default", "x\nSLEEP"]); id = jobOf(r);
r = await sh(["job", "wait", id, "1"]); ok(r.code === 14 && /running/.test(r.out), "job wait gives up after its seconds (exit 14)", `${r.code} ${r.out}`);
await sh(["job", "stop", id]);
r = await sh(["ask", "--bg", "--in", JW, "gemini-1", "default", "x\nSLEEP"]); id = jobOf(r); await pause(800);
r = await sh(["off", "gemini-1"]); m = meta(id);
ok(r.code === 0 && r.out.includes(`Stopped job ${id}`) && m.state === "stopped" && m.code === 13, "off stops that sub's running jobs", r.out + JSON.stringify(m));
r = await sh(["ask", "--continue", id, "more"]); ok(r.code === 8, "an off sub's stopped job can't be continued until it is on again", `${r.code} ${r.err}`);
await sh(["on", "gemini-1"]);
// stalls: silent, and a repeating "waiting for background task" line
r = await sh(["ask", "--in", JW, "gemini-1", "default", "x\nSLEEP"], { env: { SUBHUB_IDLE: "2" } }); id = jobOf(r);
ok(r.code === 12 && meta(id).state === "stalled" && /stalled/.test(r.err) && /--continue/.test(r.err), "a silent sub is stopped as stalled (exit 12), continuable", `${r.code} ${r.err}`);
r = await sh(["ask", "--continue", id, "go on"]); ok(r.code === 0 && r.out.includes("resumed:"), "a stalled job can be continued", r.out + r.err);
r = await sh(["ask", "--in", JW, "gemini-1", "default", "x\nREPEAT"], { env: { SUBHUB_IDLE: "2" } }); id = jobOf(r);
ok(r.code === 12 && /repeated/.test(fs.readFileSync(path.join(JOBS, id, "progress.log"), "utf8")), "a sub that only repeats one line counts as stalled", `${r.code} ${r.err}`);
r = await sh(["ask", "--in", JW, "gemini-1", "default", "x\nSLEEP"], { env: { SUBHUB_TIMEOUT: "2" } }); id = jobOf(r);
ok(r.code === 124 && meta(id).state === "timeout" && /--continue/.test(r.err), "a timed-out job says it can be continued", r.err);
// stop kills the whole tree
fs.rmSync(path.join(JW, "grandchild.pid"), { force: true });
r = await sh(["ask", "--bg", "--in", JW, "gemini-1", "default", "x\nSPAWN"]); id = jobOf(r);
for (let i = 0; i < 50 && !fs.existsSync(path.join(JW, "grandchild.pid")); i++) await pause(100);
const gpid = +fs.readFileSync(path.join(JW, "grandchild.pid"), "utf8") || 0;
r = await sh(["job", "stop", id]); await pause(500);
ok(gpid && !alive(gpid) && meta(id).state === "stopped" && meta(id).code === 13 && /Continue it/.test(r.out), "job stop stops the whole process tree, stays continuable", `${gpid} ${alive(gpid)} ${JSON.stringify(meta(id))} ${r.out}`);
// a runner that died without recording an end
const dead = spawnSync(process.execPath, ["-e", ""]).pid;
mk(path.join(JOBS, "dead01", "job.json"), JSON.stringify({ id: "dead01", sub: "gemini-1", provider: "gemini", model: "default", folder: JW, started: Date.now() - 5000, state: "running", pid: dead, timeout: 1800, idle: 900, session: "s" }));
r = await sh(["job", "dead01"]); ok(/interrupted/.test(r.out) && meta("dead01").state === "interrupted", "a dead runner shows as interrupted", r.out);
// plain-mode fallback: a CLI without a stream mode, and a stream that can't be parsed
launcher("agy", "STANDIN_OLD=1");
r = await sh(["ask", "--in", JW, "gemini-1", "default", "x\nold cli"]); id = jobOf(r);
ok(r.code === 0 && r.out.includes("gemini ran") && meta(id).stream === false, "no stream mode: falls back to plain output", r.out + r.err);
r = await sh(["ask", "--continue", id, "more"]); ok(r.code === 11 && /can't be continued/.test(r.err), "continue with no session id fails clearly (exit 11)", `${r.code} ${r.err}`);
launcher("agy");
r = await sh(["ask", "--in", JW, "gemini-1", "default", "x\nNOSTREAM"]); ok(r.code === 0 && r.out.includes("gemini ran"), "unparsable stream: the output is read as plain text", r.out + r.err);
r = await sh(["ask", "--continue", "nope99", "x"]); ok(r.code === 2, "continue of an unknown job (exit 2)");
// old jobs go
mk(path.join(JOBS, "old001", "job.json"), JSON.stringify({ id: "old001", sub: "gemini-1", state: "done", started: Date.now() - 9 * 86400000, ended: Date.now() - 8 * 86400000 }));
await sh(["jobs"]); ok(!fs.existsSync(path.join(JOBS, "old001")) && fs.existsSync(path.join(JOBS, "dead01")), "jobs older than 7 days are pruned");

// 5d. health: which subs actually work (subhub check, passive learning from asks, list, ask --force)
const rdf = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const SI = path.join(H, ".standin"), CALLS = path.join(SI, "calls.log"), REGF = path.join(H, ".subhub", "registry.json");
const MODEF = { claude2: path.join(H, ".claude-acct2", "standin-mode"), team: path.join(H, ".claude-team", "standin-mode") };
const setMode = (tool, m) => { const f = MODEF[tool] || path.join(SI, tool); if (m) mk(f, m); else fs.rmSync(f, { force: true }); };
const calls = () => (rdf(CALLS) || "").split("\n").filter(Boolean);
const regH = () => Object.fromEntries(JSON.parse(rdf(REGF)).subs.map((s) => [s.name, s]));
const teamSub = Object.values(subs).find((s) => /Acme/.test(s.label)).name;
setMode("claude2", "limit"); setMode("codex", "credits"); setMode("cursor-agent", "noauth"); setMode("agy", "garbage");
let c0 = calls().length, ch0 = chats.length, t2 = Date.now();
r = await sh(["check", "--json"], { env: { CLAUDECODE: "1" } });
const tCheck = Date.now() - t2; let ck = {}; try { ck = JSON.parse(r.out); } catch {}
const row = Object.fromEntries((ck.subs || []).map((x) => [x.name, x])), newCalls = calls().slice(c0);
console.log(`      check of ${ck.subs?.length} subs took ${tCheck} ms`);
ok(Array.isArray(ck.subs) && ck.subs.length === Object.keys(regH()).length && ck.subs.every((x) => ["name", "provider", "account", "result", "reason", "resets", "how"].every((k) => k in x)), "check --json: a row per sub with name, provider, account, result, reason, resets, how", r.out + r.err);
ok(row["claude-1"]?.result === "you" && /this is you/.test(row["claude-1"].reason) && !newCalls.includes("claude run -") && !regH()["claude-1"].health, "check: the caller's own account is not probed", JSON.stringify([row["claude-1"], newCalls]));
ok(row[claude2]?.result === "limit" && row[claude2].resets > Date.now() && /hit your 5-hour limit/.test(row[claude2].reason) && /test prompt, model haiku/.test(row[claude2].how), "check: a Claude usage-limit message is 'limit' with its reset time", JSON.stringify(row[claude2]));
ok(row[teamSub]?.result === "working" && /test prompt/.test(row[teamSub].how), "check: a sub that answers the test prompt is working", JSON.stringify(row[teamSub]));
ok(row["codex-1"]?.result === "nocredits" && /plan and billing/.test(row["codex-1"].reason) && newCalls.includes("codex app-server") && newCalls.includes("codex run"), "check: codex free check inconclusive, then its test prompt says out of credits", JSON.stringify([row["codex-1"], newCalls]));
ok(row["cursor-1"]?.result === "noauth" && /Authentication required/.test(row["cursor-1"].reason), "check: Cursor signed in (status) but refused in a headless run is 'noauth'", JSON.stringify(row["cursor-1"]));
ok(row["gemini-1"]?.result === "failing" && /core dumped/.test(row["gemini-1"].reason), "check: garbage output is 'failing' with the last error line", JSON.stringify(row["gemini-1"]));
ok(row["ollama-1"]?.result === "working" && row["ollama-1"].how === "free check" && chats.length === ch0, "check: Ollama with a local model is working from its API alone (no prompt)", JSON.stringify(row["ollama-1"]));
let hsr = regH();
ok(hsr[claude2].health?.state === "limit" && hsr[claude2].health.via === "check" && hsr["codex-1"].health?.state === "nocredits" && hsr["cursor-1"].health?.state === "noauth" && hsr["gemini-1"].health?.state === "failing" && hsr[teamSub].health?.state === "working" && hsr[claude2].health.checked > t2, "check: health stored with each sub in the registry", JSON.stringify(Object.values(hsr).map((s) => [s.name, s.health])));
ok(!fs.readdirSync(JOBS).some((d) => meta(d).probe) && !(await sh(["jobs", "--json"])).out.includes('"probe"'), "check: test prompts leave no jobs behind");
r = await sh(["check", "gemini-1"]); ok(/^Sub\s+Account\s+Result\s+Resets\s+Reason/.test(r.out) && /gemini-1 .* failing .*core dumped/.test(r.out) && !/claude-1/.test(r.out), "check <sub>: a short table for the named sub only", r.out + r.err);
setMode("codex", "limit"); c0 = calls().length;
r = await sh(["check", "codex-1", "--json"]); let cx = {}; try { cx = JSON.parse(r.out).subs[0]; } catch {}
ok(cx.result === "limit" && cx.how === "free check" && Math.abs(cx.resets - (Date.now() + 7200000)) < 120000 && calls().slice(c0).join() === "codex app-server", "check: Codex rate limits from app-server, no prompt sent (limit, reset time)", JSON.stringify([cx, calls().slice(c0)]));
setMode("codex", "credits"); await sh(["check", "codex-1"]);
// list, status and the hook only read the stored health
c0 = calls().length;
r = await sh(["list"]);
ok(!r.out.includes(`| ${claude2} |`) && new RegExp(`${claude2} \\(at its usage limit until (\\w+ \\d+ )?\\d\\d:\\d\\d`).test(r.out) && /cursor-1 \(not authorised for headless runs: .*Authentication required/.test(r.out) && /gemini-1 \(failing/.test(r.out) && /codex-1 \(out of credits/.test(r.out) && r.out.includes(`| ${teamSub} |`) && r.out.includes("| ollama-1 |"), "list: non-working subs go under Not ready with the reason and reset time", r.out.split("## Models")[0] + r.out.split("Not ready")[1]);
r = await sh(["status"]); ok(new RegExp(`${claude2} .*at its usage limit until`).test(r.out) && /cursor-1 .*not authorised/.test(r.out), "status shows health per sub", r.out);
r = await sh(["status", "--json"]); st = JSON.parse(r.out);
ok(st.subs.find((s) => s.name === claude2).health.state === "limit" && st.subs.find((s) => s.name === claude2).health.usable === false && st.subs.find((s) => s.name === teamSub).health.usable === true, "status --json shows health per sub");
await sh(["hook", "pretool"], { env: { SUBHUB_HOOK: "1" }, input: JSON.stringify({ session_id: "h", tool_name: "Agent", tool_input: { subagent_type: "general-purpose", prompt: "p-health" } }) });
ok(calls().length === c0, "plain list, status and the hook never start a CLI", JSON.stringify(calls().slice(c0)));
// ask: fails fast on a known limit, --force tries anyway (and learns)
r = await sh(["ask", claude2, "default", "hi"]);
ok(r.code === 9 && /usage limit/.test(r.err) && /--force/.test(r.err) && calls().length === c0, "ask: a sub known to be at its limit fails fast (exit 9) without starting the CLI", `${r.code} ${r.err}`);
r = await sh(["ask", "codex-1", "default", "hi"]); ok(r.code === 9 && /out of credits/.test(r.err), "ask: a sub known to be out of credits fails fast (exit 9)", r.err);
r = await sh(["ask", "--force", claude2, "default", "hi"]);
ok(r.code === 1 && calls().length === c0 + 1 && regH()[claude2].health.via === "ask" && regH()[claude2].health.state === "limit", "ask --force tries anyway, and learns the limit again from the failure", `${r.code} ${r.err} ${JSON.stringify(regH()[claude2].health)}`);
// a passed reset time: ready again without a probe
let regj = JSON.parse(rdf(REGF)); regj.subs.find((s) => s.name === claude2).health.resets = Date.now() - 60000; fs.writeFileSync(REGF, JSON.stringify(regj));
c0 = calls().length; r = await sh(["list"]);
ok(r.out.includes(`| ${claude2} |`) && !new RegExp(`${claude2} \\(`).test(r.out.split("## Usage and plan")[0]) && calls().length === c0, "a limit whose reset time has passed is ready again, without a probe", r.out.split("## Models")[0]);
r = await sh(["status", "--json"]); ok(JSON.parse(r.out).subs.find((s) => s.name === claude2).health.state === "unknown", "status: after the reset time the sub's health is unknown");
// passive learning from real asks
setMode("agy", ""); r = await sh(["ask", "gemini-1", "default", "x\nhello"]);
ok(r.code === 0 && regH()["gemini-1"].health?.state === "working" && regH()["gemini-1"].health.via === "ask", "passive: a normal answer marks the sub working", JSON.stringify(regH()["gemini-1"].health));
setMode("agy", "limit"); t2 = Date.now(); r = await sh(["ask", "gemini-1", "default", "x\nhello"]); let gh = regH()["gemini-1"].health || {};
ok(r.code === 1 && gh.state === "limit" && gh.via === "ask" && Math.abs(gh.resets - (t2 + 9000000)) < 120000 && /exhausted your capacity/.test(gh.reason), "passive: a usage-limit failure marks it so, with the reset time", JSON.stringify(gh));
setMode("cursor-agent", ""); r = await sh(["ask", "cursor-1", "auto", "hi"]); ok(r.code === 0 && regH()["cursor-1"].health?.state === "working", "passive: a sub that was not authorised and now answers is working again");
setMode("cursor-agent", "role"); r = await sh(["ask", "cursor-1", "auto", "hi"]); ok(r.code !== 0 && regH()["cursor-1"].health?.state === "noauth", "passive: a Cursor team seat without agent access is 'noauth', not 'failing'", JSON.stringify(regH()["cursor-1"].health)); setMode("cursor-agent", "");
for (const t of ["claude2", "codex", "agy"]) setMode(t, "");
regj = JSON.parse(rdf(REGF)); for (const s of regj.subs) delete s.health; fs.writeFileSync(REGF, JSON.stringify(regj));

// 5c. Claude Code: the relay agent and the redirect hook (subhub hook pretool, PreToolUse on Agent|Task)
const rd = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const PLUG = path.join(ROOT, "plugins", "subhub"), CFGF = path.join(H, ".subhub", "config.json");
const hook = (input, { env = {}, home = H } = {}) => sh(["hook", "pretool"], { env: { HOME: home, USERPROFILE: home, ...env }, input: typeof input === "string" ? input : JSON.stringify(input) });
const call = (type, prompt = "find the API endpoints", session = "sess-1", tool = "Agent") => ({ session_id: session, hook_event_name: "PreToolUse", tool_name: tool, cwd: WORK, tool_input: { description: "d", prompt, ...(type === undefined ? {} : { subagent_type: type }) } });
const denied = (r) => { try { const o = JSON.parse(r.out).hookSpecificOutput; return r.code === 0 && o.hookEventName === "PreToolUse" && o.permissionDecision === "deny" && /subhub:relay/.test(o.permissionDecisionReason) && /repeat this exact call/.test(o.permissionDecisionReason); } catch { return false; } };
const quiet = (r) => r.code === 0 && r.out === "" && r.err === "";
const INST = path.join(H, ".subhub", "bin", "subhub.mjs"), ENGINE_SRC = fs.readFileSync(ENGINE, "utf8"); mk(INST, ENGINE_SRC);   // `subhub` on PATH, the same version
r = await hook(call("general-purpose", "p-default")); ok(quiet(r), "hook: off by default, so built-in sub-agents just run", JSON.stringify(r));
r = await sh(["status"]); ok(/redirect hook: off .*"hook": true/.test(r.out), "status shows the hook off, and how to turn it on", r.out);
r = await hook(call("general-purpose", "p-env1"), { env: { SUBHUB_HOOK: "1" } }); ok(denied(r), "hook: SUBHUB_HOOK=1 turns it on", JSON.stringify(r));
const cfg0 = JSON.stringify({ ...JSON.parse(rd(CFGF) || "{}"), hook: true }); mk(CFGF, cfg0);   // on from here to the end
r = await hook(call("general-purpose")); ok(denied(r), 'hook: "hook": true in config.json: general-purpose is denied once, pointing at subhub:relay', JSON.stringify(r));
r = await hook(call("general-purpose")); ok(quiet(r), "hook: the same call again (same session and prompt) is allowed", JSON.stringify(r));
r = await hook(call("general-purpose", "find the API endpoints", "sess-2")); ok(denied(r), "hook: the same prompt in another session is denied once");
r = await hook(call("Explore", "p-explore")); ok(denied(r), "hook: Explore is denied once");
r = await hook(call(undefined, "p-notype")); ok(denied(r), "hook: a call with no subagent_type is denied once");
r = await hook(call("general-purpose", "p-task", "sess-1", "Task")); ok(denied(r), "hook: the older Task tool name is matched too");
for (const t of ["subhub:relay", "code-reviewer", "fork", "Plan", "my-plugin:worker"]) { r = await hook(call(t, "p-" + t)); ok(quiet(r), `hook: ${t} is allowed`, JSON.stringify(r)); }
r = await hook({ ...call("general-purpose", "p-bash"), tool_name: "Bash", tool_input: { command: "ls" } }); ok(quiet(r), "hook: other tools are allowed");
r = await hook(call("general-purpose", "p-depth"), { env: { SUBHUB_DEPTH: "1" } }); ok(quiet(r), "hook: inside a sub (SUBHUB_DEPTH) it allows");
r = await hook(call("general-purpose", "p-env"), { env: { SUBHUB_HOOK: "0" } }); ok(quiet(r), "hook: SUBHUB_HOOK=0 turns it off");
fs.writeFileSync(CFGF, JSON.stringify({ ...JSON.parse(cfg0), hook: false })); r = await hook(call("general-purpose", "p-cfg")); ok(quiet(r), 'hook: "hook": false in config.json turns it off');
fs.writeFileSync(CFGF, JSON.stringify({ ...JSON.parse(cfg0), hook_types: ["code-reviewer"] }));
r = await hook(call("code-reviewer", "p-ov")); const r2 = await hook(call("general-purpose", "p-ov2"));
ok(denied(r) && quiet(r2), "hook: hook_types in config.json replaces the redirect list", JSON.stringify([r, r2]));
fs.writeFileSync(CFGF, cfg0);
r = await sh(["status", "--json"]); st = JSON.parse(r.out); ok(st.hook?.on === true && st.hook.types.includes("Explore") && st.hook.loaded === false, "status --json reports the hook", JSON.stringify(st.hook));
r = await sh(["status"]); ok(/redirect hook: on/.test(r.out) && /plugin manager/.test(r.out), "status shows the hook on, and that it needs the plugin manager install", r.out);
for (const [bad, name] of [["{not json", "bad JSON"], ["", "empty stdin"], ['{"tool_name":"Agent","tool_input":"x"}', "tool_input not an object"], ['{"tool_name":"Agent","tool_input":{"subagent_type":7,"prompt":{"a":1}},"surprise":[1]}', "odd and unknown fields"], ["[]", "a JSON array"]]) {
  r = await hook(bad); ok(quiet(r), `hook: ${name} is allowed`, JSON.stringify(r));
}
// no usable sub: only the caller's own account (by email, or by its folder), the rest off, signed out or stopped
const H2 = path.join(H, "home2"), REG2 = path.join(H2, ".subhub", "registry.json");
const reg2 = (extra = []) => mk(REG2, JSON.stringify({ refreshed: Date.now(), subs: [
  { name: "claude-1", provider: "claude", dir: "", email: "main@x.com", org: "org-main", label: "Claude Max", state: "ok" },
  { name: "claude-2", provider: "claude", dir: path.join(H2, ".claude-b"), email: "b@x.com", org: "org-b", label: "Claude Pro", state: "ok" },
  { name: "gemini-1", provider: "gemini", dir: "", email: "g@x.com", org: "google", label: "Google account", state: "signedout" },
  { name: "ollama-1", provider: "ollama", dir: "", email: "this computer", org: "local", label: "Ollama", state: "stopped" }, ...extra] }));
reg2(); mk(path.join(H2, ".subhub", "config.json"), JSON.stringify({ subs: { "claude-2": { on: false } }, order: [], hook: true })); mk(path.join(H2, ".subhub", "bin", "subhub.mjs"), ENGINE_SRC);
r = await hook(call("general-purpose", "p-none"), { home: H2 }); ok(quiet(r), "hook: no usable sub (own account, off, signed out, stopped): allowed", JSON.stringify(r));
r = await hook(call("general-purpose", "p-none"), { home: H2, env: { CLAUDE_CONFIG_DIR: path.join(H2, ".claude-b"), CLAUDE_CODE_USER_EMAIL: "Main@x.com", CLAUDE_CODE_ORGANIZATION_UUID: "org-main" } });
ok(quiet(r), "hook: the caller's own account by email is not a usable sub");
mk(path.join(H2, ".subhub", "config.json"), JSON.stringify({ subs: { "claude-1": { on: false } }, order: [], hook: true }));
r = await hook(call("general-purpose", "p-own"), { home: H2, env: { CLAUDE_CONFIG_DIR: path.join(H2, ".claude-b") } }); ok(quiet(r), "hook: the caller's own account by folder is not a usable sub", JSON.stringify(r));
r = await hook(call("general-purpose", "p-own"), { home: H2 }); ok(denied(r), "hook: another Claude account that is on and ok is a usable sub");
reg2([{ name: "codex-1", provider: "codex", dir: "", email: "cx@x.com", org: "plus", label: "ChatGPT Plus", state: "ok" }]);
r = await hook(call("general-purpose", "p-codex"), { home: H2, env: { CLAUDE_CONFIG_DIR: path.join(H2, ".claude-b") } }); ok(denied(r), "hook: a ready Codex sub makes it redirect");
const cxh = (health) => reg2([{ name: "codex-1", provider: "codex", dir: "", email: "cx@x.com", org: "plus", label: "ChatGPT Plus", state: "ok", health }]);
const b2 = { home: H2, env: { CLAUDE_CONFIG_DIR: path.join(H2, ".claude-b") } };
cxh({ state: "nocredits", reason: "x", checked: Date.now() }); r = await hook(call("general-purpose", "p-h1"), b2); ok(quiet(r), "hook: a sub out of credits is not usable");
cxh({ state: "limit", reason: "x", checked: Date.now(), resets: Date.now() + 3600000 }); r = await hook(call("general-purpose", "p-h2"), b2); ok(quiet(r), "hook: a sub at its usage limit is not usable");
cxh({ state: "noauth", reason: "x", checked: Date.now() }); r = await hook(call("general-purpose", "p-h3"), b2); ok(quiet(r), "hook: a sub not authorised for headless runs is not usable");
cxh({ state: "limit", reason: "x", checked: Date.now() - 7200000, resets: Date.now() - 60000 }); r = await hook(call("general-purpose", "p-h4"), b2); ok(denied(r), "hook: a sub whose limit has reset is usable again");
const INST2 = path.join(H2, ".subhub", "bin", "subhub.mjs");
fs.writeFileSync(INST2, ENGINE_SRC.replace(/^const VERSION = "[^"]+"/m, 'const VERSION = "0.3.0-alpha"')); r = await hook(call("general-purpose", "p-v1"), b2); ok(quiet(r), "hook: subhub on PATH is another version: allowed (the relay couldn't work)", JSON.stringify(r));
fs.rmSync(INST2); r = await hook(call("general-purpose", "p-v2"), b2); ok(quiet(r), "hook: subhub not installed on PATH: allowed");
fs.writeFileSync(INST2, ENGINE_SRC); r = await hook(call("general-purpose", "p-v3"), b2); ok(denied(r), "hook: same version again: redirects");
fs.writeFileSync(INST, ENGINE_SRC.replace(/^const VERSION = "[^"]+"/m, 'const VERSION = "0.3.0-alpha"'));
r = await sh(["status"]); ok(/Warning: .*0\.3\.0-alpha.*subhub install/.test(r.out), "status warns when subhub on PATH is another version, and names the fix", r.out);
r = await sh(["status", "--json"]); st = JSON.parse(r.out); ok(st.engine?.installed === "0.3.0-alpha" && st.engine.drift.length === 1, "status --json reports the engine versions and the drift", JSON.stringify(st.engine));
fs.writeFileSync(INST, ENGINE_SRC); r = await sh(["status"]); ok(!/Warning:/.test(r.out), "status: no warning when the versions match", r.out);
r = await hook(call("general-purpose", "p-x"), { home: path.join(H, "home3") }); ok(quiet(r), "hook: no registry at all: allowed", JSON.stringify(r));
fs.writeFileSync(REG2, "{broken"); r = await hook(call("general-purpose", "p-y"), { home: H2 }); ok(quiet(r), "hook: unreadable registry: allowed");
// the deny-once state is pruned by age
const HS = path.join(H, ".subhub", "hook-denied.json"), hs = JSON.parse(rd(HS) || "{}");
fs.writeFileSync(HS, JSON.stringify({ ...hs, stale: Date.now() - 2 * 86400000 })); await hook(call("general-purpose", "p-prune"));
ok(!("stale" in JSON.parse(rd(HS) || "{}")) && Object.keys(JSON.parse(rd(HS))).length >= 1, "hook: deny-once entries older than a day are pruned");
// speed: it runs before every sub-agent call
const tm = (args, input) => { const ts = []; for (let i = 0; i < 5; i++) { const s = Date.now(); spawnSync(process.execPath, args, { input, env: { ...baseEnv, HOME: H, USERPROFILE: H }, windowsHide: true }); ts.push(Date.now() - s); } return ts.sort((a, b) => a - b)[2]; };
const tNode = tm(["-e", ""]), tHook = tm([ENGINE, "hook", "pretool"], JSON.stringify(call("general-purpose", "p-time")));
console.log(`      hook median ${tHook} ms (bare node start ${tNode} ms)`);
ok(tHook < 1500 && tHook - tNode < 300, "hook: fast (median well under Node start-up + 300 ms)", `${tHook} ${tNode}`);
// the plugin's agent and hooks files
const agentMd = rd(path.join(PLUG, "agents", "relay.md")) || "", fm = agentMd.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || "";
const fmv = (k) => fm.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1]?.trim();
ok(fmv("name") === "relay" && fmv("model") === "haiku" && fmv("tools") === "Bash" && /^"An optional sub-agent .*"$/.test(fmv("description") || "") && !/instead of general-purpose/.test(fm), "plugin agent agents/relay.md: name relay, haiku, Bash only, quoted description that leaves the choice to Claude", fm.slice(0, 200));
ok(/subhub ask --bg/.test(agentMd) && /subhub job wait <job id> 540/.test(agentMd) && /--continue/.test(agentMd) && /SUBHUB_RELAY_FAILED/.test(agentMd) && /at most ONE other sub/.test(agentMd), "relay agent: bg ask, bounded waits, follow-ups, one fallback, fixed failure line");
let hj = null; try { hj = JSON.parse(rd(path.join(PLUG, "hooks", "hooks.json"))); } catch {}
const hk = hj?.hooks?.PreToolUse?.[0], hcmd = hk?.hooks?.[0]?.command || "";
ok(hk?.matcher === "Agent|Task" && hk.hooks[0].type === "command" && hcmd.includes('"${CLAUDE_PLUGIN_ROOT}/bin/subhub.mjs"') && /^node /.test(hcmd) && hcmd.endsWith(" hook pretool"), "plugin hooks/hooks.json: PreToolUse on Agent|Task runs node <plugin>/bin/subhub.mjs hook pretool", JSON.stringify(hj));
const ran = spawnSync(hcmd.replace("${CLAUDE_PLUGIN_ROOT}", PLUG), { shell: true, input: JSON.stringify(call("general-purpose", "p-hookfile")), env: { ...baseEnv, HOME: H, USERPROFILE: H }, encoding: "utf8", windowsHide: true });
ok(denied({ code: ran.status, out: ran.stdout }), "the hooks.json command line itself runs and denies", JSON.stringify([ran.status, ran.stdout, ran.stderr]));
const ver = JSON.parse((await sh(["status", "--json"])).out).version;
ok([path.join(PLUG, "plugin.json"), path.join(PLUG, ".claude-plugin", "plugin.json"), path.join(PLUG, ".codex-plugin", "plugin.json")].every((f) => JSON.parse(rd(f)).version === ver)
  && [path.join(ROOT, ".claude-plugin", "marketplace.json"), path.join(ROOT, ".agents", "plugins", "marketplace.json")].every((f) => { const m = JSON.parse(rd(f)); return m.metadata.version === ver && m.plugins.every((p) => p.version === ver); }), `every manifest has the engine's version (${ver})`);

// 6. agents: connect and disconnect (with the always-on rule in each agent's global rules file)
const CMD = path.join(H, ".claude", "CLAUDE.md"), AMD = path.join(H, ".codex", "AGENTS.md"), GMD = path.join(H, ".gemini", "config", "AGENTS.md");
const CMD0 = "# My rules\n\nUse tabs.", AMD0 = "# Codex rules\r\n\r\nBe brief.\r\n";
mk(CMD, CMD0);
let amdReal = AMD;
if (!WIN) { amdReal = path.join(H, "dotfiles", "AGENTS.md"); mk(amdReal, AMD0); fs.chmodSync(amdReal, 0o640); fs.symlinkSync(amdReal, AMD); } else mk(AMD, AMD0);
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const blocks = (t) => (t || "").split("<!-- subhub:start").length - 1;
r = await sh(["connect", "all", "--no-rules"]);
ok(read(CMD) === CMD0 && read(AMD) === AMD0 && !fs.existsSync(GMD) && !fs.existsSync(CMD + ".subhub-backup"), "connect --no-rules writes no rule", r.out + r.err);
r = await sh(["connect", "claude"], { env: { SUBHUB_NO_RULES: "1" } }); ok(read(CMD) === CMD0, "SUBHUB_NO_RULES=1 writes no rule");
r = await sh(["connect", "all"]);
ok(r.out.includes(`always-on rule in ${CMD}`) && r.out.includes(`always-on rule in ${GMD}`) && /Cursor: connected; no global rules file/.test(r.out), "connect says which file has the rule", r.out);
for (const [f, orig, name] of [[CMD, CMD0, "Claude Code"], [AMD, AMD0, "Codex"]]) {
  const t = read(f) || "";
  ok(t.startsWith(orig) && blocks(t) === 1 && t.includes("run `subhub list` once per task") && t.includes("It's your choice") && !/Before starting a built-in sub-agent|fully used/.test(t) && t.trimEnd().endsWith("<!-- subhub:end -->"), `${name}: rule added after the existing content`, JSON.stringify(t.slice(0, 120)));
  ok(read(f + ".subhub-backup") === orig, `${name}: original backed up`);
}
ok(/\r\n<!-- subhub:start[^\n]*\r\n## /.test(read(AMD)), "Codex: CRLF file gets CRLF lines");
if (!WIN) ok(fs.lstatSync(AMD).isSymbolicLink() && (fs.statSync(amdReal).mode & 0o777) === 0o640, "symlinked rules file stays a symlink, mode kept");
ok(blocks(read(GMD)) === 1 && read(GMD).startsWith("<!-- subhub:start") && !fs.existsSync(GMD + ".subhub-backup"), "Antigravity: missing rules file created, no backup");
ok(!fs.existsSync(path.join(H, ".cursor", "AGENTS.md")) && !fs.readdirSync(path.join(H, ".cursor")).some((f) => /\.md$/i.test(f)), "Cursor: no rules file written");
await sh(["connect", "claude"]); ok(blocks(read(CMD)) === 1 && read(CMD).startsWith(CMD0), "second connect leaves one block");
fs.writeFileSync(CMD, read(CMD).replace(/<!-- subhub:start[\s\S]*?<!-- subhub:end -->/, "<!-- subhub:start v1.0.0 -->\nold text\n<!-- subhub:end -->") + "after\n");
await sh(["connect", "claude"]); let t = read(CMD);
ok(blocks(t) === 1 && !t.includes("old text") && t.includes("SUBHUB_DEPTH") && t.startsWith(CMD0) && t.endsWith("<!-- subhub:end -->\nafter\n"), "older block replaced in place", JSON.stringify(t));
fs.writeFileSync(CMD, t.replace(/after\n$/, ""));
ok(t.includes("try one other sub once") && t.includes("once per task") && !t.includes("subhub:relay") && !read(AMD).includes("subhub:relay"), "rule has the retry limit; no relay line without the Claude Code plugin install", JSON.stringify(t));
const IPJ = path.join(H, ".claude", "plugins", "installed_plugins.json"); mk(IPJ, JSON.stringify({ version: 2, plugins: { "subhub@subhub": [{ scope: "user" }] } }));
await sh(["connect", "claude"]); t = read(CMD);
ok(blocks(t) === 1 && t.includes("subagent_type `subhub:relay`") && t.startsWith(CMD0) && !read(AMD).includes("subhub:relay"), "with the plugin installed, only the Claude Code rule names the relay agent, replaced in place", JSON.stringify(t));
r = await sh(["status", "--json"]); ok(JSON.parse(r.out).hook.loaded === true, "status: hook loaded with the plugin installed");
fs.rmSync(IPJ); await sh(["connect", "claude"]); ok(!read(CMD).includes("subhub:relay") && blocks(read(CMD)) === 1, "relay line goes again when the plugin isn't installed");
r = await sh(["status", "--json"]); st = JSON.parse(r.out);
const ag = Object.fromEntries(st.agents.map((a) => [a.id, a]));
ok(ag.claude.rules === true && ag.claude.rulesFile === CMD && ag.codex.rules && ag.gemini.rules && ag.cursor.rules === false && ag.cursor.rulesFile === null && "connected" in ag.claude, "status --json reports the rule per agent", JSON.stringify(st.agents));
r = await sh(["status"]); ok(r.out.includes(`always-on rule in ${CMD}`), "status shows the rule file");

const cur = JSON.parse(fs.readFileSync(path.join(H, ".cursor", "cli-config.json"), "utf8"));
ok(fs.existsSync(path.join(H, ".claude", "skills", "subhub", "skills", "subhub", "SKILL.md")) && JSON.parse(fs.readFileSync(path.join(H, ".claude", "settings.json"), "utf8")).permissions.allow.includes("Bash(subhub *)"), "Claude Code connected (plugin + rule)");
ok(fs.existsSync(path.join(H, ".codex", "skills", "subhub", "SKILL.md")) && fs.readFileSync(path.join(H, ".codex", "rules", "subhub.rules"), "utf8").includes('prefix_rule(pattern = ["subhub"]'), "Codex connected (skill + rule)");
ok(fs.existsSync(path.join(H, ".gemini", "config", "skills", "subhub", "SKILL.md")) && JSON.parse(fs.readFileSync(path.join(H, ".gemini", "antigravity-cli", "settings.json"), "utf8")).permissions.allow.includes("command(subhub)"), "Antigravity connected (skill + rule)");
ok(cur.permissions.allow.includes("Shell(ls)") && cur.permissions.allow.includes("Shell(subhub)") && fs.existsSync(path.join(H, ".cursor", "skills", "subhub", "SKILL.md")), "Cursor connected, its own rules kept");
await sh(["disconnect", "all"]);
const cur2 = JSON.parse(fs.readFileSync(path.join(H, ".cursor", "cli-config.json"), "utf8"));
ok(cur2.permissions.allow.join() === "Shell(ls)" && !fs.existsSync(path.join(H, ".cursor", "skills", "subhub")) && !fs.existsSync(path.join(H, ".codex", "rules", "subhub.rules")), "disconnect removes exactly what was added");
ok(read(CMD) === CMD0 && read(AMD) === AMD0, "disconnect restores the rules files byte for byte", JSON.stringify([read(CMD), read(AMD)]));
ok(!fs.existsSync(GMD), "disconnect removes the rules file SubHub created");
if (!WIN) ok(fs.lstatSync(AMD).isSymbolicLink(), "symlink still a symlink after disconnect");
r = await sh(["status", "--json"]); ok(JSON.parse(r.out).agents.every((a) => a.rules === false), "status: no rule after disconnect");

// 6b. usage and reset tracking
const USAGEF = path.join(H, ".subhub", "usage.json"), usage = () => JSON.parse(rdf(USAGEF) || "{}");
fs.rmSync(USAGEF, { force: true });
r = await sh(["ask", claude2, "default", "usage run"]);
let u2 = usage()[claude2];
ok(r.code === 0 && u2?.windows?.["5h"]?.used === 26 && u2.windows["7d"]?.used === 5 && u2.windows["5h"].resets > Date.now() + 3600000, "Claude: a run records its 5h and 7d windows and reset times from rate_limit_event", JSON.stringify(u2));
ok(u2?.perJob === 6, "Claude: learns how much of the 5h window one job uses", JSON.stringify(u2));
r = await sh(["ask", "gemini-1", "default", "usage run"]); let ug = usage()["gemini-1"];
ok(ug?.windows?.["gemini-5h"]?.used === 40 && ug.windows["3p-weekly"]?.group === "Claude/GPT" && !ug.windows["3p-5h"], "Antigravity: /quota after a run records windows per model group, skipping disabled ones", JSON.stringify(ug));
ok(regH()["gemini-1"].health?.state !== "limit", "a used-up limit of another model group doesn't mark the sub at its limit", JSON.stringify(regH()["gemini-1"].health));
r = await sh(["usage", "--json"]); let uj = {}; try { uj = JSON.parse(r.out); } catch {}
const urow = (n) => (uj.subs || []).find((x) => x.name === n) || {};
ok(urow(claude2).left === 74 && urow(claude2).freeSlots === 6 && urow("gemini-1").left === 60, "usage --json: headroom and free parallel slots per sub", r.out);
c0 = calls().length; r = await sh(["list"]);
ok(/## Usage and plan/.test(r.out) && new RegExp(`\\*\\*${claude2}\\*\\*: 5h 26% used, resets .* \\(in 1h 5\\dm\\)`).test(r.out) && /free slots/.test(r.out) && /Headroom that expires soon.*: .*gemini-1/.test(r.out) && calls().length === c0, "list: usage and plan section, soon-expiring headroom first, no CLI started", r.out.split("## Usage and plan")[1]);
ok(r.out.indexOf(`| ${claude2} |`) > r.out.indexOf("| gemini-1 |"), "list: subs whose headroom expires soonest come first", r.out.split("## Models")[0]);
fs.writeFileSync(MODEF.claude2, "limitquiet"); r = await sh(["check", claude2, "--json"]); let lq = {}; try { lq = JSON.parse(r.out).subs[0]; } catch {}
ok(lq.result === "limit" && lq.resets > Date.now() && usage()[claude2].windows["5h"].used === 110, "check: a used-up window seen only in the run's rate-limit events is 'limit', not 'failing'", r.out + r.err);
fs.writeFileSync(MODEF.claude2, ""); { const rg = JSON.parse(rdf(REGF)); delete rg.subs.find((x) => x.name === claude2).health; fs.writeFileSync(REGF, JSON.stringify(rg)); }
// expired windows count as unused
let uf = usage(); uf[claude2].windows["5h"].resets = Date.now() - 1000; fs.writeFileSync(USAGEF, JSON.stringify(uf));
r = await sh(["usage"]); ok(new RegExp(`${claude2} .*5h 0% used \\(reset since\\)`).test(r.out), "a window whose reset time passed counts as unused", r.out);
// status line tap: records the session account's limits and still prints the user's own status line
const C2 = path.join(H, ".claude-acct2"), S2 = path.join(C2, "settings.json");
fs.writeFileSync(S2, JSON.stringify({ statusLine: { type: "command", command: "echo MYLINE", padding: 1 } }));
await sh(["connect", "claude"]);
let st2 = JSON.parse(rdf(S2)); ok(/subhub\.mjs" statusline/.test(st2.statusLine.command) && st2.statusLine.padding === 1, "connect claude puts the tap in front of each Claude folder's status line", JSON.stringify(st2));
const soon = Math.floor(Date.now() / 1000) + 1800;
r = await sh(["statusline"], { env: { CLAUDE_CONFIG_DIR: C2 }, input: JSON.stringify({ model: {}, rate_limits: { five_hour: { used_percentage: 30, resets_at: soon }, seven_day: { used_percentage: 12.5, resets_at: soon + 500000 } } }) });
ok(r.out.trim() === "MYLINE" && usage()[claude2].windows["5h"].used === 30 && usage()[claude2].via === "statusline", "statusline: records rate_limits for that folder's account and prints the user's own status line", r.out + JSON.stringify(usage()[claude2]));
const asHost = { CLAUDECODE: "1", CLAUDE_CONFIG_DIR: C2 };
r = await sh(["usage", "--json"], { env: asHost }); let adv = {}; try { adv = JSON.parse(r.out).advice; } catch {}
ok(adv.mode === "spend" && /resets .*what's unused then is lost/.test(adv.text), "host advice: own window resets soon with room left", JSON.stringify(adv));
r = await hook(call("general-purpose", "p-spend"), { env: asHost }); ok(quiet(r), "hook: lets built-in sub-agents run while the own account should be used up before its reset", JSON.stringify(r));
await sh(["statusline"], { env: { CLAUDE_CONFIG_DIR: C2 }, input: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 91, resets_at: soon + 3600 } } }) });
r = await sh(["usage", "--json"], { env: asHost }); try { adv = JSON.parse(r.out).advice; } catch {}
ok(adv.mode === "save" && /91% of its 5h limit/.test(adv.text), "host advice: own account near its limit: subs can take work off it", JSON.stringify(adv));
await sh(["disconnect", "claude"]); st2 = JSON.parse(rdf(S2));
ok(st2.statusLine?.command === "echo MYLINE" && st2.statusLine.padding === 1, "disconnect claude restores the user's own status line", JSON.stringify(st2));
await sh(["connect", "claude", "--no-statusline"]); ok(JSON.parse(rdf(S2)).statusLine.command === "echo MYLINE", "connect --no-statusline leaves the status line alone");
await sh(["disconnect", "claude"]);

// 6c. update: the agent CLIs' own update commands, then model lists; only on subhub update
r = await sh(["update", "--dry-run"]);
ok(r.code === 0 && /claude .*would run: claude update/.test(r.out) && /agy .*would run: agy update/.test(r.out) && /cursor-agent .*would run: cursor-agent update/.test(r.out) && !calls().some((c) => / update$/.test(c)), "update --dry-run shows each CLI's updater and runs none", r.out);
r = await sh(["ask", "--bg", "--in", WORK, "gemini-1", "default", "x\nSLEEP"]); const upJob = jobOf(r); await pause(500);
r = await sh(["update", "agy"]); ok(/agy .*skipped: jobs running on gemini-1/.test(r.out) && !calls().includes("agy update"), "update skips a CLI with running jobs", r.out);
await sh(["job", "stop", upJob]);
r = await sh(["update", "codex"], { env: { STANDIN_OLD: "1" } }); ok(r.code === 0 && /codex .*no update command/.test(r.out), "update: a CLI without an update command is reported, not run", r.out);
r = await sh(["update"]);
ok(r.code === 0 && ["claude update", "codex update", "agy update", "cursor-agent update"].every((c) => calls().includes(c)) && /claude +1\.0\.0 → 1\.1\.0 +updated/.test(r.out), "update runs every CLI's updater and shows old → new version", r.out);
ok(/gemini +3 models; new: gemini-4-pro/.test(r.out), "update re-reads model lists and names new models", r.out);
ok(["claude", "codex", "gemini", "cursor"].every((p) => !fs.existsSync(path.join(H, ".subhub", "cache", `help-${p}.json`))), "update drops each updated CLI's cached --help flags");
r = await sh(["models", "gemini-1"]); ok(r.out.includes("gemini-4-pro"), "the new model is offered right away");
r = await sh(["models", claude2]); ok(/`opus`: .*\(last ran as m\)/.test(r.out), "Claude models show what each alias last ran as", r.out);
c0 = calls().length; await sh(["list"]); await sh(["status"]); ok(!calls().slice(c0).some((c) => / update$/.test(c)), "list and status never update anything");

// 6d. a second Antigravity account in its own folder, with file-based sign-in
const G2 = path.join(H, ".subhub", "accounts", "gemini-2"), G3 = path.join(H, ".subhub", "accounts", "gemini-3");
mk(path.join(G2, "antigravity-cli", "oauth-token"), "x"); mk(path.join(G2, "antigravity-cli", "log", "cli-1.log"), "I1124 applyAuthResult: email=Two@X.com, tier=pro\n");
fs.mkdirSync(G3, { recursive: true });   // a folder nobody signed in to
r = await sh(["status", "--json", "--refresh"]); let gsubs = {}; try { for (const x of JSON.parse(r.out).subs) gsubs[x.name] = x; } catch {}
ok(gsubs["gemini-2"]?.email === "two@x.com" && gsubs["gemini-2"].state === "ok" && fs.realpathSync(gsubs["gemini-2"].folder) === fs.realpathSync(G2), "a second Antigravity account in ~/.subhub/accounts/gemini-2 is found, with its own email", r.out);
ok(!gsubs["gemini-3"] && gsubs["gemini-1"]?.state === "ok", "a folder nobody signed in to isn't added; gemini-1 is unchanged", JSON.stringify(Object.keys(gsubs)));
r = await sh(["models", "gemini-2"]); ok(r.out.includes("gemini-4-neon-high"), "gemini-2's models come from agy acp (its own account's list)", r.out);
r = await sh(["models", "gemini-1"]); ok(!r.out.includes("gemini-4-neon"), "gemini-1 keeps its own model list", r.out);
r = await sh(["ask", "gemini-2", "default", "x\nhello"]); ok(r.code === 0 && r.out.includes(`[dir=${fs.realpathSync(G2)} ssh=yes]`), "gemini-2 runs with --gemini_dir and file-based sign-in", r.out + r.err);
r = await sh(["ask", "gemini-1", "default", "x\nhello"]); ok(r.code === 0 && r.out.includes("[default ssh=no]"), "gemini-1 still runs on the default sign-in", r.out + r.err);
fs.rmSync(G2, { recursive: true, force: true }); fs.rmSync(G3, { recursive: true, force: true }); await sh(["status", "--refresh"]);
// signin gemini --new: its own folder, file-based sign-in, and checks that gemini-1 was left alone
const g1mail = gsubs["gemini-1"]?.email;
r = await sh(["signin", "gemini", "--new"]); ok(r.code === 1 && /no sign-in file was saved/.test(r.out), "signin gemini --new: a sign-in that didn't finish is reported (exit 1)", r.out + r.err);
r = await sh(["signin", "gemini", "--new"], { env: { STANDIN_LOGIN_EMAIL: g1mail } }); ok(r.code === 1 && /same Google account as gemini-1/.test(r.out), "signin gemini --new: the same account as gemini-1 is reported (exit 1)", r.out + r.err);
fs.rmSync(G2, { recursive: true, force: true }); await sh(["status", "--refresh"]);
r = await sh(["signin", "gemini", "--new"], { env: { STANDIN_LOGIN_EMAIL: "new@x.com" } });
ok(r.code === 0 && /gemini-2: new@x\.com\. Test it with: subhub check gemini-2/.test(r.out) && !/isn't right/.test(r.out), "signin gemini --new adds gemini-2 in its own folder, gemini-1 untouched", r.out + r.err);
fs.rmSync(G2, { recursive: true, force: true }); await sh(["status", "--refresh"]);

// 6e. signin codex --new: a second Codex account in its own CODEX_HOME (~/.subhub/accounts/codex-2), default sign-in untouched
const CX2 = path.join(H, ".subhub", "accounts", "codex-2"), CDEF = path.join(H, ".codex", "auth.json"), cdef0 = rd(CDEF);
const cxSubs = async () => {
  const s = await sh(["status", "--json", "--refresh"]);
  return Object.fromEntries(JSON.parse(s.out).subs.filter((x) => x.provider === "codex").map((x) => [x.name, x]));
};
const sameDir = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; } };
for (const [env, what] of [[{}, "interrupted (exit 130)"], [{ STANDIN_LOGIN_QUIT: "1" }, "closed without signing in (exit 0)"], [{ STANDIN_LOGIN_EMAIL: "cx@x.com" }, "the same account as codex-1"]]) {
  r = await sh(["signin", "codex", "--new"], { env }); const cs = await cxSubs();
  ok(r.code !== 0 && !fs.existsSync(CX2) && Object.keys(cs).join() === "codex-1" && rd(CDEF) === cdef0, `signin codex --new: ${what} fails and adds no sub`, JSON.stringify([r.code, r.out, r.err, Object.keys(cs)]));
}
r = await sh(["signin", "codex", "--new"], { env: { STANDIN_LOGIN_EMAIL: "cx2@x.com" } });
let cs = await cxSubs();
ok(r.code === 0 && r.out.includes("codex-2") && fs.existsSync(path.join(CX2, "auth.json")) && rd(CDEF) === cdef0, "signin codex --new signs a different account in to ~/.subhub/accounts/codex-2, default auth.json unchanged", r.out + r.err);
ok(cs["codex-2"]?.email === "cx2@x.com" && cs["codex-2"].state === "ok" && sameDir(cs["codex-2"].folder, CX2) && cs["codex-1"]?.email === "cx@x.com" && cs["codex-1"].state === "ok", "status --refresh: codex-2 found in its own folder, codex-1 unchanged", JSON.stringify(cs));
const homeOf = (out) => JSON.parse(out.split("\n")[0]).codexHome;
const cxCaller = { CODEX_THREAD_ID: "caller", CODEX_HOME: CX2 };
r = await sh(["list"], { env: cxCaller });
ok(!r.out.includes("| codex-2 |") && r.out.includes("| codex-1 |"), "Codex can choose its other account from the list");
r = await sh(["ask", "codex-2", "default", "hi"], { env: cxCaller });
ok(r.code === 6, "a Codex session cannot delegate to its own account", r.err);
const cxKeys = { STANDIN_REQUIRE_SUB_AUTH: "1", OPENAI_API_KEY: "test", CODEX_API_KEY: "test", CODEX_ACCESS_TOKEN: "test" };
r = await sh(["ask", "codex-2", "default", "hi"], { env: { CODEX_THREAD_ID: "caller", ...cxKeys } });
ok(r.code === 0 && sameDir(homeOf(r.out), CX2), "default Codex can use codex-2 without passing on caller credentials", r.err);
if (r.code === 0) {
  r = await sh(["ask", "--continue", jobOf(r), "more"], { env: { CODEX_THREAD_ID: "caller", ...cxKeys } });
  ok(r.code === 0 && sameDir(homeOf(r.out), CX2), "Codex follow-ups keep using the selected account", r.err);
}
for (const [env, what] of [[{}, ""], [{ CODEX_HOME: path.join(H, ".codex-other") }, " (caller has another CODEX_HOME)"]]) {
  fs.mkdirSync(path.join(H, ".codex-other"), { recursive: true });
  r = await sh(["ask", "codex-2", "default", "hi"], { env }); ok(r.code === 0 && sameDir(homeOf(r.out), CX2), `ask codex-2 runs with its own CODEX_HOME${what}`, r.out + r.err);
}
r = await sh(["ask", "codex-1", "default", "hi"], { env: { CODEX_HOME: path.join(H, ".codex-other") } }); ok(r.code === 0 && homeOf(r.out) === "", "ask codex-1 still runs on the default sign-in", r.out + r.err);
fs.rmSync(path.join(H, ".codex-other"), { recursive: true, force: true });
const cx2file = path.join(CX2, "auth.json");
mk(cx2file, codexAuth("cx2@x.com", "plus", "workspace-1"));
cs = await cxSubs();
ok(cs["codex-2"]?.state === "ok" && cs["codex-2"].label === "ChatGPT Plus", "Codex upgrades an old plan pin to an account ID across personal plan changes");
mk(cx2file, codexAuth("cx2@x.com", "pro", "workspace-1"));
cs = await cxSubs();
ok(cs["codex-2"]?.state === "ok" && cs["codex-2"].label === "ChatGPT Pro", "the same Codex account stays ready when its plan changes");
mk(cx2file, codexAuth("cx2@x.com", "pro", "workspace-2"));
r = await sh(["ask", "codex-2", "default", "hi"]);
ok(r.code === 10 && (await cxSubs())["codex-2"]?.state.startsWith("changed:"), "a different Codex workspace on the same email is blocked even before refresh", r.out + r.err);
mk(cx2file, codexAuth("cx2@x.com", "pro", "workspace-1"));
await cxSubs();
// removed, then a new one: the removed account's saved sign-in is never overwritten
const c2auth = rd(path.join(CX2, "auth.json"));
await sh(["remove", "codex-2"]);
r = await sh(["signin", "codex", "--new"], { env: { STANDIN_LOGIN_EMAIL: "cx3@x.com" } }); cs = await cxSubs();
const c3 = Object.values(cs).find((x) => x.email === "cx3@x.com");
ok(r.code === 0 && rd(path.join(CX2, "auth.json")) === c2auth && c3 && !sameDir(c3.folder, CX2) && !Object.values(cs).some((x) => x.email === "cx2@x.com") && rd(CDEF) === cdef0, "signin codex --new after remove: new folder, removed codex-2's saved sign-in kept", JSON.stringify([r.out, r.err, cs]));
for (const x of Object.values(cs)) if (x.name !== "codex-1") await sh(["remove", x.name]);

// 7. install and remove
r = await sh(["install"], { env: { SUBHUB_REPO: ROOT } });
ok(fs.existsSync(path.join(H, ".subhub", "bin", "subhub.mjs")) && fs.existsSync(path.join(H, ".subhub", "bin", WIN ? "subhub.cmd" : "subhub")), "install puts the engine and launcher in ~/.subhub/bin", r.out + r.err);
ok(r.out.includes(`always-on rule in ${CMD}`) && blocks(read(CMD)) === 1, "install writes the rule and says where", r.out);
ok(/Checking which subs actually work.*test prompt/.test(r.out) && /^gemini-1 .* working/m.test(r.out), "install checks the subs and says it uses a test prompt", r.out);
await sh(["disconnect", "all"]); r = await sh(["install", "--no-check"], { env: { SUBHUB_REPO: ROOT, SUBHUB_NO_RULES: "1" } });
ok(read(CMD) === CMD0 && !fs.existsSync(GMD) && r.out.includes("always-on rule skipped"), "SUBHUB_NO_RULES=1 install writes no rule", r.out);
ok(/Skipped checking/.test(r.out) && !/Checking which subs/.test(r.out), "install --no-check runs no test prompts", r.out);
if (!WIN) { const l = spawnSync(path.join(H, ".local", "bin", "subhub"), ["version"], { env: baseEnv, encoding: "utf8" }); ok(/subhub \d/.test(l.stdout), "~/.local/bin/subhub runs", l.stderr); }
else { const l = spawnSync("cmd.exe", ["/d", "/c", path.join(H, ".subhub", "bin", "subhub.cmd"), "version"], { env: baseEnv, encoding: "utf8" }); ok(/subhub \d/.test(l.stdout), "subhub.cmd runs", l.stderr); }
const team = Object.values(subs).find((s) => /Acme/.test(s.label)).name;
await sh(["remove", team]); r = await sh(["status", "--json", "--refresh"]); ok(!JSON.parse(r.out).subs.some((s) => s.name === team), "removed sub isn't added back");

server.close();
console.log((failures ? `\n${failures} FAILED` : "\nAll passed") + ` (${process.platform}, node ${process.version}, ${((Date.now() - T0) / 1000).toFixed(1)}s)`);
if (!process.env.SUBHUB_KEEP) fs.rmSync(H, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
