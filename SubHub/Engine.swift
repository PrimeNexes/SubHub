import AppKit
import Foundation

// SubHub.app manages connections: which AI agents can start SubHub's sub-agent, and which of your accounts it runs on.
// It does nothing itself. Every change and every fact on screen comes from the `subhub` command, which agents use too.

/// The home folder both the app and `subhub` use (CFFIXED_USER_HOME moves it, for tests).
let home = NSHomeDirectory()
let engine = home + "/.subhub/bin/subhub"
/// The plugin folder inside the app, copied at build time: what Install sets up.
let bundledRepo = Bundle.main.resourcePath.map { $0 + "/subhub" } ?? ""

// MARK: what `subhub status --json` and `subhub jobs --json` say

/// An AI app that can start SubHub's sub-agent.
struct Agent: Decodable, Identifiable {
    struct Last: Decodable { var job: String; var sub: String; var started: Double; var state: String }
    var id: String; var name: String; var installed: Bool; var connected: Bool
    /// off, on, or update (connected by another version, or a file is missing).
    var state: String
    /// files, plugin (its own plugin manager) or older.
    var via: String
    /// False for the ones that take a skill, because they have no sub-agents a user can add.
    var native: Bool
    /// free: runs subhub without asking. asks: asks first, and SubHub can change it. user: only the user can, see hint.
    var runs: String
    /// Entries SubHub added to the agent's own settings file.
    struct Allowed: Decodable { var file: String; var rules: [String] }
    var allowed: Allowed?
    var files: [String]; var agentFile: String; var hint: String; var note: String; var message: String; var last: Last?
}

/// One limit window of an account: how much is used and when it resets.
struct UsageWindow: Decodable {
    var id: String; var label: String; var group: String?; var used: Double; var resets: Double?
    /// "Claude/GPT · 5 hours". The label may start with the group's name already.
    var name: String {
        let g = group ?? "", l = !g.isEmpty && label.hasPrefix(g + " ") ? String(label.dropFirst(g.count + 1)) : label
        return [g, ["5h": "5 hours", "7d": "7 days"][l] ?? l].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}
struct Usage: Decodable { var windows: [UsageWindow]; var left: Double?; var seen: Double? }
/// Whether a signed-in account really works, learned from real runs and from `subhub check`.
struct Health: Decodable { var state: String; var reason: String?; var checked: Double?; var resets: Double?; var usable: Bool? }

/// An AI account that sub-agents run on (a "sub").
struct Account: Decodable, Identifiable {
    var name: String; var provider: String; var folder: String?; var email: String; var label: String; var state: String; var on: Bool
    var use_for: String?; var use_for_default: String?; var model: String?; var notes: String?
    var health: Health?; var usage: Usage?
    var id: String { name }

    enum Mood { case good, untested, waiting, broken, off }
    var mood: Mood {
        if !on { return .off }
        if state != "ok" { return .broken }
        switch health?.state {
        case "working": return .good
        case "limit": return .waiting
        case "nocredits", "noauth", "failing": return .broken
        default: return .untested
        }
    }
    /// Agents can use it now.
    var usable: Bool { on && state == "ok" && (health?.usable ?? true) }
    /// Signing in again is what fixes it.
    var needsSignIn: Bool { state == "signedout" || state.hasPrefix("changed:") || (state == "ok" && health?.state == "noauth") }
    /// What's wrong with it or that it works, short enough for one line.
    var summary: String {
        if !on { return "Off" }
        switch state {
        case "ok": break
        case "signedout": return "Signed out"
        case "stopped": return "Ollama isn't running"
        case "missing": return "Its folder is gone"
        default:
            guard state.hasPrefix("changed:") else { return state }
            let now = String(state.dropFirst(8)); return now == email ? "Signed in to another workspace" : "Signed in as \(now) now"
        }
        switch health?.state {
        case "working": return "Working"
        case "limit": return "At its limit" + (health?.resets.map { " until " + clock($0) } ?? "")
        case "nocredits": return "Out of credits, or no plan"
        case "noauth": return "Refused to run. Sign in again"
        case "failing": return "Its last run failed"
        default: return reason.isEmpty ? "Signed in, not used yet" : "Ready, not tried since"   // since its limit reset or it failed: the reason says which
        }
    }
    var reason: String { state == "ok" && mood != .good ? (health?.reason ?? "").trimmingCharacters(in: .whitespacesAndNewlines) : "" }
}
/// A Claude account seen on this Mac that has no sign-in of its own yet.
struct FoundAccount: Decodable, Identifiable {
    var email: String; var org: String; var orgName: String; var type: String
    var id: String { email + "|" + org }
    var label: String { ["team", "enterprise"].contains(type) ? "Team · \(orgName)" : "Personal" }
}
struct Status: Decodable {
    struct Engine: Decodable { var drift: [String]? }
    struct Tracking: Decodable { var wanted: Bool; var on: [String]; var off: [String] }
    var version: String; var subs: [Account]; var agents: [Agent]; var found: [FoundAccount]
    var engine: Engine?; var statusline: Tracking?; var order: [String]?; var ordered: Bool?; var notes: String?
    /// The accounts in the order SubHub tries them.
    var accounts: [Account] { let o = order ?? []; return subs.sorted { (o.firstIndex(of: $0.name) ?? o.count) < (o.firstIndex(of: $1.name) ?? o.count) } }
}
/// One task a sub-agent handed to an account.
struct Job: Decodable, Identifiable {
    var id: String; var sub: String; var model: String?; var folder: String?; var title: String?; var state: String; var code: Int?
    var started: Double; var ended: Double?; var from: String?
    var running: Bool { state == "running" }
    var outcome: String {
        ["running": "Running", "done": "Done", "failed": "Failed", "timeout": "Timed out", "stalled": "Stopped, it was stuck", "stopped": "Stopped", "interrupted": "Interrupted"][state] ?? state
    }
}
struct ModelChoice: Decodable, Identifiable { var id: String; var about: String }

// MARK: small helpers

/// "15:51" today, "Dec 28, 15:51" on another day. Times are in milliseconds.
func clock(_ ms: Double) -> String {
    let d = Date(timeIntervalSince1970: ms / 1000)
    return d.formatted(Calendar.current.isDateInToday(d) ? .dateTime.hour().minute() : .dateTime.month(.abbreviated).day().hour().minute())
}
func ago(_ ms: Double) -> String {
    let d = Date(timeIntervalSince1970: ms / 1000)
    return Date().timeIntervalSince(d) < 60 ? "just now" : d.formatted(.relative(presentation: .named))
}
extension String { var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) } }
/// A path the way people write it, with ~ for the home folder.
func tilde(_ p: String) -> String { p.hasPrefix(home + "/") ? "~" + p.dropFirst(home.count) : p }
/// Quotes a word for sh.
func q(_ s: String) -> String { "'" + s.replacingOccurrences(of: "'", with: #"'\''"#) + "'" }
/// True when version `a` is newer than `b` (numbers only: "0.9.0-alpha" counts as 0.9.0).
func newer(_ a: String, than b: String) -> Bool {
    let n = { (v: String) in v.split(separator: "-").first.map { $0.split(separator: ".").map { Int($0) ?? 0 } } ?? [] }
    let x = n(a), y = n(b)
    for i in 0..<3 { let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0; if p != q { return p > q } }
    return false
}
/// The version of the plugin copy inside the app.
let bundledVersion: String = {
    guard let d = FileManager.default.contents(atPath: bundledRepo + "/plugins/subhub/plugin.json"),
          let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return "" }
    return j["version"] as? String ?? ""
}()

struct RunResult { var code: Int32; var out: String; var err: String }
/// PATH for the commands the app runs. An app gets almost none, so the user's own shell is asked once at launch (nvm, volta and others set theirs there).
nonisolated(unsafe) var searchPath = [home + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].joined(separator: ":")
/// Where agents keep their files, when the user moved them in their shell profile. Without these the app would connect a folder the agent doesn't read.
nonisolated(unsafe) var folders: [String: String] = [:]
private let folderVars = ["CODEX_HOME", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR", "COPILOT_HOME", "GEMINI_CLI_HOME", "GROK_HOME", "QWEN_HOME", "KIRO_HOME", "KIMI_CODE_HOME", "KILO_CONFIG_DIR", "CLINE_DIR"]
func readShell() async {
    let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
    guard ["zsh", "bash"].contains((shell as NSString).lastPathComponent) else { return }
    let ask = (["PATH"] + folderVars).map { "printf '\\nSUBHUB_%s=%s\\n' \($0) \"${\($0)-}\"" }.joined(separator: "; ")
    for line in await run(shell, ["-lic", ask], timeout: 4).out.split(separator: "\n") where line.hasPrefix("SUBHUB_") {
        let p = line.dropFirst(7).split(separator: "=", maxSplits: 1).map(String.init); guard p.count == 2 else { continue }
        if p[0] == "PATH" { searchPath = p[1] + ":" + searchPath } else if folderVars.contains(p[0]) { folders[p[0]] = p[1] }
    }
}
/// Collects what a command writes to one pipe while it runs, so a full pipe never blocks it.
private final class Collector: @unchecked Sendable {
    let pipe = Pipe(); private var data = Data(); private let lock = NSLock()
    init(_ done: DispatchGroup) {
        done.enter()
        pipe.fileHandleForReading.readabilityHandler = { h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; done.leave() } else { self.lock.withLock { self.data.append(d) } }
        }
    }
    var text: String { lock.withLock { String(decoding: data, as: UTF8.self) } }
}
/// Runs a command to its end and returns what it said. It's stopped after the timeout.
func run(_ exe: String, _ args: [String], timeout: Double = 60) async -> RunResult {
    await withCheckedContinuation { cont in
        DispatchQueue.global().async {
            let p = Process(), read = DispatchGroup(), out = Collector(read), err = Collector(read)
            p.executableURL = URL(fileURLWithPath: exe); p.arguments = args
            p.environment = ProcessInfo.processInfo.environment.merging(folders) { $1 }.merging(["PATH": searchPath, "HOME": home]) { $1 }
            p.standardOutput = out.pipe; p.standardError = err.pipe; p.standardInput = FileHandle.nullDevice
            do { try p.run() } catch {
                for c in [out, err] { try? c.pipe.fileHandleForWriting.close() }
                cont.resume(returning: RunResult(code: -1, out: "", err: error.localizedDescription)); return
            }
            let stop = DispatchWorkItem { p.terminate(); Thread.sleep(forTimeInterval: 1); if p.isRunning { kill(p.processIdentifier, SIGKILL) } }   // an interactive shell ignores the first
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: stop)
            p.waitUntilExit(); stop.cancel()
            _ = read.wait(timeout: .now() + 2)   // something it started may keep the pipe open: don't wait for that
            cont.resume(returning: RunResult(code: p.terminationStatus, out: out.text, err: err.text))
        }
    }
}

// MARK: the one object behind every view

@MainActor @Observable final class Hub {
    enum Phase: Equatable { case loading, missing, outdated(String), ready, broken(String) }
    var phase = Phase.loading
    var status: Status?
    var jobs: [Job] = []
    /// What is being changed right now ("agent:codex", "account:claude-2", "install"…), so its own switch shows it.
    var working: Set<String> = []
    var message: String?
    /// Why the last look at the accounts gave nothing, while the window still shows the one before it.
    var stale: String?
    /// The app's copy is newer than the installed one. An older copy never replaces a newer one.
    var canUpdate: Bool { status.map { newer(bundledVersion, than: $0.version) } ?? false }
    var running: [Job] { jobs.filter(\.running) }

    private var stamp = ""
    private var asked = 0   // looks started, and the latest one whose answer is on screen
    private var shown = 0
    private var last: Task<Void, Never>?

    /// Changes when a terminal or an agent changed the settings, the accounts or the jobs, so the window follows.
    private func filesStamp() -> String {
        ["config.json", "registry.json", "usage.json", "jobs", "bin/subhub.mjs"].map { f in
            ((try? FileManager.default.attributesOfItem(atPath: home + "/.subhub/" + f))?[.modificationDate] as? Date).map { String($0.timeIntervalSince1970) } ?? "-"
        }.joined(separator: "|")
    }
    func follow() async {
        await readShell(); await refresh(cached: true); await refresh()   // first what it knew last time, at once
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(3))
            guard working.isEmpty else { continue }
            if filesStamp() != stamp { await refresh() } else if !running.isEmpty { await refreshJobs() }
        }
    }
    func refresh(force: Bool = false, cached: Bool = false) async {
        guard FileManager.default.isExecutableFile(atPath: engine) else { status = nil; stale = nil; jobs = []; phase = .missing; stamp = filesStamp(); return }
        if force { working.insert("refresh") }
        defer { if force { working.remove("refresh") } }
        asked += 1; let mine = asked
        // Looking at every account can take a minute or more: a slow command-line tool holds up the answer.
        let r = await run(engine, ["status", "--json"] + (force ? ["--refresh"] : cached ? ["--cached"] : []), timeout: 300), data = Data(r.out.utf8)
        guard mine > shown else { return }   // a later look has answered already
        shown = mine
        struct Head: Decodable { var version: String }
        if let s = try? JSONDecoder().decode(Status.self, from: data) { status = s; stale = nil; phase = .ready }
        else if let h = try? JSONDecoder().decode(Head.self, from: data), newer(bundledVersion, than: h.version) { status = nil; phase = .outdated(h.version) }
        else if cached { return }
        else {
            let why = String((r.err.isEmpty ? r.out : r.err).trimmed.prefix(400))
            if status == nil { phase = .broken(why) } else { stale = why.isEmpty ? "it gave no answer in time" : why }
        }
        if phase == .ready { await refreshJobs() }
        stamp = filesStamp()
    }
    func refreshJobs() async {
        let r = await run(engine, ["jobs", "--json"])
        if let j = try? JSONDecoder().decode([Job].self, from: Data(r.out.utf8)) { jobs = j }
    }

    /// Runs a subhub command that changes something, then reads the new state. Those that write settings go one after another;
    /// stopping a job, testing and updating don't, so nothing waits for a long one, least of all Stop.
    func change(_ key: String, _ args: [String], timeout: Double = 120, show: Bool = false) async {
        working.insert(key)
        let queued = !["job", "check", "update"].contains(args.first), before = queued ? last : nil
        let mine = Task {
            await before?.value
            let r = await run(engine, args, timeout: timeout), said = Self.said(r)
            // a warning counts too: something wasn't changed, or was kept as a copy
            if r.code != 0 || show || !r.err.trimmed.isEmpty { message = said.isEmpty ? "subhub \(args.first ?? "") stopped with code \(r.code) and gave no reason." : said }
            await refresh()
        }
        if queued { last = mine }
        await mine.value
        working.remove(key)
    }
    private static func said(_ r: RunResult) -> String { [r.out, r.err].map(\.trimmed).filter { !$0.isEmpty }.joined(separator: "\n") }
    func connect(_ a: Agent, on: Bool, ask: Bool? = nil) async {
        let asks = ask ?? (a.connected && a.runs == "asks")
        await change("agent:" + a.id, on ? ["connect", a.id] + (asks ? ["--ask"] : []) : ["disconnect", a.id])
    }
    func turn(_ s: Account, on: Bool) async { await change("account:" + s.name, [on ? "on" : "off", s.name]) }
    /// Moves an account one place up or down in the order SubHub tries them.
    func move(_ s: Account, by step: Int) async {
        var o = status?.accounts.map(\.name) ?? []
        guard let i = o.firstIndex(of: s.name), o.indices.contains(i + step) else { return }
        o.swapAt(i, i + step); await change("order", ["set", "order"] + o)
    }
    /// Installs or updates from the copy inside the app. It connects no agent that isn't connected already.
    func install() async {
        working.insert("install"); defer { working.remove("install") }
        let there = (try? String(contentsOfFile: engine + ".mjs", encoding: .utf8))?.firstMatch(of: #/const VERSION = "([^"]+)"/#).map { String($0.1) } ?? ""
        if newer(there, than: bundledVersion) { message = "SubHub \(there) is installed, which is newer than this app. Update the app instead."; return }
        let r = await run("/bin/sh", [bundledRepo + "/install.sh"], timeout: 300)
        await refresh()
        if r.code != 0 {
            let done = phase == .ready && status?.version == bundledVersion
            message = (done ? "SubHub \(bundledVersion) is installed, but something needs your attention.\n" : "SubHub couldn't be installed.\n") + Self.said(r)
        }
    }
    /// Sign-ins are interactive: they run in Terminal, where the user sees the command first.
    func signIn(_ args: [String]) {
        let cmd = ([engine, "signin"] + args).map(q).joined(separator: " "), path = home + "/.subhub/signin.command"
        let text = "#!/bin/sh\nclear\nprintf '%s\\n\\n' \(q("SubHub runs: subhub signin " + args.joined(separator: " ")))\n\(cmd)\nprintf '\\n%s\\n' 'You can close this window and go back to SubHub.'\n"
        do {
            try text.write(toFile: path, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: path)
            NSWorkspace.shared.open(URL(fileURLWithPath: path))
        } catch { message = "Couldn't open Terminal for the sign-in: \(error.localizedDescription)" }
    }
}
