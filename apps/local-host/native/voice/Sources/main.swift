import AppKit
import AVFoundation
import Speech

/*
 * Molis Work Voice Helper (120-2).
 *
 * The one process that opens the microphone, and on macOS 26 the one that turns speech into text. It decides nothing: the Host's voice
 * service, on the person's own press, says when to start, stop and let go. It is an app of its own, launched through LaunchServices, so
 * macOS records the microphone permission under "Molis Work Voice Helper" whichever way the Host was started (desktop app, LaunchAgent,
 * terminal), and it holds no other permission. It speaks JSON lines over the Unix socket the Host opened and exits when that closes.
 */

let HELPER_VERSION = "1"
/// How often the page hears how loud it is and how long it has been.
let REPORT_INTERVAL = 0.1

func argument(_ name: String) -> String? {
    guard let at = CommandLine.arguments.firstIndex(of: name), at + 1 < CommandLine.arguments.count else { return nil }
    return CommandLine.arguments[at + 1]
}

/// One recording at a time, and one request at a time on it: an actor keeps both in order without holding a thread while something is waited for.
actor Dictation {
    private let channel: Channel
    private var recorder: Recorder?
    private var reports: Task<Void, Never>?

    init(_ channel: Channel) { self.channel = channel }

    func answer(_ op: String, _ params: [String: Any]) async throws -> [String: Any] {
        switch op {
        case "prepare": return try await prepare(language: params["language"] as? String ?? "", device: params["device"] as? Bool ?? false)
        case "start": return try start(compressed: params["compressed"] as? Bool ?? false)
        case "stop": return try stop()
        case "recognize": return try await recognize(language: params["language"] as? String ?? "")
        case "read": return try read(offset: params["offset"] as? Int ?? 0, length: params["length"] as? Int ?? 0)
        case "discard": discard(); return [:]
        case "open_settings": return try openSettings(params["permission"] as? String ?? "")
        default: throw HelperError("helper.unknown_op", "unknown op \(op)")
        }
    }

    private func prepare(language: String, device: Bool) async throws -> [String: Any] {
        guard await AVCaptureDevice.requestAccess(for: .audio) else { throw HelperError("voice.microphone_denied", "the microphone is not allowed") }
        if device {
            guard #available(macOS 26.0, *) else { throw HelperError("voice.recognizer", "needs macOS 26") }
            let channel = channel
            try await Recognizer.prepare(language) { channel.send(["event": "fetching_language"]) }
        }
        return [:]
    }

    private func start(compressed: Bool) throws -> [String: Any] {
        discard()
        let made = Recorder(compressed: compressed), channel = channel
        try made.start { channel.send(["event": "interrupted"]) }
        recorder = made
        reports = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(REPORT_INTERVAL))
                if Task.isCancelled { return }
                channel.send(["event": "level", "seconds": made.seconds, "level": made.loudness, "bytes": made.byteCount])
            }
        }
        return [:]
    }

    private var file: Data?

    private func stop() throws -> [String: Any] {
        guard let recorder else { throw HelperError("voice.empty", "nothing was recorded") }
        reports?.cancel()
        recorder.stop()
        return ["seconds": recorder.seconds]
    }

    private func recognize(language: String) async throws -> [String: Any] {
        guard let recorder else { throw HelperError("voice.empty", "nothing was recorded") }
        guard #available(macOS 26.0, *) else { throw HelperError("voice.recognizer", "needs macOS 26") }
        return ["text": try await Recognizer.text(of: recorder.speech(), language: language)]
    }

    /// The recording for a service, a piece at a time: one line never holds all of it.
    private func read(offset: Int, length: Int) throws -> [String: Any] {
        guard let recorder else { throw HelperError("voice.empty", "nothing was recorded") }
        let bytes = try file ?? recorder.m4a()
        file = bytes
        guard offset >= 0, length > 0, offset <= bytes.count else { throw HelperError("helper.bad_params", "bad range") }
        return ["total": bytes.count, "bytes": bytes.subdata(in: offset..<min(offset + length, bytes.count)).base64EncodedString()]
    }

    private func discard() {
        reports?.cancel()
        reports = nil
        recorder?.discard()
        recorder = nil
        file = nil
    }

    private func openSettings(_ permission: String) throws -> [String: Any] {
        let panes = ["microphone": "Privacy_Microphone", "speech_recognition": "Privacy_SpeechRecognition"]
        guard let pane = panes[permission], let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") else { throw HelperError("helper.bad_params", "unknown permission") }
        NSWorkspace.shared.open(url)
        return [:]
    }
}

func status() -> [String: Any] {
    var device = false
    if #available(macOS 26.0, *) { device = SpeechTranscriber.isAvailable }
    return ["version": HELPER_VERSION, "pid": ProcessInfo.processInfo.processIdentifier, "device_recognition": device]
}

guard let path = argument("--socket"), let token = argument("--token") else {
    FileHandle.standardError.write(Data("Molis Work starts this helper itself.\n".utf8))
    exit(64)
}
let channel: Channel
do { channel = try Channel(path: path) } catch { exit(69) }
let dictation = Dictation(channel)
channel.send(["event": "hello", "token": token, "status": status()])

Thread.detachNewThread {
    channel.readLines { request in
        guard let id = request["id"], let op = request["op"] as? String else { return }
        nonisolated(unsafe) let asked = (id: id, params: request["params"] as? [String: Any] ?? [:])
        Task {
            do { channel.send(["id": asked.id, "ok": true, "result": try await dictation.answer(op, asked.params)]) }
            catch let error as HelperError { channel.send(["id": asked.id, "ok": false, "error": ["code": error.code, "message": error.message]]) }
            catch { channel.send(["id": asked.id, "ok": false, "error": ["code": "voice.recognizer", "message": String(describing: error)]]) }
        }
    }
    exit(0)
}
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
