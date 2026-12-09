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
    /// Queue-mode voice packs: one WAV per syllable, consumed in order.
    private var voiceSlices: [Take] = []
    private var queueMode = false
    private var drive: Float = 1
    private let resources: URL

    /// nil plays the bundled guitar banks. Any other URL points at a folder of
    /// WAV slices named by MIDI pitch (see scripts/gen-hachimi-pack.py).
    /// Voice packs bypass the guitar EQ/drive and get a longer note window so
    /// low notes can finish a spoken syllable instead of being cut at 1.35 s.
    var voicePackURL: URL? {
        didSet { bankKey = nil }
    }

    private var maxNoteDuration: Double { voicePackURL == nil ? 1.35 : 2.4 }

    /// A pack with lyrics.txt and contiguous 0.wav..N.wav plays one syllable
    /// per key from a prebuilt queue rather than mapping pitches to zones.
    var isQueueMode: Bool { queueMode && !voiceSlices.isEmpty }
    var sliceCount: Int { voiceSlices.count }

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
        // play(key:) calls through on every keystroke, so hit the cache before
        // touching the filesystem (a bank reload would add latency per note).
        let identity = "\(amp.rawValue)/\(pickup.rawValue)|\(voicePackURL?.path ?? "guitar")"
        if bankKey == identity { return true }
        let bank: URL
        let captured: Bool
        if let pack = voicePackURL {
            // Voice packs are already "finished" sounds: no amp drive, no
            // cabinet EQ, just the natural 86% hold + release envelope.
            bank = pack
            captured = true
        } else {
            let key = "\(amp.rawValue)/\(pickup.rawValue)"
            let capturedBank = resources.appendingPathComponent("amps/\(key)", isDirectory: true)
            let dryBank = resources.appendingPathComponent("instruments/\(pickup.rawValue)", isDirectory: true)
            let hasCaptures = (try? FileManager.default.contentsOfDirectory(atPath: capturedBank.path))?
                .contains { $0.lowercased().hasSuffix(".wav") } ?? false
            bank = hasCaptures ? capturedBank : dryBank
            captured = hasCaptures
        }
        let samples = loadBank(bank)
        guard queueMode || !samples.isEmpty else { return false }
        bankKey = identity
        zones = samples
        usesCapture = captured
        eq.bypass = captured
        if amp != currentAmp { select(amp) }
        return true
    }

    private func loadBank(_ folder: URL) -> [Zone] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        func load(_ url: URL) -> Take? {
            guard let file = try? AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false),
                  file.length > 1, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat,
                                                                frameCapacity: AVAudioFrameCount(file.length)),
                  (try? file.read(into: buffer)) != nil else { return nil }
            return Take(data: buffer)
        }

        // Queue packs are opt-in via lyrics.txt. Contiguous 0.wav..N.wav files
        // are syllables in lyric order; their pitch comes from the queue, not
        // from the filename. Packs without the manifest keep the old behaviour.
        let hasLyrics = FileManager.default.fileExists(
            atPath: folder.appendingPathComponent("lyrics.txt").path)
        let numbered = files.compactMap { url -> (Int, Take)? in
            guard url.pathExtension.lowercased() == "wav",
                  let number = Int(url.deletingPathExtension().lastPathComponent),
                  number >= 0, number < 512,
                  let take = load(url) else { return nil }
            return (number, take)
        }.sorted { $0.0 < $1.0 }
        // Take the contiguous run starting at 0 and stop at the first gap.
        // A pack may still contain old <midi>.wav files next to the queue;
        // those must not disable queue mode or become syllables.
        var byNumber: [Int: Take] = [:]
        for (number, sample) in numbered where byNumber[number] == nil {
            byNumber[number] = sample
        }
        var ordered: [Take] = []
        while let sample = byNumber[ordered.count] {
            ordered.append(sample)
        }
        if hasLyrics, ordered.count >= 2 {
            voiceSlices = ordered
            queueMode = true
            return []
        }

        voiceSlices = []
        queueMode = false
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

    private func startEngine(volume: Float) -> Bool {
        engine.mainMixerNode.outputVolume = volume
        if engine.isRunning { return true }
        do { try engine.start(); return true } catch { return false }
    }

    private func take(at index: Int) -> Take {
        let count = voiceSlices.count
        return voiceSlices[((index % count) + count) % count]
    }

    /// Queue mode: one syllable per key. Deliberately does NOT cut the previous
    /// voice, so typing fast spells out a phrase instead of hearing only the
    /// first 65 ms of each word (the old single-note behaviour).
    @discardableResult func playQueued(slice: Int, note: GuitarSoloNote,
                                       referencePitch: Int, pickup: Pickup,
                                       amp: Amp, volume: Float) -> Bool {
        guard prepare(pickup: pickup, amp: amp), isQueueMode,
              startEngine(volume: volume) else { return false }
        guard let buffer = render(note, from: take(at: slice),
                                  samplePitch: referencePitch, shiftRange: -12...16) else { return false }
        voices.strike(buffer, release: 0, cutPrevious: false)
        return true
    }

    /// A chord in queue mode is a small chorus: consecutive syllables, each
    /// sung at its own chord tone.
    @discardableResult func playChordQueued(slices: [Int], notes: [GuitarSoloNote],
                                            referencePitch: Int, pickup: Pickup,
                                            amp: Amp, volume: Float) -> Bool {
        guard !notes.isEmpty, prepare(pickup: pickup, amp: amp), isQueueMode,
              startEngine(volume: volume) else { return false }
        let gain = min(1, 1.5 / Float(notes.count))
        var played = false
        for (position, note) in notes.enumerated() {
            let index = slices.isEmpty ? position : slices[position % slices.count]
            guard let buffer = render(note, from: take(at: index),
                                      samplePitch: referencePitch, shiftRange: -12...16) else { continue }
            voices.strike(buffer, release: 0, gain: gain, cutPrevious: false)
            played = true
        }
        return played
    }

    func stop() {
        engine.stop()
        voices.clear()
    }

    // MARK: - One-shot triggers

    /// Loads a whole pre-rendered phrase (e.g. "曼波") as a single voice.
    /// Played at its original pitch — no resampling, no EQ — so it sounds
    /// exactly like the source clip. Cached because the same key repeats.
    private var oneShotCache: [String: AVAudioPCMBuffer] = [:]

    /// - Parameter semitones: transpose in semitones, done by resampling at
    ///   load time. The mascot clips are recorded fairly low; +12 puts them in
    ///   the high, squeaky register they are recognised by.
    @discardableResult func playOneShot(url: URL, volume: Float, gain: Float = 1,
                                        semitones: Int = 0) -> Bool {
        let key = "\(url.path)#\(semitones)"
        if oneShotCache[key] == nil {
            // The engine graph is fixed to mono 48 kHz; convert once on load
            // so playback is a plain buffer strike with no per-press work.
            guard let converted = try? AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32,
                                                   interleaved: false),
                  converted.length > 1,
                  let sourceFormat = converted.processingFormat as AVAudioFormat?,
                  let readBuffer = AVAudioPCMBuffer(pcmFormat: sourceFormat,
                                                    frameCapacity: AVAudioFrameCount(converted.length)),
                  (try? converted.read(into: readBuffer)) != nil,
                  let converter = AVAudioConverter(from: sourceFormat, to: format) else { return false }
            let capacity = AVAudioFrameCount(
                Double(converted.length) * format.sampleRate / sourceFormat.sampleRate) + 64
            guard let resampled = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return false }
            var supplied = false
            var error: NSError?
            converter.convert(to: resampled, error: &error) { _, status in
                if supplied {
                    status.pointee = .endOfStream
                    return nil
                }
                supplied = true
                status.pointee = .haveData
                return readBuffer
            }
            if error != nil || resampled.frameLength == 0 { return false }
            // Resample-based transposition: reading the buffer faster both
            // raises the pitch and shortens the phrase, which is exactly the
            // chipmunk character these clips are supposed to have.
            let buffer = Self.transposed(resampled, semitones: semitones, format: format) ?? resampled
            oneShotCache[key] = buffer
        }
        guard let buffer = oneShotCache[key] else { return false }
        engine.mainMixerNode.outputVolume = volume
        if !engine.isRunning {
            do { try engine.start() } catch { return false }
        }
        // A short release on the PREVIOUS voice keeps two fast presses from
        // piling up, while the phrase itself plays through untouched.
        voices.strike(buffer, release: Int(format.sampleRate * 0.08),
                      gain: gain, cutPrevious: true)
        return true
    }

    /// Linear-interpolated resample that shifts pitch by `semitones`.
    private static func transposed(_ source: AVAudioPCMBuffer, semitones: Int,
                                   format: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard semitones != 0, let input = source.floatChannelData?[0] else { return nil }
        let stride = pow(2, Double(semitones) / 12)
        let frames = Int(source.frameLength)
        let outFrames = Int(Double(frames) / stride)
        guard outFrames > 2,
              let target = AVAudioPCMBuffer(pcmFormat: format,
                                            frameCapacity: AVAudioFrameCount(outFrames)),
              let output = target.floatChannelData?[0] else { return nil }
        var position = 0.0
        for frame in 0..<outFrames {
            let index = Int(position)
            guard index + 1 < frames else { break }
            let fraction = Float(position - Double(index))
            output[frame] = input[index] + (input[index + 1] - input[index]) * fraction
            position += stride
        }
        target.frameLength = AVAudioFrameCount(outFrames)
        return target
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

    private func render(_ note: GuitarSoloNote, from take: Take,
                        samplePitch: Int,
                        shiftRange: ClosedRange<Int>? = nil) -> AVAudioPCMBuffer? {
        let rate = format.sampleRate
        let semitones = note.pitch - samplePitch
        // The syllable ITSELF is resampled: 2^(Δ/12) shifts its pitch and its
        // speed together — the classic 鬼畜 chipmunk effect. No synth layer is
        // mixed in; the voice has to carry the melody on its own. The range is
        // capped only so extreme notes don't collapse into a click.
        let shift = shiftRange.map { Double(min($0.upperBound, max($0.lowerBound, semitones))) }
            ?? Double(semitones)
        let stride = pow(2, shift / 12) * take.rate / rate
        let length = Int(take.data.frameLength)
        let frames = Int(min(rate * maxNoteDuration, Double(length - 1) / stride))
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
