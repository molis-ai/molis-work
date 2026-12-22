import AVFoundation
import Foundation

/// 16 kHz mono is what speech recognizers work with; more only makes the recording larger.
let SPEECH_RATE = 16_000.0
let SPEECH_FORMAT = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: SPEECH_RATE, channels: 1, interleaved: true)!
/// AAC at this rate keeps speech clear and an hour of it under 15 MB.
let COMPRESSED_BITS_PER_SECOND = 32_000

/// One recording, in memory from its first sound to `discard` and never on disk (decision 68). It keeps what its reader needs: plain samples
/// for the recognizer of this computer, AAC for a service. The system's audio thread adds to it; everything else runs on `work`.
final class Recorder: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private let compressed: Bool
    private var samples: [AVAudioPCMBuffer] = []
    private var packets: [AVAudioCompressedBuffer] = []
    private var packetBytes = 0
    private var encoder: AVAudioConverter?
    private var frames: AVAudioFramePosition = 0
    private var level: Float = 0
    private var running = false
    private var changed: NSObjectProtocol?

    init(compressed: Bool) { self.compressed = compressed }

    var seconds: Double { lock.withLock { Double(frames) / SPEECH_RATE } }
    var byteCount: Int { lock.withLock { packetBytes } }
    /// How loud it is now, 0 to 1, over the range a speaking voice moves in (-50 dB to -10 dB).
    var loudness: Double { lock.withLock { Double(min(1, max(0, (level + 50) / 40))) } }

    /// `interrupted` is told once when the microphone goes away meanwhile (unplugged, taken over); what was recorded so far is kept.
    func start(interrupted: @escaping @Sendable () -> Void) throws {
        let input = engine.inputNode, source = input.outputFormat(forBus: 0)
        guard source.sampleRate > 0, source.channelCount > 0 else { throw HelperError("voice.no_microphone", "no input device") }
        guard let converter = AVAudioConverter(from: source, to: SPEECH_FORMAT) else { throw HelperError("voice.no_microphone", "cannot convert the input format") }
        if compressed { try prepareEncoder() }
        input.installTap(onBus: 0, bufferSize: 4096, format: source) { [weak self] buffer, _ in self?.take(buffer, converter) }
        changed = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { _ in interrupted() }
        engine.prepare()
        do { try engine.start() } catch {
            input.removeTap(onBus: 0)
            throw HelperError("voice.no_microphone", "the microphone did not start: \(error.localizedDescription)")
        }
        running = true
    }

    func prepareEncoder() throws {
        var description = AudioStreamBasicDescription(mSampleRate: SPEECH_RATE, mFormatID: kAudioFormatMPEG4AAC, mFormatFlags: 0, mBytesPerPacket: 0,
            mFramesPerPacket: 1024, mBytesPerFrame: 0, mChannelsPerFrame: 1, mBitsPerChannel: 0, mReserved: 0)
        guard let format = AVAudioFormat(streamDescription: &description), let made = AVAudioConverter(from: SPEECH_FORMAT, to: format) else {
            throw HelperError("voice.encoder", "no AAC encoder")
        }
        made.bitRate = COMPRESSED_BITS_PER_SECOND
        encoder = made
    }

    func finishEncoding() { lock.withLock { if compressed { encode(nil) } } }

    func take(_ buffer: AVAudioPCMBuffer, _ converter: AVAudioConverter) {
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * SPEECH_RATE / buffer.format.sampleRate) + 64
        guard let speech = AVAudioPCMBuffer(pcmFormat: SPEECH_FORMAT, frameCapacity: capacity) else { return }
        var given = false
        var problem: NSError?
        converter.convert(to: speech, error: &problem) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true
            status.pointee = .haveData
            return buffer
        }
        guard problem == nil, speech.frameLength > 0, let raw = speech.int16ChannelData?[0] else { return }
        var sum: Float = 0
        for index in 0..<Int(speech.frameLength) { let value = Float(raw[index]) / Float(Int16.max); sum += value * value }
        let decibels = 20 * log10(max(sqrt(sum / Float(speech.frameLength)), 1e-6))
        lock.withLock {
            frames += AVAudioFramePosition(speech.frameLength)
            level = decibels
            if compressed { encode(speech) } else { samples.append(speech) }
        }
    }

    /// Feeds the encoder what came in, or with nil its last samples, and keeps every packet it gives back.
    private func encode(_ speech: AVAudioPCMBuffer?) {
        guard let encoder else { return }
        var given = false
        while true {
            let packet = AVAudioCompressedBuffer(format: encoder.outputFormat, packetCapacity: 8, maximumPacketSize: encoder.maximumOutputPacketSize)
            var problem: NSError?
            let status = encoder.convert(to: packet, error: &problem) { _, state in
                if given || speech == nil { state.pointee = speech == nil ? .endOfStream : .noDataNow; return nil }
                given = true
                state.pointee = .haveData
                return speech
            }
            if packet.byteLength > 0 { packets.append(packet); packetBytes += Int(packet.byteLength) }
            if status != .haveData || packet.byteLength == 0 { return }
        }
    }

    /// Lets the microphone go. The recording stays until `discard`.
    func stop() {
        guard running else { return }
        running = false
        if let changed { NotificationCenter.default.removeObserver(changed) }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        finishEncoding()
    }

    func discard() {
        stop()
        lock.withLock { samples = []; packets = []; packetBytes = 0; frames = 0 }
    }

    /// The samples, for the recognizer of this computer.
    func speech() -> [AVAudioPCMBuffer] { lock.withLock { samples } }

    /// The recording as an M4A file in memory, for a service.
    func m4a() throws -> Data {
        try lock.withLock {
            guard let encoder, !packets.isEmpty else { throw HelperError("voice.empty", "nothing was recorded") }
            return try MemoryAudioFile.m4a(packets, format: encoder.outputFormat, cookie: encoder.magicCookie)
        }
    }
}

/// Core Audio writes a file through these callbacks into memory instead of a path.
final class MemoryAudioFile {
    private var bytes = Data()

    static func m4a(_ packets: [AVAudioCompressedBuffer], format: AVAudioFormat, cookie: Data?) throws -> Data {
        let memory = MemoryAudioFile()
        var file: AudioFileID?
        let client = Unmanaged.passUnretained(memory).toOpaque()
        try check(AudioFileInitializeWithCallbacks(client, { client, position, count, buffer, actual in
            let memory = Unmanaged<MemoryAudioFile>.fromOpaque(client).takeUnretainedValue()
            let start = min(Int(position), memory.bytes.count), end = min(start + Int(count), memory.bytes.count)
            memory.bytes.copyBytes(to: buffer.assumingMemoryBound(to: UInt8.self), from: start..<end)
            actual.pointee = UInt32(end - start)
            return noErr
        }, { client, position, count, buffer, actual in
            let memory = Unmanaged<MemoryAudioFile>.fromOpaque(client).takeUnretainedValue()
            let start = Int(position), end = start + Int(count)
            if memory.bytes.count < end { memory.bytes.append(Data(count: end - memory.bytes.count)) }
            memory.bytes.replaceSubrange(start..<end, with: buffer, count: Int(count))
            actual.pointee = count
            return noErr
        }, { client in Int64(Unmanaged<MemoryAudioFile>.fromOpaque(client).takeUnretainedValue().bytes.count) }, { client, size in
            let memory = Unmanaged<MemoryAudioFile>.fromOpaque(client).takeUnretainedValue()
            if Int(size) < memory.bytes.count { memory.bytes.removeSubrange(Int(size)...) } else { memory.bytes.append(Data(count: Int(size) - memory.bytes.count)) }
            return noErr
        }, kAudioFileM4AType, format.streamDescription, [], &file))
        guard let file else { throw HelperError("voice.encoder", "no audio file") }
        do {
            if let cookie { try check(cookie.withUnsafeBytes { AudioFileSetProperty(file, kAudioFilePropertyMagicCookieData, UInt32($0.count), $0.baseAddress!) }) }
            var written: Int64 = 0
            for packet in packets {
                var count = packet.packetCount
                try check(AudioFileWritePackets(file, false, packet.byteLength, packet.packetDescriptions, written, &count, packet.data))
                written += Int64(count)
            }
        } catch { AudioFileClose(file); throw error }
        try check(AudioFileClose(file))
        return memory.bytes
    }

    private static func check(_ status: OSStatus) throws {
        guard status == noErr else { throw HelperError("voice.encoder", "audio file error \(status)") }
    }
}
