import CoreLocation
import UIKit

/// Two weeks of visits, collected to decide which places are worth knowing
/// about. Off until switched on in Settings, per device.
///
/// Uses iOS's visit monitoring: the system decides that the device stopped
/// somewhere and reports the arrival, then the departure. It relaunches the app
/// in the background to do so, so `resume()` has to run on every launch.
///
/// Visits go to the Pi only, never to Vercel. The Pi is on the tailnet, so one
/// that can't be delivered waits on the device for the next visit or the next
/// time the app is opened. The Pi answers 410 once its two weeks are up, which
/// switches this off.
///
/// Main thread only, except `flush`'s request.
final class VisitLog: NSObject, CLLocationManagerDelegate {
    static let shared = VisitLog()

    private static let enabledKey = "construct.visitLog.enabled"
    private static let finishedKey = "construct.visitLog.finished"
    private static let pendingKey = "construct.visitLog.pending"
    private static let maxPending = 500

    private let defaults = UserDefaults.standard
    private var manager: CLLocationManager?
    private var sending = false

    private var enabled: Bool { defaults.bool(forKey: Self.enabledKey) }
    private var pending: [[String: Any]] {
        get { defaults.array(forKey: Self.pendingKey) as? [[String: Any]] ?? [] }
        set { defaults.set(newValue, forKey: Self.pendingKey) }
    }

    /// Call on every launch, including the background ones iOS makes to deliver
    /// a visit: the delegate has to exist for it to arrive.
    func resume() {
        if enabled { startMonitoring() }
    }

    func setEnabled(_ on: Bool) {
        defaults.set(on, forKey: Self.enabledKey)
        if on {
            defaults.removeObject(forKey: Self.finishedKey)
            startMonitoring()
            // Visits need Always. iOS asks for it once; after that it can only
            // be changed in the Settings app.
            manager?.requestAlwaysAuthorization()
        } else {
            manager?.stopMonitoringVisits()
            manager = nil
            pending = []
        }
    }

    func status() -> [String: Any] {
        let current = manager ?? CLLocationManager()
        let permission: String
        switch current.authorizationStatus {
        case .authorizedAlways: permission = "always"
        case .authorizedWhenInUse: permission = "whenInUse"
        case .notDetermined: permission = "notAsked"
        default: permission = "denied"
        }
        return [
            "enabled": enabled,
            "finished": defaults.bool(forKey: Self.finishedKey),
            "permission": permission,
            "precise": current.accuracyAuthorization == .fullAccuracy,
            "waiting": pending.count
        ]
    }

    private func startMonitoring() {
        if manager == nil {
            let m = CLLocationManager()
            m.delegate = self
            manager = m
        }
        manager?.startMonitoringVisits()
    }

    func locationManager(_ manager: CLLocationManager, didVisit visit: CLVisit) {
        guard enabled else { return }
        var row: [String: Any] = [
            "id": UUID().uuidString,
            "lat": visit.coordinate.latitude,
            "lon": visit.coordinate.longitude,
            "accuracy": visit.horizontalAccuracy,
            "seenAt": Date().timeIntervalSince1970
        ]
        // iOS uses the distant past/future for a time it doesn't know (yet).
        if visit.arrivalDate != .distantPast { row["arrivedAt"] = visit.arrivalDate.timeIntervalSince1970 }
        if visit.departureDate != .distantFuture { row["leftAt"] = visit.departureDate.timeIntervalSince1970 }
        pending = Array((pending + [row]).suffix(Self.maxPending))
        flush()
    }

    /// Send what is waiting. Safe to call at any time.
    func flush() {
        let batch = Array(pending.prefix(100))
        let config = IntentConfig.defaults
        guard enabled, !sending, !batch.isEmpty,
              let base = config.string(forKey: IntentConfig.apiBase), base.hasSuffix("/_construct"),
              let secret = config.string(forKey: IntentConfig.secret), !secret.isEmpty else { return }
        sending = true
        // A visit wakes the app for seconds only; hold on until it is delivered.
        var bgTask: UIBackgroundTaskIdentifier = .invalid
        let finish = {
            if bgTask != .invalid { UIApplication.shared.endBackgroundTask(bgTask) }
            bgTask = .invalid
        }
        bgTask = UIApplication.shared.beginBackgroundTask(withName: "visit-log") { finish() }
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        Task { @MainActor in
            let status = await intentPostResponse("\(base)/visits", secret: secret,
                                                  body: ["device": device, "visits": batch])?.status
            self.sending = false
            if status == 410 {
                self.setEnabled(false)
                self.defaults.set(true, forKey: Self.finishedKey)
            } else if let status, (200..<300).contains(status) {
                let sent = Set(batch.compactMap { $0["id"] as? String })
                self.pending = self.pending.filter { !sent.contains($0["id"] as? String ?? "") }
                if !self.pending.isEmpty { self.flush() }
            }
            finish()
        }
    }
}
