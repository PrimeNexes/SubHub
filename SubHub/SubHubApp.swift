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
            case .loading:
                VStack(spacing: 14) { Logo(size: 72); ProgressView("Looking at your accounts…").controlSize(.small) }.frame(maxWidth: .infinity, maxHeight: .infinity)
            case .missing: SetupView(old: nil)
            case .outdated(let v): SetupView(old: v)
            case .broken(let why):
                ContentUnavailableView {
                    Label("SubHub didn't answer", systemImage: "exclamationmark.triangle")
                } description: { Text(why.isEmpty ? "The subhub command gave no answer." : why).textSelection(.enabled) } actions: {
                    if hub.working.isEmpty {
                        Button("Try Again") { Task { await hub.refresh(force: true) } }
                        if hub.pc == nil { Button("Install Again") { Task { await hub.install() } } } else { Button("Show This Mac") { hub.use(nil) } }
                    } else { ProgressView().controlSize(.small) }
                }
            case .ready:
                NavigationSplitView { Sidebar(page: $page).navigationSplitViewColumnWidth(min: 210, ideal: 230, max: 300) } detail: {
                    detail.safeAreaInset(edge: .top, spacing: 0) {
                        if let why = hub.stale {
                            Notice(text: "This may be out of date. SubHub couldn't look at your accounts: \(why)") {
                                Button("Try Again") { Task { await hub.refresh(force: true) } }.disabled(hub.busy)
                            }.padding(12)
                        }
                    }
                }
            }
        }
        .tells { !SettingsView.keys.contains($0) }
        .toolbar { ToolbarItem(placement: .navigation) { PCMenu() } }
        .task { await hub.follow() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            if hub.phase != .loading, !hub.busy, hub.looking == 0 { Task { await hub.refresh() } }
        }
    }

    @ViewBuilder private var detail: some View {
        switch page ?? .connections {
        case .connections: ConnectionsView(page: $page)
        case .activity: ActivityView()
        case .agent(let id):
            if let a = hub.status?.agents.first(where: { $0.id == id }) { AgentView(agent: a).id(id) } else { ConnectionsView(page: $page) }
        case .account(let name):
            if let s = hub.status?.subs.first(where: { $0.name == name }) { AccountView(account: s, page: $page).id("\(hub.pc ?? "")|\(name)") } else { ConnectionsView(page: $page) }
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
                    .disabled(hub.busy).padding(10)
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
            Logo(size: 80).padding(.leading, -8)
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

/// Which PC the window shows, and a way to add one.
struct PCMenu: View {
    @Environment(Hub.self) private var hub
    @State private var adding = false
    @State private var name = ""
    @State private var host = ""
    var body: some View {
        Menu {
            Picker("Show", selection: Binding(get: { hub.pc }, set: { hub.use($0) })) {
                Text("This Mac").tag(String?.none)
                ForEach(hub.pcs, id: \.self) { Text($0).tag(String?.some($0)) }
            }.pickerStyle(.inline)
            Divider()
            Button("Add a PC…") { name = ""; host = ""; adding = true }
        } label: { Label(hub.pc ?? "This Mac", systemImage: "desktopcomputer").labelStyle(.titleAndIcon) }
            .disabled(hub.busy || hub.phase == .missing)
            .help("Which computer this window shows")
            .alert("Add a PC", isPresented: $adding) {
                TextField("Name, such as laptop", text: $name)
                TextField("SSH address, such as me@laptop.local", text: $host)
                Button("Add") { hub.addPC(name.trimmed, host.trimmed) }.disabled(name.trimmed.isEmpty || host.trimmed.isEmpty)
                Button("Cancel", role: .cancel) {}
            } message: { Text("SubHub reaches it over SSH, so SSH has to be on there and SubHub installed. This opens Terminal.") }
    }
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

/// SubHub's own icon.
struct Logo: View {
    let size: CGFloat
    var body: some View { Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: size, height: size).accessibilityHidden(true) }
}
/// Shows what a change had to say in the window it was made in.
private struct Tells: ViewModifier {
    @Environment(Hub.self) private var hub
    let mine: (String) -> Bool
    func body(content: Content) -> some View {
        content.alert("SubHub", isPresented: Binding(get: { hub.message.map { mine($0.key) } ?? false }, set: { if !$0 { hub.message = nil } })) { Button("OK") {} } message: { Text(hub.message?.text ?? "") }
    }
}
extension View { func tells(_ mine: @escaping (String) -> Bool) -> some View { modifier(Tells(mine: mine)) } }
/// The app's own icon when it's on this Mac, else its first letter.
struct AppIcon: View {
    let id: String; let name: String; var size: CGFloat = 28
    private static let apps = [
        "claude": ["Claude"], "codex": ["Codex", "ChatGPT"], "cursor": ["Cursor"], "gemini": ["Antigravity", "Antigravity IDE"], "ollama": ["Ollama"],
        "copilot": ["Visual Studio Code"], "kiro": ["Kiro"], "goose": ["Goose"], "devin": ["Devin", "Windsurf"], "shared": ["Zed", "Warp"], "opencode": ["OpenCode"], "droid": ["Factory"],
    ]
    private static let tints: [String: Color] = ["claude": .orange, "codex": .teal, "cursor": .indigo, "gemini": .blue, "opencode": .brown, "copilot": .purple, "kiro": .purple, "goose": .cyan, "devin": .mint, "droid": .orange, "qwen": .indigo, "gemini-cli": .blue, "kilo": .yellow, "junie": .pink, "auggie": .green]
    /// Looked up once: a page draws these many times.
    @MainActor private static var known: [String: NSImage?] = [:]
    private var image: NSImage? {
        if let seen = Self.known[id] { return seen }
        let app = (Self.apps[id] ?? []).flatMap { ["/Applications/\($0).app", home + "/Applications/\($0).app"] }.first { FileManager.default.fileExists(atPath: $0) }
        let image = app.map { NSWorkspace.shared.icon(forFile: $0) }; Self.known.updateValue(image, forKey: id); return image
    }
    var body: some View {
        if let image { Image(nsImage: image).resizable().frame(width: size, height: size) }
        else {
            Text(name.prefix(1).uppercased()).font(.system(size: size * 0.5, weight: .bold, design: .rounded)).foregroundStyle(.white)
                .frame(width: size * 0.84, height: size * 0.84).background((Self.tints[id] ?? .gray).gradient, in: RoundedRectangle(cornerRadius: size * 0.2, style: .continuous))
                .frame(width: size, height: size)   // app icons have a margin of their own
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
/// A switch that stays where it was put while its change is made, with a spinner when that takes long.
struct Switch: View {
    @Environment(Hub.self) private var hub
    let label: String; let key: String; let on: Bool; let set: (Bool) async -> Void
    @State private var wanted: Bool?
    @State private var slow = false
    var body: some View {
        let busy = hub.working.contains(key)
        HStack(spacing: 6) {
            if slow { ProgressView().controlSize(.small) }
            Toggle(label, isOn: Binding(get: { wanted ?? on }, set: { v in wanted = v; Task { await set(v); wanted = nil } })).labelsHidden().toggleStyle(.switch).controlSize(.small)
                .disabled(busy).accessibilityLabel(label)
        }
        .task(id: busy) { slow = false; if busy { try? await Task.sleep(for: .seconds(0.4)); slow = !Task.isCancelled } }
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
