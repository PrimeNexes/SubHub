import SwiftUI

/// One agent: whether it has SubHub's sub-agent, what it may do without asking, and exactly what was written.
struct AgentView: View {
    @Environment(Hub.self) private var hub
    let agent: Agent
    @State private var preview: Preview?
    struct Preview: Identifiable { var id = 0; var text: String }

    private var key: String { "agent:" + agent.id }
    /// An account to name in the example: one the agent isn't likely to run on itself.
    private var example: String {
        let ready = (hub.status?.accounts ?? []).filter(\.usable); return (ready.first { $0.provider != agent.id } ?? ready.first)?.name ?? "codex-1"
    }
    private var recent: [Job] { hub.jobs.filter { $0.from == agent.id }.prefix(5).map { $0 } }

    var body: some View {
        let _ = hub.now
        Form {
            Section {
                PageHeader(icon: agent.id, name: agent.name, detail: "", dot: agent.dot, state: agent.summary) {
                    Switch(label: "Connect \(agent.name)", key: key, on: agent.connected) { await hub.connect(agent, on: $0) }
                }
                if !agent.message.isEmpty { Notice(text: agent.message) { EmptyView() } }
                if agent.state == "update" {
                    Notice(text: "Its files come from another version of SubHub, or one is missing.") {
                        Button("Update") { Task { await hub.connect(agent, on: true) } }.disabled(hub.working.contains(key))
                    }
                }
            } footer: {
                Text(agent.native
                     ? "\(agent.name) sees one more sub-agent, called subhub, next to its own, with your accounts and what each is for. It starts it when a task suits one, or when you ask. SubHub adds no hooks and writes nothing in CLAUDE.md or AGENTS.md."
                     : agent.note)
            }
            if agent.connected {
                Section("Permission") {
                    if agent.runs == "user" {
                        if agent.hint.isEmpty { Text("\(agent.name) asks before it runs a command, by its own settings.") }
                        else { Text("\(agent.name) may ask before each SubHub command. To allow them, change its settings yourself:"); Copyable(text: agent.hint) }
                    } else {
                        Picker("When it uses SubHub", selection: Binding(get: { agent.runs }, set: { v in Task { await hub.connect(agent, on: true, ask: v == "asks") } })) {
                            Text("Run without asking").tag("free")
                            Text("Ask me each time").tag("asks")
                        }.disabled(hub.working.contains(key) || agent.via == "plugin")
                        Text("This covers starting and following sub-agents. Installing, updating and signing in always need your OK.").font(.callout).foregroundStyle(.secondary)
                    }
                }
                Section("Try it") {
                    Copyable(text: agent.native ? "Use the subhub sub-agent to review my last commit. Report only." : "Use SubHub to have another model review my last commit. Report only.")
                    Text("Start a new session first\(agent.id == "codex" ? ", after restarting Codex" : ""). To choose the account, add a first line like \"use: \(example)\".").font(.callout).foregroundStyle(.secondary)
                }
            }
            Section("Files") {
                ForEach(agent.files, id: \.self) { f in
                    LabeledContent { Button("Show in Finder") { reveal(f) }.controlSize(.small) } label: { Text(f).font(.callout.monospaced()).textSelection(.enabled) }
                }
                if let a = agent.allowed {
                    LabeledContent { Button("Show in Finder") { reveal(a.file) }.controlSize(.small) } label: {
                        Text(a.file).font(.callout.monospaced()).textSelection(.enabled)
                        Text("Your own settings, with \(a.rules.count) entries from SubHub in permissions.allow").font(.caption).foregroundStyle(.secondary)
                    }
                }
                if agent.via == "plugin" { Text("Connected through \(agent.name)'s own plugin manager, so SubHub wrote no files of its own.").foregroundStyle(.secondary) }
                else if agent.files.isEmpty { Text("Nothing is written until you connect \(agent.name).").foregroundStyle(.secondary) }
                Button(agent.connected ? "Show What SubHub Writes…" : "Show What Would Be Written…") {
                    Task { let r = await hub.tell(["connect", agent.id, "--show"] + (agent.connected && agent.runs == "asks" ? ["--ask"] : [])); preview = Preview(text: r.code == 0 ? r.out : r.err) }
                }
                if agent.native && !agent.note.isEmpty { Text(agent.note).font(.callout).foregroundStyle(.secondary) }
            }
            if !recent.isEmpty { Section("Last sub-agents") { ForEach(recent) { JobRow(job: $0) } } }
        }
        .formStyle(.grouped).navigationTitle(agent.name)
        .sheet(item: $preview) { LongText(title: "What SubHub writes for \(agent.name)", text: $0.text) }
    }
    private func reveal(_ f: String) {
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: f.hasPrefix("~/") ? home + f.dropFirst(1) : f)])
    }
}

/// A longer text from a command, in its own sheet: it needs room, and letters of one width.
struct LongText: View {
    @Environment(\.dismiss) private var dismiss
    let title: String; let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.headline)
            ScrollView { Text(text).font(.callout.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(10) }
                .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 8))
            HStack { Spacer(); Button("Done") { dismiss() }.keyboardShortcut(.defaultAction) }
        }.padding(20).frame(width: 720, height: 520)
    }
}

/// One account: whether it works, how much of its limits is left, and what agents should use it for.
struct AccountView: View {
    @Environment(Hub.self) private var hub
    let account: Account
    @Binding var page: Page?
    @State private var useFor = ""
    @State private var notes = ""
    @State private var removing = false

    private var key: String { "account:" + account.name }
    private var models: [ModelChoice] { hub.models[account.name] ?? [] }
    private var place: Int { (hub.status?.accounts.firstIndex { $0.name == account.name } ?? 0) + 1 }
    private var count: Int { hub.status?.subs.count ?? 1 }

    var body: some View {
        let _ = hub.now
        Form {
            Section {
                PageHeader(icon: account.provider, name: account.name, detail: "\(account.email) · \(account.label)", dot: account.mood.dot, state: account.summary) {
                    Switch(label: "Let agents use \(account.name)", key: key, on: account.on) { await hub.turn(account, on: $0) }
                }
                if account.on, !account.reason.isEmpty { Text(account.reason).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
                HStack {
                    if account.provider != "ollama" {
                        if account.needsSignIn { Button("Sign In…") { hub.signIn([account.name]) }.buttonStyle(.borderedProminent) }
                        else { Button("Sign In Again…") { hub.signIn([account.name]) } }
                    }
                    Button("Test Now") { Task { await hub.change("check:" + account.name, ["check", account.name], timeout: 200) } }
                        .disabled(!account.on || hub.working.contains("check:" + account.name)).help("Free checks first. Where they can't tell, it sends one tiny prompt, which uses a little of the account.")
                    if hub.working.contains("check:" + account.name) { ProgressView().controlSize(.small) }
                    Spacer()
                    if let t = account.health?.checked { Text("Checked \(ago(t))").font(.callout).foregroundStyle(.secondary).help(account.health?.reason ?? "") }
                }
            }
            if let r = account.remote, r.state != "none" {
                Section {
                    LabeledContent(r.what) {
                        HStack {
                            Text(r.state == "on" ? "On" : r.state == "stopped" ? "Stopped" : "Off").foregroundStyle(.secondary)
                            if r.state == "on" { Button("Turn Off") { Task { await hub.change("remote:" + account.name, ["remote", "off", account.name]) } }.disabled(hub.working.contains("remote:" + account.name)) }
                            else { Button("Turn On…") { turnOnRemote() }.disabled(!account.usable) }
                        }
                    }
                    if r.state == "on" { Text("Open \(r.where)").textSelection(.enabled).foregroundStyle(.secondary) }
                } header: { Text("Reach this Mac from anywhere") } footer: { Text("Uses the account's own remote feature: whoever is signed in to this account can start agents on this Mac. Turning it on opens Terminal, as it may ask you something. The Mac has to stay awake.") }
            }
            Section("Limits") {
                if let w = account.usage?.windows, !w.isEmpty {
                    ForEach(Array(w.enumerated()), id: \.offset) { _, x in
                        LabeledContent(x.name) {
                            HStack(spacing: 10) {
                                UsageBar(used: x.used / 100).frame(width: 150)
                                Text("\(Int(x.used.rounded()))% used").monospacedDigit().frame(width: 72, alignment: .trailing)
                                Text(x.resets.map { "resets \(clock($0))" } ?? "").foregroundStyle(.secondary).frame(width: 160, alignment: .leading)
                            }
                        }
                    }
                } else { Text(["cursor": "Cursor doesn't report usage.", "ollama": "Ollama doesn't report usage."][account.provider] ?? "Not known yet. SubHub learns it from the next run.").foregroundStyle(.secondary) }
            }
            Section("What agents see") {
                TextField("Use it for", text: $useFor, prompt: Text(account.use_for_default ?? "Any task"), axis: .vertical).lineLimit(1...3)
                Picker("Default model", selection: Binding(get: { account.model ?? "" }, set: { v in Task { await hub.change(key, ["set", account.name, "model"] + (v.isEmpty ? [] : [v])) } })) {
                    Text("The account's own default").tag("")
                    if let m = account.model, !m.isEmpty, !models.contains(where: { $0.id == m }) { Text(m).tag(m) }
                    ForEach(models) { Text($0.id).tag($0.id) }
                }
                TextField("Notes for every task", text: $notes, prompt: Text("For example: answer in under 200 words"), axis: .vertical).lineLimit(2...6)
                if edited {
                    HStack {
                        Spacer()
                        Button("Revert") { load() }
                        Button("Save") { save() }.buttonStyle(.borderedProminent).disabled(hub.working.contains(key))
                    }
                }
            }
            Section {
                LabeledContent("Order") {
                    HStack {
                        Text("\(place) of \(count)").monospacedDigit()
                        Button { Task { await hub.move(account, by: -1) } } label: { Image(systemName: "chevron.up") }.disabled(place == 1 || hub.busy).accessibilityLabel("Try earlier")
                        Button { Task { await hub.move(account, by: 1) } } label: { Image(systemName: "chevron.down") }.disabled(place == count || hub.busy).accessibilityLabel("Try later")
                        if hub.status?.ordered == true { Button("Automatic") { Task { await hub.change("order", ["set", "order"]) } }.help("Order the accounts by free usage again") }
                    }
                }
            } footer: { Text(hub.status?.ordered == true ? "You set this order. SubHub skips accounts that aren't ready." : "SubHub orders the accounts by free usage. Moving one fixes the order.") }
            Section {
                Button("Remove from SubHub…", role: .destructive) { removing = true }
                    .confirmationDialog("Remove \(account.name) from SubHub?", isPresented: $removing) {
                        Button("Remove", role: .destructive) { load(); Task { page = .connections; await hub.change(key, ["remove", account.name]) } }
                    } message: { Text("Agents can't use it any more\(account.provider == "ollama" ? "" : ", and SubHub won't add it again by itself"). To only pause it, turn it off. You stay signed in to \(account.email).") }
            }
        }
        .formStyle(.grouped).navigationTitle(account.name)
        .onAppear { load() }
        .onDisappear { if edited, hub.status?.subs.contains(where: { $0.name == account.name }) == true { save() } }   // what was typed isn't lost by going to another page
        .onChange(of: account.use_for) { old, new in if useFor.trimmed == (old ?? "") { useFor = new ?? "" } }   // changed elsewhere, and not being edited here
        .onChange(of: account.notes) { old, new in if notes.trimmed == (old ?? "") { notes = new ?? "" } }
        .task { await hub.readModels(account.name) }
    }
    /// Cursor serves one git repository, so the user picks it.
    private func turnOnRemote() {
        var args = ["remote", "on", account.name]
        if account.provider == "cursor" {
            let p = NSOpenPanel(); p.canChooseFiles = false; p.canChooseDirectories = true; p.message = "Choose a git repository that has a remote."
            guard p.runModal() == .OK, let u = p.url else { return }
            args += ["--in", u.path]
        }
        hub.inTerminal(args)
    }
    private var edited: Bool { useFor.trimmed != (account.use_for ?? "") || notes.trimmed != (account.notes ?? "") }
    private func load() { useFor = account.use_for ?? ""; notes = account.notes ?? "" }
    private func save() {
        useFor = useFor.trimmed; notes = notes.trimmed
        let changed = [("use_for", useFor, account.use_for), ("notes", notes, account.notes)].filter { $0.1 != ($0.2 ?? "") }
        Task { for (field, text, _) in changed { await hub.change(key, ["set", account.name, field] + (text.isEmpty ? [] : [text])) } }
    }
}

// MARK: activity

struct JobRow: View {
    @Environment(Hub.self) private var hub
    let job: Job
    /// Who started it, when SubHub could tell.
    private var from: String { job.from.flatMap { id in hub.status?.agents.first { $0.id == id }?.name }.map { $0 + " → " } ?? "" }
    var body: some View {
        let _ = hub.now
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Group {
                if job.running { ProgressView().controlSize(.mini) }
                else { Image(systemName: job.state == "done" ? "checkmark.circle" : "xmark.circle").foregroundStyle(job.state == "done" ? .green : .orange) }
            }.frame(width: 16)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(job.title.flatMap { $0.isEmpty ? nil : $0 } ?? "Job \(job.id)").lineLimit(1); Spacer(minLength: 4)
                    Text(short(job.started)).font(.caption).monospacedDigit().foregroundStyle(.secondary).fixedSize().help(clock(job.started)).accessibilityLabel(ago(job.started))
                }
                Text("\(from)\(job.sub)\(job.state == "done" ? "" : " · " + job.outcome)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }.accessibilityElement(children: .combine)
    }
}
/// Every task sub-agents handed over, newest first, with its progress or answer.
struct ActivityView: View {
    @Environment(Hub.self) private var hub
    @State private var picked: String?
    var body: some View {
        Group {
            if hub.jobs.isEmpty {
                ContentUnavailableView("No sub-agent has run yet", systemImage: "clock", description: Text("When an agent starts SubHub's sub-agent, its task shows up here."))
            } else {
                HStack(spacing: 0) {   // an HSplitView is wider than the window here, and cuts off the buttons
                    List(hub.jobs, selection: $picked) { JobRow(job: $0).tag($0.id).padding(.vertical, 2) }.frame(width: 280)
                    Divider()
                    Group {
                        if let j = hub.jobs.first(where: { $0.id == picked }) { JobView(job: j).id(j.id) }
                        else { Text("Pick a task to see its progress or answer.").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity) }
                    }.frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .navigationTitle("Activity")
        .onAppear { if picked == nil { picked = hub.jobs.first?.id } }
    }
}
private struct JobView: View {
    @Environment(Hub.self) private var hub
    let job: Job
    /// What it did or answered. nil until that is read.
    @State private var text: String?
    @State private var shown = AttributedString()
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                if let s = hub.status?.subs.first(where: { $0.name == job.sub }) { AppIcon(id: s.provider, name: s.name, size: 36) }
                VStack(alignment: .leading, spacing: 3) {
                    Text(job.title ?? "Job \(job.id)").font(.title3.weight(.semibold)).lineLimit(2)
                    TimelineView(.periodic(from: .now, by: job.running ? 1 : 3600)) { now in
                        Text([job.outcome, job.sub, job.model == "default" ? nil : job.model, "\(job.running ? "for" : "took") \(took(job.started, job.ended ?? now.date.timeIntervalSince1970 * 1000))"].compactMap { $0 }.joined(separator: " · "))
                            .font(.callout).monospacedDigit().foregroundStyle(.secondary)
                    }
                    if let f = job.folder { Text(tilde(f)).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled) }
                }
                Spacer()
                if job.running { Button("Stop") { Task { await hub.change("job:" + job.id, ["job", "stop", job.id]) } }.disabled(hub.working.contains("job:" + job.id)) }
                else { Button("Copy") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(text ?? "", forType: .string) }.disabled(text?.isEmpty != false) }
            }
            GeometryReader { room in ScrollView {
                Group { if text == nil { Color.clear.frame(height: 1) } else if text == "" { Text(job.running ? "Waiting for the first step…" : "No answer was recorded.").foregroundStyle(.secondary) } else { Text(shown).lineSpacing(3) } }
                    .font(job.running ? .callout.monospaced() : .body).textSelection(.enabled).padding(14).frame(maxWidth: .infinity, minHeight: room.size.height, alignment: .topLeading)
            }
            .defaultScrollAnchor(job.running ? .bottom : .top).id(job.running) }   // follows the newest step; an answer starts at its top
            .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 10)).overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.separator))
        }
        .padding(16)
        .task(id: job.state) {
            repeat {
                if !job.running || NSApp.occlusionState.contains(.visible) {
                    let r = await hub.tell(job.running ? ["job", "tail", job.id, "200"] : ["job", "result", job.id])
                    let new = [r.out, job.running ? "" : r.err].map(\.trimmed).filter { !$0.isEmpty }.joined(separator: "\n\n")
                    if new != text || !job.running { text = new; shown = job.running ? AttributedString(new) : markdown(new) }
                }
                if job.running { try? await Task.sleep(for: .seconds(2)) }
            } while job.running && !Task.isCancelled
        }
    }
}

// MARK: settings

struct SettingsView: View {
    /// The changes made here. What they say shows here too.
    static let keys = ["tracking", "notes", "update", "uninstall"]
    @Environment(Hub.self) private var hub
    @State private var notes = ""
    @State private var leaving = false
    var body: some View {
        Form {
            if let s = hub.status {
                Section {
                    Toggle("Record the limits of the account Claude Code runs on", isOn: Binding(get: { s.statusline?.wanted ?? false }, set: { v in Task { await hub.change("tracking", ["tracking", v ? "on" : "off"]) } }))
                        .disabled(hub.working.contains("tracking"))
                    if let t = s.statusline, t.wanted, !t.off.isEmpty {
                        Text("Not recorded for \(t.off.map(tilde).formatted()): SubHub couldn't change the settings file there.").font(.callout).foregroundStyle(.orange)
                    }
                } footer: { Text("This adds a step to Claude Code's status line. Your own status line still shows. Claude Pro and Max only.") }
                Section {
                    TextField("Notes for every task", text: $notes, prompt: Text("For example: answer in English"), axis: .vertical).lineLimit(2...6)
                    if notes.trimmed != (s.notes ?? "") { HStack { Spacer(); Button("Save") { save() }.disabled(hub.working.contains("notes")) } }
                } footer: { Text("SubHub adds them to every task, on every account.") }
                Section {
                    LabeledContent("Agents' command-line tools") {
                        HStack {
                            if hub.working.contains("update") { ProgressView().controlSize(.small) }
                            Button("Update All") { Task { await hub.change("update", ["update"], timeout: 1800, show: true) } }.disabled(hub.working.contains("update"))
                        }
                    }
                    LabeledContent("SubHub \(s.version)") {
                        if hub.canUpdate { Button("Update to \(bundledVersion)") { Task { await hub.install() } }.disabled(!hub.working.isEmpty) }
                        else { Text("Up to date with this app").foregroundStyle(.secondary) }
                    }
                } footer: { Text("Update All runs the update command of Claude Code, Codex, Cursor and Antigravity.") }
                Section {
                    Button("Uninstall SubHub…", role: .destructive) { leaving = true }.disabled(!hub.working.isEmpty)
                        .confirmationDialog("Uninstall SubHub?", isPresented: $leaving) {
                            Button("Uninstall", role: .destructive) { Task { await hub.change("uninstall", ["uninstall"], show: true) } }
                        } message: { Text("This disconnects every agent and removes the subhub command. Sign-ins, settings and past tasks stay in ~/.subhub.") }
                }
            } else { Text("Set up SubHub in its main window first.").foregroundStyle(.secondary) }
        }
        .formStyle(.grouped).frame(width: 520).fixedSize(horizontal: false, vertical: true)
        .tells { Self.keys.contains($0) }
        .sheet(isPresented: Binding(get: { hub.report != nil }, set: { if !$0 { hub.report = nil } })) {
            LongText(title: hub.report?.key == "update" ? "What Update All did" : "SubHub is uninstalled", text: hub.report?.text ?? "")
        }
        .onAppear { notes = hub.status?.notes ?? "" }
        .onDisappear { if let s = hub.status, notes.trimmed != (s.notes ?? "") { save() } }
        .onChange(of: hub.status?.notes) { old, new in if notes.trimmed == (old ?? "") { notes = new ?? "" } }
    }
    private func save() { notes = notes.trimmed; Task { await hub.change("notes", ["set", "notes"] + (notes.isEmpty ? [] : [notes])) } }
}
