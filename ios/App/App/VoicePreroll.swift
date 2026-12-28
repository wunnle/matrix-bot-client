import AVFoundation
import Capacitor
import Foundation

// MARK: - Voice pre-roll
//
// The Action Button's whole appeal is one press → talking, and the web voice
// mode (src/hooks/useVoiceSession.ts) cannot listen until the WebView, the
// Matrix client, a token mint and a WebSocket are all up: a second or two in
// which the opening words would be lost. So ListenInLobbyIntent starts the mic
// here, natively, before the web app knows anything about it, and voice mode
// collects what it heard with VoicePreroll.take() on its way up.
//
// The buffer is a ring of 100 ms PCM16 chunks at 24 kHz — the same shape, rate
// and byte order the web capture worklet produces, so the chunks drop straight
// into its held-audio queue and go out when the socket opens.
//
// Nothing here is the web app's only path into voice mode: a build without
// this plugin simply has no pre-roll, and voice mode starts with whatever its
// own mic hears (see takePreroll() in src/lib/voice/preroll.ts).

final class VoicePreroll {
    static let shared = VoicePreroll()

    /// 24 kHz mono: what the realtime API wants, so no resampling in the web app.
    static let rate: Double = 24000
    /// 2400 samples = 100 ms, matching the web worklet's chunk.
    static let samplesPerChunk = 2400
    /// Ring ceiling (10 s), the same cap the web side keeps on held audio.
    static let maxChunks = 100
    /// Capture nobody collects is capture holding the mic for nothing.
    static let maxRun: TimeInterval = 20

    private let lock = NSLock()
    private var engine: AVAudioEngine?
    private var pending: [Int16] = []
    private var chunks: [[Int16]] = []
    private var droppedChunks = 0
    private var expiry: DispatchWorkItem?

    private let outFormat = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: VoicePreroll.rate, channels: 1, interleaved: true
    )

    var isRunning: Bool {
        lock.lock()
        defer { lock.unlock() }
        return engine != nil
    }

    /// Ask for the mic and start filling the ring. Safe to call when already
    /// running (ignored) and on a build where the user has refused the mic
    /// (nothing happens, and voice mode just starts without a pre-roll).
    func start() {
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
            guard granted else { return }
            DispatchQueue.main.async { self?.begin() }
        }
    }

    private func begin() {
        if isRunning { return }
        guard let outFormat else { return }

        // .playAndRecord rather than .record: the WebView plays the answer
        // through this same session the moment it takes over, and having it
        // reconfigure the category mid-handover costs the clicks and the
        // dropped first syllable this whole file exists to avoid.
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            return
        }

        let engine = AVAudioEngine()
        let input = engine.inputNode
        let inFormat = input.outputFormat(forBus: 0)
        guard inFormat.sampleRate > 0, let converter = AVAudioConverter(from: inFormat, to: outFormat) else { return }

        input.installTap(onBus: 0, bufferSize: 2048, format: inFormat) { [weak self] buffer, _ in
            self?.absorb(buffer, with: converter, from: inFormat)
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            return
        }

        let expire = DispatchWorkItem { [weak self] in self?.stop(releaseSession: true) }
        lock.lock()
        self.engine = engine
        pending = []
        chunks = []
        droppedChunks = 0
        expiry = expire
        lock.unlock()
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.maxRun, execute: expire)
    }

    /// Runs on the audio render thread: convert to 24 kHz PCM16 and ring-buffer it.
    private func absorb(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, from inFormat: AVAudioFormat) {
        guard let outFormat else { return }
        let ratio = Self.rate / inFormat.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 1024
        guard let out = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: capacity) else { return }

        var fed = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, out.frameLength > 0, let samples = out.int16ChannelData?[0] else { return }

        lock.lock()
        defer { lock.unlock() }
        guard engine != nil else { return } // stopped while this buffer was in flight
        pending.append(contentsOf: UnsafeBufferPointer(start: samples, count: Int(out.frameLength)))
        while pending.count >= Self.samplesPerChunk {
            chunks.append(Array(pending.prefix(Self.samplesPerChunk)))
            pending.removeFirst(Self.samplesPerChunk)
            if chunks.count > Self.maxChunks {
                chunks.removeFirst()
                droppedChunks += 1
            }
        }
    }

    /// Everything the mic heard, oldest first, as base64 PCM16 (little-endian,
    /// what fromBase64PCM16 in the web app reads). Capture stops: the WebView
    /// is about to open the mic for itself, and two consumers in one process
    /// fight over the session. The audio session stays active, because that is
    /// the handover.
    func take() -> (chunks: [String], capturedMs: Int, droppedMs: Int) {
        stop(releaseSession: false)
        lock.lock()
        let taken = chunks
        let dropped = droppedChunks
        chunks = []
        pending = []
        droppedChunks = 0
        lock.unlock()

        let encoded = taken.map { samples -> String in
            var bytes = Data(capacity: samples.count * 2)
            for sample in samples {
                let raw = UInt16(bitPattern: sample)
                bytes.append(UInt8(raw & 0xff))
                bytes.append(UInt8(raw >> 8))
            }
            return bytes.base64EncodedString()
        }
        return (encoded, taken.count * 100, dropped * 100)
    }

    /// `releaseSession`: give the mic and the audio session back (a pre-roll
    /// nobody came for). False when handing over to the WebView.
    func stop(releaseSession: Bool) {
        lock.lock()
        let engine = self.engine
        self.engine = nil
        expiry?.cancel()
        expiry = nil
        if releaseSession {
            chunks = []
            pending = []
            droppedChunks = 0
        }
        lock.unlock()

        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        if releaseSession {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }
}

/// Bridge for the two things the web app needs: collect the pre-roll, or throw
/// it away. Starting is native-only (the intent does it before the web app is
/// running, which is the entire point).
@objc(VoicePrerollPlugin)
public class VoicePrerollPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VoicePrerollPlugin"
    public let jsName = "VoicePreroll"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discard", returnType: CAPPluginReturnPromise)
    ]

    @objc func take(_ call: CAPPluginCall) {
        let result = VoicePreroll.shared.take()
        call.resolve([
            "chunks": result.chunks,
            "rate": Int(VoicePreroll.rate),
            "capturedMs": result.capturedMs,
            "droppedMs": result.droppedMs,
        ])
    }

    @objc func discard(_ call: CAPPluginCall) {
        VoicePreroll.shared.stop(releaseSession: true)
        call.resolve()
    }
}
