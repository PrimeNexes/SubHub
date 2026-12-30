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
                .overlayPreferenceValue(Ends.self) { ends in GeometryReader { g in middle.position(center(ends, g)) } }
            }
            .padding(24).frame(maxWidth: 1100).frame(maxWidth: .infinity)
        }
        .navigationTitle("Connections")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { Task { await hub.refresh(force: true) } } label: {
                    if hub.working.contains("refresh") { ProgressView().controlSize(.small) } else { Label("Refresh", systemImage: "arrow.clockwise") }
                }.disabled(hub.busy).help("Look for agents and accounts again")
            }
        }
    }

    @ViewBuilder private var notices: some View {
        ForEach(hub.status?.engine?.drift ?? [], id: \.self) { Notice(text: $0) { EmptyView() } }
        let old = agents.filter { $0.state == "update" }
        if !old.isEmpty {
            Notice(text: "\(old.map(\.name).formatted()) \(old.count == 1 ? "is" : "are") connected with files from another version of SubHub, or a file is missing.") {
                Button("Update") { Task { for a in old { await hub.connect(a, on: true) } } }.disabled(hub.busy)
            }
        }
    }

    private var agentColumn: some View {
        let _ = hub.now   // "Used 2m ago" grows old
        return VStack(alignment: .leading, spacing: 8) {
            Heading("Agents", "Turn one on to add the sub-agent.")
            ForEach(agents) { a in
                Card(icon: a.id, name: a.name, detail: a.state == "on" && a.last != nil ? "Used \(short(a.last!.started))" : a.summary, dot: a.dot, dim: !a.connected, help: a.summary, open: { page = .agent(a.id) }) {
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
                Card(icon: s.provider, name: s.name, detail: s.mood == .good || s.mood == .untested ? s.email : s.summary, dot: s.mood.dot, limit: s.on ? s.usage?.tightest : nil, dim: !s.on, help: "\(s.email), \(s.summary)", open: { page = .account(s.name) }) {
                    if s.on && s.needsSignIn { Button("Sign In") { hub.signIn([s.name]) }.controlSize(.small) }   // its switch is on its page
                    else { Switch(label: "Let agents use \(s.name)", key: "account:" + s.name, on: s.on) { await hub.turn(s, on: $0) } }
                }
                .anchorPreference(key: Ends.self, value: .leading) { ["account:" + s.name: $0] }
            }
            if accounts.isEmpty { Text("No account yet. Sign in to Claude Code, Codex, Cursor or Antigravity, or start Ollama.").foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
            ForEach(hub.status?.found ?? []) { f in
                Card(icon: "claude", name: f.email, detail: "Claude · \(f.label). Found here, not signed in", dot: Dot(symbol: "plus.circle", color: .secondary), help: "Found on this Mac, not signed in", open: nil) {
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
        let hubPoint = center(ends, g)
        ZStack {
            ForEach(Array((from + to).enumerated()), id: \.offset) { _, end in
                Path { p in
                    let mid = (end.0.x + hubPoint.x) / 2
                    p.move(to: end.0); p.addCurve(to: hubPoint, control1: CGPoint(x: mid, y: end.0.y), control2: CGPoint(x: mid, y: hubPoint.y))
                }
                .stroke(end.1 ? AnyShapeStyle(.tint) : AnyShapeStyle(.tint.opacity(0.35)), style: StrokeStyle(lineWidth: end.1 ? 3 : 1.5, lineCap: .round))
            }
        }
        .accessibilityHidden(true)
    }
    /// Where the lines meet: between the columns, and near the top when they are long.
    private func center(_ ends: [String: Anchor<CGPoint>], _ g: GeometryProxy) -> CGPoint {
        let ys = ends.values.map { g[$0].y }
        return CGPoint(x: g.size.width / 2, y: ys.isEmpty ? 60 : min((ys.min()! + ys.max()!) / 2, ys.min()! + 130))
    }
    /// SubHub itself. While sub-agents run it says how many, and opens them.
    private var middle: some View {
        Logo(size: 56).overlay(alignment: .bottom) {
            if !hub.running.isEmpty {
                Button { page = .activity } label: {
                    Text("\(hub.running.count) running").font(.caption.weight(.medium)).monospacedDigit().foregroundStyle(.white).fixedSize()
                        .padding(.horizontal, 8).padding(.vertical, 3).background(.tint, in: Capsule())
                }.buttonStyle(.plain).help("See what they are doing").offset(y: 20)
            }
        }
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
    /// The limit it reaches first.
    var limit: UsageWindow? = nil
    /// Not in use: its icon loses its colour.
    var dim = false
    /// All of its state in words: the dot alone doesn't tell what it means.
    let help: String
    let open: (() -> Void)?
    @ViewBuilder var trailing: Trailing
    @State private var hovering = false
    var body: some View {
        HStack(spacing: 10) {
            Group {   // nothing to open: no button, which a keyboard or VoiceOver would stop at
                if let open { Button(action: open) { info }.buttonStyle(.plain).accessibilityLabel("\(name), \(help)") } else { info.accessibilityElement(children: .ignore).accessibilityLabel("\(name), \(help)") }
            }.help(help)
            trailing
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .background(hovering ? AnyShapeStyle(.quaternary.opacity(0.6)) : AnyShapeStyle(.clear), in: shape).background(Color(nsColor: .controlBackgroundColor), in: shape)
        .overlay(shape.strokeBorder(.separator)).onHover { hovering = $0 && open != nil }
    }
    private var info: some View {
        HStack(spacing: 10) {
            AppIcon(id: icon, name: name, size: 32).saturation(dim ? 0 : 1).opacity(dim ? 0.55 : 1)
            VStack(alignment: .leading, spacing: 3) {
                Text(name).fontWeight(.medium).lineLimit(name.contains("@") ? 1 : 2).truncationMode(.middle).multilineTextAlignment(.leading)
                HStack(spacing: 5) { dot; Text(detail).lineLimit(detail.contains("@") ? 1 : 2).truncationMode(.middle).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true) }.font(.caption).foregroundStyle(.secondary)
                if let limit {
                    ViewThatFits(in: .horizontal) { used(limit, "\(limit.name): "); used(limit, "") }.help("\(limit.name) is the limit it reaches first.")
                }
            }
            Spacer(minLength: 0)
        }.contentShape(Rectangle())
    }
    private func used(_ w: UsageWindow, _ name: String) -> some View {
        HStack(spacing: 7) {
            UsageBar(used: w.used / 100).frame(minWidth: 40, maxWidth: 90)
            Text("\(name)\(Int(w.used.rounded()))% used").font(.caption).monospacedDigit().foregroundStyle(.secondary).lineLimit(1).fixedSize()
        }
    }
    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: 12, style: .continuous) }
}
/// How full a limit is, 0 to 1: green, then orange, then red.
struct UsageBar: View {
    let used: Double
    var body: some View {
        Capsule().fill(.quaternary).frame(height: 5).overlay {
            GeometryReader { g in
                Capsule().fill((used >= 0.85 ? Color.red : used >= 0.6 ? .orange : .green).gradient).frame(width: used <= 0 ? 0 : max(5, g.size.width * min(used, 1)))
            }
        }
        .accessibilityElement().accessibilityLabel("Used").accessibilityValue("\(Int((used * 100).rounded())) percent")
    }
}
