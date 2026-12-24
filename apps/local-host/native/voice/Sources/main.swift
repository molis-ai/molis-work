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

/// One recording at a time. What waits for the person, a download or the recognizer (`prepare`, `recognize`) starts on the actor in request
/// order and awaits off-actor, so letting go cancels it at once and a stale task can never act on a newer take.
actor Dictation {
    private let channel: Channel
    private var generation: UInt64 = 0
    private var recorder: Recorder?
    private var reports: Task<Void, Never>?
    private var preparing: Task<Void, Error>?
    private var recognizing: Task<String, Error>?
    private var file: Data?

    init(_ channel: Channel) { self.channel = channel }

    func answer(_ op: String, _ params: [String: Any]) throws -> [String: Any] {
        switch op {
        case "start": return try start(compressed: params["compressed"] as? Bool ?? false)
        case "stop": return try stop()
        case "read": return try read(offset: params["offset"] as? Int ?? 0, length: params["length"] as? Int ?? 0)
        case "discard": discard(); return [:]
        case "open_settings": openSettings(); return [:]
        default: throw HelperError("helper.unknown_op", "unknown op \(op)")
        }
    }

    func beginPrepare(language: String, device: Bool) -> (generation: UInt64, task: Task<Void, Error>) {
        preparing?.cancel()
        generation &+= 1
        let expected = generation, channel = channel
        let task = Task<Void, Error> {
            guard await AVCaptureDevice.requestAccess(for: .audio) else {
                throw HelperError("voice.microphone_denied", "the microphone is not allowed")
            }
            try Task.checkCancellation()
            guard self.isCurrent(expected) else { throw CancellationError() }
            if device {
                guard #available(macOS 26.0, *) else { throw HelperError("voice.recognizer", "needs macOS 26") }
                try await Recognizer.prepare(language) {
                    if !Task.isCancelled { channel.send(["event": "fetching_language"]) }
                }
            }
            try Task.checkCancellation()
            guard self.isCurrent(expected) else { throw CancellationError() }
        }
        preparing = task
        return (expected, task)
    }

    func finishPrepare(_ expected: UInt64, result: Result<Void, Error>) throws -> [String: Any] {
        if generation == expected { preparing = nil }
        guard generation == expected else { throw HelperError("voice.cancelled", "discarded") }
        try result.get()
        return [:]
    }

    private func start(compressed: Bool) throws -> [String: Any] {
        discard()
        let expected = generation
        let made = Recorder(compressed: compressed), channel = channel
        try made.start {
            Task { if await self.isCurrent(expected) { channel.send(["event": "interrupted"]) } }
        }
        recorder = made
        reports = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(REPORT_INTERVAL))
                if Task.isCancelled { return }
                guard self.isCurrent(expected) else { return }
                channel.send(["event": "level", "seconds": made.seconds, "level": made.loudness, "bytes": made.byteCount])
            }
        }
        return [:]
    }

    private func stop() throws -> [String: Any] {
        guard let recorder else { throw HelperError("voice.empty", "nothing was recorded") }
        reports?.cancel()
        recorder.stop()
        return ["seconds": recorder.seconds]
    }

    func beginRecognize(language: String) throws -> (generation: UInt64, task: Task<String, Error>) {
        guard let recorder else { throw HelperError("voice.empty", "nothing was recorded") }
        guard #available(macOS 26.0, *) else { throw HelperError("voice.recognizer", "needs macOS 26") }
        recognizing?.cancel()
        generation &+= 1
        let expected = generation, speech = recorder.speech()
        let task = Task<String, Error> { try await Recognizer.text(of: speech, language: language) }
        recognizing = task
        return (expected, task)
    }

    func finishRecognize(_ expected: UInt64, result: Result<String, Error>) throws -> [String: Any] {
        if generation == expected { recognizing = nil }
        guard generation == expected else { throw HelperError("voice.cancelled", "discarded") }
        return ["text": try result.get()]
    }

    func isCurrent(_ expected: UInt64) -> Bool { generation == expected }

    /// The recording for a service, a piece at a time: one line never holds all of it.
    private func read(offset: Int, length: Int) throws -> [String: Any] {
        guard let recorder else { throw HelperError("voice.empty", "nothing was recorded") }
        let bytes = try file ?? recorder.m4a()
        file = bytes
        guard offset >= 0, length > 0, offset <= bytes.count else { throw HelperError("helper.bad_params", "bad range") }
        return ["total": bytes.count, "bytes": bytes.subdata(in: offset..<min(offset + length, bytes.count)).base64EncodedString()]
    }

    private func discard() {
        generation &+= 1
        preparing?.cancel()
        preparing = nil
        reports?.cancel()
        reports = nil
        recognizing?.cancel()
        recognizing = nil
        recorder?.discard()
        recorder = nil
        file = nil
    }

    private func openSettings() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")!)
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

struct Request: @unchecked Sendable { let id: Any; let op: String; let params: [String: Any] }

func sendReply(_ id: Any, _ result: Result<[String: Any], Error>) {
    switch result {
    case .success(let value): channel.send(["id": id, "ok": true, "result": value])
    case .failure(let error as HelperError): channel.send(["id": id, "ok": false, "error": ["code": error.code, "message": error.message]])
    case .failure(let error): channel.send(["id": id, "ok": false, "error": ["code": "voice.recognizer", "message": String(describing: error)]])
    }
}

// In the order they were asked: a `discard` sent after a `start` finds the recording that `start` made, and never the next one.
let requests = AsyncStream<Request> { asked in
    Thread.detachNewThread {
        channel.readLines { line in
            guard let id = line["id"], let op = line["op"] as? String else { return }
            asked.yield(Request(id: id, op: op, params: line["params"] as? [String: Any] ?? [:]))
        }
        exit(0)
    }
}
Task {
    for await request in requests {
        switch request.op {
        case "prepare":
            let started = await dictation.beginPrepare(language: request.params["language"] as? String ?? "", device: request.params["device"] as? Bool ?? false)
            Task {
                let outcome: Result<Void, Error>
                do { try await started.task.value; outcome = .success(()) } catch { outcome = .failure(error) }
                do { sendReply(request.id, .success(try await dictation.finishPrepare(started.generation, result: outcome))) }
                catch { sendReply(request.id, .failure(error)) }
            }
        case "recognize":
            do {
                let started = try await dictation.beginRecognize(language: request.params["language"] as? String ?? "")
                Task {
                    let outcome: Result<String, Error>
                    do { outcome = .success(try await started.task.value) } catch { outcome = .failure(error) }
                    do { sendReply(request.id, .success(try await dictation.finishRecognize(started.generation, result: outcome))) }
                    catch { sendReply(request.id, .failure(error)) }
                }
            } catch {
                sendReply(request.id, .failure(error))
            }
        default:
            do { sendReply(request.id, .success(try await dictation.answer(request.op, request.params))) }
            catch { sendReply(request.id, .failure(error)) }
            // A running process may keep the answer about the microphone it started with; the next press starts one that reads the new one.
            if request.op == "open_settings" { exit(0) }
        }
    }
}
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
