//
//  InboxWidget.swift
//  ContructWidgets
//
//  "What's new": the Hermes rooms with something for you, most pressing first.
//  Reads what InboxStore keeps on the device; it never fetches.
//

import SwiftUI
import WidgetKit

struct InboxEntry: TimelineEntry {
    let date: Date
    /// Nil: signed out.
    let items: [InboxItem]?

    static let sample = InboxEntry(date: Date(), items: [
        InboxItem(roomId: "", name: "Data", kind: .important, text: "Database backup failed twice",
                  ts: Date().timeIntervalSince1970 - 720, open: false),
        InboxItem(roomId: "", name: "Alfred", kind: .question, text: "Shall I book a table for Friday?",
                  ts: Date().timeIntervalSince1970 - 240, open: true),
        InboxItem(roomId: "", name: "Jane", kind: .update, text: "Your morning briefing is ready",
                  ts: Date().timeIntervalSince1970 - 2280, open: false),
    ])
}

struct InboxProvider: TimelineProvider {
    func placeholder(in context: Context) -> InboxEntry { .sample }

    func getSnapshot(in context: Context, completion: @escaping (InboxEntry) -> Void) {
        completion(context.isPreview ? .sample : InboxEntry(date: Date(), items: InboxStore.items()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<InboxEntry>) -> Void) {
        let now = Date()
        let items = InboxStore.items()
        guard let items, !items.isEmpty else {
            completion(Timeline(entries: [InboxEntry(date: now, items: items)], policy: .never))
            return
        }
        // The list only changes through a reload; the later entries just let
        // the ages ("4m") tick over.
        let minutes = Array(0..<15) + Array(stride(from: 15, to: 60, by: 5)) + Array(stride(from: 60, through: 720, by: 30))
        let entries = minutes.map { InboxEntry(date: now.addingTimeInterval(Double($0) * 60), items: items) }
        completion(Timeline(entries: entries, policy: .atEnd))
    }
}

// MARK: - Badge

private extension InboxItem.Kind {
    // The same discs and inks as .room-card-badge--* in room-list.css.
    var disc: Color {
        switch self {
        case .important: return Color(red: 1, green: 0.851, blue: 0.839)
        case .question: return Color(red: 0.816, green: 0.949, blue: 0.855)
        case .update: return Color(red: 0.886, green: 0.886, blue: 0.933)
        case .unread: return Color(red: 0.902, green: 0.902, blue: 0.933)
        }
    }

    var ink: Color {
        switch self {
        case .important: return Color(red: 0.753, green: 0.149, blue: 0.149)
        case .question: return Color(red: 0.067, green: 0.443, blue: 0.227)
        case .update, .unread: return Color(red: 0.333, green: 0.333, blue: 0.435)
        }
    }

    var label: String {
        switch self {
        case .important: return "Important"
        case .question: return "Has a question"
        case .update: return "Update"
        case .unread: return "Unread"
        }
    }
}

/// BADGE_ICON in RoomList.tsx, on the same 24-unit grid.
private struct BadgeGlyph: Shape {
    let kind: InboxItem.Kind

    func path(in rect: CGRect) -> Path {
        var p = Path()
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        func dot() { p.move(to: at(12, 19.5)); p.addLine(to: at(12, 19.51)) }
        switch kind {
        case .important:
            p.move(to: at(12, 4)); p.addLine(to: at(12, 13.5))
            dot()
        case .question:
            p.addArc(center: at(12, 8), radius: 4, startAngle: .degrees(180), endAngle: .degrees(60), clockwise: false)
            p.addCurve(to: at(12, 14), control1: at(12.7, 12.3), control2: at(12, 12.8))
            dot()
        case .update:
            p.move(to: at(5, 8.5)); p.addLine(to: at(19, 8.5))
            p.move(to: at(5, 15.5)); p.addLine(to: at(13, 15.5))
        case .unread:
            break
        }
        return p.applying(CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24))
    }
}

private struct Badge: View {
    let kind: InboxItem.Kind
    let size: CGFloat
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        // Tinted and clear home screens flatten colour to one tint, which would
        // swallow an icon on a disc of its own: dark disc, light icon there.
        let flat = mode != .fullColor
        let diameter = kind == .unread ? size * 0.55 : size
        let glyph = size * 0.68
        ZStack {
            Circle().fill(Color.black).frame(width: diameter + 5, height: diameter + 5)
            Circle().fill(flat && kind != .unread ? Color.white.opacity(0.25) : kind.disc)
                .frame(width: diameter, height: diameter)
            BadgeGlyph(kind: kind)
                .stroke(flat ? .white : kind.ink,
                        style: StrokeStyle(lineWidth: 3.2 * glyph / 24, lineCap: .round, lineJoin: .round))
                .frame(width: glyph, height: glyph)
        }
        .frame(width: size, height: size)
    }
}

private struct RoomTile: View {
    let item: InboxItem
    let size: CGFloat
    let badge: CGFloat

    var body: some View {
        Group {
            if let image = AvatarCache.image(for: item.roomId) {
                Image(uiImage: image).resizable().widgetAccentedRenderingMode(.fullColor).scaledToFill()
            } else {
                ZStack {
                    Color(red: 0.133, green: 0.133, blue: 0.157)
                    Text(item.name.prefix(1).uppercased())
                        .font(.system(size: size * 0.42, weight: .semibold))
                        .foregroundStyle(Color(white: 0.62))
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.27, style: .continuous))
        .overlay(alignment: .topTrailing) {
            Badge(kind: item.kind, size: badge).offset(x: badge * 0.24, y: -badge * 0.24)
        }
        .accessibilityLabel(item.kind.label)
    }
}

// MARK: - Layouts

private let quiet = Color(white: 0.64)
private let faint = Color(white: 0.46)

private func age(of item: InboxItem, at date: Date) -> String {
    let minutes = max(0, Int(date.timeIntervalSince1970 - item.ts) / 60)
    if minutes < 1 { return "now" }
    if minutes < 60 { return "\(minutes)m" }
    if minutes < 24 * 60 { return "\(minutes / 60)h" }
    return "\(minutes / (24 * 60))d"
}

private struct InboxRow: View {
    let item: InboxItem
    let date: Date

    var body: some View {
        HStack(spacing: 12) {
            RoomTile(item: item, size: 34, badge: 17)
            VStack(alignment: .leading, spacing: 1) {
                HStack(alignment: .firstTextBaseline) {
                    Text(item.name).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(.white)
                    Spacer(minLength: 6)
                    Text(age(of: item, at: date)).font(.system(size: 11.5)).foregroundStyle(faint)
                }
                Text(item.text).font(.system(size: 12.5)).foregroundStyle(quiet)
            }
            .lineLimit(1)
        }
    }
}

private struct InboxView: View {
    let entry: InboxEntry
    @Environment(\.widgetFamily) private var family

    private static let rows = 3

    var body: some View {
        if let items = entry.items, let first = items.first {
            if family == .systemSmall {
                small(first, more: items.count - 1).widgetURL(roomDeepLink(first.roomId))
            } else {
                medium(items)
            }
        } else if entry.items != nil {
            note("checkmark", "All caught up")
        } else {
            note("person.crop.circle", "Open Construct to get started")
        }
    }

    private func small(_ item: InboxItem, more: Int) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top) {
                RoomTile(item: item, size: 40, badge: 20)
                Spacer()
                Text(age(of: item, at: entry.date)).font(.system(size: 11.5)).foregroundStyle(faint)
            }
            Text(item.name).font(.system(size: 14, weight: .semibold)).foregroundStyle(.white)
                .lineLimit(1).padding(.top, 10)
            Text(item.text).font(.system(size: 12.5)).foregroundStyle(quiet)
                .lineLimit(2).padding(.top, 2)
            Spacer(minLength: 0)
            if more > 0 { Text("+\(more) more").font(.system(size: 11.5)).foregroundStyle(faint) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func medium(_ items: [InboxItem]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.prefix(Self.rows).enumerated()), id: \.offset) { i, item in
                if i > 0 { Spacer(minLength: 4) }
                if let url = roomDeepLink(item.roomId) {
                    Link(destination: url) { InboxRow(item: item, date: entry.date) }
                } else {
                    InboxRow(item: item, date: entry.date)
                }
            }
            if items.count < Self.rows { Spacer(minLength: 0) }
        }
        .padding(.top, 2)
    }

    private func note(_ symbol: String, _ text: String) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol).font(.system(size: 20, weight: .medium)).foregroundStyle(.white)
            Text(text).font(.footnote).foregroundStyle(quiet).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct InboxWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: InboxStore.widgetKind, provider: InboxProvider()) { entry in
            InboxView(entry: entry)
                .environment(\.colorScheme, .dark)
                .containerBackground(.black, for: .widget)
        }
        .configurationDisplayName("What's new")
        .description("Rooms with something for you, most important first.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

#Preview(as: .systemMedium) { InboxWidget() } timeline: {
    InboxEntry.sample
    InboxEntry(date: .now, items: [])
}
