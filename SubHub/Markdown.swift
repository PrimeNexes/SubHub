import SwiftUI

/// A sub-agent's answer the way people read it: headings, lists, quotes, code and emphasis, all in one text, so that it can be selected as a whole.
func markdown(_ source: String) -> AttributedString {
    let limit = 100_000, text = source.prefix(limit)   // drawing more than this takes seconds
    var out = AttributedString(), code = false
    for raw in text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init) {
        let line = raw.trimmed, indent = String(raw.prefix { $0 == " " || $0 == "\t" })
        if line.hasPrefix("```") || line.hasPrefix("~~~") { code.toggle(); continue }
        var a: AttributedString
        if code || line.hasPrefix("|") { a = AttributedString(raw); a.font = .callout.monospaced() }
        else if let m = line.wholeMatch(of: #/(#{1,6})\s+(.+)/#) { a = inline(String(m.2)); a.font = m.1.count == 1 ? .title2.bold() : m.1.count == 2 ? .title3.bold() : .headline }
        else if let m = line.wholeMatch(of: #/[-*+]\s+(?:\[([ xX])\]\s+)?(.+)/#) { a = AttributedString(indent + (m.1.map { $0 == " " ? "☐ " : "☑ " } ?? "•  ")) + inline(String(m.2)) }
        else if let m = line.wholeMatch(of: #/>\s?(.*)/#) { a = inline(String(m.1)); a.foregroundColor = .secondary }
        else { a = AttributedString(indent) + inline(line) }
        out += a + AttributedString("\n")
    }
    if source.count > limit { out += AttributedString("\n… There is more. Copy has all of it.") }
    return out
}
/// Bold, italic, `code` and web links in one line. Other links, such as to a file in the answer's own folder, stay text.
private func inline(_ s: String) -> AttributedString {
    guard var a = try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else { return AttributedString(s) }
    for r in a.runs where r.link != nil && !["http", "https"].contains(r.link?.scheme) { a[r.range].link = nil }
    return a
}
