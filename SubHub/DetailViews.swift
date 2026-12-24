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
                     ? "\(agent.name) sees one more sub-agent, called subhub, next to its own. It starts it when it wants to, or when you ask. SubHub adds no hooks and writes nothing in CLAUDE.md or AGENTS.md."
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
                    Task { let r = await run(engine, ["connect", agent.id, "--show"] + (agent.connected && agent.runs == "asks" ? ["--ask"] : [])); preview = Preview(text: r.code == 0 ? r.out : r.err) }
                }
                if agent.native && !agent.note.isEmpty { Text(agent.note).font(.callout).foregroundStyle(.secondary) }
            }
            if !recent.isEmpty { Section("Last sub-agents") { ForEach(recent) { JobRow(job: $0) } } }
        }
        .formStyle(.grouped).navigationTitle(agent.name)
        .sheet(item: $preview) { p in
            VStack(alignment: .leading, spacing: 12) {
                Text("What SubHub writes for \(agent.name)").font(.headline)
                ScrollView { Text(p.text).font(.callout.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(10) }
                    .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 8))
                HStack { Spacer(); Button("Done") { preview = nil }.keyboardShortcut(.defaultAction) }
            }.padding(20).frame(width: 720, height: 520)
        }
    }
    private func reveal(_ f: String) {
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: f.hasPrefix("~/") ? home + f.dropFirst(1) : f)])
    }
}

/// One account: whether it works, how much of its limits is left, and what agents should use it for.
struct AccountView: View {
    @Environment(Hub.self) private var hub
    let account: Account
    @Binding var page: Page?
    @State private var useFor = ""
    @State private var notes = ""
    @State private var models: [ModelChoice] = []
    @State private var removing = false

    private var key: String { "account:" + account.name }
    private var place: Int { (hub.status?.accounts.firstIndex { $0.name == account.name } ?? 0) + 1 }
    private var count: Int { hub.status?.subs.count ?? 1 }

    var body: some View {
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
                    Button("Test Now") { Task { await hub.change("check", ["check", account.name], timeout: 200, show: true) } }
                        .disabled(!account.on || hub.working.contains("check")).help("Free checks first. Where they can't tell, it sends one tiny prompt, which uses a little of the account.")
                    if hub.working.contains("check") { ProgressView().controlSize(.small) }
                    Spacer()
                    if let t = account.health?.checked { Text("Last known \(ago(t))").font(.callout).foregroundStyle(.secondary) }
                }
            }
            Section("Limits") {
                if let w = account.usage?.windows, !w.isEmpty {
                    ForEach(Array(w.enumerated()), id: \.offset) { _, x in
                        LabeledContent(x.name) {
                            HStack(spacing: 10) {
                                UsageBar(used: x.used / 100).frame(width: 140)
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
                if useFor.trimmed != (account.use_for ?? "") || notes.trimmed != (account.notes ?? "") {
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
                        Button { Task { await hub.move(account, by: -1) } } label: { Image(systemName: "chevron.up") }.disabled(place == 1 || !hub.working.isEmpty).accessibilityLabel("Try earlier")
                        Button { Task { await hub.move(account, by: 1) } } label: { Image(systemName: "chevron.down") }.disabled(place == count || !hub.working.isEmpty).accessibilityLabel("Try later")
                        if hub.status?.ordered == true { Button("Automatic") { Task { await hub.change("order", ["set", "order"]) } }.help("Order the accounts by free usage again") }
                    }
                }
            } footer: { Text(hub.status?.ordered == true ? "You set this order. SubHub skips accounts that aren't ready." : "SubHub orders the accounts by free usage. Moving one fixes the order.") }
            Section {
                Button("Remove from SubHub…", role: .destructive) { removing = true }
                    .confirmationDialog("Remove \(account.name) from SubHub?", isPresented: $removing) {
                        Button("Remove", role: .destructive) { Task { page = .connections; await hub.change(key, ["remove", account.name]) } }
                    } message: { Text("Agents can't use it any more. You stay signed in to \(account.email).") }
            }
        }
        .formStyle(.grouped).navigationTitle(account.name)
        .onAppear { load() }
        .onChange(of: account.use_for) { old, new in if useFor.trimmed == (old ?? "") { useFor = new ?? "" } }   // changed elsewhere, and not being edited here
        .onChange(of: account.notes) { old, new in if notes.trimmed == (old ?? "") { notes = new ?? "" } }
        .task {
            let r = await run(engine, ["models", account.name, "--json"], timeout: 30)
            models = (try? JSONDecoder().decode([ModelChoice].self, from: Data(r.out.utf8))) ?? []
        }
    }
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
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Group {
                if job.running { ProgressView().controlSize(.mini) }
                else { Image(systemName: job.state == "done" ? "checkmark.circle" : "xmark.circle").foregroundStyle(job.state == "done" ? .green : .orange) }
            }.frame(width: 16)
            VStack(alignment: .leading, spacing: 2) {
                Text(job.title.flatMap { $0.isEmpty ? nil : $0 } ?? "Job \(job.id)").lineLimit(1)
                Text("\(from)\(job.sub) · \(job.outcome) · \(ago(job.started))").font(.caption).foregroundStyle(.secondary).lineLimit(1)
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
    @State private var text = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(job.title ?? "Job \(job.id)").font(.headline).lineLimit(2)
                    Text([job.outcome, job.sub, job.model, job.ended.map { "took \(Duration.seconds(max(0, $0 - job.started) / 1000).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow)))" }].compactMap { $0 }.joined(separator: " · "))
                        .font(.callout).foregroundStyle(.secondary)
                    if let f = job.folder { Text(tilde(f)).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled) }
                }
                Spacer()
                if job.running { Button("Stop") { Task { await hub.change("job:" + job.id, ["job", "stop", job.id]) } }.disabled(hub.working.contains("job:" + job.id)) }
                else { Button("Copy") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(text, forType: .string) }.disabled(text.isEmpty) }
            }
            ScrollView {
                Text(text.isEmpty ? (job.running ? "Waiting for the first step…" : "No answer was recorded.") : text)
                    .font(job.running ? .callout.monospaced() : .body).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(12)
            }
            .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 8))
        }
        .padding(16)
        .task(id: job.state) {
            repeat {
                let r = await run(engine, job.running ? ["job", "tail", job.id, "200"] : ["job", "result", job.id])
                text = [r.out, job.running ? "" : r.err].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
                if job.running { try? await Task.sleep(for: .seconds(2)) }
            } while job.running && !Task.isCancelled
        }
    }
}

// MARK: settings

struct SettingsView: View {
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
                    if notes.trimmed != (s.notes ?? "") { HStack { Spacer(); Button("Save") { notes = notes.trimmed; Task { await hub.change("notes", ["set", "notes"] + (notes.isEmpty ? [] : [notes])) } }.disabled(hub.working.contains("notes")) } }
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
        .onAppear { notes = hub.status?.notes ?? "" }
        .onChange(of: hub.status?.notes) { old, new in if notes.trimmed == (old ?? "") { notes = new ?? "" } }
    }
}
