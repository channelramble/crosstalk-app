import SwiftUI

/// An agent's words on a small screen: paragraphs, headings, lists and code. What needs room (tables, pictures) is said
/// in a line each.
struct Words: View {
    private let parts: [Part]
    init(_ text: String) { parts = Part.read(text) }

    enum Part: Equatable {
        case text(String), heading(String), code(String)
        case item(String, mark: String, depth: Int)

        static func read(_ text: String) -> [Part] {
            var parts: [Part] = [], paragraph: [String] = [], code: [String]?
            func end() {
                if !paragraph.isEmpty { parts.append(.text(paragraph.joined(separator: "\n"))) }
                paragraph = []
            }
            for line in text.components(separatedBy: "\n") {
                let bare = line.trimmingCharacters(in: .whitespaces)
                if bare.hasPrefix("```") || bare.hasPrefix("~~~") {
                    if let block = code {
                        parts.append(.code(block.joined(separator: "\n")))
                        code = nil
                    } else { end(); code = [] }
                    continue
                }
                if code != nil { code!.append(line); continue }
                if bare.isEmpty { end(); continue }
                if let head = bare.wholeMatch(of: /#{1,6}\s+(.+?)\s*#*/) { end(); parts.append(.heading(String(head.1))); continue }
                if bare.wholeMatch(of: /([-*_])(\s*\1){2,}/) != nil { end(); continue }
                if let item = line.wholeMatch(of: /(\s*)([-*+]|\d{1,3}[.)])\s+(.+)/) {
                    end()
                    let box = String(item.3).replacing(/^\[ \]\s+/, with: "☐ ").replacing(/^\[[xX]\]\s+/, with: "☑ ")
                    parts.append(.item(box, mark: item.2.first!.isNumber ? String(item.2) : "•", depth: min(2, item.1.count / 2)))
                    continue
                }
                if bare.hasPrefix("|") {
                    end()
                    // The line under a table's heads has no words.
                    if bare.contains(where: { $0.isLetter || $0.isNumber }) {
                        parts.append(.text(bare.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " · ")))
                    }
                    continue
                }
                paragraph.append(bare.replacing(/^>\s?/, with: "").replacing(/!\[([^\]]*)\]\([^)]*\)/) { "🖼 " + ($0.1.isEmpty ? "Picture" : $0.1) })
            }
            if let code { parts.append(.code(code.joined(separator: "\n"))) }
            end()
            return parts
        }
    }

    /// Bold, italics and `code` inside a line. A link is only its words: a watch has nowhere to open it.
    static func inline(_ text: String) -> AttributedString {
        guard var styled = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else { return AttributedString(text) }
        for run in styled.runs {
            if run.link != nil {
                styled[run.range].link = nil
                styled[run.range].foregroundColor = Look.accent
            }
            if run.inlinePresentationIntent?.contains(.code) == true { styled[run.range].foregroundColor = Look.ink2 }
        }
        return styled
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                switch part {
                case .text(let text): Text(Self.inline(text))
                case .heading(let text): Text(Self.inline(text)).font(.headline).padding(.top, 2).accessibilityAddTraits(.isHeader)
                case .item(let text, let mark, let depth):
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(mark).foregroundStyle(Look.ink3)
                        Text(Self.inline(text))
                    }
                    .padding(.leading, CGFloat(depth) * 8)
                case .code(let text): CodeBlock(text)
                }
            }
        }
        .font(.body)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct CodeBlock: View {
    private let text: String
    /// An option stays whole: a line may end at a space, never after its hyphens.
    init(_ text: String) { self.text = text.replacingOccurrences(of: "-", with: "-\u{2060}") }
    var body: some View {
        Text(text).font(.system(.footnote, design: .monospaced)).foregroundStyle(Look.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 8).padding(.vertical, 6)
            .background(Look.code, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}
