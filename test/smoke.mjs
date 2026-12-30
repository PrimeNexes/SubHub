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
import fs from "node:fs"; import path from "node:path"; import { spawn, spawnSync } from "node:child_process";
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
  if (a[0] === "auth" && process.env.STANDIN_TIMES) { const t0 = Date.now(); await sleep(800); fs.appendFileSync(process.env.STANDIN_TIMES, t0 + " " + Date.now() + "\\n"); }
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
  if (brief.includes("RENAME")) spawnSync("git", ["mv", "a.txt", "b.txt"]);
  if (brief.includes("COMMIT")) { fs.writeFileSync("kept.txt", "hi"); spawnSync("git", ["add", "kept.txt"]); spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "kept"]); }
  if (brief.includes("LEFTOVER")) spawn(process.execPath, ["-e", "setTimeout(() => {}, 25000)"], { stdio: ["ignore", "ignore", "inherit"], detached: true, windowsHide: true }).unref();
  if (brief.includes("OVERLOADED")) { j({ type: "assistant", message: { content: [{ type: "text", text: "I fixed the billing error: 402 Payment Required, 401 Unauthorized" }] }, session_id: sid }); j({ type: "result", subtype: "success", is_error: true, result: "API Error: 529 Overloaded", session_id: sid }); process.exit(1); }
  const r = resumed ? " resumed:" + resumed : "";
  out.end(tool === "agy" ? "gemini ran: " + brief.split("\\n")[1] + r + (globalThis.GDIR ? " [dir=" + globalThis.GDIR + " ssh=" + (process.env.SSH_CONNECTION ? "yes" : "no") + "]" : " [default ssh=" + (process.env.SSH_CONNECTION ? "yes" : "no") + "]") : JSON.stringify({ tool, argv: a, size: brief.length, resumed, dir: process.env.CLAUDE_CONFIG_DIR || "default", token: process.env.CLAUDE_CODE_OAUTH_TOKEN || "none", bg: process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS || "", codexHome: process.env.CODEX_HOME || "" }));
}
}
`);
const pause = (ms) => new Promise((res) => setTimeout(res, ms));
const put = async (f, s) => { for (let n = 0; ; n++) try { return mk(f, s); } catch (e) { if (!WIN || n > 100 || !["EBUSY", "EPERM"].includes(e.code)) throw e; await pause(100); } };   // Windows keeps a .cmd locked while it runs
const launcher = async (name, pre = "") => WIN ? put(path.join(BINDIR, name + ".cmd"), `@echo off\r\n${pre ? `set ${pre}\r\n` : ""}node "${STANDIN}" ${name} %*\r\n`)
  : (mk(path.join(BINDIR, name), `#!/bin/sh\n${pre ? `export ${pre}\n` : ""}exec node "${STANDIN}" ${name} "$@"\n`), fs.chmodSync(path.join(BINDIR, name), 0o755));
for (const name of ["claude", "codex", "cursor-agent", "agy"]) await launcher(name);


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
// a variable that says who is calling, or where an agent keeps its files, must not reach it: it would leave the throwaway home
const DROP = /^(CLAUDE|CODEX|SUBHUB|OLLAMA|ANTHROPIC|OPENAI|AGY_|XDG_|OPENCODE|KILO|COPILOT|GEMINI|ANTIGRAVITY|CURSOR|GROK|QWEN|KIRO|KIMI|CLINE|AI_AGENT$|AGENT$|PATH$)/i;
const baseEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k))), HOME: H, USERPROFILE: H, APPDATA: path.join(H, "AppData", "Roaming"), PATH: BINDIR + path.delimiter + process.env.PATH, OLLAMA_HOST: `127.0.0.1:${server.address().port}` };
// SubHub reads the Antigravity quota and the model lists on the side, after its answer. This notes those processes, so a check that counts calls or edits SubHub's files can wait for them
const SIDE = path.join(H, "side.log"), HOOK = path.join(H, "side.cjs");
mk(HOOK, `const cp = require("node:child_process"), { spawn } = cp;
cp.spawn = (...a) => { const c = spawn(...a); if (Array.isArray(a[1]) && /^_(quota|models)$/.test(a[1][1])) require("node:fs").appendFileSync(${JSON.stringify(SIDE)}, c.pid + "\\n"); return c; };
require("node:module").syncBuiltinESMExports();`);
baseEnv.NODE_OPTIONS = `--require "${HOOK.replace(/\\/g, "/")}"`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const settled = async () => { for (let n = 0; n < 300 && fs.existsSync(SIDE) && fs.readFileSync(SIDE, "utf8").split("\n").some((p) => p && alive(+p)); n++) await pause(50); };
const sh = (args, { env = {}, input, open = false, cwd = WORK, engine = ENGINE } = {}) => new Promise((resolve) => {
  const [prog, argv] = engine.endsWith(".sh") ? ["sh", [engine]] : engine.endsWith(".cmd") ? ["cmd.exe", ["/d", "/c", engine, ...args]] : [process.execPath, [engine, ...args]];
  const c = spawn(prog, argv, { env: { ...baseEnv, ...env }, cwd, windowsHide: true });
  let out = "", err = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (err += d));
  c.stdin.on("error", (e) => (err += `(stdin: ${e.code})`)); if (!open) c.stdin.end(input);   // a program that ends without reading its input shows up as a failed check, not as a crash of this test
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
const FOUR = ["claude", "codex", "cursor", "gemini"], EMPTY = path.join(H, "empty home");   // an empty home shows which agents the test computer has itself: SubHub also looks in /opt/homebrew/bin and the like
mk(path.join(EMPTY, ".subhub", "registry.json"), JSON.stringify({ refreshed: Date.now(), subs: [{ name: "claude-1", provider: "claude", dir: "", email: "a@x.com", org: "o", label: "Claude", state: "ok" }] }));
r = await sh(["status", "--json"], { env: { HOME: EMPTY, USERPROFILE: EMPTY, APPDATA: EMPTY, PATH: process.env.PATH } }); const its = JSON.parse(r.out).agents.filter((a) => a.installed).map((a) => a.id), seenHere = (st.agents || []).filter((a) => a.installed).map((a) => a.id);
ok(FOUR.every((id) => seenHere.includes(id)) && seenHere.every((id) => FOUR.includes(id) || its.includes(id)) && !(st.agents || []).some((a) => a.connected), "four agents detected, none connected", JSON.stringify([seenHere, its]));

// 2. list and models
r = await sh(["list"]);
ok(r.out.includes("| claude-2 |") && r.out.includes("**Every Claude sub**"), "list has the table and Claude models");
ok(/`agent:8b`: 8B, 128K context, agent with tools, reads images, transcribes \.wav, thinks/.test(r.out), "ollama models show their capabilities", r.out.split("**ollama-1**")[1]?.slice(0, 300));
ok(/`textonly:3b`: 3B, 8K context, text only/.test(r.out) && /big:cloud.*ollama\.com/.test(r.out), "text-only and cloud models labelled");
r = await sh(["models", "codex-1"]); ok(r.out.includes("gpt-6-astra") && !r.out.includes("`x`"), "codex models from its catalog");
{ const ids = {}; for (const s of ["claude-1", "codex-1", "cursor-1", "gemini-1", "ollama-1"]) try { const l = JSON.parse((await sh(["models", s, "--json"])).out); ids[s] = l.every((m) => m.about && Object.keys(m).join() === "id,about") ? l.map((m) => m.id).join(" ") : "bad row"; } catch (e) { ids[s] = String(e); }
  ok(ids["claude-1"].startsWith("fable opus sonnet haiku opus[1m]") && ids["codex-1"] === "gpt-6-astra" && ids["cursor-1"] === "auto gpt-5.3-codex-high claude-opus-5-thinking-high" && ids["gemini-1"] === "gemini-3.8-flash-high gemini-3.8-flash-low" && ids["ollama-1"] === "agent:8b textonly:3b big:cloud", "models --json: every sub's models as { id, about }, with ids that ask takes", JSON.stringify(ids)); }
r = await sh(["models", "nope-1", "--json"]); ok(r.code === 2, "models: unknown sub (exit 2)");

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
for (const [what, b] of [["UTF-16", Buffer.from("\uFEFFfrom\nPS brief", "utf16le")], ["UTF-8 with a byte order mark", Buffer.from("\uFEFFfrom\nPS brief")]]) {   // as PowerShell writes files and pipes
  fs.writeFileSync(path.join(H, "brief.txt"), b); r = await sh(["ask", "cursor-1", "auto", "--brief-file", path.join(H, "brief.txt")]); const p = await sh(["ask", "cursor-1", "auto"], { input: b });
  ok([r.out, p.out].every((t) => /from(\\n| )PS brief/.test(t) && !/\uFEFF|\\u0000/.test(t)), `a brief in ${what} is read right, from a file and on stdin`, r.out + r.err + p.out + p.err);
}
if (haveGit) { r = await sh(["ask", "gemini-1", "default", "x\nEDIT please"]); ok(/changed while gemini-1 ran[\s\S]*made\.txt/.test(r.out), "files changed in a git repo are listed", r.out);
  fs.writeFileSync(path.join(WORK, "mine.txt"), "mine"); r = await sh(["ask", "gemini-1", "default", "x\nCOMMIT please"]); ok(/changed while gemini-1 ran[\s\S]*kept\.txt \(committed\)/.test(r.out) && !/mine\.txt|made\.txt/.test(r.out), "a commit is listed too, and what was changed before isn't", r.out);
  r = await sh(["ask", "gemini-1", "default", "x\nhello"]); ok(r.code === 0 && !/changed while/.test(r.out), "nothing is listed when nothing changed", r.out);
  r = await sh(["ask", "gemini-1", "default", "x\nRENAME please"]); ok(r.out.includes("a.txt -> b.txt"), "a renamed file is listed with both names", r.out); git(["mv", "b.txt", "a.txt"]); fs.rmSync(path.join(WORK, "mine.txt")); }
{ const t = Date.now(); r = await sh(["ask", "gemini-1", "default", "x\nLEFTOVER"]); ok(r.code === 0 && /gemini ran/.test(r.out) && Date.now() - t < 15000, "an answer comes at once when the CLI leaves a program running", `${Date.now() - t} ms ${r.code} ${r.out}${r.err}`); }
r = await sh(["ask", "cursor-1", "auto", "hi"]); ok(r.code === 0 && r.out.includes("cursor-agent"), "cursor sub runs");
{ const got = async (b) => { const x = await sh(["ask", "cursor-1", "auto"], { input: b }); try { const t = JSON.parse(x.out.split("\n")[0]).argv.at(-1), f = t.match(/^Read all of the file (.*) first: /)?.[1]; return f ? fs.readFileSync(f, "utf8") : t; } catch { return x.out + x.err; } };
  const odd = String.raw`quote "a\\" and "b\" 100% %PATH% ^ (é) | y > z & C:\dir\ end\\`, long = "a word, ".repeat(5000) + "THE END", o = await got(odd), l = await got(long);
  ok(o.includes(odd), "a brief with quotes, backslashes and shell characters arrives unchanged", o); ok(l.includes(long), "a brief of 40,000 characters arrives whole", `${l.length}: ${l.slice(0, 300)}`); }
r = await sh(["ask", "codex-1", "default", "hi"]); ok(r.code === 0 && r.out.includes("exec"), "codex sub runs");
{ const long = "a word, ".repeat(20000) + "THE END", got = await Promise.all([claude2, "codex-1", "cursor-1"].map(async (n) => {   // longer than one argument may be on Linux: on stdin, or in the file that the prompt names
    const x = await sh(["ask", n, n === "cursor-1" ? "auto" : "default"], { input: long }); try {
      const sent = fs.readFileSync(path.join(H, ".subhub", "jobs", x.err.match(/job (\w+)/)[1], "brief.txt"), "utf8"), o = JSON.parse(x.out.split("\n")[0]), f = o.argv.at(-1).match(/^Read all of the file (.*) first: /)?.[1];
      return sent.includes(long) && (f ? fs.readFileSync(f, "utf8") === sent : o.size === sent.length) ? "" : `${n}: ${o.size} of ${sent.length} `; } catch (e) { return `${n}: ${e.message} ${x.out.slice(0, 300)} ${x.err.slice(0, 300)} `; } }));
  ok(!got.join(""), "a brief of 160,000 characters reaches Claude, Codex and Cursor whole", got.join("")); }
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
{ const q = await sh(["ask", "--continue", id]), n = fs.readdirSync(JOBS).length, late = await sh(["ask", "--continue", id], { open: true, env: { SUBHUB_STDIN: "1" } });
  ok(q.code === 0 && /Carry on with the task/.test(fs.readFileSync(path.join(JOBS, jobOf(q) || "none", "brief.txt"), "utf8")), "a follow-up without a message carries on", q.out + q.err);
  ok(late.code === 2 && /nothing came in on stdin within 1 sec/.test(late.err) && fs.readdirSync(JOBS).length === n, "a follow-up whose message hasn't come in time starts nothing (exit 2)", `${late.code} ${late.out} ${late.err}`); }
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
ok(r.code === 0 && id && Date.now() - t1 < 4000 && /started job/.test(r.out), "--bg returns at once with the job id", r.out + r.err);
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
await launcher("agy", "STANDIN_OLD=1");
r = await sh(["ask", "--in", JW, "gemini-1", "default", "x\nold cli"]); id = jobOf(r);
ok(r.code === 0 && r.out.includes("gemini ran") && meta(id).stream === false, "no stream mode: falls back to plain output", r.out + r.err);
r = await sh(["ask", "--continue", id, "more"]); ok(r.code === 11 && /can't be continued/.test(r.err), "continue with no session id fails clearly (exit 11)", `${r.code} ${r.err}`);
await launcher("agy");
r = await sh(["ask", "--in", JW, "gemini-1", "default", "x\nNOSTREAM"]); ok(r.code === 0 && r.out.includes("gemini ran"), "unparsable stream: the output is read as plain text", r.out + r.err);
r = await sh(["ask", "--continue", "nope99", "x"]); ok(r.code === 2, "continue of an unknown job (exit 2)");
// old jobs go
mk(path.join(JOBS, "old001", "job.json"), JSON.stringify({ id: "old001", sub: "gemini-1", state: "done", started: Date.now() - 9 * 86400000, ended: Date.now() - 8 * 86400000 }));
await sh(["jobs"]); ok(!fs.existsSync(path.join(JOBS, "old001")) && fs.existsSync(path.join(JOBS, "dead01")), "jobs older than 7 days are pruned");

// 5d. health: which subs actually work (subhub check, passive learning from asks, list, ask --force)
const rdf = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const SI = path.join(H, ".standin"), CALLS = path.join(SI, "calls.log"), REGF = path.join(H, ".subhub", "registry.json");
const MODEF = { claude2: path.join(H, ".claude-acct2", "standin-mode"), team: path.join(H, ".claude-team", "standin-mode") };
// every account is asked at the same time, and the names stay the same
{ const f = path.join(H, "times.log"), names = Object.keys(subs).join(); r = await sh(["status", "--json", "--refresh"], { env: { STANDIN_TIMES: f } });
  const spans = (rdf(f) || "").trim().split("\n").map((l) => l.split(" ").map(Number));
  ok(spans.length > 2 && Math.max(...spans.map((s) => s[0])) < Math.min(...spans.map((s) => s[1])) && JSON.parse(r.out).subs.map((s) => s.name).join() === names, "a look at the accounts asks them all at once, and their names stay", JSON.stringify([spans, names, r.out.slice(0, 200)])); }
const setMode = (tool, m) => { const f = MODEF[tool] || path.join(SI, tool); if (m) mk(f, m); else fs.rmSync(f, { force: true }); };
const calls = () => (rdf(CALLS) || "").split("\n").filter(Boolean);
const mark = async () => { await settled(); return calls().length; };
const regH = () => Object.fromEntries(JSON.parse(rdf(REGF)).subs.map((s) => [s.name, s]));
const teamSub = Object.values(subs).find((s) => /Acme/.test(s.label)).name;
setMode("claude2", "limit"); setMode("codex", "credits"); setMode("cursor-agent", "noauth"); setMode("agy", "garbage");
let c0 = await mark(), ch0 = chats.length, t2 = Date.now();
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
setMode("codex", "limit"); c0 = await mark();
r = await sh(["check", "codex-1", "--json"]); let cx = {}; try { cx = JSON.parse(r.out).subs[0]; } catch {}
ok(cx.result === "limit" && cx.how === "free check" && Math.abs(cx.resets - (Date.now() + 7200000)) < 120000 && calls().slice(c0).join() === "codex app-server", "check: Codex rate limits from app-server, no prompt sent (limit, reset time)", JSON.stringify([cx, calls().slice(c0)]));
setMode("codex", "credits"); await sh(["check", "codex-1"]);
// list and status only read the stored health
c0 = await mark();
r = await sh(["list"]);
ok(!r.out.includes(`| ${claude2} |`) && new RegExp(`${claude2} \\(at its usage limit until (\\w+ \\d+ )?\\d\\d:\\d\\d`).test(r.out) && /cursor-1 \(not authorised for headless runs: .*Authentication required/.test(r.out) && /gemini-1 \(failing/.test(r.out) && /codex-1 \(out of credits/.test(r.out) && r.out.includes(`| ${teamSub} |`) && r.out.includes("| ollama-1 |"), "list: non-working subs go under Not ready with the reason and reset time", r.out.split("## Models")[0] + r.out.split("Not ready")[1]);
r = await sh(["status"]); ok(new RegExp(`${claude2} .*at its usage limit until`).test(r.out) && /cursor-1 .*not authorised/.test(r.out), "status shows health per sub", r.out);
r = await sh(["status", "--json"]); st = JSON.parse(r.out);
ok(st.subs.find((s) => s.name === claude2).health.state === "limit" && st.subs.find((s) => s.name === claude2).health.usable === false && st.subs.find((s) => s.name === teamSub).health.usable === true, "status --json shows health per sub");
ok(calls().length === c0, "plain list and status never start a CLI", JSON.stringify(calls().slice(c0)));
// ask: fails fast on a known limit, --force tries anyway (and learns)
r = await sh(["ask", claude2, "default", "hi"]);
ok(r.code === 9 && /usage limit/.test(r.err) && /--force/.test(r.err) && calls().length === c0, "ask: a sub known to be at its limit fails fast (exit 9) without starting the CLI", `${r.code} ${r.err}`);
r = await sh(["ask", "codex-1", "default", "hi"]); ok(r.code === 9 && /out of credits/.test(r.err), "ask: a sub known to be out of credits fails fast (exit 9)", r.err);
r = await sh(["ask", "--force", claude2, "default", "hi"]);
ok(r.code === 1 && calls().length === c0 + 1 && regH()[claude2].health.via === "ask" && regH()[claude2].health.state === "limit", "ask --force tries anyway, and learns the limit again from the failure", `${r.code} ${r.err} ${JSON.stringify(regH()[claude2].health)}`);
ok(/is at its usage limit until .*: use another sub \(subhub ask auto …\)\. Later it can go on: subhub ask --continue/.test(r.err) && !/Continue it:/.test(r.err), "a job that ran into a limit says to use another sub, not to continue at once", r.err);
// a passed reset time: ready again without a probe
let regj = JSON.parse(rdf(REGF)); regj.subs.find((s) => s.name === claude2).health.resets = Date.now() - 60000; fs.writeFileSync(REGF, JSON.stringify(regj));
c0 = await mark(); r = await sh(["list"]);
ok(r.out.includes(`| ${claude2} |`) && !new RegExp(`${claude2} \\(`).test(r.out.split("## Usage and plan")[0]) && calls().length === c0, "a limit whose reset time has passed is ready again, without a probe", r.out.split("## Models")[0]);
r = await sh(["status", "--json"]); ok(JSON.parse(r.out).subs.find((s) => s.name === claude2).health.state === "unknown", "status: after the reset time the sub's health is unknown");
// passive learning from real asks
setMode("agy", ""); r = await sh(["ask", "gemini-1", "default", "x\nhello"]);
ok(r.code === 0 && regH()["gemini-1"].health?.state === "working" && regH()["gemini-1"].health.via === "ask", "passive: a normal answer marks the sub working", JSON.stringify(regH()["gemini-1"].health));
setMode("agy", "limit"); t2 = Date.now(); r = await sh(["ask", "gemini-1", "default", "x\nhello"]); let gh = regH()["gemini-1"].health || {};
ok(r.code === 1 && gh.state === "limit" && gh.via === "ask" && Math.abs(gh.resets - (t2 + 9000000)) < 120000 && /exhausted your capacity/.test(gh.reason), "passive: a usage-limit failure marks it so, with the reset time", JSON.stringify(gh));
setMode("cursor-agent", ""); r = await sh(["ask", "cursor-1", "auto", "hi"]); ok(r.code === 0 && regH()["cursor-1"].health?.state === "working", "passive: a sub that was not authorised and now answers is working again");
setMode("cursor-agent", "role"); r = await sh(["ask", "cursor-1", "auto", "hi"]); ok(r.code !== 0 && regH()["cursor-1"].health?.state === "noauth", "passive: a Cursor team seat without agent access is 'noauth', not 'failing'", JSON.stringify(regH()["cursor-1"].health)); setMode("cursor-agent", "");
await settled(); for (const t of ["claude2", "codex", "agy"]) setMode(t, "");
regj = JSON.parse(rdf(REGF)); for (const s of regj.subs) delete s.health; fs.writeFileSync(REGF, JSON.stringify(regj));

// 5c. ask auto: the first ready sub in the user's order, never the caller's own account. Every job records which agent asked
const rd = rdf, CFGF = path.join(H, ".subhub", "config.json"), conf = () => JSON.parse(rd(CFGF) || "{}"), agents = async () => Object.fromEntries(JSON.parse((await sh(["status", "--json"])).out).agents.map((a) => [a.id, a]));
const setReg = (f) => { const g = JSON.parse(rdf(REGF)); f(Object.fromEntries(g.subs.map((s) => [s.name, s]))); g.refreshed = Date.now(); fs.writeFileSync(REGF, JSON.stringify(g)); };
const auto = async (env = {}, args = []) => { const q = await sh(["ask", ...args, "auto", "default", "x\nhello"], { env }); return { ...q, job: meta(jobOf(q)) }; }, order = (...l) => sh(["set", "order", ...l]);
fs.rmSync(path.join(H, ".subhub", "usage.json"), { force: true });   // the checks above used Codex up
await order("gemini-1", "codex-1"); r = await auto(); ok(r.code === 0 && r.job.sub === "gemini-1" && r.out.includes("gemini ran") && r.job.from === null, "ask auto: the first sub in the user's order runs it", r.out + r.err);
for (const [env, own, next, from] of [[{ ANTIGRAVITY_AGENT: "1" }, "gemini-1", "codex-1", "gemini"], [{ CODEX_THREAD_ID: "t" }, "codex-1", "gemini-1", "codex"], [{ CURSOR_AGENT: "1" }, "cursor-1", "gemini-1", "cursor"], [{ CLAUDECODE: "1" }, "claude-1", claude2, "claude"]]) {
  await order(own, next); r = await auto(env); ok(r.code === 0 && r.job.sub === next && r.job.from === from, `ask auto from ${from}: skips ${own}, the account it runs on, and the job records who asked`, JSON.stringify([r.job.sub, r.job.from, r.err]));
  const l = (await agents())[from].last; ok(l?.job === r.job.id && l.sub === next && l.state === "done" && l.started === r.job.started, `status --json: the last job ${from} started`, JSON.stringify(l));
}
r = await sh(["ask", "cursor-1", "auto", "hi"], { env: { CURSOR_AGENT: "1" } }); const r6 = await sh(["ask", "gemini-1", "default", "hi"], { env: { ANTIGRAVITY_AGENT: "1" } }); ok(r.code === 6 && r6.code === 6, "Cursor and Antigravity can't use their own account either (exit 6)", r.err + r6.err);
await order("gemini-1", "codex-1", "cursor-1"); setReg((s) => { s["gemini-1"].health = { state: "limit", reason: "x", checked: Date.now(), resets: Date.now() + 3600000 }; s["codex-1"].health = { state: "nocredits", reason: "x", checked: Date.now() }; });
r = await auto(); ok(r.code === 0 && r.job.sub === "cursor-1", "ask auto: skips subs at their limit or out of credits", JSON.stringify([r.job.sub, r.err])); setReg((s) => { for (const x of Object.values(s)) delete x.health; });
for (const n of [1, 2, 3]) mk(path.join(JOBS, "busy0" + n, "job.json"), JSON.stringify({ id: "busy0" + n, sub: "gemini-1", provider: "gemini", state: "running", started: Date.now(), pid: process.pid, timeout: 1800 }));
r = await auto(); ok(r.code === 0 && r.job.sub === "codex-1", "ask auto: a sub with a free slot goes before a busy one", JSON.stringify([r.job.sub, r.err])); for (const n of [1, 2, 3]) fs.rmSync(path.join(JOBS, "busy0" + n), { recursive: true });
await order("ollama-1", "gemini-1"); await sh(["set", "ollama-1", "model", "textonly:3b"]); r = await auto(); ok(r.job.sub === "gemini-1", "ask auto: never a text-only Ollama model", JSON.stringify([r.job.sub, r.err]));
await sh(["set", "ollama-1", "model", "agent:8b"]); r = await auto(); ok(r.code === 0 && r.job.sub === "ollama-1" && r.job.model === "agent:8b", "ask auto: an Ollama model with tools is fine", JSON.stringify([r.job.sub, r.err])); await sh(["set", "ollama-1", "model"]);
// several started at the same moment share the accounts out
await order("gemini-1", "codex-1", "cursor-1"); { const many = await Promise.all(Array.from({ length: 5 }, () => sh(["ask", "auto", "default", "x\nSLOW"]))), at = many.map((q) => meta(jobOf(q))?.sub), most = Math.max(...at.map((n) => at.filter((x) => x === n).length));
  ok(many.every((q) => q.code === 0) && most <= 2, "ask auto: five at once go to different subs", JSON.stringify([at, many.map((q) => q.err).join("").slice(-300)])); }
// a failure is judged by what the CLI reports, not by the words in the task
r = await sh(["ask", teamSub, "default", "OVERLOADED"]); { const h = regH()[teamSub].health || {}; ok(r.code === 1 && h.state === "failing" && /529/.test(h.reason), "a sub that wrote about billing and then failed isn't out of credits", JSON.stringify(h)); setReg((s) => { delete s[teamSub].health; }); }
const use = (used, h) => ({ windows: { "5h": { label: "5h", group: "", used, resets: Date.now() + h * 3600000 } }, seen: Date.now() }); await order(); await settled(); fs.writeFileSync(path.join(H, ".subhub", "usage.json"), JSON.stringify({ "gemini-1": use(80, 4), "codex-1": use(10, 4), [claude2]: use(40, 4) }));
r = await auto({}, ["--bg"]); ok(r.code === 0 && r.job.sub === "codex-1" && /started job \w+ \(codex-1/.test(r.out), "ask auto without an order: the most free usage first, and --bg names the sub", r.out + r.err); await sh(["job", "wait", r.job.id, "30"]);
{ const c0 = rd(CFGF), off = (keep) => fs.writeFileSync(CFGF, JSON.stringify({ subs: Object.fromEntries(Object.keys(regH()).filter((n) => n !== keep).map((n) => [n, { on: false }])), order: [] })), n0 = fs.readdirSync(JOBS).length;
  off(); r = await auto(); ok(r.code === 7 && /no sub is ready: .*gemini-1 \(turned off\)/.test(r.err) && !r.out && fs.readdirSync(JOBS).length === n0, "ask auto: no sub is ready (exit 7), with the reason for each", `${r.code} ${r.err}`);
  off("claude-1"); r = await auto({ CLAUDECODE: "1" }); ok(r.code === 7 && /claude-1 \(your own account\)/.test(r.err), "ask auto: only the caller's own account is left (exit 7)", `${r.code} ${r.err}`); fs.writeFileSync(CFGF, c0); }

// 5e. set: what each sub is for, its model and notes, the order, and notes for all of them
const subNow = async (n) => JSON.parse((await sh(["status", "--json"])).out).subs.find((s) => s.name === n);
await sh(["off", "cursor-1"]); await sh(["set", "cursor-1", "use_for", "Long", "reviews"]); let sn = await subNow("cursor-1"); ok(sn.use_for === "Long reviews" && sn.use_for_default && sn.on === false, "set use_for keeps the sub's other settings (still off)", JSON.stringify(sn)); await sh(["on", "cursor-1"]);
r = await sh(["list"]); ok(/\| cursor-1 \|[^\n]*\| Long reviews \|/.test(r.out), "list shows agents what the user set"); await sh(["set", "cursor-1", "use_for"]); r = await sh(["list"]); sn = await subNow("cursor-1"); ok(sn.use_for === "" && !/Long reviews/.test(r.out) && r.out.includes(sn.use_for_default), "set use_for with no text goes back to the usual one", r.out.split("## Models")[0]);
await sh(["set", "codex-1", "model", "gpt-6-astra"]); await sh(["set", "codex-1", "notes", "Be terse."]); await sh(["set", "notes", "Never push."]); r = await sh(["ask", "codex-1", "default", "hi"]);
ok(r.out.includes("gpt-6-astra") && /for this sub:\nBe terse\./.test(rd(path.join(JOBS, jobOf(r), "brief.txt"))) && /for every sub:\nNever push\./.test(rd(path.join(JOBS, jobOf(r), "brief.txt"))), "set model and notes: default runs that model, and both notes are in the brief", r.out + r.err);
await sh(["set", "codex-1", "model", "default"]); await sh(["set", "codex-1", "notes"]); await sh(["set", "notes"]); ok(!conf().subs["codex-1"].model && !conf().subs["codex-1"].notes && !conf().notes, "model default and empty notes clear them", rd(CFGF));
await order("codex-1", "gemini-1", "codex-1"); st = JSON.parse((await sh(["status", "--json"])).out); ok(st.order.slice(0, 2).join() === "codex-1,gemini-1" && st.order.length === st.subs.length, "set order: those first, then the rest by free usage", JSON.stringify(st.order));
{ const c0 = rd(CFGF), bad = [["order", "codex-1", "nope-1"], ["nope-1", "notes", "x"], ["codex-1", "colour", "x"], ["codex-1", "model", "a b;c"], []], codes = []; for (const a of bad) codes.push((await sh(["set", ...a])).code); ok(codes.every((c) => c === 2) && rd(CFGF) === c0, "set refuses what it doesn't know and changes nothing (exit 2)", JSON.stringify(codes)); }
await order(); fs.rmSync(path.join(H, ".subhub", "usage.json"), { force: true });

// 5f. what ships: no hooks, one sub-agent, the same as the engine writes. A plugin copy of 0.10.0-alpha or older may still call the hook
const PLUG = path.join(ROOT, "plugins", "subhub"), INST = path.join(H, ".subhub", "bin", "subhub.mjs"), ENGINE_SRC = fs.readFileSync(ENGINE, "utf8"); mk(INST, ENGINE_SRC);   // `subhub` on PATH, the same version
const quiet = (r) => r.code === 0 && r.out === "" && r.err === "", hookCall = JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Agent", cwd: WORK, tool_input: { description: "d", prompt: "find the API endpoints", subagent_type: "general-purpose" } });
{ const c0 = rd(CFGF); fs.writeFileSync(CFGF, JSON.stringify({ ...conf(), hook: true })); const all = []; for (const [args, input] of [[["hook", "pretool"], hookCall], [["hook", "pretool"], ""], [["hook", "pretool"], "{not json"], [["hook"], hookCall]]) all.push(await sh(args, { input, env: { SUBHUB_HOOK: "1" } }));
  ok(all.every(quiet) && !fs.existsSync(path.join(H, ".subhub", "hook-denied.json")), "hook: silent, exit 0 and nothing written, even where an old setting has it on", JSON.stringify(all)); fs.writeFileSync(CFGF, c0); }
const tm = (args, input) => { const ts = []; for (let i = 0; i < 5; i++) { const s = Date.now(); spawnSync(process.execPath, args, { input, env: baseEnv, windowsHide: true }); ts.push(Date.now() - s); } return ts.sort((a, b) => a - b)[2]; };
const tNode = tm(["-e", ""]), tHook = tm([ENGINE, "hook", "pretool"], hookCall); console.log(`      hook median ${tHook} ms (bare node start ${tNode} ms)`);
ok(tHook < 1500 && tHook - tNode < 300, "hook: fast (median well under Node start-up + 300 ms)", `${tHook} ${tNode}`);
const MANIFESTS = [path.join(PLUG, "plugin.json"), path.join(PLUG, ".claude-plugin", "plugin.json"), path.join(PLUG, ".codex-plugin", "plugin.json")];
ok(!fs.existsSync(path.join(PLUG, "hooks")) && MANIFESTS.every((f) => !("hooks" in JSON.parse(rd(f)))) && fs.readdirSync(path.join(PLUG, "agents")).join() === "subhub.md", "the plugin ships no hooks, and one sub-agent", fs.readdirSync(PLUG).join());
const SPACE = path.join(H, "a home"); fs.mkdirSync(path.join(SPACE, ".claude"), { recursive: true }); const lf = (s) => (s || "").replace(/\r\n/g, "\n"), shipped = lf(rd(path.join(PLUG, "agents", "subhub.md")));   // a space in the path: the engine writes the plain command, as the plugin has to
r = await sh(["connect", "claude", "--show"], { env: { HOME: SPACE, USERPROFILE: SPACE } }); const showed = !fs.existsSync(path.join(SPACE, ".claude", "agents")) && r.out.includes(shipped); await sh(["connect", "claude"], { env: { HOME: SPACE, USERPROFILE: SPACE } });
ok(shipped && rd(path.join(SPACE, ".claude", "agents", "subhub.md")) === shipped && showed, "the plugin's agents/subhub.md is what the engine writes for Claude Code (connect --show prints it)", rd(path.join(SPACE, ".claude", "agents", "subhub.md")));
if (WIN) { const q = (await sh(["connect", "qwen", "--show"])).out, c = (await sh(["connect", "codex", "--show"])).out;
  ok(/--brief-file "<file>"/.test(q) && /- write_file/.test(q) && !/OutputEncoding/.test(q) && /outside the sandbox/.test(c) && /'@ \| subhub ask --bg/.test(c), "Windows: Qwen (cmd.exe) hands the brief over in a file, Codex through PowerShell and outside its sandbox", q + c); }
const ver = JSON.parse((await sh(["status", "--json"])).out).version;
ok(MANIFESTS.every((f) => JSON.parse(rd(f)).version === ver) && shipped.includes(`Written by SubHub ${ver} #`)
  && [path.join(ROOT, ".claude-plugin", "marketplace.json"), path.join(ROOT, ".agents", "plugins", "marketplace.json")].every((f) => { const m = JSON.parse(rd(f)); return m.metadata.version === ver && m.plugins.every((p) => p.version === ver); }), `every manifest has the engine's version (${ver})`);
fs.writeFileSync(INST, ENGINE_SRC.replace(/^const VERSION = "[^"]+"/m, 'const VERSION = "0.3.0-alpha"'));
r = await sh(["status"]); ok(/Warning: .*0\.3\.0-alpha.*subhub install/.test(r.out), "status warns when subhub on PATH is another version, and names the fix", r.out);
r = await sh(["status", "--json"]); st = JSON.parse(r.out); ok(st.engine?.installed === "0.3.0-alpha" && st.engine.drift.length === 1, "status --json reports the engine versions and the drift", JSON.stringify(st.engine));
fs.writeFileSync(INST, ENGINE_SRC); r = await sh(["status"]); ok(!/Warning:/.test(r.out), "status: no warning when the versions match", r.out);

// 6. agents: connect and disconnect (test/safety.mjs does every harness on its own)
const CMD = path.join(H, ".claude", "CLAUDE.md"), AMD = path.join(H, ".codex", "AGENTS.md"), GMD = path.join(H, ".gemini", "config", "AGENTS.md");
const CMD0 = "# My rules\n\nUse tabs.", AMD0 = "# Codex rules\r\n\r\nBe brief.\r\n", at = (...p) => path.join(H, ...p), allowOf = (...p) => JSON.parse(rd(at(...p))).permissions.allow;
mk(CMD, CMD0); mk(at(".config", "opencode", "opencode.json"), "{}");
let amdReal = AMD; if (!WIN) { amdReal = path.join(H, "dotfiles", "AGENTS.md"); mk(amdReal, AMD0); fs.symlinkSync(amdReal, AMD); } else mk(AMD, AMD0);
const FILE = { claude: at(".claude", "agents", "subhub.md"), codex: at(".codex", "agents", "subhub.toml"), cursor: at(".cursor", "agents", "subhub.md"), gemini: at(".gemini", "config", "agents", "subhub.md") }, SKILLS = [".claude", ".codex", ".cursor", ".gemini/config"].map((d) => at(d, "skills", "subhub", "SKILL.md"));
const SELF = WIN || /[^\w./-]/.test(at(".subhub")) ? "subhub" : at(".subhub", "bin", "subhub"), names = [...new Set(["subhub", SELF])];
r = await sh(["connect", "claude", "codex", "cursor", "antigravity"]);
ok(r.code === 0 && ["Claude Code: connected (~", "Codex: connected (~", "Cursor: connected (~", "Antigravity: connected (~"].every((x) => r.out.includes(x)) && [...Object.values(FILE), ...SKILLS].every((f) => /Written by SubHub/.test(rd(f))), "connect writes each agent's sub-agent and skill, and says where", r.out + r.err);
{ const fm = rd(FILE.claude).match(/^---\n([\s\S]*?)\n---/)?.[1] || "", v = (k) => fm.match(new RegExp(`^${k}: (.*)$`, "m"))?.[1];
  ok(v("name") === "subhub" && v("model") === "haiku" && v("tools") === "Bash, PowerShell" && /Use it proactively, without being asked/.test(v("description")) && !/hooks|instead of/.test(fm), "Claude Code's sub-agent: Haiku, shell tools only (PowerShell for Windows without Git Bash), and it tells Claude to use it without being asked", fm); }
ok([FILE.claude, FILE.codex, FILE.cursor, FILE.gemini].every((f) => rd(f).includes(`${SELF} ask --bg <sub> <model>`) && rd(f).includes(`${SELF} job wait <job id> `) && /--continue <job id>/.test(rd(f)) && /SUBHUB_FAILED/.test(rd(f))), "each one asks in the background, waits in steps, follows up, and has one line for a failure");
ok(allowOf(".claude", "settings.json").join() === names.flatMap((c) => ["list", "ask", "job"].map((v) => `Bash(${c} ${v} *)`)).join(), "Claude Code may run list, ask and job, nothing else", rd(at(".claude", "settings.json")));
ok(rd(at(".codex", "rules", "subhub.rules")).includes(`prefix_rule(pattern = [${JSON.stringify(names)}, ["list","ask","job"`), "Codex has its rule", rd(at(".codex", "rules", "subhub.rules")));
ok(allowOf(".cursor", "cli-config.json").join() === ["Shell(ls)", ...names.map((c) => `Shell(${c})`)].join() && JSON.parse(rd(at(".gemini", "antigravity-cli", "settings.json"))).trustedWorkspaces[0] === "/x" && allowOf(".gemini", "antigravity-cli", "settings.json").includes("command(subhub ask)"), "Cursor and Antigravity have theirs, next to the user's own settings");
ok(rd(CMD) === CMD0 && rd(AMD) === AMD0 && !fs.existsSync(GMD) && !fs.existsSync(CMD + ".subhub-backup") && !JSON.parse(rd(at(".claude", "settings.json"))).statusLine && (WIN || fs.lstatSync(AMD).isSymbolicLink()), "CLAUDE.md, AGENTS.md and the status line are never touched");
let ag = await agents(); ok(FOUR.every((id) => ag[id].connected && ag[id].state === "on" && ag[id].runs === "free" && ag[id].files.length === (id === "codex" ? 4 : 3) && ag[id].agentFile.startsWith("~")) && ag.opencode.installed && !ag.opencode.connected && ag.opencode.state === "off", "status --json: which agents are connected, and their files", JSON.stringify(ag));
r = await sh(["status"]); ok(/Claude Code +connected/.test(r.out) && /OpenCode +not connected \(subhub connect opencode\)/.test(r.out) && /Codex +connected, last used \d/.test(r.out), "status says so too, with the command to connect the rest", r.out);
await sh(["connect", "claude", "--ask"]); ag = await agents(); ok(ag.claude.runs === "asks" && !/subhub/.test(rd(at(".claude", "settings.json"))) && /Claude Code +connected, asks before each/.test((await sh(["status"])).out), "connect --ask: Claude Code keeps asking before each subhub command", JSON.stringify(ag.claude));
r = await sh(["connect", "all"]); ag = await agents(); ok(r.code === 0 && ag.claude.runs === "free" && ag.opencode.connected && Object.values(ag).every((a) => a.connected === a.installed), "connect all: every agent on this computer, and no others", r.out + r.err);
r = await sh(["connect"]); const rn = await sh(["connect", "nope"]); ok(r.code === 2 && rn.code === 2 && /unknown agent 'nope'/.test(rn.err), "connect without a name, or with an unknown one (exit 2)", r.err + rn.err);
await sh(["disconnect", "codex"]); ag = await agents(); ok(!ag.codex.connected && !fs.existsSync(FILE.codex) && !fs.existsSync(at(".codex", "rules", "subhub.rules")) && ag.claude.connected, "disconnect takes one agent off", JSON.stringify(ag.codex));
await sh(["disconnect", "all"]); ag = await agents();
ok(!Object.values(ag).some((a) => a.connected || a.files.length) && ![...Object.values(FILE), ...SKILLS].some((f) => fs.existsSync(f)) && allowOf(".cursor", "cli-config.json").join() === "Shell(ls)" && rd(at(".gemini", "antigravity-cli", "settings.json")).replace(/\s/g, "") === '{"trustedWorkspaces":["/x"]}' && !fs.existsSync(at(".claude", "settings.json")), "disconnect all removes exactly what was added", JSON.stringify(Object.values(ag).filter((a) => a.connected || a.files.length)));
ok(rd(CMD) === CMD0 && rd(AMD) === AMD0, "and the rules files are still as they were");

// 6b. usage and reset tracking
const USAGEF = path.join(H, ".subhub", "usage.json"), usage = () => JSON.parse(rdf(USAGEF) || "{}");
fs.rmSync(USAGEF, { force: true });
r = await sh(["ask", claude2, "default", "usage run"]);
let u2 = usage()[claude2];
ok(r.code === 0 && u2?.windows?.["5h"]?.used === 26 && u2.windows["7d"]?.used === 5 && u2.windows["5h"].resets > Date.now() + 3600000, "Claude: a run records its 5h and 7d windows and reset times from rate_limit_event", JSON.stringify(u2));
ok(u2?.perJob === 6, "Claude: learns how much of the 5h window one job uses", JSON.stringify(u2));
r = await sh(["ask", "gemini-1", "default", "usage run"]); await settled(); const ug = usage()["gemini-1"];
ok(ug?.windows?.["gemini-5h"]?.used === 40 && ug.windows["3p-weekly"]?.group === "Claude/GPT" && !ug.windows["3p-5h"], "Antigravity: /quota after a run records windows per model group, skipping disabled ones", JSON.stringify(ug));
ok(regH()["gemini-1"].health?.state !== "limit", "a used-up limit of another model group doesn't mark the sub at its limit", JSON.stringify(regH()["gemini-1"].health));
r = await sh(["usage", "--json"]); let uj = {}; try { uj = JSON.parse(r.out); } catch {}
const urow = (n) => (uj.subs || []).find((x) => x.name === n) || {};
ok(urow(claude2).left === 74 && urow(claude2).freeSlots === 6 && urow("gemini-1").left === 60, "usage --json: headroom and free parallel slots per sub", r.out);
c0 = await mark(); r = await sh(["list"]);
ok(/## Usage and plan/.test(r.out) && new RegExp(`\\*\\*${claude2}\\*\\*: 5h 26% used, resets .* \\(in (1h 5\\dm|2h 0m)\\)`).test(r.out) && /free slots/.test(r.out) && /Headroom that expires soon.*: .*gemini-1/.test(r.out) && calls().length === c0, "list: usage and plan section, soon-expiring headroom first, no CLI started", r.out.split("## Usage and plan")[1]);
ok(r.out.indexOf(`| ${claude2} |`) > r.out.indexOf("| gemini-1 |"), "list: subs whose headroom expires soonest come first", r.out.split("## Models")[0]);
fs.writeFileSync(MODEF.claude2, "limitquiet"); r = await sh(["check", claude2, "--json"]); let lq = {}; try { lq = JSON.parse(r.out).subs[0]; } catch {}
ok(lq.result === "limit" && lq.resets > Date.now() && usage()[claude2].windows["5h"].used === 110, "check: a used-up window seen only in the run's rate-limit events is 'limit', not 'failing'", r.out + r.err);
fs.writeFileSync(MODEF.claude2, ""); { const rg = JSON.parse(rdf(REGF)); delete rg.subs.find((x) => x.name === claude2).health; fs.writeFileSync(REGF, JSON.stringify(rg)); }
// old numbers are read again, and the command ends as soon as they are in
{ const old = usage(); for (const x of Object.values(old)) x.seen = Date.now() - 3600000; fs.writeFileSync(USAGEF, JSON.stringify(old)); const t = Date.now(); r = await sh(["usage"]); ok(r.code === 0 && Date.now() - t < 25000 && usage()["codex-1"].seen > t, "usage reads old numbers again and ends without waiting", `${Date.now() - t} ms ${r.out}${r.err}`); }
// expired windows count as unused
let uf = usage(); uf[claude2].windows["5h"].resets = Date.now() - 1000; fs.writeFileSync(USAGEF, JSON.stringify(uf));
r = await sh(["usage"]); ok(new RegExp(`${claude2} .*5h 0% used \\(reset since\\)`).test(r.out), "a window whose reset time passed counts as unused", r.out);
// status line tap: records the session account's limits and still prints the user's own status line
const C2 = path.join(H, ".claude-acct2"), S1 = path.join(H, ".claude", "settings.json"), S2 = path.join(C2, "settings.json");
fs.writeFileSync(S2, JSON.stringify({ statusLine: { type: "command", command: "echo MYLINE", padding: 1 } }));
await sh(["connect", "claude"]); let st2 = JSON.parse(rdf(S2)); ok(st2.statusLine.command === "echo MYLINE" && !JSON.parse(rdf(S1)).statusLine, "connect claude leaves every status line alone", JSON.stringify(st2));
r = await sh(["tracking"]); ok(r.code === 2 && JSON.parse(rdf(S2)).statusLine.command === "echo MYLINE", "tracking without on or off changes nothing (exit 2)", r.err);
r = await sh(["tracking", "on"]); st2 = JSON.parse(rdf(S2)); st = JSON.parse((await sh(["status", "--json"])).out).statusline;
ok(/subhub\.mjs" statusline/.test(st2.statusLine.command) && st2.statusLine.padding === 1 && /subhub\.mjs" statusline/.test(JSON.parse(rdf(S1)).statusLine.command), "tracking on puts the tap in front of each Claude folder's status line", JSON.stringify(st2));
ok(st.wanted === true && st.on.length === 3 && !st.off.length && /Usage tracking .*: on in \S*~\S\.claude/.test((await sh(["status"])).out), "status shows tracking, and in which folders", JSON.stringify(st));
const soon = Math.floor(Date.now() / 1000) + 1800;
r = await sh(["statusline"], { env: { CLAUDE_CONFIG_DIR: C2 }, input: JSON.stringify({ model: {}, rate_limits: { five_hour: { used_percentage: 30, resets_at: soon }, seven_day: { used_percentage: 12.5, resets_at: soon + 500000 } } }) });
ok(r.out.trim() === "MYLINE" && usage()[claude2].windows["5h"].used === 30 && usage()[claude2].via === "statusline", "statusline: records rate_limits for that folder's account and prints the user's own status line", r.out + JSON.stringify(usage()[claude2]));
const asHost = { CLAUDECODE: "1", CLAUDE_CONFIG_DIR: C2 };
r = await sh(["usage", "--json"], { env: asHost }); let adv = {}; try { adv = JSON.parse(r.out).advice; } catch {}
ok(adv.mode === "spend" && /resets .*what's unused then is lost/.test(adv.text), "host advice: own window resets soon with room left", JSON.stringify(adv));
await sh(["statusline"], { env: { CLAUDE_CONFIG_DIR: C2 }, input: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 91, resets_at: soon + 3600 } } }) });
r = await sh(["usage", "--json"], { env: asHost }); try { adv = JSON.parse(r.out).advice; } catch {}
ok(adv.mode === "save" && /91% of its 5h limit/.test(adv.text), "host advice: own account near its limit: subs can take work off it", JSON.stringify(adv));
await sh(["install"]); await sh(["disconnect", "claude"]); ok(/subhub\.mjs" statusline/.test(JSON.parse(rdf(S2)).statusLine.command), "tracking stays on through install and disconnect: only the user turns it off");
await sh(["tracking", "off"]); st2 = JSON.parse(rdf(S2)); st = JSON.parse((await sh(["status", "--json"])).out).statusline;
ok(st2.statusLine?.command === "echo MYLINE" && st2.statusLine.padding === 1 && st.wanted === false && !st.on.length, "tracking off restores the user's own status line", JSON.stringify([st2, st]));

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
c0 = await mark(); await sh(["list"]); await sh(["status"]); ok(!calls().slice(c0).some((c) => / update$/.test(c)), "list and status never update anything");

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

// asking for help does nothing else, and a mistyped command fails
c0 = await mark(); const files0 = JSON.stringify([rd(REGF), rd(FILE.claude)]);
for (const [args, own, other] of [[["update", "--help"], /subhub update \[/, /subhub ask/], [["uninstall", "-h"], /subhub uninstall/, /subhub ask/], [["check", "--help"], /subhub check/, /subhub ask/], [["ask", "--help"], /subhub ask \[--bg\]/, /subhub update/]]) { r = await sh(args); ok(r.code === 0 && own.test(r.out) && !other.test(r.out), `${args.join(" ")} shows that command's help`, r.out + r.err); }
ok(calls().length === c0 && JSON.stringify([rd(REGF), rd(FILE.claude)]) === files0, "--help runs no command and changes no file", JSON.stringify(calls().slice(c0)));
r = await sh(["statsu"]); ok(r.code === 2 && /unknown command 'statsu'/.test(r.err) && !r.out, "a mistyped command fails", `${r.code} ${r.out}${r.err}`);
r = await sh([]); const all = r.out; r = await sh(["help"]); ok(r.code === 0 && r.out === all && /subhub ask/.test(all) && /subhub update/.test(all), "subhub and subhub help show every command");
r = await sh(["ask", "cursor-1", "Summarise the spec in five lines"]); ok(r.code === 0 && r.out.includes("cursor"), "ask <sub> \"<brief>\" works without a model", `${r.code} ${r.out}${r.err}`);
{ const n = calls().length; r = await sh(["ask", "cursor-1", "GPT 5 High"], { input: "Summarise the spec" }); ok(r.code !== 0 && /GPT 5 High/.test(r.err) && !calls().slice(n).some((c) => / run/.test(c)), "a model name with spaces is refused when the brief is on stdin, not run as the brief", `${r.code} ${r.out}${r.err}`); }
r = await sh(["on", "--help"]); ok(r.code === 0 && /subhub on\|off/.test(r.out) && !/subhub install/.test(r.out), "on --help shows only its own lines", r.out + r.err);
r = await sh(["ask", "cursor-1", "auto", "--brief-file", path.join(H, "nope.txt")]); ok(r.code === 2 && /can't read the brief file .*nope\.txt.*Nothing was started/.test(r.err) && !/node:fs/.test(r.err), "a missing brief file is said in one line", r.err);
// a sub whose command is gone: the others still show, and auto uses one of them
{ const gone = path.join(BINDIR, WIN ? "codex.cmd" : "codex"), there = fs.existsSync(gone); if (there) { fs.renameSync(gone, gone + ".off");
  const noCodex = { PATH: [BINDIR, path.dirname(process.execPath), ...(WIN ? [path.join(process.env.SystemRoot || "C:\\Windows", "System32")] : ["/usr/bin", "/bin"])].filter((d) => d === BINDIR || !["codex", "codex.cmd", "codex.exe"].some((n) => fs.existsSync(path.join(d, n)))).join(path.delimiter) };
  r = await sh(["list"], { env: noCodex }); ok(r.code === 0 && /\| cursor-1 \|/.test(r.out) && /codex-1 \(its command, codex, isn't found\)/.test(r.out), "list still shows the other subs when one's command is gone", `${r.code} ${r.out.slice(0, 400)}${r.err}`);
  fs.renameSync(gone + ".off", gone); } }
ok(!/\x1b/.test((await sh(["status"])).out + (await sh(["usage"])).out + (await sh(["jobs"])).out), "no colours when the output isn't a terminal");

// 7. install, updates and uninstall
await sh(["disconnect", "all"]); const runs = (from) => calls().slice(from).filter((c) => / run\b/.test(c)), on = async () => Object.values(await agents()).filter((a) => a.connected).map((a) => a.id).join();
c0 = await mark(); r = await sh(["install", "--no-rules", "--no-check"]);
ok(r.code === 0 && fs.existsSync(path.join(H, ".subhub", "bin", "subhub.mjs")) && fs.existsSync(path.join(H, ".subhub", "bin", WIN ? "subhub.cmd" : "subhub")), "install puts the engine and launcher in ~/.subhub/bin", r.out + r.err);
ok(await on() === "" && /Found, not connected: Claude Code, Codex, Cursor, Antigravity, OpenCode/.test(r.out) && /subhub connect claude codex cursor gemini opencode/.test(r.out) && !fs.existsSync(FILE.claude), "install connects nothing by itself: it lists the agents it found, and how to connect them", r.out);
ok(!runs(c0).length && /`subhub check` tests which subs work/.test(r.out) && rd(CMD) === CMD0 && rd(AMD) === AMD0 && !fs.existsSync(GMD), "install sends no test prompt and writes no rule", JSON.stringify(calls().slice(c0)));
c0 = await mark(); r = await sh(["install", "--check"]); ok(/Testing your subs: .*tiny prompt/.test(r.out) && /^gemini-1 .* working/m.test(r.out) && runs(c0).length > 0, "install --check tests the subs, and says it sends a prompt", r.out);
if (!WIN) { const l = spawnSync(path.join(H, ".local", "bin", "subhub"), ["version"], { env: baseEnv, encoding: "utf8" }); ok(/subhub \d/.test(l.stdout), "~/.local/bin/subhub runs", l.stderr); }
else { const l = spawnSync("cmd.exe", ["/d", "/c", path.join(H, ".subhub", "bin", "subhub.cmd"), "version"], { env: baseEnv, encoding: "utf8" }); ok(/subhub \d/.test(l.stdout), "subhub.cmd runs", l.stderr);
  r = await sh(["job", "nope"], { engine: path.join(H, ".subhub", "bin", "subhub.cmd") }); ok(r.code === 2 && /no job 'nope'/.test(r.err), "subhub.cmd passes on the exit code", JSON.stringify(r));
  fs.writeFileSync(path.join(H, ".subhub", "bin", "subhub.cmd"), `@echo off\r\nnode "%~dp0subhub.mjs" %*\r\n`);   // an update started from an older launcher, which it replaces
  r = await sh(["install", "--no-rules", "--no-check"], { engine: path.join(H, ".subhub", "bin", "subhub.cmd") }); ok(r.code === 0 && !/recognized|batch file/.test(r.err) && r.out.split(": installed (").length === 2, "an older subhub.cmd that is replaced while it runs ends cleanly, and runs its command once", JSON.stringify(r)); }
r = await sh(["install", "--connect", "claude,codex"]); ok(r.code === 0 && await on() === "claude,codex", "install --connect connects the agents it names", r.out + r.err);
r = await sh(["install"], { env: { SUBHUB_CONNECT: "cursor" }, engine: WIN ? ENGINE : path.join(ROOT, "install.sh") });
ok(r.code === 0 && await on() === "claude,codex,cursor", "SUBHUB_CONNECT does the same for the one-line installer, next to those already connected", r.out + r.err);
// an update: the same engine under another version, with other words in the sub-agent
const OLD = path.join(H, "old", "plugins", "subhub"), oldEngine = path.join(OLD, "bin", "subhub.mjs"); fs.cpSync(PLUG, OLD, { recursive: true });
fs.writeFileSync(oldEngine, ENGINE_SRC.replace(/^const VERSION = "[^"]+"/m, 'const VERSION = "0.10.9-alpha"').replace("You are SubHub's relay.", "You are the relay.")); const claudeFile = rd(FILE.claude), codexFile = rd(FILE.codex);
await sh(["connect", "claude"], { engine: oldEngine }); await sh(["connect", "codex", "--ask"], { engine: oldEngine }); ag = await agents();
ok(ag.claude.state === "update" && ag.codex.state === "update" && ag.cursor.state === "on" && /Claude Code +connected, needs an update/.test((await sh(["status"])).out), "status: an agent connected by another version needs an update", JSON.stringify([ag.claude, ag.codex]));
r = await sh(["install"]); ag = await agents(); ok(r.code === 0 && await on() === "claude,codex,cursor" && rd(FILE.claude) === claudeFile && rd(FILE.codex) === codexFile && ag.claude.state === "on" && ag.claude.runs === "free" && ag.codex.runs === "asks", "install brings the connected agents up to date, and Codex still asks", JSON.stringify([r.out, ag.claude, ag.codex]));
const team = Object.values(subs).find((s) => /Acme/.test(s.label)).name;
await sh(["remove", team]); r = await sh(["status", "--json", "--refresh"]); ok(!JSON.parse(r.out).subs.some((s) => s.name === team), "removed sub isn't added back");
// uninstall: out of every agent and off PATH; the sign-ins, settings and jobs stay
mk(path.join(H, ".subhub", "accounts", "claude-9", "who.json"), "{}"); await sh(["tracking", "on"]); await sh(["set", "notes", "Mine."]); const jobs0 = fs.readdirSync(JOBS).length, cur0 = rd(S2);
r = await sh(["uninstall"], WIN ? { engine: path.join(H, ".subhub", "bin", "subhub.cmd") } : {}); if (WIN) ok(r.code === 0 && !/recognized|batch file/.test(r.err), "uninstall through subhub.cmd, which it deletes, ends cleanly", JSON.stringify(r));
ok(r.code === 0 && ![...Object.values(FILE), ...SKILLS, at(".codex", "rules", "subhub.rules"), at(".local", "bin", "subhub"), at(".subhub", "bin"), at(".subhub", "plugin"), at(".subhub", "cache")].some((f) => fs.existsSync(f)), "uninstall removes SubHub's files, its rules and the command", r.out + r.err);
ok(/statusline/.test(cur0) && JSON.parse(rd(S2)).statusLine.command === "echo MYLINE" && allowOf(".cursor", "cli-config.json").join() === "Shell(ls)" && rd(CMD) === CMD0 && rd(AMD) === AMD0, "uninstall gives back the status line and leaves the user's own settings", rd(S2));
ok(["accounts/claude-9/who.json", "registry.json", "config.json"].every((f) => fs.existsSync(at(".subhub", f))) && conf().notes === "Mine." && fs.readdirSync(JOBS).length === jobs0 && /still in ~/.test(r.out), "uninstall keeps the sign-ins, settings and jobs in ~/.subhub, and says so", r.out);

server.close();
console.log((failures ? `\n${failures} FAILED` : "\nAll passed") + ` (${process.platform}, node ${process.version}, ${((Date.now() - T0) / 1000).toFixed(1)}s)`);
if (!process.env.SUBHUB_KEEP) try { fs.rmSync(H, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch {}   // work on the side may still write there
process.exit(failures ? 1 : 0);
