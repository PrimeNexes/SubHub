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
struct Agent: Decodable, Equatable, Identifiable {
    struct Last: Decodable, Equatable { var job: String; var sub: String; var started: Double; var state: String }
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
    struct Allowed: Decodable, Equatable { var file: String; var rules: [String] }
    var allowed: Allowed?
    var files: [String]; var agentFile: String; var hint: String; var note: String; var message: String; var last: Last?
}

/// One limit window of an account: how much is used and when it resets.
struct UsageWindow: Decodable, Equatable {
    var id: String; var label: String; var group: String?; var used: Double; var resets: Double?
    /// "Claude/GPT · 5 hours". The label may start with the group's name already.
    var name: String {
        let g = group ?? "", l = !g.isEmpty && label.hasPrefix(g + " ") ? String(label.dropFirst(g.count + 1)) : label
        return [g, ["5h": "5 hours", "7d": "7 days"][l] ?? l].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}
struct Usage: Decodable, Equatable {
    var windows: [UsageWindow]; var left: Double?; var seen: Double?
    /// The limit that runs out first. The ones of a model group and of extra spending don't stop the account.
    var tightest: UsageWindow? { windows.filter { ($0.group ?? "").isEmpty && $0.id != "spend" }.max { $0.used < $1.used } }
}
/// Whether a signed-in account really works, learned from real runs and from `subhub check`.
struct Health: Decodable, Equatable { var state: String; var reason: String?; var checked: Double?; var resets: Double?; var usable: Bool? }

/// An AI account that sub-agents run on (a "sub").
struct Account: Decodable, Equatable, Identifiable {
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
struct FoundAccount: Decodable, Equatable, Identifiable {
    var email: String; var org: String; var orgName: String; var type: String
    var id: String { email + "|" + org }
    var label: String { ["team", "enterprise"].contains(type) ? "Team · \(orgName)" : "Personal" }
}
struct Status: Decodable, Equatable {
    struct Engine: Decodable, Equatable { var drift: [String]? }
    struct Tracking: Decodable, Equatable { var wanted: Bool; var on: [String]; var off: [String] }
    var version: String; var subs: [Account]; var agents: [Agent]; var found: [FoundAccount]
    var engine: Engine?; var statusline: Tracking?; var order: [String]?; var ordered: Bool?; var notes: String?
    /// The accounts in the order SubHub tries them.
    var accounts: [Account] { let o = order ?? []; return subs.sorted { (o.firstIndex(of: $0.name) ?? o.count) < (o.firstIndex(of: $1.name) ?? o.count) } }
}
/// One task a sub-agent handed to an account.
struct Job: Decodable, Equatable, Identifiable {
    var id: String; var sub: String; var model: String?; var folder: String?; var title: String?; var state: String; var code: Int?
    var started: Double; var ended: Double?; var from: String?
    var running: Bool { state == "running" }
    var outcome: String {
        ["running": "Running", "done": "Done", "failed": "Failed", "timeout": "Timed out", "stalled": "Stopped, it was stuck", "stopped": "Stopped", "interrupted": "Interrupted"][state] ?? state
    }
}
struct ModelChoice: Decodable, Equatable, Identifiable { var id: String; var about: String }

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
/// "2m ago", "3h ago", "5d ago": for a narrow place.
func short(_ ms: Double) -> String {
    let s = Int(Date().timeIntervalSince1970 - ms / 1000)
    return s < 60 ? "just now" : s < 3600 ? "\(s / 60)m ago" : s < 86400 ? "\(s / 3600)h ago" : "\(s / 86400)d ago"
}
/// "1m 32s" between two moments.
func took(_ from: Double, _ to: Double) -> String {
    Duration.seconds(max(0, to - from) / 1000).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow))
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
    /// Something is being changed. Testing accounts and updating the agents' tools take long and stop nothing else.
    var busy: Bool { working.contains { $0 != "update" && !$0.hasPrefix("check:") } }
    /// Something to tell the user, and the change it's about, so that the window it was made in shows it.
    struct Said { var key: String; var text: String }
    var message: Said?
    /// What a longer command printed. Only the ones in Settings have that.
    var report: Said?
    /// Each account's models, as last read.
    var models: [String: [ModelChoice]] = [:]
    /// Why the last look at the accounts gave nothing, while the window still shows the one before it.
    var stale: String?
    /// The app's copy is newer than the installed one. An older copy never replaces a newer one.
    var canUpdate: Bool { pc == nil && (status.map { newer(bundledVersion, than: $0.version) } ?? false) }
    var running: [Job] { jobs.filter(\.running) }
    /// The PC the window shows, by its name in `subhub pc`. nil: this Mac.
    private(set) var pc = UserDefaults.standard.string(forKey: "pc")
    /// The other PCs the user added, by name.
    private(set) var pcs: [String] = []

    /// Moves on once a minute, so that pages with "2m ago" on them are drawn again.
    private(set) var now = Date()
    private var stamp = ""
    private var asked = 0   // looks started, and the latest one whose answer is on screen
    private var shown = 0
    private var last: Task<Void, Never>?
    /// How many looks that may ask every account are under way. One is enough.
    @ObservationIgnored private(set) var looking = 0
    /// The user's shell, asked once at launch. All that runs `subhub` waits for it: without its folders a change could go where the agent doesn't look.
    private let shell = Task { await readShell() }

    /// Runs subhub on the PC the window shows, and returns what it said.
    func tell(_ args: [String], timeout: Double = 60) async -> RunResult { await tell(args, on: pc, timeout: timeout) }
    private func tell(_ args: [String], on pc: String?, timeout: Double) async -> RunResult { await shell.value; return await run(engine, Self.there(pc) + args, timeout: timeout) }
    private static func there(_ pc: String?) -> [String] { pc.map { ["--pc", $0] } ?? [] }
    /// Shows another PC. nil: this Mac.
    func use(_ name: String?) {
        guard name != pc else { return }
        pc = name; UserDefaults.standard.set(name, forKey: "pc")
        asked += 1; shown = asked   // an answer still on its way is about the PC before
        status = nil; stale = nil; jobs = []; models = [:]; phase = .loading
        if let s: Status = recall("status") { status = s; jobs = recall("jobs") ?? []; phase = .ready }
        Task { await refresh(cached: true); await refresh() }
    }
    private func readPCs() {
        struct PC: Decodable {}
        let all = (try? Data(contentsOf: URL(fileURLWithPath: home + "/.subhub/pcs.json"))).flatMap { try? JSONDecoder().decode([String: PC].self, from: $0) } ?? [:]
        let names = all.keys.sorted(); if names != pcs { pcs = names }
        if let pc, !names.contains(pc) { use(nil) }
    }
    /// What the window showed last, kept with SubHub's own files, so that the next launch shows it at once.
    private func kept(_ name: String) -> URL { URL(fileURLWithPath: home + "/.subhub/cache/app-\(name)\(pc.map { "-" + $0 } ?? "").json") }
    private func recall<T: Decodable>(_ name: String) -> T? { (try? Data(contentsOf: kept(name))).flatMap { try? JSONDecoder().decode(T.self, from: $0) } }

    /// Changes when a terminal or an agent changed the settings, the accounts or the jobs, so the window follows.
    private func filesStamp() -> String {
        ["config.json", "registry.json", "usage.json", "jobs", "bin/subhub.mjs"].map { f in
            ((try? FileManager.default.attributesOfItem(atPath: home + "/.subhub/" + f))?[.modificationDate] as? Date).map { String($0.timeIntervalSince1970) } ?? "-"
        }.joined(separator: "|")
    }
    func follow() async {
        readPCs()
        if FileManager.default.isExecutableFile(atPath: engine), let s: Status = recall("status") { status = s; jobs = recall("jobs") ?? []; phase = .ready } else { await refresh(cached: true) }
        await refresh()
        var looked = Date()
        for tick in 1... {
            try? await Task.sleep(for: .seconds(1))
            if Task.isCancelled { return }
            readPCs()
            guard !busy, NSApp.occlusionState.contains(.visible) else { continue }   // no work while nobody sees the window
            // once a minute too: a limit ends, and "2m ago" grows old, without any file changing
            // Another PC's files can't be watched from here, so it's asked now and then.
            if (pc == nil && filesStamp() != stamp) || looked.timeIntervalSinceNow < -60 { looked = Date(); now = looked; await refresh(cached: true) } else if !running.isEmpty, tick % (pc == nil ? 3 : 10) == 0 { await refreshJobs() }
        }
    }
    /// Reads everything again. cached: without asking the accounts, which can take seconds; force: asks them all, even if that was a moment ago.
    func refresh(force: Bool = false, cached: Bool = false) async {
        guard FileManager.default.isExecutableFile(atPath: engine) else {
            asked += 1; shown = asked   // counts as an answer: a look from before an uninstall says nothing any more
            status = nil; stale = nil; jobs = []; phase = .missing; stamp = filesStamp(); return
        }
        // While Update All replaces the agents' tools, an account can look signed out: they are asked again when it's done.
        let updating = working.contains("update"), force = force && !updating, cached = cached || updating
        if force { working.insert("refresh") }
        if !cached { looking += 1 }
        defer { if force { working.remove("refresh") }; if !cached { looking -= 1 } }
        asked += 1; let mine = asked, before = filesStamp()   // what changes while it looks counts as new
        async let list: Void = refreshJobs()
        // Looking at every account can take a minute or more: a slow command-line tool holds up the answer.
        let r = await tell(["status", "--json"] + (force ? ["--refresh"] : cached ? ["--cached"] : []), timeout: 300), data = Data(r.out.utf8)
        await list
        guard mine > shown else { return }   // a later look has answered already
        shown = mine; stamp = before
        struct Head: Decodable { var version: String }
        if let s = try? JSONDecoder().decode(Status.self, from: data) {
            if s != status { status = s; try? data.write(to: kept("status"), options: .atomic) }   // the same again would redraw every page for nothing
            stale = nil; phase = .ready
        }
        else if let h = try? JSONDecoder().decode(Head.self, from: data), pc == nil, newer(bundledVersion, than: h.version) { status = nil; phase = .outdated(h.version) }
        else if cached && phase == .loading { return }   // the full look comes next
        else {
            let why = String((r.err.isEmpty ? r.out : r.err).trimmed.prefix(400))
            if status == nil { phase = .broken(why) } else { stale = why.isEmpty ? "it gave no answer in time" : why }
        }
    }
    func refreshJobs() async {
        let at = pc, data = Data(await tell(["jobs", "--json"]).out.utf8)
        guard at == pc else { return }
        if let j = try? JSONDecoder().decode([Job].self, from: data), j != jobs { jobs = j; try? data.write(to: kept("jobs"), options: .atomic) }
    }
    func readModels(_ account: String) async {
        let at = pc, r = await tell(["models", account, "--json"], timeout: 30)
        guard at == pc else { return }
        if let m = try? JSONDecoder().decode([ModelChoice].self, from: Data(r.out.utf8)) { models[account] = m }
    }

    /// Runs a subhub command that changes something, then reads the new state. Those that write settings go one after another;
    /// stopping a job, testing and updating don't, so nothing waits for a long one, least of all Stop. on: another PC than the one shown.
    func change(_ key: String, _ args: [String], timeout: Double = 120, show: Bool = false, on other: String?? = nil) async {
        working.insert(key)
        let at = other ?? pc   // the PC it was asked for, also when it has to wait
        let queued = !["job", "check", "update"].contains(args.first), before = queued ? last : nil
        let mine = Task {
            await before?.value
            let r = await tell(args, on: at, timeout: timeout), said = Self.said(r), text = Said(key: key, text: said.isEmpty ? "subhub \(args.first ?? "") stopped with code \(r.code) and gave no reason." : said)
            // a warning counts too: something wasn't changed, or was kept as a copy
            if show { report = text } else if r.code != 0 || !r.err.trimmed.isEmpty { message = text }
            await refresh(cached: true)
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
        if newer(there, than: bundledVersion) { message = Said(key: "install", text: "SubHub \(there) is installed, which is newer than this app. Update the app instead."); return }
        await shell.value
        let r = await run("/bin/sh", [bundledRepo + "/install.sh"], timeout: 300)
        await refresh()
        if r.code != 0 {
            let done = phase == .ready && status?.version == bundledVersion
            message = Said(key: "install", text: (done ? "SubHub \(bundledVersion) is installed, but something needs your attention.\n" : "SubHub couldn't be installed.\n") + Self.said(r))
        }
    }
    /// Sign-ins are interactive: they run in Terminal, where the user sees the command first.
    func signIn(_ args: [String]) { inTerminal(Self.there(pc) + ["signin"] + args) }
    /// SSH may ask about the PC's key, or say what is missing, so this runs in Terminal too.
    func addPC(_ name: String, _ host: String) { inTerminal(["pc", "add", name, host]) }
    private func inTerminal(_ args: [String]) {
        let cmd = ([engine] + args).map(q).joined(separator: " "), path = home + "/.subhub/signin.command"
        let text = "#!/bin/sh\nclear\nprintf '%s\\n\\n' \(q("SubHub runs: subhub " + args.joined(separator: " ")))\n\(cmd)\nprintf '\\n%s\\n' 'You can close this window and go back to SubHub.'\n"
        do {
            try text.write(toFile: path, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: path)
            NSWorkspace.shared.open(URL(fileURLWithPath: path))
        } catch { message = Said(key: "signin", text: "Couldn't open Terminal: \(error.localizedDescription)") }
    }
}
