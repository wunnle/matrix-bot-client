import UIKit
import WebKit
import Capacitor
import ActivityKit
import Speech
import AVFoundation
import AppIntents
import UniformTypeIdentifiers
import Intents
import WidgetKit
import CryptoKit
import CoreSpotlight

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Must be in place before iOS delivers a notification action to a
        // cold-launched app; re-asserted on every activation once Capacitor's
        // push plugin has installed its own delegate.
        if #available(iOS 15.0, *) { NotificationActionRouter.shared.install() }
        // iOS may have launched the app just to deliver a visit.
        VisitLog.shared.resume()
        #if DEBUG
        // Reproduces a cold launch holding a stale credential: token posts are
        // refused until the web layer stores the real one via saveIntentConfig.
        if ProcessInfo.processInfo.arguments.contains("-JunkIntentSecret") {
            IntentConfig.defaults.set("junk", forKey: IntentConfig.secret)
        }
        #endif
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    /// Silent `content-available` pushes, which iOS delivers here even under the
    /// scene lifecycle, launching a terminated app in the background to do so.
    /// Two server pushes use this. "la-sync" lets a Live Activity the server
    /// push-started register its update token without the user opening the
    /// app. "clear" removes a room's notifications once it has been read on
    /// another device (clearSeenElsewhere in api/live-activity.js). Capacitor's
    /// push plugin never implements this method (message notifications reach it
    /// through the UNUserNotificationCenter delegate, and they carry no
    /// content-available), so anything else is just finished.
    func application(_ application: UIApplication,
                     didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        if userInfo["construct"] as? String == "clear", let roomId = userInfo["roomId"] as? String {
            InboxStore.remove(roomId: roomId, answered: false)
            let center = UNUserNotificationCenter.current()
            center.getDeliveredNotifications { delivered in
                let ids = delivered
                    .filter { $0.request.content.userInfo["roomId"] as? String == roomId }
                    .map { $0.request.identifier }
                center.removeDeliveredNotifications(withIdentifiers: ids)
                completionHandler(ids.isEmpty ? .noData : .newData)
            }
            return
        }
        guard userInfo["construct"] as? String == "la-sync", #available(iOS 16.2, *) else {
            completionHandler(.noData)
            return
        }
        Task { completionHandler(await backgroundSyncLiveActivities()) }
    }
}

/// Scene lifecycle. Apps built against the iOS 27 SDK trap at launch without
/// one (UIKit's "no scene lifecycle adoption" check). Under scenes UIKit stops
/// calling the app delegate's activation and URL methods, so they live here;
/// URLs and user activities are handed to Capacitor's ApplicationDelegateProxy
/// exactly as the app delegate used to, which is what feeds the App plugin's
/// appUrlOpen and getLaunchUrl.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        // A cold launch delivers its URL or activity here, not through the
        // openURLContexts / continue callbacks below.
        if let url = connectionOptions.urlContexts.first?.url {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
        }
        if let activity = connectionOptions.userActivities.first {
            if openSearchResult(activity) { return }
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: activity) { _ in }
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        guard let url = URLContexts.first?.url else { return }
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        if openSearchResult(userActivity) { return }
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: userActivity) { _ in }
    }

    /// A room picked in the system search arrives as an activity. Hand it on as
    /// the same link a notification tap uses, so cold and warm launches both
    /// take the path that already works.
    private func openSearchResult(_ activity: NSUserActivity) -> Bool {
        guard let url = RoomSearchIndex.url(for: activity) else { return false }
        return ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        // Capacitor's push plugin claims the notification delegate when it
        // loads; take it back (chaining to it) so Reply keeps working.
        if #available(iOS 15.0, *) { NotificationActionRouter.shared.install() }
        // Register Live Activity tokens: drop ones dismissed while the app was
        // away, adopt activities the server started meanwhile, retry anything
        // the server refused, and (re)post the push-to-start token.
        if #available(iOS 16.2, *) { syncLiveActivityRegistrations() }
        // Visits that couldn't reach the Pi when they happened.
        VisitLog.shared.flush()
        // The home-screen boards have no push: opening the app is the one
        // reliable moment to fetch them besides iOS's own reload budget.
        WidgetCenter.shared.reloadTimelines(ofKind: "ContructWidgets")
        #if DEBUG
        if #available(iOS 16.2, *) { startLiveActivityDemoOnce() }
        #endif
        // Hide the assistant/"language" bar on iPad + Mac (and the blank software
        // keyboard on Mac). No-op on iPhone.
        if #available(iOS 14.0, *) { configureWebKeyboardOnce() }
        reportMacAppActive(true, in: scene)
    }

    func sceneWillResignActive(_ scene: UIScene) {
        reportMacAppActive(false, in: scene)
    }

    /// On a Mac, minimising the window or switching apps doesn't hide the page,
    /// so presence kept reporting the room as being read and the gateway kept
    /// it quiet. Tell the page directly (src/lib/presence.ts listens).
    private func reportMacAppActive(_ active: Bool, in scene: UIScene) {
        guard ProcessInfo.processInfo.isiOSAppOnMac,
              let vc = (scene as? UIWindowScene)?.windows.first?.rootViewController as? CAPBridgeViewController
        else { return }
        if active, let webView = vc.webView { resetGestures(in: webView) }
        vc.webView?.evaluateJavaScript(
            "window.dispatchEvent(new CustomEvent('construct:app-active', { detail: \(active) }))")
    }

    /// Clicking a link opens the default browser mid-click, so the window loses
    /// focus before WebKit's tap recognizers see the click end. One left
    /// stuck in progress kept the page ignoring every later click. Turning each
    /// recognizer off and on cancels whatever it was tracking.
    private func resetGestures(in view: UIView) {
        for recognizer in view.gestureRecognizers ?? [] where recognizer.isEnabled {
            recognizer.isEnabled = false
            recognizer.isEnabled = true
        }
        for subview in view.subviews { resetGestures(in: subview) }
    }
}

// MARK: - Notification reply

/// Inline "Reply" on push notifications, handled natively so it works with the
/// app not running — the webview (and Capacitor's JS bridge) may not exist when
/// a notification action fires.
///
/// Capacitor's PushNotificationsHandler also wants to be the notification centre
/// delegate, so this installs itself in front and forwards everything it doesn't
/// consume, leaving the plugin's `pushNotificationActionPerformed` events intact.
@available(iOS 15.0, *)
final class NotificationActionRouter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationActionRouter()

    static let categoryId = "MESSAGE"   // must match `category` in api/matrix-push.js
    static let replyActionId = "REPLY"

    private weak var chained: UNUserNotificationCenterDelegate?

    /// Idempotent, and safe to call repeatedly: Capacitor assigns its own
    /// delegate when the plugin loads (after `didFinishLaunching`), so this is
    /// called again on `didBecomeActive` to move back in front and pick the
    /// plugin up as the chained delegate.
    func install() {
        let center = UNUserNotificationCenter.current()
        if !(center.delegate is NotificationActionRouter) {
            chained = center.delegate
            center.delegate = self
        }
        let reply = UNTextInputNotificationAction(
            identifier: Self.replyActionId,
            title: "Reply",
            options: [],                       // no .foreground — stay out of the app
            textInputButtonTitle: "Send",
            textInputPlaceholder: "Message…"
        )
        center.setNotificationCategories([
            UNNotificationCategory(identifier: Self.categoryId,
                                   actions: [reply],
                                   intentIdentifiers: [],
                                   options: [])
        ])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           let room = response.notification.request.content.userInfo["roomId"] as? String,
           !room.isEmpty {
            var allowed = CharacterSet.urlQueryAllowed
            allowed.remove(charactersIn: "&+=?")
            guard let encoded = room.addingPercentEncoding(withAllowedCharacters: allowed),
                  let url = URL(string: "construct://room?room=\(encoded)") else {
                forward(center, didReceive: response, completionHandler: completionHandler)
                return
            }
            Task { @MainActor in
                UIApplication.shared.open(url)
                self.forward(center, didReceive: response, completionHandler: completionHandler)
            }
            return
        }

        guard response.actionIdentifier == Self.replyActionId,
              let textResponse = response as? UNTextInputNotificationResponse else {
            forward(center, didReceive: response, completionHandler: completionHandler)
            return
        }

        let info = response.notification.request.content.userInfo
        let room = info["roomId"] as? String
        // Set when the message was in a thread (threadIdOf in api/_push.js).
        let threadId = info["threadId"] as? String
        let text = textResponse.userText

        // The action handler gets a limited window; keep the app alive across
        // the send so a backgrounded reply isn't cut off mid-request.
        var bgTask: UIBackgroundTaskIdentifier = .invalid
        bgTask = UIApplication.shared.beginBackgroundTask(withName: "notification-reply") {
            UIApplication.shared.endBackgroundTask(bgTask)
            bgTask = .invalid
        }

        Task {
            await Self.sendReply(text: text, room: room, threadId: threadId)
            if bgTask != .invalid { UIApplication.shared.endBackgroundTask(bgTask) }
            await MainActor.run {
                self.forward(center, didReceive: response, completionHandler: completionHandler)
            }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // The Lobby voice overlay is waiting on this very message (thread-id
        // is the room, api/_push.js).
        let room = notification.request.content.threadIdentifier
        if MainActor.assumeIsolated({ LobbyVoice.takePush(room: room) }) {
            completionHandler([])
            return
        }
        // On a Mac the app counts as "in the foreground" whenever its window is
        // open, even behind other apps, and the default here (the Capacitor
        // plugin's, with no presentationOptions set) is to show nothing. So
        // every push that arrived while Construct was open somewhere on screen
        // vanished. The gateway already skips the push when you're actually
        // reading the room here (api/_push.js), so whatever arrives should show.
        // The iPhone keeps the old behaviour: foreground there means you're
        // looking at the app, which toasts other rooms itself.
        if ProcessInfo.processInfo.isiOSAppOnMac {
            completionHandler([.banner, .list, .sound])
            return
        }
        guard let chained,
              chained.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:))) else {
            completionHandler([])
            return
        }
        chained.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: completionHandler)
    }

    private func forward(_ center: UNUserNotificationCenter,
                         didReceive response: UNNotificationResponse,
                         completionHandler: @escaping () -> Void) {
        guard let chained,
              chained.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:didReceive:withCompletionHandler:))) else {
            completionHandler()
            return
        }
        chained.userNotificationCenter?(center, didReceive: response, withCompletionHandler: completionHandler)
    }

    /// Same route the Shortcut path uses — `IntentConfig` values the app
    /// persisted to UserDefaults, posted with the intent secret.
    private static func sendReply(text: String, room: String?, threadId: String?) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let d = IntentConfig.defaults
        // Only set once the app has run; a reply before first launch is dropped.
        guard let secret = d.string(forKey: IntentConfig.secret), !secret.isEmpty else { return }
        let target = room ?? d.string(forKey: IntentConfig.room) ?? "!DpRWqhWOHJAxyvjOGI:matrix.org"
        // A thread only exists in its own room, never in the default one.
        await sendRoomText(room: target, text: trimmed, source: "notification",
                           threadId: room == nil ? nil : threadId, secret: secret)
        InboxStore.remove(roomId: target, answered: true)
    }
}

// MARK: - App Intents

/// App-side twin of the widget extension's ListenIntent (same type name =
/// same action identifier). The control launches the app because this copy
/// exists in the app's AppIntents metadata; perform() then runs here and
/// re-enters the normal deep-link path (appUrlOpen → navigate → dictate).
@available(iOS 16.0, *)
struct ListenIntent: AppIntent {
    static let title: LocalizedStringResource = "Listen"
    static let description = IntentDescription("Open Construct and start dictating a message.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        if let url = URL(string: "construct://listen?room=%21DpRWqhWOHJAxyvjOGI%3Amatrix.org") {
            await UIApplication.shared.open(url)
        }
        return .result()
    }
}

/// Web-keyboard tweaks for the larger-screen idioms, applied by swizzling
/// WebKit's private content view once. iPhone is left completely untouched.
///
/// - iPad (and Mac): drop the `inputAccessoryView` — the assistant/"language"
///   bar that otherwise floats over the composer with a hardware keyboard.
///   Native apps like Messages hide it too.
/// - Mac only: also replace `inputView` with an empty zero-size view, so the
///   blank software keyboard (useless with no touch input) collapses. The
///   hardware keyboard still types.
private var didConfigureWebKeyboard = false
private var didObserveLiveActivityStarts = false
@available(iOS 14.0, *)
private func configureWebKeyboardOnce() {
    guard !didConfigureWebKeyboard, let cls = NSClassFromString("WKContentView") else { return }
    let isMac = ProcessInfo.processInfo.isiOSAppOnMac
    let isPad = UIDevice.current.userInterfaceIdiom == .pad
    guard isPad || isMac else { return }   // iPhone unaffected
    didConfigureWebKeyboard = true

    // On iPad this must be nil: any accessory view, even an empty one, makes
    // iPadOS draw the split keyboard's background across the gap between its
    // halves, hiding the chat. The shortcuts bar stays away because the
    // inputAssistantItem is emptied below. The Mac keeps the empty view.
    let macAccessory = isMac ? UIView(frame: .zero) : nil
    let accessoryBlock: @convention(block) (AnyObject) -> UIView? = { _ in macAccessory }
    let accessorySel = NSSelectorFromString("inputAccessoryView")
    if let m = class_getInstanceMethod(cls, accessorySel) {
        method_setImplementation(m, imp_implementationWithBlock(accessoryBlock))
    } else {
        class_addMethod(cls, accessorySel, imp_implementationWithBlock(accessoryBlock), "@@:")
    }

    // The iPad hardware-keyboard shortcuts bar (undo/redo + the language
    // selector) is the `inputAssistantItem`, repopulated on later input
    // sessions — so the accessory swizzle alone let it come back after the first
    // focus. Empty its button groups on every fetch to keep it hidden.
    let assistantSel = NSSelectorFromString("inputAssistantItem")
    if let m = class_getInstanceMethod(cls, assistantSel) {
        typealias AssistantGetter = @convention(c) (AnyObject, Selector) -> UITextInputAssistantItem
        let original = unsafeBitCast(method_getImplementation(m), to: AssistantGetter.self)
        let assistantBlock: @convention(block) (AnyObject) -> UITextInputAssistantItem = { receiver in
            let item = original(receiver, assistantSel)
            item.leadingBarButtonGroups = []
            item.trailingBarButtonGroups = []
            return item
        }
        method_setImplementation(m, imp_implementationWithBlock(assistantBlock))
    }

    if isMac {
        let emptyInputView = UIView(frame: .zero)
        let inputBlock: @convention(block) (AnyObject) -> UIView? = { _ in emptyInputView }
        let inputSel = NSSelectorFromString("inputView")
        if let m = class_getInstanceMethod(cls, inputSel) {
            method_setImplementation(m, imp_implementationWithBlock(inputBlock))
        } else {
            class_addMethod(cls, inputSel, imp_implementationWithBlock(inputBlock), "@@:")
        }
    }
}

/// Config the app writes for background intents to read (they run without the
/// webview, so they can't reach import.meta.env). Persisted in the shared App
/// Group suite so extensions in their own processes (e.g. the notification
/// content extension) can read the secret too, not just the app process.
enum IntentConfig {
    static let appGroup = "group.com.wunnle.construct"
    static let secret = "construct.intentSecret"
    static let apiBase = "construct.apiBase"
    static let room = "construct.defaultRoom"
    // The signed-in account's homeserver base URL and user id (BEN-376).
    static let homeserver = "construct.homeserver"
    static let userId = "construct.userId"
    // The account's Matrix access token, for sending straight to its homeserver.
    // `secret` is only for Construct's /api and may be a Pi-minted device
    // token that the homeserver doesn't accept (BEN-378).
    static let matrixToken = "construct.matrixToken"

    /// Shared across the app and its extensions. Falls back to `.standard` if the
    /// App Group container is somehow unavailable.
    static var defaults: UserDefaults { UserDefaults(suiteName: appGroup) ?? .standard }
}

/// Writer half of the Live Activity avatar cache.
///
/// NOTE: the reader is duplicated in the widget target
/// (ContructWidgetsLiveActivity.swift) and the notification service extension
/// writes to it too — separate processes, no shared module, so the path scheme
/// has to stay identical in all three. A Live Activity can't fetch its own
/// image (no network while rendering, and the push payload is far too small),
/// so whatever is on disk when it draws is what it shows.
enum AvatarCache {
    static let appGroup = "group.com.wunnle.construct"

    static func fileName(for roomId: String) -> String {
        String(roomId.map { $0.isLetter || $0.isNumber ? $0 : "_" }) + ".png"
    }

    static func read(roomId: String) -> Data? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroup)
            .map { $0.appendingPathComponent("avatars").appendingPathComponent(fileName(for: roomId)) }
            .flatMap { try? Data(contentsOf: $0) }
    }

    static func write(_ data: Data, roomId: String) {
        guard !roomId.isEmpty, !data.isEmpty,
              let dir = FileManager.default
                .containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
                .appendingPathComponent("avatars", isDirectory: true)
        else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? data.write(to: dir.appendingPathComponent(fileName(for: roomId)), options: .atomic)
    }
}

/// Puts the joined rooms in the system search (Spotlight), by name.
///
/// Only names go in, never message text: the index is readable from the home
/// screen of an unlocked device.
enum RoomSearchIndex {
    struct Room {
        let id: String
        let name: String
        let detail: String?
    }

    private static let domain = "rooms"
    private static let indexedKey = "construct.searchIndexedRooms"
    private static let queue = DispatchQueue(label: "com.wunnle.construct.room-search", qos: .utility)

    /// Make the index match this list. An empty list clears it (signed out).
    static func replace(_ rooms: [Room]) {
        guard CSSearchableIndex.isIndexingAvailable() else { return }
        queue.async {
            let index = CSSearchableIndex.default()
            let defaults = UserDefaults.standard
            guard !rooms.isEmpty else {
                defaults.removeObject(forKey: indexedKey)
                index.deleteSearchableItems(withDomainIdentifiers: [domain]) { _ in }
                return
            }
            // Indexing an existing id updates it in place, so only rooms that
            // are gone need deleting: clearing everything first would leave
            // search empty for a moment on every launch.
            let gone = Set(defaults.stringArray(forKey: indexedKey) ?? []).subtracting(rooms.map(\.id))
            if !gone.isEmpty { index.deleteSearchableItems(withIdentifiers: Array(gone)) { _ in } }
            index.indexSearchableItems(rooms.map(item)) { error in
                if let error { NSLog("[search] indexing failed: %@", error.localizedDescription) }
            }
            defaults.set(rooms.map(\.id), forKey: indexedKey)
        }
    }

    private static func item(_ room: Room) -> CSSearchableItem {
        let attributes = CSSearchableItemAttributeSet(contentType: .content)
        attributes.title = room.name
        attributes.displayName = room.name
        attributes.contentDescription = room.detail
        attributes.thumbnailData = AvatarCache.read(roomId: room.id)
        let item = CSSearchableItem(uniqueIdentifier: room.id, domainIdentifier: domain, attributeSet: attributes)
        // Items otherwise lapse after a month without the app being opened.
        item.expirationDate = .distantFuture
        return item
    }

    /// The link that opens the room behind a tapped search result; nil for any
    /// other kind of activity.
    static func url(for activity: NSUserActivity) -> URL? {
        guard activity.activityType == CSSearchableItemActionType,
              let room = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String,
              !room.isEmpty else { return nil }
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&+=?")
        return room.addingPercentEncoding(withAllowedCharacters: allowed)
            .flatMap { URL(string: "construct://room?room=\($0)") }
    }
}

/// Registers Activity APNs push tokens with the server so it can update a Live
/// Activity while the app is suspended — the only way to move it past whatever
/// state the app last set.
///
/// Two separate records:
///  * observed — activities whose token/state streams are being watched. Each
///    is observed exactly once: it can arrive both as created here and via
///    `activityUpdates`, and a second observer would post every rotation twice.
///  * registered — the token the server last *accepted* per activityId. Only a
///    2xx marks it. On a cold launch the first posts can go out before the web
///    layer stores the signed-in credential, and a refused post must stay
///    retryable: the token streams only yield again on rotation.
private final class LiveActivityRegistry {
    static let shared = LiveActivityRegistry()
    private let lock = NSLock()
    private var observed = Set<String>()
    private var registered: [String: String] = [:]
    /// Per activityId, the token whose most recent post has finished, accepted
    /// or not. What the silent-push sync waits for.
    private var posted: [String: String] = [:]
    private var inFlight = Set<String>()
    private var pushToStart: String?

    /// True only for the first caller to observe this activity (by Activity.id).
    func startObserving(_ id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return observed.insert(id).inserted
    }

    func stopObserving(_ id: String) {
        lock.lock(); defer { lock.unlock() }
        observed.remove(id)
    }

    /// True when the caller should post this token: the server hasn't accepted
    /// it and no post of it is under way. A token can be offered twice at once
    /// (the stream's first yield and a direct post of `activity.pushToken`).
    func beginPosting(_ activityId: String, token: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard registered[activityId] != token,
              inFlight.insert("\(activityId) \(token)").inserted else { return false }
        posted.removeValue(forKey: activityId)
        return true
    }

    /// Only an accepted post marks the token registered.
    func finishPosting(_ activityId: String, token: String, accepted: Bool) {
        lock.lock(); defer { lock.unlock() }
        inFlight.remove("\(activityId) \(token)")
        posted[activityId] = token
        if accepted { registered[activityId] = token }
    }

    /// The token's post has finished, or the server already had it.
    func hasPosted(_ activityId: String, token: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return posted[activityId] == token || registered[activityId] == token
    }

    func forget(_ activityId: String) {
        lock.lock(); defer { lock.unlock() }
        registered.removeValue(forKey: activityId)
        posted.removeValue(forKey: activityId)
    }

    /// After a credential change nothing the server accepted under the old one
    /// can be assumed to still hold.
    func forgetRegistrations() {
        lock.lock(); defer { lock.unlock() }
        registered.removeAll()
        posted.removeAll()
    }

    /// Last push-to-start token seen, so every activation can re-post it.
    var lastPushToStartToken: String? {
        get { lock.lock(); defer { lock.unlock() }; return pushToStart }
        set { lock.lock(); defer { lock.unlock() }; pushToStart = newValue }
    }
}

@available(iOS 16.2, *)
private extension Activity {
    /// Still on screen. A `.stale` activity is dimmed but visible, and still
    /// takes pushes.
    var isLive: Bool { activityState == .active || activityState == .stale }
}

/// Posts an activity's update token unless the server already accepted this
/// exact one or it is being posted right now. Marked registered only on success.
@available(iOS 16.2, *)
private func registerUpdateToken(_ token: String, activityId: String) async {
    let registry = LiveActivityRegistry.shared
    guard registry.beginPosting(activityId, token: token) else { return }
    let accepted = await postLiveActivity(["activityId": activityId, "token": token])
    registry.finishPosting(activityId, token: token, accepted: accepted)
}

/// Observes an activity's token rotations and end, once. Returns true when this
/// call started the observers (their first token yield does the registration).
@available(iOS 16.2, *)
@discardableResult
private func trackLiveActivityToken(_ activity: Activity<ConstructActivityAttributes>) -> Bool {
    let registry = LiveActivityRegistry.shared
    guard registry.startObserving(activity.id) else { return false }
    let activityId = activity.attributes.activityId
    Task {
        for await tokenData in activity.pushTokenUpdates {
            await registerUpdateToken(hexString(tokenData), activityId: activityId)
        }
    }
    // When the activity ends or the user dismisses it, drop its server token
    // right away (the fast path), then reconcile to sweep anything else that
    // ended while nobody was watching. Only terminal states count — a `.stale`
    // activity is still on screen.
    Task {
        for await state in activity.activityStateUpdates {
            if state == .ended || state == .dismissed {
                registry.forget(activityId)
                await postLiveActivity(["action": "end", "activityId": activityId])
                await reconcileLiveActivityTokens()
                registry.stopObserving(activity.id)
                break
            }
        }
    }
    return true
}

/// Adopts activities that are already running, and retries any registration
/// the server hasn't accepted. `activityUpdates` only delivers activities as
/// they are *created*, and a push-started one is created while this process is
/// suspended, so without sweeping the current list its token would never be
/// registered. The current token (`activity.pushToken`) is posted straight
/// away if it isn't registered yet: for an activity already observed the
/// stream won't offer it again until it rotates, and for one just adopted the
/// stream's first yield can come late (in a background launch every second
/// counts).
@available(iOS 16.2, *)
private func adoptRunningLiveActivities() async {
    await withTaskGroup(of: Void.self) { group in
        for activity in Activity<ConstructActivityAttributes>.activities {
            trackLiveActivityToken(activity)
            if activity.isLive, let token = activity.pushToken {
                let activityId = activity.attributes.activityId
                group.addTask { await registerUpdateToken(hexString(token), activityId: activityId) }
            }
        }
    }
}

/// Backstop for cards whose server entry is long gone: the server sets
/// `staleDate` to the card's lifetime, so anything more than ten minutes past
/// it is ended here. Runs before reconcile, so the server drops its token in
/// the same sync.
@available(iOS 16.2, *)
private func endExpiredLiveActivities() async {
    let cutoff = Date().addingTimeInterval(-10 * 60)
    for activity in Activity<ConstructActivityAttributes>.activities where activity.isLive {
        if let stale = activity.content.staleDate, stale < cutoff {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }
}

/// Wires up the two streams that let the *server* create Live Activities:
///
///  * `pushToStartTokenUpdates` — a per-device token the server pushes to in
///    order to create an activity. It rotates, so it is observed rather than
///    read once.
///  * `activityUpdates` — an activity created remotely has nothing observing
///    its own update token, so it would be stuck on whatever content started
///    it. Adopt each one and register its token under its activityId.
///
/// Returns true on the call that started them.
@available(iOS 17.2, *)
@discardableResult
private func observeLiveActivityStartsOnce() -> Bool {
    guard !didObserveLiveActivityStarts else { return false }
    didObserveLiveActivityStarts = true

    Task {
        for await tokenData in Activity<ConstructActivityAttributes>.pushToStartTokenUpdates {
            let token = hexString(tokenData)
            LiveActivityRegistry.shared.lastPushToStartToken = token
            await postLiveActivity(["action": "push-to-start", "token": token])
        }
    }

    Task {
        for await activity in Activity<ConstructActivityAttributes>.activityUpdates {
            trackLiveActivityToken(activity)
        }
    }
    return true
}

/// Re-posts the current push-to-start token. The stream only yields on
/// rotation, so a refused post would otherwise stand until the next one.
@available(iOS 17.2, *)
private func repostPushToStartToken() async {
    guard let token = LiveActivityRegistry.shared.lastPushToStartToken
            ?? Activity<ConstructActivityAttributes>.pushToStartToken.map(hexString) else { return }
    await postLiveActivity(["action": "push-to-start", "token": token])
}

/// Everything that registers Live Activity tokens with the server. Runs on
/// every activation, on the server's silent "la-sync" push, and again when
/// saveIntentConfig stores a different credential: on a cold launch
/// activation happens before the web layer has stored the signed-in token, so
/// the first round can be refused. The returned task finishes when every post
/// it made directly has answered.
@available(iOS 16.2, *)
@discardableResult
private func syncLiveActivityRegistrations() -> Task<Void, Never> {
    Task { @MainActor in
        await endExpiredLiveActivities()
        async let reconciled: Void = reconcileLiveActivityTokens()
        async let adopted: Void = adoptRunningLiveActivities()
        if #available(iOS 17.2, *) {
            // On the first call the new stream's own first yield posts the token.
            if !observeLiveActivityStartsOnce() { await repostPushToStartToken() }
        }
        _ = await (reconciled, adopted)
    }
}

/// The silent "la-sync" push: sync, then hold the background launch until
/// every live activity has posted an update token (a push-started one may not
/// have one yet; its stream posts it when it arrives), or 20 seconds pass.
/// iOS allows about 30. `.noData` when there was no activity to handle.
@available(iOS 16.2, *)
@MainActor
private func backgroundSyncLiveActivities() async -> UIBackgroundFetchResult {
    let deadline = Date().addingTimeInterval(20)
    let hadWork = Activity<ConstructActivityAttributes>.activities.contains(where: \.isLive)
    await syncLiveActivityRegistrations().value
    func allPosted() -> Bool {
        Activity<ConstructActivityAttributes>.activities.filter(\.isLive).allSatisfy { activity in
            guard let token = activity.pushToken else { return false }
            return LiveActivityRegistry.shared.hasPosted(activity.attributes.activityId, token: hexString(token))
        }
    }
    while !allPosted(), Date() < deadline {
        try? await Task.sleep(for: .milliseconds(250))
    }
    #if DEBUG
    print("live-activity la-sync done: \(allPosted() ? "all posted" : "timed out"), \(hadWork ? "newData" : "noData")")
    #endif
    return hadWork ? .newData : .noData
}

#if DEBUG
private var didStartLiveActivityDemo = false

/// Debug builds only: launching with `-LiveActivityDemo` starts one activity
/// per sample state, so the widget can be checked on a simulator with no
/// server push. Ten seconds later each gets an alerting update, which pops the
/// expanded Dynamic Island if the app has been backgrounded by then.
@available(iOS 16.2, *)
private func startLiveActivityDemoOnce() {
    guard !didStartLiveActivityDemo,
          ProcessInfo.processInfo.arguments.contains("-LiveActivityDemo") else { return }
    didStartLiveActivityDemo = true
    typealias State = ConstructActivityAttributes.ContentState
    let sunnyMorning = State(
        body: "Standup at 10:00, design review at 16:30. Nothing urgent overnight.",
        roomName: "Morning",
        tiles: [.init(icon: "sun.max.fill", value: "21° / 24°", sub: "Clear all day"),
                .init(icon: "moon.zzz.fill", value: "7h 12", sub: "Slept well", tone: "success")])
    // The taller morning case: short night, rain, a body past two lines.
    let rainyMorning = State(
        body: "Rain until the afternoon, take an umbrella. Standup at 10:00, design review at 16:30, and two PRs are waiting for review.",
        roomName: "Morning",
        tiles: [.init(icon: "cloud.rain.fill", value: "14° / 17°", sub: "Rain from 10:00"),
                .init(icon: "moon.zzz.fill", value: "5h 04", sub: "Short night", tone: "warning")])
    let all: [State] = [
        State(title: "Deploying construct", body: "Building the web bundle and uploading to Vercel.",
              progress: 0.6, step: "3/5", roomName: "Bender"),
        State(title: "Deploy is live", body: "All checks passed. Promote to production?", tone: "success",
              actions: [.init(label: "Ship it", send: "ship it"), .init(label: "Hold", send: "hold"),
                        .init(label: "Details", send: "details")],
              roomName: "Bender"),
        State(title: "Approve rm -rf build/?",
              body: "The agent wants to clear the build directory before a clean rebuild.",
              tone: "warning", progress: 0.3,
              actions: [.init(label: "Approve", send: "approve"), .init(label: "Deny", send: "deny")],
              roomName: "agent: clean rebuild", endsAt: Date().addingTimeInterval(300).timeIntervalSince1970),
        // Pre-meeting card: hours-long timer, body past three lines.
        State(title: "Design review starts",
              body: "Sinan, Bender and the agent. Agenda: Live Activity layout, the countdown hero, and whether the island should show the step. Bring screenshots.",
              step: "Next",
              roomName: "calendar", endsAt: Date().addingTimeInterval(8220).timeIntervalSince1970),
        // (iOS shows at most five activities per app, so the demo stops here.)
        rainyMorning,
    ]
    // Three columns: sleep, weather, open Linear issues.
    let sunnyMorning3 = State(
        body: "Standup at 10:00, design review at 16:30. Nothing urgent overnight.",
        roomName: "Morning",
        tiles: [.init(icon: "moon.zzz.fill", value: "7h 12", sub: "Slept well", tone: "success"),
                .init(icon: "sun.max.fill", value: "21°", sub: "Clear"),
                .init(icon: "linear", value: "7", sub: "3 in progress")])
    let rainyMorning3 = State(
        body: "Rain until the afternoon, take an umbrella. Design review at 16:30, and two PRs are waiting for review.",
        roomName: "Morning",
        tiles: [.init(icon: "moon.zzz.fill", value: "5h 04", sub: "Short night", tone: "warning"),
                .init(icon: "cloud.rain.fill", value: "14°", sub: "Rain at 10"),
                .init(icon: "linear", value: "12", sub: "2 urgent", tone: "warning")])
    // Sleep, then the two bundled brand glyphs: Discord and Linear.
    let discordMorning3 = State(
        body: "Three Discord threads mention you, one from last night. Two Linear issues are urgent.",
        roomName: "Morning",
        tiles: [.init(icon: "moon.zzz.fill", value: "7h 12", sub: "Slept well", tone: "success"),
                .init(icon: "discord", value: "3", sub: "mentions"),
                .init(icon: "linear", value: "7", sub: "2 urgent", tone: "warning")])
    // The sleep card, 3h12 in. The title is what older builds show instead.
    let asleep = State(
        title: "Asleep since 23:40", roomName: "Sleep",
        startedAt: Date().addingTimeInterval(-(3 * 3600 + 12 * 60)).timeIntervalSince1970)
    // `-LiveActivityDemo morning`: just the morning cards, two and three columns.
    // `-LiveActivityDemo sleep`: just the sleep card.
    // `-LiveActivityDemo discord`: just the sleep / Discord / Linear card.
    let samples: [State]
    switch UserDefaults.standard.string(forKey: "LiveActivityDemo") {
    case "morning": samples = [sunnyMorning, rainyMorning, sunnyMorning3, rainyMorning3, discordMorning3]
    case "sleep": samples = [asleep]
    case "discord": samples = [discordMorning3]
    default: samples = all
    }
    Task {
        for activity in Activity<ConstructActivityAttributes>.activities
        where activity.attributes.activityId.hasPrefix("demo-") {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        var started: [Activity<ConstructActivityAttributes>] = []
        for (i, state) in samples.enumerated() {
            do {
                started.append(try Activity.request(
                    attributes: ConstructActivityAttributes(activityId: "demo-\(i)"),
                    content: .init(state: state, staleDate: nil),
                    // A token, so the demo also exercises registration.
                    pushType: .token))
            } catch {
                NSLog("LiveActivityDemo: request \(i) failed: \(error)")
            }
        }
        NSLog("LiveActivityDemo: started \(started.count)")
        // The app is suspended once backgrounded; hold it awake for the alerts.
        let bg = await UIApplication.shared.beginBackgroundTask(withName: "live-activity-demo")
        defer { Task { @MainActor in UIApplication.shared.endBackgroundTask(bg) } }
        try? await Task.sleep(for: .seconds(10))
        for activity in started {
            await activity.update(.init(state: activity.content.state, staleDate: nil),
                                  alertConfiguration: .init(title: "Demo", body: "Demo", sound: .default))
            try? await Task.sleep(for: .seconds(6))
        }
    }
}
#endif

/// Tells the server which activities are still on screen; it marks every
/// card not in the list as unlisted (it no longer deletes them). The safety
/// net behind the per-activity "end": an activity dismissed while the app was
/// closed vanishes from `Activity.activities`, so its id is gone and nothing
/// else would ever end it.
@available(iOS 16.2, *)
private func reconcileLiveActivityTokens() async {
    // The Mac install never holds the phone's cards, so its list would read
    // as "everything ended" (2026-11-24: stuck sleep/morning cards).
    if ProcessInfo.processInfo.isiOSAppOnMac { return }
    let live = Activity<ConstructActivityAttributes>.activities
        .filter(\.isLive)
        .map(\.attributes.activityId)
    await postLiveActivity(["action": "reconcile", "activityIds": live])
}

/// POSTs to api/live-activity with the stored credential. True only on a 2xx;
/// false with no credential yet (saveIntentConfig runs after login), on a
/// refusal, or on a network failure.
@discardableResult
private func postLiveActivity(_ body: [String: Any]) async -> Bool {
    let d = IntentConfig.defaults
    guard let secret = d.string(forKey: IntentConfig.secret), !secret.isEmpty else { return false }
    let apiBase = d.string(forKey: IntentConfig.apiBase) ?? "https://construct.kafagoz.com"
    let status = await intentPostResponse("\(apiBase)/api/live-activity", secret: secret, body: body)?.status
    #if DEBUG
    // Tokens and the credential stay out of the log.
    print("live-activity \(body["action"] ?? "token") \(body["activityId"] ?? "") → \(status.map(String.init) ?? "no response")")
    #endif
    return status.map { (200..<300).contains($0) } ?? false
}

private func hexString(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
}

private func intentPost(_ urlString: String, secret: String, body: [String: Any]) async -> [String: Any]? {
    await intentPostResponse(urlString, secret: secret, body: body)?.body
}

/// The server part of a Matrix id ("!x:kafagoz.com" / "@u:kafagoz.com").
private func matrixServerName(_ id: String) -> String? {
    guard let i = id.firstIndex(of: ":") else { return nil }
    let s = id[id.index(after: i)...]
    return s.isEmpty ? nil : String(s)
}

/// Post a reply into a room from a background intent (notification reply,
/// Shortcut, Live Activity button).
///
/// A room on the signed-in account's own server is sent straight to that
/// homeserver with the account's token (BEN-376): Vercel can't reach the
/// tailnet-only kafagoz.com server, and it only accepts matrix.org tokens.
/// The phone reaches the homeserver the same way the app does. The event is
/// the one api/send-message.js builds, including its transaction id, so a
/// repeated button tap is still dropped by the homeserver. Any other room
/// goes through Vercel's send-message as before.
/// Returns the new event's id when it went straight to the homeserver (the
/// Lobby voice overlay waits for replies after it), nil otherwise.
@discardableResult
func sendRoomText(room rawRoom: String, text: String, source: String,
                  activityId: String? = nil, threadId: String? = nil, secret: String) async -> String? {
    let d = IntentConfig.defaults
    let room = rawRoom.removingPercentEncoding ?? rawRoom
    let activity = activityId.flatMap { !$0.isEmpty && $0.count <= 64 ? $0 : nil }
    if let homeserver = d.string(forKey: IntentConfig.homeserver), !homeserver.isEmpty,
       let userId = d.string(forKey: IntentConfig.userId),
       let ownServer = matrixServerName(userId), matrixServerName(room) == ownServer {
        let txnId: String
        if let activity {
            let digest = SHA256.hash(data: Data("\(room)\n\(activity)\n\(text)".utf8))
            txnId = "la-" + String(digest.map { String(format: "%02x", $0) }.joined().prefix(32))
        } else {
            txnId = UUID().uuidString
        }
        var event: [String: Any] = [
            "msgtype": "m.text",
            "body": text,
            "com.construct.capabilities": ["actionable"],
            "com.construct.client": "construct-web",
            "com.construct.source": source,
        ]
        if let activity { event["com.construct.activity_id"] = activity }
        if let threadId, !threadId.isEmpty {
            let relation: [String: Any] = [
                "rel_type": "m.thread",
                "event_id": threadId,
                "is_falling_back": true,
                "m.in_reply_to": ["event_id": threadId],
            ]
            event["m.relates_to"] = relation
        }
        let unreserved = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let base = homeserver.hasSuffix("/") ? String(homeserver.dropLast()) : homeserver
        guard let encRoom = room.addingPercentEncoding(withAllowedCharacters: unreserved),
              let url = URL(string: "\(base)/_matrix/client/v3/rooms/\(encRoom)/send/m.room.message/\(txnId)"),
              let body = try? JSONSerialization.data(withJSONObject: event) else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // `secret` may be a device token for Construct's /api (BEN-378).
        let matrixToken = d.string(forKey: IntentConfig.matrixToken).flatMap { $0.isEmpty ? nil : $0 } ?? secret
        req.setValue("Bearer \(matrixToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = body
        req.timeoutInterval = 12
        guard let (data, _) = try? await URLSession.shared.data(for: req),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        return json["event_id"] as? String
    }
    let apiBase = d.string(forKey: IntentConfig.apiBase) ?? "https://construct.kafagoz.com"
    var body: [String: Any] = ["room": room, "text": text, "source": source]
    if let activity { body["activityId"] = activity }
    if let threadId, !threadId.isEmpty { body["threadId"] = threadId }
    _ = await intentPost("\(apiBase)/api/send-message", secret: secret, body: body)
    return nil
}

func intentPostResponse(_ urlString: String, secret: String,
                        body: [String: Any]) async -> (status: Int, body: [String: Any]?)? {
    guard let url = URL(string: urlString),
          let data = try? JSONSerialization.data(withJSONObject: body) else { return nil }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.setValue(secret, forHTTPHeaderField: "x-intent-secret")
    req.httpBody = data
    req.timeoutInterval = 12
    guard let (respData, response) = try? await URLSession.shared.data(for: req),
          let http = response as? HTTPURLResponse else { return nil }
    return (http.statusCode, (try? JSONSerialization.jsonObject(with: respData)) as? [String: Any])
}

/// Upload raw file bytes to send-file (room + filename in the query, secret in
/// the header, body is the bytes). Used by the screenshot intent.
private func intentUpload(_ urlString: String, secret: String, room: String,
                          filename: String, caption: String? = nil,
                          contentType: String, body: Data) async {
    let q = CharacterSet.alphanumerics
    let encRoom = room.addingPercentEncoding(withAllowedCharacters: q) ?? room
    let encName = filename.addingPercentEncoding(withAllowedCharacters: q) ?? filename
    var query = "room=\(encRoom)&filename=\(encName)&source=shortcut"
    // An empty caption is left out entirely, so the event is exactly the
    // uncaptioned one older Shortcuts send.
    if let text = caption?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
       let encCaption = text.addingPercentEncoding(withAllowedCharacters: q) {
        query += "&caption=\(encCaption)"
    }
    guard let url = URL(string: "\(urlString)?\(query)") else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue(contentType, forHTTPHeaderField: "Content-Type")
    req.setValue(secret, forHTTPHeaderField: "x-intent-secret")
    req.httpBody = body
    req.timeoutInterval = 20
    _ = try? await URLSession.shared.data(for: req)
}

/// Shortcut entry point: send a dictated message to Construct — no app launch.
@available(iOS 17.0, *)
struct AskConstructIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask Construct"
    static let description = IntentDescription("Send a message to Construct.")

    @Parameter(title: "Message")
    var message: String

    init() {}

    func perform() async throws -> some IntentResult {
        let d = IntentConfig.defaults
        guard let secret = d.string(forKey: IntentConfig.secret), !secret.isEmpty else {
            throw $message.needsValueError("Open Construct once to enable Shortcut sending.")
        }
        let room = d.string(forKey: IntentConfig.room) ?? "!DpRWqhWOHJAxyvjOGI:matrix.org"

        await sendRoomText(room: room, text: message, source: "shortcut", secret: secret)
        return .result()
    }
}

/// One-tap button on a Live Activity: posts the action's `send` text back to
/// its room in the background — no app launch — over the same send-message
/// route the notification reply uses, tagged with the activity it came from.
/// The widget target holds a no-op twin (ContructWidgetsLiveActivity.swift)
/// that the button references; this copy is what actually performs, resolved
/// by type name in the app's AppIntents metadata (same mechanism as
/// ListenIntent).
@available(iOS 17.0, *)
struct QuickReplyIntent: AppIntent, LiveActivityIntent {
    static let title: LocalizedStringResource = "Quick Reply"
    static let description = IntentDescription("Send a Live Activity button's reply to Construct.")

    @Parameter(title: "Text")
    var text: String

    // Empty falls back to the default room, matching the other intents.
    @Parameter(title: "Room")
    var roomId: String

    @Parameter(title: "Activity")
    var activityId: String

    init() {}
    init(text: String, roomId: String, activityId: String) {
        self.text = text
        self.roomId = roomId
        self.activityId = activityId
    }

    func perform() async throws -> some IntentResult {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .result() }
        let d = IntentConfig.defaults
        guard let secret = d.string(forKey: IntentConfig.secret), !secret.isEmpty else { return .result() }
        let room = roomId.isEmpty
            ? (d.string(forKey: IntentConfig.room) ?? "!DpRWqhWOHJAxyvjOGI:matrix.org")
            : roomId
        await sendRoomText(room: room, text: trimmed, source: "live-activity",
                           activityId: activityId, secret: secret)
        return .result()
    }
}

/// Shortcut entry point: send a screenshot (or any image) to Construct — no app
/// launch. Pair with the Shortcuts "Take Screenshot" action, which is the only
/// thing that can capture the screen (an intent can't screenshot other apps).
@available(iOS 17.0, *)
struct SendScreenshotIntent: AppIntent {
    static let title: LocalizedStringResource = "Send Screenshot to Construct"
    static let description = IntentDescription("Send an image to Construct.")

    // supportedContentTypes: on a file parameter is iOS 18+, so this stays a
    // plain IntentFile — the Shortcuts "Take Screenshot" output passes fine.
    @Parameter(title: "Image")
    var image: IntentFile

    /// Sent with the image as one message, like a captioned photo from the app.
    @Parameter(title: "Caption")
    var caption: String?

    init() {}

    func perform() async throws -> some IntentResult {
        let d = IntentConfig.defaults
        guard let secret = d.string(forKey: IntentConfig.secret), !secret.isEmpty else {
            throw $image.needsValueError("Open Construct once to enable Shortcut sending.")
        }
        let apiBase = d.string(forKey: IntentConfig.apiBase) ?? "https://construct.kafagoz.com"
        let room = d.string(forKey: IntentConfig.room) ?? "!DpRWqhWOHJAxyvjOGI:matrix.org"

        let bytes = image.data
        let mime = image.type?.preferredMIMEType ?? "image/jpeg"
        let ext = image.type?.preferredFilenameExtension ?? "jpg"
        await intentUpload("\(apiBase)/api/send-file", secret: secret, room: room,
                           filename: "screenshot.\(ext)", caption: caption,
                           contentType: mime, body: bytes)
        return .result()
    }
}

/// Used to show a "Thinking…" Live Activity after a Shortcut uploaded a
/// screenshot itself. Live Activities are now started only by the server, so
/// this does nothing; it stays so shortcuts that still end with it don't fail
/// on a missing action.
@available(iOS 17.0, *)
struct WatchConstructReplyIntent: AppIntent {
    static let title: LocalizedStringResource = "Watch Construct Reply"
    static let description = IntentDescription("No longer does anything. Safe to remove from your shortcuts.")

    init() {}

    func perform() async throws -> some IntentResult { .result() }
}

/// The Lobby on kafagoz.com, where Overwatch routes each message to an expert.
enum LobbyRoom {
    static let id = "!CItYjxWanU1xHvUQ1t:kafagoz.com"
}

/// Voice → Lobby with no app launch. Siri ("Send to Lobby in Construct") asks
/// for the message out loud and transcribes it; from the Action Button or a
/// Shortcut the system shows a text prompt with the dictation mic. The text is
/// sent as Sinan straight to the homeserver (sendRoomText's own-server path),
/// so Overwatch routes it like a typed message.
@available(iOS 17.0, *)
struct SendToLobbyIntent: AppIntent {
    static let title: LocalizedStringResource = "Send to Lobby"
    static let description = IntentDescription("Dictate a message and send it to the Lobby.")

    @Parameter(title: "Message", requestValueDialog: "What should I send to the Lobby?")
    var message: String

    init() {}

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            throw $message.needsValueError("What should I send to the Lobby?")
        }
        let d = IntentConfig.defaults
        guard let secret = d.string(forKey: IntentConfig.secret), !secret.isEmpty else {
            throw $message.needsValueError("Open Construct once to enable sending.")
        }
        // One 🎙️ marks a spoken note or reminder; 🎙️🎙️ is a question for an
        // agent (what Listen in Lobby sends).
        await sendRoomText(room: LobbyRoom.id, text: "🎙️ \(text)", source: "siri", secret: secret)
        return .result(dialog: "Sent to the Lobby.")
    }
}

/// Opens voice mode (src/components/VoiceMode.tsx) in Jane's room: the URL
/// still names the Lobby, but the web side sends every construct://voice link
/// to Jane's room (BEN-396, RoomsLayout.tsx). The type keeps its old name so an
/// Action Button already set to it keeps working. A real
/// conversation with Jane through xAI's realtime API, with
/// barge-in, rather than the one-shot dictate-and-read overlay this used to
/// present (LobbyVoice.swift, now unused). Use it on the Action Button for one
/// press → talking.
///
/// The mic is opened here, before the WebView exists, because the web side
/// needs a WebView, a Matrix client, a token and a socket before it can
/// listen; voice mode collects what this heard meanwhile (VoicePreroll.swift).
@available(iOS 17.0, *)
struct ListenInLobbyIntent: AppIntent {
    static let title: LocalizedStringResource = "Talk to Jane"
    static let description = IntentDescription("Open voice mode and talk to Jane.")
    static let openAppWhenRun = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        VoicePreroll.shared.start()
        if let url = LobbyVoice.lobbyURL("voice") {
            await UIApplication.shared.open(url)
        } else {
            VoicePreroll.shared.stop(releaseSession: true)
        }
        return .result()
    }
}

/// Registers Siri phrases and lists the Lobby actions under Construct in the
/// Shortcuts app and the Action Button picker, with no shortcut to build.
@available(iOS 17.0, *)
struct ConstructShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: SendToLobbyIntent(),
            phrases: [
                "Send to Lobby in \(.applicationName)",
                "Tell the Lobby in \(.applicationName)",
                "\(.applicationName) Lobby",
            ],
            shortTitle: "Send to Lobby",
            systemImageName: "mic.fill"
        )
        AppShortcut(
            intent: ListenInLobbyIntent(),
            phrases: [
                "Talk to Jane in \(.applicationName)",
                "Catch me up in \(.applicationName)",
            ],
            shortTitle: "Talk to Jane",
            systemImageName: "waveform"
        )
    }
}

// MARK: - Live Activities

/// Storyboard entry point (Main.storyboard) — registers in-app plugins.
/// cap sync regenerates capacitor.config.json's packageClassList from npm
/// packages only, so custom plugins must be registered here instead.
@objc(MainViewController)
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(LiveActivityPlugin())
        bridge?.registerPluginInstance(SpeechRecognitionPlugin())
        // On a Mac, macOS draws iPhone/iPad apps at 77%, so the UI comes out
        // tiny. WebKit's own page zoom undoes that: layout reflows at the larger
        // size and visualViewport stays in step, unlike CSS zoom, which broke the
        // composer's keyboard positioning. Text only follows the zoom with
        // text-size-adjust: none, which index.css sets for .mac-app.
        if ProcessInfo.processInfo.isiOSAppOnMac {
            webView?.pageZoom = MacZoom.current
            // The same for pages framed in the side panel, whose styles the
            // app's own page can't set.
            webView?.configuration.userContentController.addUserScript(WKUserScript(
                source: MacZoom.frameTextScript, injectionTime: .atDocumentEnd, forMainFrameOnly: false))
            // Under that zoom the WebView's own scroll view still thinks the page
            // is a little larger than the window, so a trackpad swipe dragged the
            // whole app past its edges. The layout is fixed and every list scrolls
            // in its own overflow area, so the outer scroll view has nothing to do.
            webView?.scrollView.isScrollEnabled = false
            webView?.scrollView.bounces = false
        }
        // Styles set on the page die with it, so set them again after each load.
        loadObservation = webView?.observe(\.isLoading) { [weak self] webView, _ in
            if !webView.isLoading {
                self?.publishWindowControlInsets()
                self?.hideTopEdgeEffect()
                self?.publishKeyboardGuide()
            }
        }
        trackPadKeyboard()
    }

    private var loadObservation: NSKeyValueObservation?

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        publishWindowControlInsets()
        hideTopEdgeEffect()
    }

    private var keyboardProbe: KeyboardProbeView?

    /// The page positions its compose bar from the Keyboard plugin's show and
    /// hide events, but iPadOS doesn't send those for a split or undocked
    /// keyboard. So on iPad also report where the keyboard is, from two sources:
    /// the keyboard layout guide, and the frame-change notification in case the
    /// guide stays put. Only raw numbers go out; useVisualViewport.ts decides
    /// what to do with them, as that can change without a new native build.
    private func trackPadKeyboard() {
        guard UIDevice.current.userInterfaceIdiom == .pad,
              !ProcessInfo.processInfo.isiOSAppOnMac, keyboardProbe == nil else { return }
        let guide = view.keyboardLayoutGuide
        guide.followsUndockedKeyboard = true
        if #available(iOS 17.0, *) { guide.usesBottomSafeArea = false }

        // Reaches from the keyboard's top to the bottom of the window, so an
        // undocked keyboard counts the gap under it too.
        let probe = KeyboardProbeView()
        probe.isUserInteractionEnabled = false
        probe.backgroundColor = .clear
        probe.translatesAutoresizingMaskIntoConstraints = false
        probe.onResize = { [weak self] in self?.publishKeyboardGuide() }
        view.addSubview(probe)
        NSLayoutConstraint.activate([
            probe.topAnchor.constraint(equalTo: guide.topAnchor),
            probe.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            probe.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            probe.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
        ])
        keyboardProbe = probe

        NotificationCenter.default.addObserver(
            self, selector: #selector(keyboardFrameChanged(_:)),
            name: UIResponder.keyboardDidChangeFrameNotification, object: nil)
    }

    private func publishKeyboardGuide() {
        guard let size = keyboardProbe?.bounds.size else { return }
        publishKeyboard(source: "guide", height: size.height, width: size.width)
    }

    @objc private func keyboardFrameChanged(_ note: Notification) {
        guard let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue,
              let screen = view.window?.screen else { return }
        let frame = view.convert(end, from: screen.coordinateSpace)
        let covers = !end.isEmpty && frame.intersects(view.bounds)
        publishKeyboard(source: "frame", height: covers ? view.bounds.maxY - frame.minY : 0, width: frame.width)
    }

    private func publishKeyboard(source: String, height: CGFloat, width: CGFloat) {
        webView?.evaluateJavaScript("""
        window.dispatchEvent(new CustomEvent('construct:keyboard', \
        { detail: { source: '\(source)', height: \(Double(height)), width: \(Double(width)) } }));
        """)
    }

    /// Since iOS 26 a scroll view that reaches under the status bar gets a
    /// "scroll edge effect": the system dims its top so the clock and window
    /// buttons stay readable. The page keeps its own content clear of both, so
    /// here it is only a dark strip over the headers. Set again on layout and
    /// after each load, in case WebKit turns it back on.
    private func hideTopEdgeEffect() {
        guard #available(iOS 26.0, *) else { return }
        webView?.scrollView.topEdgeEffect.isHidden = true
    }

    /// In an iPadOS window the close/minimise/resize buttons float over the
    /// top-left corner, on top of whatever the page draws there, and CSS
    /// safe-area insets don't count them. Tell the page how far to stay clear:
    /// from the left for a bar beside them, from the top for content below them.
    /// Both are 0 when the buttons aren't showing.
    private func publishWindowControlInsets() {
        guard #available(iOS 26.0, *), !ProcessInfo.processInfo.isiOSAppOnMac else { return }
        let plain = view.safeAreaInsets
        let beside = view.edgeInsets(for: .safeArea(cornerAdaptation: .horizontal)).left
        let below = view.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top
        let left = beside > plain.left ? beside : 0
        let top = below > plain.top ? below : 0
        webView?.evaluateJavaScript("""
        document.documentElement.style.setProperty('--window-controls-left', '\(left)px');
        document.documentElement.style.setProperty('--window-controls-top', '\(top)px');
        """)
    }
}

/// Invisible view that says when Auto Layout gave it a new size.
private final class KeyboardProbeView: UIView {
    var onResize: (() -> Void)?
    private var lastSize = CGSize.zero

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.size != lastSize else { return }
        lastSize = bounds.size
        onResize?()
    }
}

/// The Mac's page zoom, remembered across launches. ⌘+ / ⌘− / ⌘0 come in from
/// the web layer (App.tsx) through LiveActivityPlugin.macZoom: a Designed-for-
/// iPad app gets neither its menu-bar additions nor key commands that the web
/// view would otherwise swallow.
enum MacZoom {
    private static let key = "macPageZoom"
    static let standard = 1.3

    /// Lets a framed page's text follow the zoom. The same script as
    /// src/lib/frameTextZoom.ts, which explains it; keep them in step.
    static let frameTextScript = """
    if (window.top !== window) {
    (function(){
    var P="-webkit-text-size-adjust",R=document.documentElement;
    function put(v){[R,document.body].forEach(function(e){if(e)v?e.style.setProperty(P,v,"important"):e.style.removeProperty(P)})}
    function fit(){
    if(!document.body)return;
    var c=document.createElement("canvas").getContext("2d");if(!c)return;
    c.font="100px Helvetica";var want=c.measureText("Hamburgefonstiv").width;if(!want)return;
    var s=document.createElement("span");s.textContent="Hamburgefonstiv";
    s.style.cssText="all:initial;position:absolute;visibility:hidden;white-space:nowrap;font:100px Helvetica";
    s.style.setProperty(P,"inherit");document.body.appendChild(s);
    function got(){return s.getBoundingClientRect().width/want}
    put("");var r=got();
    if(Math.abs(r-1)>.03){
    var t=["none","auto",Math.round(100/r)+"%"],ok=false;
    for(var i=0;i<t.length&&!ok;i++){put(t[i]);ok=Math.abs(got()-1)<=.03}
    if(!ok)put("")}
    s.remove()}
    if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",fit);else fit();
    var w;addEventListener("resize",function(){clearTimeout(w);w=setTimeout(fit,150)})
    })()
    }
    """

    static var current: Double {
        let saved = UserDefaults.standard.double(forKey: key)
        return saved > 0 ? saved : standard
    }

    /// step +1 / -1 changes by 10%; 0 goes back to the standard size.
    static func apply(step: Int, to webView: WKWebView?) -> Double {
        let next = step == 0 ? standard : current + Double(step) * 0.1
        let z = min(max((next * 10).rounded() / 10, 1.0), 2.5)
        UserDefaults.standard.set(z, forKey: key)
        webView?.pageZoom = z
        return z
    }
}

// MARK: - Native speech recognition

/// SFSpeechRecognizer bridge with the same event shape the web hook expects:
/// 'result' {transcript, isFinal} (transcript is cumulative for the session),
/// 'end' when the session stops, 'error' {message}.
@objc(SpeechRecognitionPlugin)
public class SpeechRecognitionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SpeechRecognitionPlugin"
    public let jsName = "SpeechRecognition"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    private var audioEngine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?

    @objc func available(_ call: CAPPluginCall) {
        let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer()
        call.resolve(["available": recognizer?.isAvailable ?? false])
    }

    @objc func start(_ call: CAPPluginCall) {
        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            guard status == .authorized else {
                call.reject("Speech recognition not authorized")
                return
            }
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                guard granted else {
                    call.reject("Microphone access not granted")
                    return
                }
                DispatchQueue.main.async {
                    self?.beginSession(call)
                }
            }
        }
    }

    private func beginSession(_ call: CAPPluginCall) {
        stopSession(notify: false)

        let localeId = call.getString("lang") ?? Locale.current.identifier
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) ?? SFSpeechRecognizer(),
              recognizer.isAvailable else {
            call.reject("Speech recognizer unavailable")
            return
        }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)

            let engine = AVAudioEngine()
            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            req.taskHint = .dictation
            // Names to expect (src/lib/dictationWords.ts).
            req.contextualStrings = (call.getArray("words") ?? []).compactMap { $0 as? String }
            if #available(iOS 16.0, *) {
                req.addsPunctuation = true
            }
            if recognizer.supportsOnDeviceRecognition {
                req.requiresOnDeviceRecognition = true
            }

            let inputNode = engine.inputNode
            let format = inputNode.outputFormat(forBus: 0)
            inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
                req.append(buffer)
            }

            engine.prepare()
            try engine.start()

            audioEngine = engine
            request = req
            task = recognizer.recognitionTask(with: req) { [weak self] result, error in
                if let result = result {
                    self?.notifyListeners("result", data: [
                        "transcript": result.bestTranscription.formattedString,
                        "isFinal": result.isFinal,
                    ])
                    if result.isFinal {
                        self?.stopSession(notify: true)
                    }
                } else if error != nil {
                    // Cancellation surfaces as an error — treat as session end.
                    self?.stopSession(notify: true)
                }
            }
            call.resolve()
        } catch {
            stopSession(notify: false)
            call.reject("Audio session failed: \(error.localizedDescription)")
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        stopSession(notify: true)
        call.resolve()
    }

    private func stopSession(notify: Bool) {
        task?.cancel()
        task = nil
        request?.endAudio()
        request = nil
        if let engine = audioEngine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        audioEngine = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        if notify {
            notifyListeners("end", data: [:])
        }
    }
}

// NOTE: intentionally duplicated in the widget target
// (ContructWidgets/ContructWidgetsLiveActivity.swift). ActivityKit matches
// attributes across processes by type name and Codable shape — the two
// definitions must stay identical.
struct ConstructActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var title: String = ""
        var body: String = ""
        // "neutral" | "success" | "warning" | "error"; anything else draws as neutral.
        var tone: String = "neutral"
        // 0...1. Shown as a bar when set.
        var progress: Double? = nil
        // e.g. "3/5". Shown as a label when set.
        var step: String? = nil
        // Up to 3 one-tap QuickReplyIntent buttons; `send` is posted to roomId.
        var actions: [Action] = []
        var roomId: String = ""
        var roomName: String = ""
        // Unix seconds (since 1970). Deliberately not Date: a Codable Date in
        // content-state decodes as seconds since 2001.
        var endsAt: Double? = nil
        // Morning card: at most 2 tiles. When present the card draws them in
        // place of the title, and shows no countdown or buttons.
        var tiles: [Tile]? = nil
        // Sleep card: unix seconds (since 1970, like endsAt) when sleep began.
        // When present (and tiles aren't) the card is two tiles: time asleep,
        // counting up, and bedtime.
        var startedAt: Double? = nil

        struct Action: Codable, Hashable {
            var label: String = ""
            var send: String = ""
        }

        struct Tile: Codable, Hashable {
            // An SF Symbol name, e.g. "sun.max.fill", or a glyph bundled in
            // the widget ("linear"). Anything else is drawn as text (an emoji).
            var icon: String = ""
            // Drawn large, e.g. "21° / 24°".
            var value: String = ""
            var sub: String? = nil
            // Same values as the card's tone; tints `sub`.
            var tone: String? = nil
        }
    }

    var activityId: String
}

// Synthesized Decodable ignores property defaults and throws on any missing key,
// and ActivityKit drops a push whose content-state doesn't decode without a
// word. Decode every field leniently so a partial push still lands.
extension ConstructActivityAttributes.ContentState {
    private enum Keys: String, CodingKey {
        case title, body, tone, progress, step, actions, roomId, roomName, endsAt, tiles, startedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        body = try c.decodeIfPresent(String.self, forKey: .body) ?? ""
        tone = try c.decodeIfPresent(String.self, forKey: .tone) ?? "neutral"
        progress = try c.decodeIfPresent(Double.self, forKey: .progress)
        step = try c.decodeIfPresent(String.self, forKey: .step)
        actions = try c.decodeIfPresent([Action].self, forKey: .actions) ?? []
        roomId = try c.decodeIfPresent(String.self, forKey: .roomId) ?? ""
        roomName = try c.decodeIfPresent(String.self, forKey: .roomName) ?? ""
        endsAt = try c.decodeIfPresent(Double.self, forKey: .endsAt)
        tiles = try c.decodeIfPresent([Tile].self, forKey: .tiles)
        startedAt = try c.decodeIfPresent(Double.self, forKey: .startedAt)
    }
}

extension ConstructActivityAttributes.ContentState.Action {
    private enum Keys: String, CodingKey { case label, send }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? ""
        send = try c.decodeIfPresent(String.self, forKey: .send) ?? ""
    }
}

extension ConstructActivityAttributes.ContentState.Tile {
    private enum Keys: String, CodingKey { case icon, value, sub, tone }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        icon = try c.decodeIfPresent(String.self, forKey: .icon) ?? ""
        value = try c.decodeIfPresent(String.self, forKey: .value) ?? ""
        sub = try c.decodeIfPresent(String.self, forKey: .sub)
        tone = try c.decodeIfPresent(String.self, forKey: .tone)
    }
}

/// Bridges ActivityKit to JS. Lives in AppDelegate.swift because the App
/// target uses explicit pbxproj file references — a separate file would
/// need to be added to the target in Xcode to compile.
@objc(LiveActivityPlugin)
public class LiveActivityPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiveActivityPlugin"
    public let jsName = "LiveActivity"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isSupported", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveIntentConfig", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "donateShareTargets", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cacheRoomAvatars", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setInbox", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "indexRooms", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "visitLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAppSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isMacApp", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "macZoom", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appIcon", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAppIcon", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copyText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lobbyVoices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLobbyVoice", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "previewLobbyVoice", returnType: CAPPluginReturnPromise)
    ]

    /// True when this iPad app is running on a Mac (Designed for iPad). The web
    /// layer uses it to scale the mobile-first UI up and hide the phantom
    /// software keyboard.
    /// ⌘+ / ⌘− / ⌘0 from the web layer: { step: 1 | -1 | 0 } → { zoom }.
    /// Without a step it only reports the current zoom.
    @objc func macZoom(_ call: CAPPluginCall) {
        guard ProcessInfo.processInfo.isiOSAppOnMac else { return call.resolve(["zoom": 1]) }
        guard let step = call.getInt("step") else { return call.resolve(["zoom": MacZoom.current]) }
        DispatchQueue.main.async {
            call.resolve(["zoom": MacZoom.apply(step: step, to: self.bridge?.webView)])
        }
    }

    /// The home-screen icon: { supported, name }, name null for the default.
    /// Alternates are the AppIcon-* sets in Assets.xcassets, listed in the
    /// target's ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES.
    @objc func appIcon(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let app = UIApplication.shared
            call.resolve(["supported": app.supportsAlternateIcons,
                          "name": app.alternateIconName as Any])
        }
    }

    /// { name }: an alternate icon's set name, or null/absent for the default.
    @objc func setAppIcon(_ call: CAPPluginCall) {
        let name = call.getString("name")
        DispatchQueue.main.async {
            UIApplication.shared.setAlternateIconName(name) { error in
                if let error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
        }
    }

    /// { text } onto the system pasteboard. The web layer uses this on the Mac,
    /// where navigator.clipboard.writeText never reaches the macOS pasteboard.
    @objc func copyText(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        DispatchQueue.main.async {
            UIPasteboard.general.string = text
            call.resolve()
        }
    }

    /// The voices the Lobby overlay can read answers in (LobbyVoice.swift):
    /// { languages: [{ language, chosen, using, voices: [{ id, name, quality }] }] }.
    /// `chosen` is the saved pick (null = automatic), `using` what it reads with now.
    @objc func lobbyVoices(_ call: CAPPluginCall) {
        call.resolve(["languages": LobbyVoiceChoice.languages.map { lang -> [String: Any] in
            [
                "language": lang,
                "chosen": LobbyVoiceChoice.saved(lang) as Any,
                "using": LobbyVoiceChoice.voice(lang).voice?.identifier as Any,
                "voices": LobbyVoiceChoice.installed(lang).map {
                    ["id": $0.identifier, "name": $0.name, "quality": LobbyVoiceChoice.quality($0)]
                },
            ]
        }])
    }

    /// { language: "en" | "tr", id }: id null goes back to automatic.
    @objc func setLobbyVoice(_ call: CAPPluginCall) {
        guard let lang = call.getString("language"), LobbyVoiceChoice.languages.contains(lang) else {
            return call.reject("language must be en or tr")
        }
        LobbyVoiceChoice.save(lang, id: call.getString("id"))
        call.resolve()
    }

    /// { language, id? }: says a sample line in that voice (or the automatic one).
    @objc func previewLobbyVoice(_ call: CAPPluginCall) {
        let lang = call.getString("language") ?? "en"
        let id = call.getString("id")
        DispatchQueue.main.async {
            LobbyVoiceChoice.preview(lang, id: id)
            call.resolve()
        }
    }

    @objc func isMacApp(_ call: CAPPluginCall) {
        call.resolve(["value": ProcessInfo.processInfo.isiOSAppOnMac])
    }

    /// Store every room's avatar for the Live Activity to draw.
    ///
    /// Deliberately separate from donateShareTargets: that one is capped and
    /// filtered by the share-sheet settings, so rooms excluded from sharing (or
    /// past the cap) had no avatar and fell back to the bundled placeholder.
    /// What the lock screen can draw shouldn't depend on sharing preferences.
    @objc func cacheRoomAvatars(_ call: CAPPluginCall) {
        let items: [(String, Data)] = (call.getArray("rooms", JSObject.self) ?? []).compactMap { room in
            guard let roomId = room["roomId"] as? String, !roomId.isEmpty,
                  let b64 = room["avatar"] as? String,
                  let data = Data(base64Encoded: b64) else { return nil }
            return (roomId, data)
        }
        call.resolve()
        DispatchQueue.global(qos: .utility).async {
            for (roomId, data) in items { AvatarCache.write(data, roomId: roomId) }
        }
    }

    /// The "What's new" widget's list, whole. No `items` forgets it (signed out).
    @objc func setInbox(_ call: CAPPluginCall) {
        let rows = call.getArray("items", JSObject.self)
        InboxStore.replace(rows?.compactMap { row in
            guard let roomId = row["roomId"] as? String, !roomId.isEmpty,
                  let name = row["name"] as? String,
                  let kind = (row["kind"] as? String).flatMap(InboxItem.Kind.init(rawValue:)) else { return nil }
            return InboxItem(roomId: roomId, name: name, kind: kind,
                             text: row["text"] as? String ?? "",
                             ts: ((row["ts"] as? NSNumber)?.doubleValue ?? 0) / 1000,
                             open: row["open"] as? Bool ?? false)
        })
        call.resolve()
    }

    /// The rooms the system search should find, whole. An empty list clears it.
    @objc func indexRooms(_ call: CAPPluginCall) {
        RoomSearchIndex.replace((call.getArray("rooms", JSObject.self) ?? []).compactMap { room in
            guard let roomId = room["roomId"] as? String, !roomId.isEmpty,
                  let name = room["name"] as? String, !name.isEmpty else { return nil }
            return RoomSearchIndex.Room(id: roomId, name: name, detail: room["detail"] as? String)
        })
        call.resolve()
    }

    /// The visit log on this device: reads it, or switches it when `enabled` is given.
    @objc func visitLog(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled")
        DispatchQueue.main.async {
            if let enabled { VisitLog.shared.setEnabled(enabled) }
            call.resolve(VisitLog.shared.status())
        }
    }

    /// Construct's page in the Settings app, where location access is changed.
    @objc func openAppSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            call.resolve()
        }
    }

    /// Donate an INSendMessageIntent per room so iOS surfaces the rooms as
    /// direct-share targets (avatars + names) in the share sheet's suggestions
    /// row. The share extension reads the picked room from the intent's
    /// conversationIdentifier. Called from JS with the current room list.
    @objc func donateShareTargets(_ call: CAPPluginCall) {
        // Pull the values on the bridge thread, then donate off the main thread
        // — donating a dozen intents inline was hitching the UI.
        let items: [(String, String, Data?)] = (call.getArray("rooms", JSObject.self) ?? []).compactMap { room in
            guard let roomId = room["roomId"] as? String, !roomId.isEmpty,
                  let name = room["name"] as? String, !name.isEmpty else { return nil }
            let avatar = (room["avatar"] as? String).flatMap { Data(base64Encoded: $0) }
            return (roomId, name, avatar)
        }
        // Rooms turned off in Settings — delete just these by group id rather
        // than deleteAll'ing (which wiped every suggestion + its avatar and
        // reset iOS's ranking on every app open).
        let remove = call.getArray("remove", String.self) ?? []
        call.resolve()
        DispatchQueue.global(qos: .utility).async {
            if !remove.isEmpty { INInteraction.delete(with: remove) { _ in } }
            // Re-donating the same groupIdentifier updates that room's donation
            // in place (refreshing its avatar) without disturbing the others.
            for (roomId, name, avatar) in items {
                // Same bytes the share sheet uses, kept on disk for the Live
                // Activity — which can't load an image any other way.
                if let avatar { AvatarCache.write(avatar, roomId: roomId) }
                let intent = INSendMessageIntent(
                    recipients: nil,
                    outgoingMessageType: .outgoingMessageText,
                    content: nil,
                    speakableGroupName: INSpeakableString(spokenPhrase: name),
                    conversationIdentifier: roomId,
                    serviceName: nil,
                    sender: nil,
                    attachments: nil
                )
                if let avatar {
                    intent.setImage(INImage(imageData: avatar), forParameterNamed: \.speakableGroupName)
                }
                let interaction = INInteraction(intent: intent, response: nil)
                interaction.groupIdentifier = roomId
                interaction.donate(completion: nil)
            }
        }
    }

    /// Persist the config the background AskConstructIntent needs (it has no
    /// access to the webview's env). Called once per launch from JS.
    @objc func saveIntentConfig(_ call: CAPPluginCall) {
        let d = IntentConfig.defaults
        let previousSecret = d.string(forKey: IntentConfig.secret)
        if let s = call.getString("secret") { d.set(s, forKey: IntentConfig.secret) }
        if let a = call.getString("apiBase") { d.set(a, forKey: IntentConfig.apiBase) }
        if let r = call.getString("room") { d.set(r, forKey: IntentConfig.room) }
        // Set together or cleared together, so a stale pair never outlives a
        // sign-in to another server.
        if let h = call.getString("homeserver"), let u = call.getString("userId") {
            d.set(h, forKey: IntentConfig.homeserver)
            d.set(u, forKey: IntentConfig.userId)
        } else {
            d.removeObject(forKey: IntentConfig.homeserver)
            d.removeObject(forKey: IntentConfig.userId)
        }
        if let t = call.getString("matrixToken") {
            d.set(t, forKey: IntentConfig.matrixToken)
        } else {
            d.removeObject(forKey: IntentConfig.matrixToken)
        }
        // Tells the web side this build keeps the Matrix token separately, so
        // it's safe to hand over a device token as `secret` (BEN-378).
        call.resolve(["matrixToken": true])
        // Activation already registered tokens with whatever was stored then —
        // on a cold launch that can be a stale credential the server refuses.
        // Re-register everything under the new one now, not on next launch.
        if let s = call.getString("secret"), s != previousSecret, #available(iOS 16.2, *) {
            LiveActivityRegistry.shared.forgetRegistrations()
            syncLiveActivityRegistrations()
        }
    }

    @objc func isSupported(_ call: CAPPluginCall) {
        if #available(iOS 16.2, *) {
            call.resolve(["supported": ActivityAuthorizationInfo().areActivitiesEnabled])
        } else {
            call.resolve(["supported": false])
        }
    }

    /// Starts a local activity (the debug overlay's test path; real ones are
    /// started by the server). Missing activityId → a fresh UUID. Starting an id
    /// that is already on screen updates it rather than stacking a duplicate.
    @objc func start(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.reject("Live Activities require iOS 16.2 or later")
            return
        }
        let activityId = call.getString("activityId") ?? UUID().uuidString
        if let existing = Self.liveActivity(activityId) {
            let state = Self.contentState(from: call, over: existing.content.state)
            Task {
                await existing.update(.init(state: state, staleDate: nil))
                call.resolve(["activityId": activityId])
            }
            return
        }
        do {
            let activity = try Activity.request(
                attributes: ConstructActivityAttributes(activityId: activityId),
                content: .init(state: Self.contentState(from: call, over: .init()), staleDate: nil),
                pushType: .token
            )
            trackLiveActivityToken(activity)
            call.resolve(["activityId": activityId])
        } catch {
            call.reject("Failed to start Live Activity: \(error.localizedDescription)")
        }
    }

    /// Merges the given fields into one activity's current state; fields left
    /// out keep their value.
    @objc func update(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.reject("Live Activities require iOS 16.2 or later")
            return
        }
        guard let activityId = call.getString("activityId"),
              let activity = Self.liveActivity(activityId) else {
            call.reject("No Live Activity on screen with that activityId")
            return
        }
        let state = Self.contentState(from: call, over: activity.content.state)
        Task {
            await activity.update(.init(state: state, staleDate: nil))
            call.resolve()
        }
    }

    /// Ends one activity, or every one when no activityId is given. The token
    /// tracker sees each end and clears its server token.
    @objc func end(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else {
            call.reject("Live Activities require iOS 16.2 or later")
            return
        }
        let activityId = call.getString("activityId")
        Task {
            for activity in Activity<ConstructActivityAttributes>.activities
            where activityId == nil || activity.attributes.activityId == activityId {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
            call.resolve()
        }
    }

    @available(iOS 16.2, *)
    private static func liveActivity(_ activityId: String) -> Activity<ConstructActivityAttributes>? {
        Activity<ConstructActivityAttributes>.activities.first {
            $0.attributes.activityId == activityId && $0.isLive
        }
    }

    private static func contentState(from call: CAPPluginCall,
                                     over base: ConstructActivityAttributes.ContentState)
        -> ConstructActivityAttributes.ContentState {
        var s = base
        if let v = call.getString("title") { s.title = v }
        if let v = call.getString("body") { s.body = v }
        if let v = call.getString("tone") { s.tone = v }
        if let v = call.getDouble("progress") { s.progress = v }
        if let v = call.getString("step") { s.step = v }
        if let v = call.getArray("actions", JSObject.self) {
            s.actions = v.prefix(3).map {
                .init(label: $0["label"] as? String ?? "", send: $0["send"] as? String ?? "")
            }
        }
        if let v = call.getString("roomId") { s.roomId = v }
        if let v = call.getString("roomName") { s.roomName = v }
        if let v = call.getDouble("endsAt") { s.endsAt = v }
        if let v = call.getArray("tiles", JSObject.self) {
            s.tiles = v.prefix(2).map {
                .init(icon: $0["icon"] as? String ?? "", value: $0["value"] as? String ?? "",
                      sub: $0["sub"] as? String, tone: $0["tone"] as? String)
            }
        }
        if let v = call.getDouble("startedAt") { s.startedAt = v }
        return s
    }
}
