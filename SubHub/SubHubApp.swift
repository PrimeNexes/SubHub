import SwiftUI

@main
struct SubHubApp: App {
    @State private var hub = Hub()
    var body: some Scene {
        Window("SubHub", id: "main") { MainView().environment(hub).frame(minWidth: 860, minHeight: 540) }
            .defaultSize(width: 1000, height: 660)
            .windowResizability(.contentMinSize)
            .commands {
                CommandGroup(after: .toolbar) {
                    Button("Refresh") { Task { await hub.refresh(force: true) } }.keyboardShortcut("r").disabled(hub.phase != .ready)
                }
            }
        Settings { SettingsView().environment(hub) }
    }
}

enum Page: Hashable { case connections, activity, agent(String), account(String) }

/// A sidebar with every agent and account, and one page for each.
struct MainView: View {
    @Environment(Hub.self) private var hub
    @State var page: Page? = .connections

    var body: some View {
        Group {
            switch hub.phase {
            case .loading: ProgressView("Looking at your accounts…").frame(maxWidth: .infinity, maxHeight: .infinity)
            case .missing: SetupView(old: nil)
            case .outdated(let v): SetupView(old: v)
            case .broken(let why):
                ContentUnavailableView {
                    Label("SubHub didn't answer", systemImage: "exclamationmark.triangle")
                } description: { Text(why.isEmpty ? "The subhub command gave no answer." : why).textSelection(.enabled) } actions: {
                    if hub.working.isEmpty {
                        Button("Try Again") { Task { await hub.refresh(force: true) } }
                        Button("Install Again") { Task { await hub.install() } }
                    } else { ProgressView().controlSize(.small) }
                }
            case .ready:
                NavigationSplitView { Sidebar(page: $page).navigationSplitViewColumnWidth(min: 210, ideal: 230, max: 300) } detail: {
                    detail.safeAreaInset(edge: .top, spacing: 0) {
                        if let why = hub.stale {
                            Notice(text: "This may be out of date. SubHub couldn't look at your accounts: \(why)") {
                                Button("Try Again") { Task { await hub.refresh(force: true) } }.disabled(!hub.working.isEmpty)
                            }.padding(12)
                        }
                    }
                }
            }
        }
        .alert("SubHub", isPresented: Binding(get: { hub.message != nil }, set: { if !$0 { hub.message = nil } })) {
            Button("OK") {}
        } message: { Text(hub.message ?? "") }
        .task { await hub.follow() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            if hub.phase != .loading, hub.working.isEmpty { Task { await hub.refresh() } }
        }
    }

    @ViewBuilder private var detail: some View {
        switch page ?? .connections {
        case .connections: ConnectionsView(page: $page)
        case .activity: ActivityView()
        case .agent(let id):
            if let a = hub.status?.agents.first(where: { $0.id == id }) { AgentView(agent: a).id(id) } else { ConnectionsView(page: $page) }
        case .account(let name):
            if let s = hub.status?.subs.first(where: { $0.name == name }) { AccountView(account: s, page: $page).id(name) } else { ConnectionsView(page: $page) }
        }
    }
}

struct Sidebar: View {
    @Environment(Hub.self) private var hub
    @Binding var page: Page?
    var body: some View {
        List(selection: $page) {
            Label("Connections", systemImage: "point.3.connected.trianglepath.dotted").tag(Page.connections)
            Label("Activity", systemImage: "clock").badge(hub.running.count).tag(Page.activity)
            Section("Agents") {
                ForEach((hub.status?.agents ?? []).filter { $0.installed || $0.connected }) { a in
                    SidebarRow(icon: a.id, name: a.name, dot: a.dot, help: a.summary).tag(Page.agent(a.id))
                }
            }
            Section("Accounts") {
                ForEach(hub.status?.accounts ?? []) { s in
                    SidebarRow(icon: s.provider, name: s.name, dot: s.mood.dot, help: "\(s.email): \(s.summary)").tag(Page.account(s.name))
                }
            }
        }
        .toolbar { ToolbarItem { AddAccountMenu() } }
        .safeAreaInset(edge: .bottom) {
            if hub.canUpdate {
                Button("Update SubHub to \(bundledVersion)") { Task { await hub.install() } }
                    .disabled(!hub.working.isEmpty).padding(10)
            }
        }
    }
}
private struct SidebarRow: View {
    let icon: String; let name: String; let dot: Dot; let help: String
    var body: some View {
        HStack(spacing: 8) {
            AppIcon(id: icon, name: name, size: 18)
            Text(name).lineLimit(1)
            Spacer(minLength: 4)
            dot
        }
        .help(help).accessibilityElement(children: .ignore).accessibilityLabel("\(name), \(help)")
    }
}

/// First run, and an engine from before this app.
struct SetupView: View {
    @Environment(Hub.self) private var hub
    let old: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text(old == nil ? "Set up SubHub" : "Update SubHub").font(.largeTitle.bold())
            Text(old == nil
                 ? "SubHub gives your AI agents one more sub-agent. When an agent starts it, the task runs on another of your AI accounts."
                 : "SubHub \(old!) is installed, and this app needs \(bundledVersion).")
                .font(.title3).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 10) {
                if old == nil {
                    Fact("1.circle", "Install puts the subhub command on this Mac and finds the accounts you're signed in to.")
                    Fact("2.circle", "Then you choose which agents get the sub-agent. None is changed until you turn it on.")
                } else {
                    Fact("arrow.triangle.2.circlepath", "Agents you connected stay connected, through one sub-agent file each.")
                    Fact("minus.circle", "The rules older versions added to CLAUDE.md and AGENTS.md, the redirect hook and the status line step are taken out. Your own text stays.")
                }
                Fact("exclamationmark.shield", "Sub-agents run with full access and without approval prompts, in the folder your agent works in.")
            }
            HStack(spacing: 12) {
                Button(old == nil ? "Install" : "Update") { Task { await hub.install() } }
                    .buttonStyle(.borderedProminent).controlSize(.large).keyboardShortcut(.defaultAction).disabled(hub.working.contains("install"))
                if hub.working.contains("install") { ProgressView().controlSize(.small); Text("Finding your accounts…").foregroundStyle(.secondary) }
                else { Link("Needs Node.js 18 or newer", destination: URL(string: "https://nodejs.org")!).font(.callout) }
            }
        }
        .frame(maxWidth: 520, alignment: .leading)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(40)
    }
}
private struct Fact: View {
    let icon: String; let text: String
    init(_ icon: String, _ text: String) { self.icon = icon; self.text = text }
    var body: some View { Label { Text(text).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: icon).foregroundStyle(.tint) } }
}

struct AddAccountMenu: View {
    @Environment(Hub.self) private var hub
    var body: some View {
        Menu {
            Button("Claude Account or Organization…") { hub.signIn(["claude", "--new"]) }
            Button("Codex Account or Workspace…") { hub.signIn(["codex", "--new"]) }
            Button("Antigravity (Google) Account…") { hub.signIn(["gemini", "--new"]) }
            Divider()
            Button("Look for Accounts Again") { Task { await hub.refresh(force: true) } }
        } label: { Label("Add Account", systemImage: "plus") }
            .help("Sign in to another account. This opens Terminal and your browser.")
    }
}

// MARK: pieces every page uses

/// The app's own icon when it's on this Mac, else its first letter.
struct AppIcon: View {
    let id: String; let name: String; var size: CGFloat = 28
    private static let apps = [
        "claude": ["Claude"], "codex": ["Codex", "ChatGPT"], "cursor": ["Cursor"], "gemini": ["Antigravity", "Antigravity IDE"], "ollama": ["Ollama"],
        "copilot": ["Visual Studio Code"], "kiro": ["Kiro"], "goose": ["Goose"], "devin": ["Devin", "Windsurf"], "shared": ["Zed", "Warp"], "opencode": ["OpenCode"], "droid": ["Factory"],
    ]
    private var image: NSImage? {
        (Self.apps[id] ?? []).map { "/Applications/\($0).app" }.first { FileManager.default.fileExists(atPath: $0) }.map { NSWorkspace.shared.icon(forFile: $0) }
    }
    var body: some View {
        if let image { Image(nsImage: image).resizable().frame(width: size, height: size) }
        else {
            Text(name.prefix(1).uppercased()).font(.system(size: size * 0.5, weight: .semibold, design: .rounded)).foregroundStyle(.secondary)
                .frame(width: size, height: size).background(.quaternary, in: RoundedRectangle(cornerRadius: size * 0.24))
        }
    }
}
/// A state as a shape and a colour, so it can be told apart without the colour.
struct Dot: View {
    let symbol: String; let color: Color
    var body: some View { Image(systemName: symbol).font(.system(size: 9, weight: .bold)).foregroundStyle(color).accessibilityHidden(true) }
}
extension Account.Mood {
    var dot: Dot {
        switch self {
        case .good: Dot(symbol: "circle.fill", color: .green)
        case .untested: Dot(symbol: "circle", color: .green)
        case .waiting: Dot(symbol: "hourglass", color: .orange)
        case .broken: Dot(symbol: "exclamationmark.triangle.fill", color: .red)
        case .off: Dot(symbol: "circle.dotted", color: .secondary)
        }
    }
}
extension Agent {
    var dot: Dot {
        !message.isEmpty && !connected ? Dot(symbol: "exclamationmark.triangle.fill", color: .orange)
            : state == "update" ? Dot(symbol: "arrow.triangle.2.circlepath", color: .orange)
            : connected ? Dot(symbol: "circle.fill", color: .green) : Dot(symbol: "circle.dotted", color: .secondary)
    }
    var summary: String { state == "update" ? "Connected, needs an update" : connected ? (last.map { "Connected, last used \(ago($0.started))" } ?? "Connected") : "Not connected" }
}
/// A switch that shows a spinner while its change is being made.
struct Switch: View {
    @Environment(Hub.self) private var hub
    let label: String; let key: String; let on: Bool; let set: (Bool) async -> Void
    var body: some View {
        HStack(spacing: 6) {
            if hub.working.contains(key) { ProgressView().controlSize(.small) }
            Toggle(label, isOn: Binding(get: { on }, set: { v in Task { await set(v) } })).labelsHidden().toggleStyle(.switch).controlSize(.small)
                .disabled(hub.working.contains(key)).accessibilityLabel(label)
        }
    }
}
/// The top of an agent's or account's page.
struct PageHeader<Trailing: View>: View {
    let icon: String; let name: String; let detail: String; let dot: Dot; let state: String
    @ViewBuilder var trailing: Trailing
    var body: some View {
        HStack(spacing: 14) {
            AppIcon(id: icon, name: name, size: 44)
            VStack(alignment: .leading, spacing: 3) {
                Text(name).font(.title2.bold())
                if !detail.isEmpty { Text(detail).foregroundStyle(.secondary).textSelection(.enabled) }
                HStack(spacing: 5) { dot; Text(state) }.font(.callout)
            }
            Spacer()
            trailing
        }
        .padding(.vertical, 4)
    }
}
/// Text the user may want elsewhere, with a button that copies it.
struct Copyable: View {
    let text: String
    @State private var copied = false
    var body: some View {
        HStack(alignment: .top) {
            Text(text).font(.callout.monospaced()).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button(copied ? "Copied" : "Copy") {
                NSPasteboard.general.clearContents(); NSPasteboard.general.setString(text, forType: .string)
                copied = true; Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
            }.controlSize(.small)
        }
    }
}
/// Something that stops a connection from working, with the button that fixes it.
struct Notice<Action: View>: View {
    let text: String
    @ViewBuilder var action: Action
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            Text(text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            Spacer()
            action
        }
        .padding(10).background(.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
    }
}
