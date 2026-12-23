//
//  InboxStore.swift
//
//  What the "What's new" widget shows: one entry per Hermes room with something
//  for you, wearing the badge its tile wears in the app (src/lib/roomNotice.ts).
//
//  Compiled into the app, the notification extensions and the widget:
//   * the app replaces the whole list whenever its room list changes,
//   * the service extension adds the message it's delivering,
//   * a "clear" push or a reply takes a room out again.
//

import Foundation
import WidgetKit

struct InboxItem: Codable, Hashable {
    enum Kind: String, Codable {
        case important, question, update, unread

        /// The app's order: important, question, update, then a plain dot.
        var rank: Int {
            switch self {
            case .important: return 3
            case .question: return 2
            case .update: return 1
            case .unread: return 0
            }
        }
    }

    var roomId: String
    var name: String
    var kind: Kind
    var text: String
    /// Seconds since 1970.
    var ts: Double
    /// A question asked outright: stands until you write in the room, read or not.
    var open: Bool
}

enum InboxStore {
    static let widgetKind = "ConstructInbox"
    private static let key = "construct.inbox"
    private static var defaults: UserDefaults? { UserDefaults(suiteName: "group.com.wunnle.construct") }

    /// Most pressing first, newest first within a kind. Nil until the app has
    /// signed in and written a list.
    static func items() -> [InboxItem]? {
        guard let data = defaults?.data(forKey: key),
              let items = try? JSONDecoder().decode([InboxItem].self, from: data) else { return nil }
        return items.sorted { ($0.kind.rank, $0.ts) > ($1.kind.rank, $1.ts) }
    }

    /// Nil forgets the list (signed out).
    static func replace(_ items: [InboxItem]?) {
        guard let items else {
            defaults?.removeObject(forKey: key)
            WidgetCenter.shared.reloadTimelines(ofKind: widgetKind)
            return
        }
        guard let data = try? JSONEncoder().encode(items), data != defaults?.data(forKey: key) else { return }
        defaults?.set(data, forKey: key)
        WidgetCenter.shared.reloadTimelines(ofKind: widgetKind)
    }

    /// A message arrived. A lesser one can't hide what the room already shows.
    static func add(_ item: InboxItem) {
        var items = items() ?? []
        if let i = items.firstIndex(where: { $0.roomId == item.roomId }) {
            if items[i].kind.rank > item.kind.rank { return }
            items.remove(at: i)
        }
        items.append(item)
        replace(items)
    }

    /// The room was read, or answered (which settles an open question too).
    static func remove(roomId: String, answered: Bool) {
        guard let items = items() else { return }
        replace(items.filter { $0.roomId != roomId || ($0.open && !answered) })
    }
}
