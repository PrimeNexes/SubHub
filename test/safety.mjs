#!/usr/bin/env node
// Checks for bugs that lost data or used the wrong account. Each check has its own throwaway home and stand-in CLIs, so
// they all run at the same time and finish in seconds. Nothing real is touched. The full walk-through is test/smoke.mjs.
//   node test/safety.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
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

// ---------- stand-in CLIs. claude answers with the account of its folder; every plugin command is logged, and fails unless ~/.standin/plugins exists
const STANDIN = mk(path.join(TMP, "standin.mjs"), `
import fs from "node:fs"; import path from "node:path";
const [tool, ...a] = process.argv.slice(2), home = process.env.HOME || process.env.USERPROFILE, dir = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
if (a[0] === "plugin") { fs.appendFileSync(path.join(home, "plugin-calls.log"), tool + " " + a.join(" ") + "\\n"); process.exit(fs.existsSync(path.join(home, "plugins-work")) ? 0 : 1); }
if (tool !== "claude") process.exit(1);
const who = JSON.parse(fs.readFileSync(path.join(dir, "who.json"), "utf8"));
if (a[0] === "auth") { console.log(JSON.stringify(who)); process.exit(0); }
if (a.includes("--help")) { console.log("options"); process.exit(0); }
const big = +(process.env.STANDIN_BIG || 0);
if (a.includes("-p")) process.stdout.write(big ? "x".repeat(big - 3) + "END" : "ran as " + who.email);
`);
const who = (dir, email) => mk(path.join(dir, "who.json"), JSON.stringify({ loggedIn: true, email, orgId: "org-" + email, orgName: "o", subscriptionType: "max" }));
let homes = 0;
function home() {
  const H = path.join(TMP, "h" + ++homes), bin = path.join(H, ".local", "bin");
  who(path.join(H, ".claude"), "main@x.com");
  for (const n of ["claude", "codex", "cursor-agent", "agy", "ollama"]) {
    if (WIN) mk(path.join(bin, n + ".cmd"), `@echo off\r\nnode "${STANDIN}" ${n} %*\r\n`);
    else mk(path.join(bin, n), `#!/bin/sh\nexec "${process.execPath}" "${STANDIN}" ${n} "$@"\n`, 0o755);
  }
  return H;
}
const DROP = /^(CLAUDE|CODEX|SUBHUB|OLLAMA|ANTHROPIC|OPENAI|AGY_)/;
function sh(H, args, { env = {}, engine = ENGINE, cwd = H, slow = false } = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k)));
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [engine, ...args], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...base, HOME: H, USERPROFILE: H, PATH: path.join(H, ".local", "bin") + path.delimiter + process.env.PATH, OLLAMA_HOST: "127.0.0.1:9", ...env } });
    const timer = setTimeout(() => { err += `\n(killed after ${LIMIT / 1000}s)`; c.kill("SIGKILL"); }, LIMIT);
    const out = []; let err = ""; c.stderr.on("data", (d) => (err += d));
    const read = () => c.stdout.on("data", (d) => out.push(d)); if (slow) setTimeout(read, 1500); else read();
    c.on("close", (code) => { clearTimeout(timer); resolve({ code, out: Buffer.concat(out).toString(), err }); });
  });
}
const installed = (H) => path.join(H, ".subhub", "bin", "subhub.mjs");
/** What `subhub install` leaves behind, without its Windows user PATH change (a throwaway home doesn't redirect that). */
async function install(H, env = {}) {
  if (!WIN) return sh(H, ["install", "--no-check"], { env });
  await sh(H, ["connect", "all"], { env });
  const kept = path.join(H, ".subhub", "plugin");
  fs.cpSync(path.join(ROOT, "plugins"), path.join(kept, "plugins"), { recursive: true }); fs.cpSync(path.join(ROOT, ".claude-plugin"), path.join(kept, ".claude-plugin"), { recursive: true });
  mk(path.join(kept, "source.json"), JSON.stringify({ source: env.SUBHUB_MARKET || "" })); mk(installed(H), rd(ENGINE));
  return { code: 0, out: "", err: "" };
}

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

  async "connect never replaces a settings file it can't read"(ok) {
    const bad = '{\n  "model": "opus",\n  "permissions": { "deny": ["Bash(rm *)"] },\n}\n', H = home(), f = path.join(H, ".claude", "settings.json");
    mk(f, bad); let r = await sh(H, ["connect", "claude"]);
    ok(rd(f) === bad && /isn't valid JSON/.test(r.err), "a trailing comma: file left as it was, with a warning", rd(f) + r.err);
    r = await sh(H, ["disconnect", "claude"]); ok(rd(f) === bad, "disconnect leaves it as it was too", rd(f));
    const H2 = home(), f2 = path.join(H2, ".claude", "settings.json"), orig = "\uFEFF" + JSON.stringify({ model: "opus", hooks: { a: 1 } });
    mk(f2, orig, 0o600); await sh(H2, ["connect", "claude"]);
    ok(json(f2).model === "opus" && json(f2).hooks.a === 1 && /statusline/.test(json(f2).statusLine?.command) && json(f2).permissions.allow.includes("Bash(subhub *)"), "a byte order mark: settings kept and SubHub's added", rd(f2));
    ok(rd(f2 + ".subhub-backup") === orig, "the original is backed up first");
    if (!WIN) ok((fs.statSync(f2).mode & 0o777) === 0o600, "the file keeps its mode");
  },
  async "connect backs up every Claude folder and keeps symlinks"(ok) {
    const H = home(), work = path.join(H, ".claude-work"), f = path.join(work, "settings.json"), orig = '{"model":"haiku"}'; who(work, "work@x.com"); mk(f, orig);
    const dot = mk(path.join(H, "dotfiles", "settings.json"), '{"model":"opus"}'), link = path.join(H, ".claude", "settings.json");
    if (!WIN) fs.symlinkSync(dot, link);
    await sh(H, ["status", "--refresh"]); await sh(H, ["connect", "claude"]);
    ok(rd(f + ".subhub-backup") === orig && json(f).model === "haiku" && json(f).statusLine, "a second Claude folder is backed up before its status line changes", rd(f));
    if (!WIN) ok(fs.lstatSync(link).isSymbolicLink() && json(dot).statusLine && json(dot).model === "opus", "a symlinked settings.json stays a link to the changed file", rd(dot));
  },

  async "the installed copy can connect agents"(ok) {
    const H = home(), r0 = await install(H), skills = { cursor: path.join(H, ".cursor", "skills", "subhub"), codex: path.join(H, ".codex", "skills", "subhub"), gemini: path.join(H, ".gemini", "config", "skills", "subhub") };
    const engine = installed(H); ok(r0.code === 0 && fs.existsSync(engine), "installed", r0.out + r0.err);
    mk(path.join(H, ".subhub", "accounts", "codex-2", "auth.json"), "SECRET"); mk(path.join(H, ".subhub", "registry.json"), JSON.stringify({ subs: [], refreshed: Date.now() }));
    for (const [a, dir] of Object.entries(skills)) {
      const off = await sh(H, ["disconnect", a], { engine }), gone = !fs.existsSync(dir), on = await sh(H, ["connect", a], { engine });
      ok(off.code === 0 && gone && on.code === 0 && /^name: subhub$/m.test(rd(path.join(dir, "SKILL.md")) || ""), `${a}: off and on again puts the skill back`, on.out + on.err);
    }
    const cs = path.join(H, ".claude", "skills", "subhub"); await sh(H, ["disconnect", "claude"], { engine }); const c = await sh(H, ["connect", "claude"], { engine });
    ok(c.code === 0 && fs.existsSync(path.join(cs, "skills", "subhub", "SKILL.md")), "claude: off and on again puts the plugin copy back", c.out + c.err);
    ok(!fs.existsSync(path.join(cs, "accounts")) && !fs.existsSync(path.join(cs, "registry.json")), "claude: no sign-ins or registry in the skills folder");
    fs.rmSync(cs, { recursive: true }); fs.cpSync(path.join(H, ".subhub"), cs, { recursive: true });   // what 0.10.0-alpha and older left
    await sh(H, ["connect", "claude"], { engine });
    ok(!fs.existsSync(path.join(cs, "accounts")) && fs.existsSync(path.join(cs, "skills", "subhub", "SKILL.md")), "claude: a copy of ~/.subhub left by an older version is cleaned out");
    if (!WIN) { const again = await sh(H, ["install", "--no-check"], { engine }); ok(again.code === 0, "install works from the installed copy", again.out + again.err); }
    fs.rmSync(path.join(H, ".subhub", "plugin"), { recursive: true }); const no = await sh(H, ["connect", "cursor"], { engine });
    ok(no.code === 1 && /plugin files are missing/.test(no.err) && fs.existsSync(path.join(skills.cursor, "SKILL.md")), "without the kept plugin it stops with a clear message and changes nothing", no.err);
  },
  async "the installed copy gives plugin managers a marketplace that exists"(ok) {
    const added = (H) => (rd(path.join(H, "plugin-calls.log")) || "").split("\n").filter((l) => l.startsWith("claude plugin marketplace add ")).pop()?.slice(30);
    const H = home(); mk(path.join(H, "plugins-work"), ""); await install(H); await sh(H, ["connect", "claude"], { engine: installed(H) });
    const at = added(H); ok(at && fs.existsSync(path.join(at, ".claude-plugin", "marketplace.json")) && fs.existsSync(path.join(at, json(path.join(at, ".claude-plugin", "marketplace.json")).plugins[0].source, "skills", "subhub", "SKILL.md")), "installed from a checkout: the kept copy", at);
    const H2 = home(), url = "https://github.com/PrimeNexes/SubHub"; mk(path.join(H2, "plugins-work"), ""); await install(H2, { SUBHUB_MARKET: url }); await sh(H2, ["connect", "claude"], { engine: installed(H2) });
    ok(added(H2) === url, "installed with the one-line installer: still GitHub, so plugin updates keep coming", added(H2));
  },

  async "long answers arrive whole through a pipe"(ok) {
    const H = home(), size = 400000; await sh(H, ["status", "--refresh"]);
    const whole = (r) => r.code === 0 && r.out.length === size + 1 && r.out.endsWith("END\n");
    const a = await sh(H, ["ask", "claude-1", "default", "hi"], { env: { STANDIN_BIG: size }, slow: true }), id = a.err.match(/job (\w+)/)?.[1];
    ok(whole(a), "ask, with a slow reader", `${a.out.length} ${a.err}`);
    const [b, c] = await Promise.all([sh(H, ["job", "result", id], { slow: true }), sh(H, ["job", "wait", id, "5"])]);
    ok(whole(b), "job result", b.out.length); ok(whole(c), "job wait", c.out.length);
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

let failures = 0, passed = 0;
await Promise.all(Object.entries(CHECKS).map(async ([name, check]) => {
  const lines = [], ok = (cond, what, extra = "") => { lines.push(`${cond ? "PASS" : "FAIL"}  ${what}${cond ? "" : "  " + String(extra).slice(0, 900)}`); if (cond) passed++; else failures++; };
  try { await check(ok); } catch (e) { ok(false, "the check itself broke", e.stack); }
  console.log(`${name}\n${lines.map((l) => "  " + l).join("\n")}`);
}));
console.log(`\n${failures ? `${failures} FAILED` : "All passed"}, ${passed} checks (${process.platform}, node ${process.version}, ${((Date.now() - T0) / 1000).toFixed(1)}s)`);
if (!process.env.SUBHUB_KEEP) fs.rmSync(TMP, { recursive: true, force: true });
process.exitCode = failures ? 1 : 0;
