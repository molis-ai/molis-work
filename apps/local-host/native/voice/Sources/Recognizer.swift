import AVFoundation
import Foundation
import Speech

/// Speech to text on this computer, with the recognizer macOS 26 brought. Nothing leaves the computer: its models are the system's own, and
/// one that is not there yet is fetched by the system itself the first time a language is used.
@available(macOS 26.0, *)
enum Recognizer {
    private static func transcriber(_ language: String) async throws -> SpeechTranscriber {
        guard SpeechTranscriber.isAvailable, let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: language)) else {
            throw HelperError("voice.language_unsupported", "no recognizer for \(language)")
        }
        return SpeechTranscriber(locale: locale, preset: .transcription)
    }

    /// Makes the language ready; `fetching` is told when the system has to download it first.
    static func prepare(_ language: String, fetching: () -> Void) async throws {
        let module = try await transcriber(language)
        do {
            guard let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) else { return }
            fetching()
            try await request.downloadAndInstall()
        } catch is CancellationError { throw CancellationError() } catch {
            throw HelperError("voice.language_download", "the language could not be fetched: \(error.localizedDescription)")
        }
    }

    static func text(of recording: [AVAudioPCMBuffer], language: String) async throws -> String {
        let module = try await transcriber(language)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else { throw HelperError("voice.recognizer", "no audio format") }
        let analyzer = SpeechAnalyzer(modules: [module])
        let inputs = try recording.map { AnalyzerInput(buffer: try converted($0, to: format)) }
        let heard = Task { try await module.results.reduce(into: "") { text, result in if result.isFinal { text += String(result.text.characters) } } }
        do {
            // The person let go: the recognizer stops at once and lets its share of the recording go too.
            return try await withTaskCancellationHandler {
                let last = try await analyzer.analyzeSequence(AsyncStream { stream in for input in inputs { stream.yield(input) }; stream.finish() })
                try Task.checkCancellation()
                if let last { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
                return spaced(try await heard.value)
            } onCancel: { Task { await analyzer.cancelAndFinishNow() } }
        } catch {
            heard.cancel()
            await analyzer.cancelAndFinishNow()
            throw error
        }
    }

    /// The recognizer puts spaces around full-width punctuation, where Chinese and Japanese write none.
    private static func spaced(_ text: String) -> String {
        // Only space separators. Keep paragraph breaks and tabs from the transcript.
        text.replacingOccurrences(of: "\\p{Zs}*([，。！？、；：「」『』（）])\\p{Zs}*", with: "$1", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func converted(_ buffer: AVAudioPCMBuffer, to format: AVAudioFormat) throws -> AVAudioPCMBuffer {
        if buffer.format == format { return buffer }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 64
        guard let converter = AVAudioConverter(from: buffer.format, to: format), let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else {
            throw HelperError("voice.recognizer", "cannot convert the recording")
        }
        var given = false
        var problem: NSError?
        converter.convert(to: output, error: &problem) { _, status in
            if given { status.pointee = .endOfStream; return nil }
            given = true
            status.pointee = .haveData
            return buffer
        }
        if let problem { throw problem }
        return output
    }
}
