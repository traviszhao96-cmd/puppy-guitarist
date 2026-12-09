import AVFoundation
import JavaScriptCore

struct GuitarSoloNote {
    enum Articulation: String { case pick, bend, slide, vibrato, hammerOn = "hammer-on" }

    let pitch: Int
    let fromPitch: Int?
    let velocity: Float
    let articulation: Articulation
    let rate: Int
}

final class GuitarSoloMelody {
    private let context: JSContext
    private let engine: JSValue

    init?(resources: URL) {
        guard let context = JSContext() else { return nil }
        for filename in ["solo-phrases.js", "solo-engine.js"] {
            let url = resources.appendingPathComponent(filename)
            guard let script = try? String(contentsOf: url, encoding: .utf8) else { return nil }
            context.evaluateScript(script, withSourceURL: url)
            guard context.exception == nil else { return nil }
        }
        guard let engine = context.evaluateScript("new PuppySolo.SoloEngine(PuppyLicks)"),
              engine.isObject, context.exception == nil else { return nil }
        self.context = context
        self.engine = engine
    }

    func reset() { engine.invokeMethod("reset", withArguments: []) }

    func next(at timestamp: TimeInterval, tonic: Int, style: String, accent: Bool) -> GuitarSoloNote? {
        let settings: [String: Any] = ["sessionId": 1, "tonic": tonic, "style": style]
        guard let event = engine.invokeMethod("trigger", withArguments: [timestamp * 1000, settings, accent]),
              event.isObject, context.exception == nil,
              let pitch = event.forProperty("pitch"), pitch.isNumber,
              let velocity = event.forProperty("velocity"), velocity.isNumber,
              let articulation = event.forProperty("articulation")?.toString() else { return nil }
        let previous = event.forProperty("fromPitch").flatMap { $0.isNumber ? Int($0.toInt32()) : nil }
        return GuitarSoloNote(pitch: Int(pitch.toInt32()),
                              fromPitch: previous,
                              velocity: Float(velocity.toDouble()),
                              articulation: GuitarSoloNote.Articulation(rawValue: articulation) ?? .pick,
                              rate: Int(event.forProperty("rate")?.toInt32() ?? 1))
    }
}

private final class GuitarSoloVoices {
    private struct Voice {
        let buffer: AVAudioPCMBuffer
        var cursor = 0
        var release = 0
        var remaining = 0
        var gain: Float = 1
    }

    private let lock = NSLock()
    // Eight slots let a 4-note chord ring out while the next one starts.
    private var voices = [Voice?](repeating: nil, count: 8)
    private var slot = 0

    /// `cutPrevious` is true for a lead note (legato: fade the old note out),
    /// false for the 2nd..nth voice of a chord so the notes stack instead of
    /// chopping each other off.
    func strike(_ buffer: AVAudioPCMBuffer, release: Int,
                gain: Float = 1, cutPrevious: Bool = true) {
        lock.lock()
        defer { lock.unlock() }
        if cutPrevious {
            let previous = (slot + voices.count - 1) % voices.count
            voices[previous]?.release = release
            voices[previous]?.remaining = release
        }
        voices[slot] = Voice(buffer: buffer, gain: gain)
        slot = (slot + 1) % voices.count
    }

    func clear() {
        lock.lock()
        defer { lock.unlock() }
        for index in voices.indices { voices[index] = nil }
    }

    func render(into output: UnsafeMutablePointer<Float>, frames: Int) -> Bool {
        output.initialize(repeating: 0, count: frames)
        guard lock.try() else { return false }
        defer { lock.unlock() }
        var sounded = false
        for index in voices.indices {
            guard var voice = voices[index], let samples = voice.buffer.floatChannelData?[0] else { continue }
            let end = Int(voice.buffer.frameLength)
            let left = voice.release == 0 ? end - voice.cursor : min(end - voice.cursor, voice.remaining)
            let count = min(frames, left)
            guard count > 0 else { continue }
            sounded = true
            if voice.release == 0 {
                for frame in 0..<count { output[frame] += samples[voice.cursor + frame] * voice.gain }
            } else {
                let slope = 1 / Float(voice.release)
                for frame in 0..<count {
                    output[frame] += samples[voice.cursor + frame]
                        * Float(voice.remaining - frame) * slope * voice.gain
                }
                voice.remaining -= count
            }
            voice.cursor += count
            voices[index] = voice
        }
        return sounded
    }
}

final class GuitarSoloSound {
    enum Pickup: String { case stratNeck = "strat-neck", stratBridge = "strat-bridge", tele = "freepats-direct" }
    enum Amp: String { case marshall, orange, mesa, hiwatt, vox, fender }

    private struct Take {
        let data: AVAudioPCMBuffer
        var rate: Double { data.format.sampleRate }
    }

    private struct Zone {
        let pitch: Int
        let picked: Take
        let soft: Take?
        let alternate: Take?
    }

    private struct Voicing {
        let drive: Float
        let highpass: Float
        let middle: Float
        let boost: Float
        let cabinet: Float
        let reverb: Float
    }

    let engine = AVAudioEngine()
    private let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
    private let mixer = AVAudioMixerNode()
    private let eq = AVAudioUnitEQ(numberOfBands: 3)
    private let reverb = AVAudioUnitReverb()
    private let voices = GuitarSoloVoices()
    private var zones: [Zone] = []
    private var bankKey: String?
    private var usesCapture = false
    private var index = 0
    private var currentAmp: Amp?
    private var drive: Float = 1
    private let resources: URL

    init(resources: URL) {
        self.resources = resources
        let effectsFormat = AVAudioFormat(standardFormatWithSampleRate: format.sampleRate, channels: 2)!
        let source = AVAudioSourceNode(format: format) { [voices] silence, _, count, buffers in
            guard let data = UnsafeMutableAudioBufferListPointer(buffers).first?.mData else {
                silence.pointee = true
                return noErr
            }
            let sounded = voices.render(into: data.assumingMemoryBound(to: Float.self), frames: Int(count))
            silence.pointee = ObjCBool(!sounded)
            return noErr
        }
        engine.attach(source)
        engine.attach(mixer)
        engine.attach(eq)
        engine.attach(reverb)
        engine.connect(source, to: mixer, format: format)
        engine.connect(mixer, to: eq, format: effectsFormat)
        engine.connect(eq, to: reverb, format: effectsFormat)
        engine.connect(reverb, to: engine.mainMixerNode, format: effectsFormat)
        mixer.outputVolume = 0.82
        eq.bands[0].filterType = .highPass
        eq.bands[1].filterType = .parametric
        eq.bands[1].bandwidth = 1.3
        eq.bands[2].filterType = .lowPass
        eq.bands.forEach { $0.bypass = false }
        reverb.loadFactoryPreset(.smallRoom)
    }

    @discardableResult func prepare(pickup: Pickup, amp: Amp) -> Bool {
        let key = "\(amp.rawValue)/\(pickup.rawValue)"
        if bankKey == key { return true }
        let captured = readBank(resources.appendingPathComponent("amps/\(key)", isDirectory: true))
        let samples = captured.isEmpty
            ? readBank(resources.appendingPathComponent("instruments/\(pickup.rawValue)", isDirectory: true))
            : captured
        guard !samples.isEmpty else { return false }
        bankKey = key
        zones = samples
        usesCapture = !captured.isEmpty
        eq.bypass = usesCapture
        if amp != currentAmp { select(amp) }
        return true
    }

    private func readBank(_ folder: URL) -> [Zone] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        func load(_ url: URL) -> Take? {
            guard let file = try? AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false),
                  file.length > 1, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat,
                                                                frameCapacity: AVAudioFrameCount(file.length)),
                  (try? file.read(into: buffer)) != nil else { return nil }
            return Take(data: buffer)
        }
        return files.compactMap { url -> Zone? in
            guard url.pathExtension == "wav", let pitch = Int(url.deletingPathExtension().lastPathComponent),
                  let picked = load(url) else { return nil }
            return Zone(pitch: pitch, picked: picked,
                        soft: load(folder.appendingPathComponent("\(pitch)-soft.wav")),
                        alternate: load(folder.appendingPathComponent("\(pitch)-alt.wav")))
        }.sorted { $0.pitch < $1.pitch }
    }

    private func chooseTake(for note: GuitarSoloNote) -> (Zone, Take)? {
        guard let zone = zones.min(by: { abs($0.pitch - note.pitch) < abs($1.pitch - note.pitch) }) else {
            return nil
        }
        let soft = note.velocity < 0.75 || note.articulation == .hammerOn
        let take = (soft ? zone.soft : nil)
            ?? (index.isMultiple(of: 2) ? nil : zone.alternate)
            ?? zone.picked
        return (zone, take)
    }

    @discardableResult func play(_ note: GuitarSoloNote, pickup: Pickup, amp: Amp, volume: Float) -> Bool {
        guard prepare(pickup: pickup, amp: amp),
              let (zone, take) = chooseTake(for: note) else { return false }
        engine.mainMixerNode.outputVolume = volume
        if !engine.isRunning {
            do { try engine.start() } catch { return false }
        }
        guard let buffer = render(note, from: take, samplePitch: zone.pitch) else { return false }
        index &+= 1
        let release = note.rate >= 8 ? 0.035 : 0.065
        voices.strike(buffer, release: Int(format.sampleRate * release))
        return true
    }

    /// Strikes several notes at once. Each voice gets a lower gain so a
    /// stacked chord doesn't clip the mixer; only the first voice fades out
    /// whatever was ringing before.
    @discardableResult func playChord(_ notes: [GuitarSoloNote], pickup: Pickup,
                                      amp: Amp, volume: Float) -> Bool {
        guard !notes.isEmpty, prepare(pickup: pickup, amp: amp) else { return false }
        engine.mainMixerNode.outputVolume = volume
        if !engine.isRunning {
            do { try engine.start() } catch { return false }
        }
        let gain = min(1, 1.5 / Float(notes.count))
        var played = false
        for (position, note) in notes.enumerated() {
            guard let (zone, take) = chooseTake(for: note),
                  let buffer = render(note, from: take, samplePitch: zone.pitch) else { continue }
            index &+= 1
            let release = note.rate >= 8 ? 0.035 : 0.065
            voices.strike(buffer, release: Int(format.sampleRate * release),
                          gain: gain, cutPrevious: position == 0)
            played = true
        }
        return played
    }

    func stop() {
        engine.stop()
        voices.clear()
    }

    private func select(_ amp: Amp) {
        currentAmp = amp
        let values: Voicing
        switch amp {
        case .marshall: values = Voicing(drive: 2.3, highpass: 90, middle: 980, boost: 3.5, cabinet: 3400, reverb: 11)
        case .orange: values = Voicing(drive: 2.7, highpass: 65, middle: 370, boost: 4.5, cabinet: 3000, reverb: 8)
        case .mesa: values = Voicing(drive: 4.0, highpass: 70, middle: 430, boost: -4, cabinet: 3300, reverb: 7)
        case .hiwatt: values = Voicing(drive: 1.15, highpass: 72, middle: 720, boost: 0.8, cabinet: 5500, reverb: 8)
        case .vox: values = Voicing(drive: 1.45, highpass: 118, middle: 1320, boost: 4.6, cabinet: 4900, reverb: 13)
        case .fender: values = Voicing(drive: 1.1, highpass: 82, middle: 790, boost: 1.6, cabinet: 5300, reverb: 17)
        }
        drive = values.drive
        eq.bands[0].frequency = values.highpass
        eq.bands[1].frequency = values.middle
        eq.bands[1].gain = values.boost
        eq.bands[2].frequency = values.cabinet
        reverb.wetDryMix = values.reverb
    }

    private func render(_ note: GuitarSoloNote, from take: Take, samplePitch: Int) -> AVAudioPCMBuffer? {
        let rate = format.sampleRate
        let stride = pow(2, Double(note.pitch - samplePitch) / 12) * take.rate / rate
        let length = Int(take.data.frameLength)
        let frames = Int(min(rate * 1.35, Double(length - 1) / stride))
        guard frames > 1, let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
              let destination = output.floatChannelData?[0], let source = take.data.floatChannelData?[0] else { return nil }
        // Match the Solo Lab reference: captures already contain the natural
        // pickup attack and cabinet tail, so the envelope only lifts the note in,
        // holds full level until 86% of the duration, then lets the tail decay.
        // The old hard 65 ms fade-out chopped the string ring and made the voice
        // sound like a plucked key instrument instead of a guitar.
        let attack = Int(rate * (note.articulation == .hammerOn ? 0.012 : 0.001))
        let strength = usesCapture ? 0.65 + 0.35 * note.velocity : pow(note.velocity, 1.6) * (0.86 / sqrt(drive))
        let saturation = usesCapture ? 1 : drive
        let holdFrame = Int(Float(frames) * 0.86)
        let addVibrato = note.rate < 6 && note.pitch >= 60
        let slide = Double(max(-325, min(325, ((note.fromPitch ?? note.pitch) - note.pitch) * 100)))
        var position = 0.0
        var frame = 0
        while frame < frames && position < Double(length - 1) {
            let sample = Int(position)
            let mix = Float(position - Double(sample))
            let value = (source[sample] + (source[sample + 1] - source[sample]) * mix) * saturation
            let envelope: Float
            if usesCapture {
                if frame < attack { envelope = Float(frame) / Float(max(1, attack)) }
                else if frame < holdFrame { envelope = 1 }
                else { envelope = max(0, 1 - Float(frame - holdFrame) / Float(max(1, frames - holdFrame))) }
            } else {
                let release = Int(rate * 0.065)
                envelope = Float(min(1, Double(frame) / Double(attack), Double(frames - frame) / Double(release)))
            }
            destination[frame] = (usesCapture ? value : value / sqrt(1 + value * value)) * envelope * strength
            let time = Double(frame) / rate
            let detune: Double
            switch note.articulation {
            case .bend: detune = 200 * min(1, max(0, (time - 0.024) / 0.16))
            case .slide: detune = slide * max(0, 1 - time / 0.065)
            case .vibrato: detune = time < 0.085 ? 0 : 13 * (1 - cos((time - 0.085) * 5.4 * 2 * .pi))
            case .pick:
                let age = time - 0.145
                detune = addVibrato && age > 0 ? 7 * min(1, age / 0.16) * (1 - cos(age * 5.2 * 2 * .pi)) : 0
            case .hammerOn: detune = 0
            }
            position += detune == 0 ? stride : stride * pow(2, detune / 1200)
            frame += 1
        }
        // A positive pitch bend can consume the sample before its expected tail.
        let fade = min(frame, 128)
        for step in 0..<fade { destination[frame - 1 - step] *= Float(step) / Float(fade) }
        output.frameLength = AVAudioFrameCount(frame)
        return output
    }
}
