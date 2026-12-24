import SwiftUI

/// Where each row of the picture touches a line.
private struct Ends: PreferenceKey {
    static let defaultValue: [String: Anchor<CGPoint>] = [:]
    static func reduce(value: inout [String: Anchor<CGPoint>], nextValue: () -> [String: Anchor<CGPoint>]) { value.merge(nextValue()) { $1 } }
}

/// The whole picture: agents on the left, the accounts their sub-agents run on at the right, and a line for each connection that works.
struct ConnectionsView: View {
    @Environment(Hub.self) private var hub
    @Binding var page: Page?

    private var agents: [Agent] { (hub.status?.agents ?? []).filter { $0.installed || $0.connected } }
    private var others: [Agent] { (hub.status?.agents ?? []).filter { !$0.installed && !$0.connected } }
    private var accounts: [Account] { hub.status?.accounts ?? [] }
    private var headline: String {
        let a = agents.filter(\.connected).count, n = accounts.filter(\.usable).count
        let left = a == 0 ? "No agent is connected" : a == 1 ? "1 agent is connected" : "\(a) agents are connected"
        return left + (n == 0 ? ", and no account is ready." : n == 1 ? ", and 1 account is ready." : ", and \(n) accounts are ready.")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text(headline).font(.title2.bold())
                notices
                HStack(alignment: .top, spacing: 0) {
                    agentColumn.frame(maxWidth: .infinity)
                    Color.clear.frame(width: 96, height: 1)
                    accountColumn.frame(maxWidth: .infinity)
                }
                .backgroundPreferenceValue(Ends.self) { ends in GeometryReader { g in lines(ends, g) } }
            }
            .padding(24).frame(maxWidth: 1100).frame(maxWidth: .infinity)
        }
        .navigationTitle("Connections")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { Task { await hub.refresh(force: true) } } label: {
                    if hub.working.contains("refresh") { ProgressView().controlSize(.small) } else { Label("Refresh", systemImage: "arrow.clockwise") }
                }.disabled(!hub.working.isEmpty).help("Look for agents and accounts again")
            }
        }
    }

    @ViewBuilder private var notices: some View {
        ForEach(hub.status?.engine?.drift ?? [], id: \.self) { Notice(text: $0) { EmptyView() } }
        let old = agents.filter { $0.state == "update" }
        if !old.isEmpty {
            Notice(text: "\(old.map(\.name).formatted()) \(old.count == 1 ? "is" : "are") connected with files from another version of SubHub, or a file is missing.") {
                Button("Update") { Task { for a in old { await hub.connect(a, on: true) } } }.disabled(!hub.working.isEmpty)
            }
        }
    }

    private var agentColumn: some View {
        VStack(alignment: .leading, spacing: 8) {
            Heading("Agents", "Turn one on to add the sub-agent.")
            ForEach(agents) { a in
                Card(icon: a.id, name: a.name, detail: a.state == "on" && a.last != nil ? "Used \(ago(a.last!.started))" : a.summary, dot: a.dot, open: { page = .agent(a.id) }) {
                    Switch(label: "Connect \(a.name)", key: "agent:" + a.id, on: a.connected) { await hub.connect(a, on: $0) }
                }
                .anchorPreference(key: Ends.self, value: .trailing) { ["agent:" + a.id: $0] }
            }
            if agents.isEmpty { Text("No supported agent was found on this Mac.").foregroundStyle(.secondary) }
            if !others.isEmpty {
                DisclosureGroup("Not on this Mac") {
                    Text(others.map(\.name).formatted()).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                }.font(.callout).padding(.top, 4)
            }
        }
    }
    private var accountColumn: some View {
        VStack(alignment: .leading, spacing: 8) {
            Heading("Accounts", "Sub-agents run on these, in this order.")
            ForEach(accounts) { s in
                Card(icon: s.provider, name: s.name, detail: s.mood == .good || s.mood == .untested ? s.email : s.summary, dot: s.mood.dot, used: s.on ? s.usage?.left.map { 1 - $0 / 100 } : nil, open: { page = .account(s.name) }) {
                    if s.on && s.needsSignIn { Button("Sign In") { hub.signIn([s.name]) }.controlSize(.small) }   // its switch is on its page
                    else { Switch(label: "Let agents use \(s.name)", key: "account:" + s.name, on: s.on) { await hub.turn(s, on: $0) } }
                }
                .anchorPreference(key: Ends.self, value: .leading) { ["account:" + s.name: $0] }
            }
            if accounts.isEmpty { Text("No account yet. Sign in to Claude Code, Codex, Cursor or Antigravity, or start Ollama.").foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
            ForEach(hub.status?.found ?? []) { f in
                Card(icon: "claude", name: f.email, detail: "Claude · \(f.label). Found here, not signed in", dot: Dot(symbol: "plus.circle", color: .secondary), open: nil) {
                    Button("Sign In") { hub.signIn(["claude", "--new", "--email", f.email]) }.controlSize(.small)
                }
            }
            AddAccountMenu().menuStyle(.borderlessButton).fixedSize().padding(.top, 4)
        }
    }

    /// Lines from every connected agent to SubHub, and on to every account that is ready. One in use right now is drawn stronger.
    @ViewBuilder private func lines(_ ends: [String: Anchor<CGPoint>], _ g: GeometryProxy) -> some View {
        let from = agents.filter(\.connected).compactMap { a in ends["agent:" + a.id].map { (g[$0], hub.running.contains { $0.from == a.id }) } }
        let to = accounts.filter(\.usable).compactMap { s in ends["account:" + s.name].map { (g[$0], hub.running.contains { $0.sub == s.name }) } }
        let ys = ends.values.map { g[$0].y }, hubPoint = CGPoint(x: g.size.width / 2, y: ys.isEmpty ? 60 : min((ys.min()! + ys.max()!) / 2, ys.min()! + 130))
        ZStack {
            ForEach(Array((from + to).enumerated()), id: \.offset) { _, end in
                Path { p in
                    let mid = (end.0.x + hubPoint.x) / 2
                    p.move(to: end.0); p.addCurve(to: hubPoint, control1: CGPoint(x: mid, y: end.0.y), control2: CGPoint(x: mid, y: hubPoint.y))
                }
                .stroke(end.1 ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary), style: StrokeStyle(lineWidth: end.1 ? 2.5 : 1.5, lineCap: .round))
            }
            Image(systemName: "point.3.filled.connected.trianglepath.dotted").font(.system(size: 17)).foregroundStyle(from.isEmpty || to.isEmpty ? AnyShapeStyle(.secondary) : AnyShapeStyle(.tint))
                .frame(width: 40, height: 40).background(Color(nsColor: .windowBackgroundColor), in: Circle())
                .overlay(Circle().strokeBorder(.separator)).position(hubPoint)
        }
        .accessibilityHidden(true)
    }
}

private struct Heading: View {
    let title: String; let text: String
    init(_ title: String, _ text: String) { self.title = title; self.text = text }
    var body: some View {
        VStack(alignment: .leading, spacing: 2) { Text(title).font(.headline); Text(text).font(.callout).foregroundStyle(.secondary) }.padding(.bottom, 2)
    }
}
/// One agent or account. The name opens its page.
private struct Card<Trailing: View>: View {
    let icon: String; let name: String; let detail: String; let dot: Dot
    /// Share of its tightest limit that is used, 0 to 1.
    var used: Double? = nil
    let open: (() -> Void)?
    @ViewBuilder var trailing: Trailing
    var body: some View {
        HStack(spacing: 10) {
            Button { open?() } label: {
                HStack(spacing: 10) {
                    AppIcon(id: icon, name: name)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(name).fontWeight(.medium).lineLimit(1)
                        HStack(spacing: 5) { dot; Text(detail).lineLimit(1).truncationMode(.middle) }.font(.caption).foregroundStyle(.secondary)
                        if let used { UsageBar(used: used).frame(maxWidth: 130).help("\(Int((used * 100).rounded()))% of its tightest limit is used") }
                    }
                    Spacer(minLength: 0)
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(open == nil).help(detail)
            trailing
        }
        .padding(10).background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.separator))
    }
}
struct UsageBar: View {
    let used: Double
    var body: some View {
        ProgressView(value: min(max(used, 0), 1)).progressViewStyle(.linear).controlSize(.small)
            .tint(used >= 0.85 ? .red : used >= 0.6 ? .orange : .green).accessibilityLabel("Used").accessibilityValue("\(Int((used * 100).rounded())) percent")
    }
}
