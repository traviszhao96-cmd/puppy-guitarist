import AppKit
import AVFoundation
import Accelerate

/// Maps a now-playing identity (title / artist / duration) to a musical tonic
/// by resolving it against the iTunes + Deezer catalogues.
///
/// Strategy (see prototype native/track-resolve.py):
/// 1. Fetch the official 30-second preview of the best-matching release.
/// 2. Estimate its key from the pitch-class profile of the preview
///    (autocorrelate against the 24 Krumhansl-Schmuckler major/minor templates).
/// 3. Return the tonic. Everything runs off the main thread; on any failure
///    the caller keeps the previously configured key.
final class TrackResolver {
    private static let userAgent = "GuitarPuppy/0.4 (track-key)"
    private static let timeout: TimeInterval = 6.0
    private static let countries = ["tw", "hk", "jp", "us"]

    /// A resolved key: tonic 0-11 plus "major"/"minor".
    struct ResolvedKey {
        let tonic: Int
        let mode: String
    }

    private let lock = NSLock()
    /// One in-flight request per track. A single global slot used to swallow
    /// the callback for a newly selected song while another one was loading.
    private var inflight: Set<String> = []
    private var pending: [String: [(ResolvedKey?) -> Void]] = [:]
    /// Cache of "title|artist" -> resolved key so a repeated track resolves instantly.
    private var cache: [String: ResolvedKey] = [:]

    /// Resolves into a tonic + mode. Asynchronous; the completion runs on the
    /// main thread. A nil result means "keep the current key".
    func resolveTonic(title: String, artist: String, duration: Int?,
                      completion: @escaping (ResolvedKey?) -> Void) {
        let key = "\(Self.clean(title))|\(Self.clean(artist))"
        lock.lock()
        if let cached = cache[key] {
            lock.unlock()
            DispatchQueue.main.async { completion(cached) }
            return
        }
        if inflight.contains(key) {
            pending[key, default: []].append(completion)
            lock.unlock()
            return
        }
        inflight.insert(key)
        lock.unlock()

        // Strongly capture self for the duration of the request; otherwise a
        // resolver that isn't retained by its caller would free itself before
        // the callback and silently swallow the result.
        resolveNow(key: key, title: title, artist: artist, duration: duration) { result in
            self.lock.lock()
            if let result { self.cache[key] = result }
            self.inflight.remove(key)
            let sameKeyHandlers = self.pending.removeValue(forKey: key) ?? []
            self.lock.unlock()
            DispatchQueue.main.async {
                completion(result)
                for handler in sameKeyHandlers { handler(result) }
            }
        }
    }

    private func resolveNow(key: String, title: String, artist: String, duration: Int?,
                            completion: @escaping (ResolvedKey?) -> Void) {
        // Do NOT capture `self` weakly here: the caller used to create a local
        // TrackResolver that was released before this block ran, which made
        // `guard let self` short-circuit the entire resolution chain. Every
        // helper below is static, so no instance is needed on this queue.
        DispatchQueue.global(qos: .userInitiated).async {
            var candidates = Self.searchAll(term: "\(title) \(artist)")
            Self.log("search=\"\(title) \(artist)\" candidates=\(candidates.count)")
            var scored = Self.score(title: title, artist: artist, duration: duration, candidates: candidates)
            if scored.isEmpty, !artist.isEmpty {
                // Playbar badges ("VIP", ...) or a mismatched artist can poison
                // the full query; retry with the title alone.
                let extra = Self.searchAll(term: title)
                Self.log("title-only fallback candidates=\(extra.count)")
                candidates.append(contentsOf: extra)
                scored = Self.score(title: title, artist: artist, duration: duration, candidates: candidates)
            }
            Self.log("scored=\(scored.count) top=\(scored.first.map { "\($0.title)/\($0.artist)" } ?? "-")")
            guard let best = scored.first, let preview = best.preview, let url = URL(string: preview) else {
                Self.log("FAIL: no usable preview for \(title)")
                DispatchQueue.main.async { completion(nil) }
                return
            }
            Self.log("preview host=\(url.host ?? "-") best=\(best.title)/\(best.artist)")
            var request = URLRequest(url: url, timeoutInterval: Self.timeout)
            request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
            URLSession.shared.dataTask(with: request) { data, response, _ in
                Self.log("download bytes=\(data?.count ?? -1) http=\((response as? HTTPURLResponse)?.statusCode ?? -1)")
                var result: ResolvedKey?
                if let data, let wav = Self.decodePreview(data) {
                    Self.log("decoded \(wav.samples.count) frames @ \(Int(wav.sampleRate))Hz")
                    if let (tonic, mode) = Self.keyFromSamples(wav.samples, sampleRate: wav.sampleRate) {
                        result = ResolvedKey(tonic: tonic, mode: mode)
                    }
                }
                Self.log("FINAL \(result.map { "tonic=\($0.tonic) mode=\($0.mode)" } ?? "nil") for \(title)")
                DispatchQueue.main.async { completion(result) }
            }.resume()
        }
    }

    /// Fans out the catalogue queries in parallel, but stores each result in a
    /// FIXED slot. A shared append buffer made the candidate order depend on
    /// which request happened to finish first — so two runs for the same song
    /// could pick different releases (and different preview audio).
    private static func searchAll(term: String) -> [Candidate] {
        let group = DispatchGroup()
        let lock = NSLock()
        let queue = DispatchQueue.global(qos: .userInitiated)
        var slots: [[Candidate]] = Array(repeating: [], count: countries.count + 1)
        for (index, country) in countries.enumerated() {
            group.enter()
            queue.async {
                let rows = itunesSearch(term: term, country: country)
                lock.lock(); slots[index] = rows; lock.unlock()
                group.leave()
            }
        }
        group.enter()
        queue.async {
            let rows = deezerSearch(term: term)
            lock.lock(); slots[countries.count] = rows; lock.unlock()
            group.leave()
        }
        group.wait()
        return slots.flatMap { $0 }
    }

    /// Writes the last resolution step to defaults so the chain can be
    /// inspected on a real machine without attaching a debugger.
    private static func log(_ message: String) {
        NSLog("[GuitarPuppy][Resolve] \(message)")
        UserDefaults.standard.set(message, forKey: "PuppyGuitarist.Follow.ResolveLog")
    }

    // MARK: - Catalog search

    private struct Candidate {
        let title: String
        let artist: String
        let duration: Int?
        let preview: String?
    }

    private static func clean(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func fetchJSON(_ url: URL) -> [String: Any]? {
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        let sem = DispatchSemaphore(value: 0)
        var result: Data?
        URLSession.shared.dataTask(with: request) { data, _, _ in
            result = data
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + timeout + 2)
        guard let data = result else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static func itunesSearch(term: String, country: String) -> [Candidate] {
        var components = URLComponents(string: "https://itunes.apple.com/search")
        components?.queryItems = [
            URLQueryItem(name: "term", value: term),
            URLQueryItem(name: "entity", value: "song"),
            URLQueryItem(name: "limit", value: "25"),
            URLQueryItem(name: "country", value: country),
        ]
        guard let components, let url = components.url,
              let body = fetchJSON(url),
              let results = body["results"] as? [[String: Any]] else {
            return []
        }
        return results.map { item in
            let millis = item["trackTimeMillis"] as? Int
            return Candidate(
                title: item["trackName"] as? String ?? "",
                artist: item["artistName"] as? String ?? "",
                duration: millis.map { $0 / 1000 },
                preview: item["previewUrl"] as? String
            )
        }
    }

    private static func deezerSearch(term: String) -> [Candidate] {
        var components = URLComponents(string: "https://api.deezer.com/search")
        components?.queryItems = [
            URLQueryItem(name: "q", value: term),
            URLQueryItem(name: "limit", value: "25"),
        ]
        guard let components, let url = components.url,
              let body = fetchJSON(url),
              let data = body["data"] as? [[String: Any]] else {
            return []
        }
        return data.compactMap { item in
            guard let title = item["title"] as? String else { return nil }
            let artist = (item["artist"] as? [String: Any])?["name"] as? String ?? ""
            return Candidate(
                title: title,
                artist: artist,
                duration: item["duration"] as? Int,
                preview: item["preview"] as? String
            )
        }
    }

    // MARK: - Scoring

    private static func fold(_ text: String) -> String {
        let folded = text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
        let kept = folded.unicodeScalars.filter {
            !CharacterSet.whitespacesAndNewlines.contains($0)
                && !CharacterSet.punctuationCharacters.contains($0)
                && !CharacterSet.symbols.contains($0)
        }
        return String(String.UnicodeScalarView(kept))
    }

    /// LCS-based similarity, robust to reordered words and to Simplified /
    /// Traditional variants (e.g. 周杰伦 vs 周杰倫). The non-matching branch
    /// must carry forward the best sub-result — without it a single differing
    /// final character zeroed the whole score and dropped every Chinese song.
    private static func similarity(_ a: [Character], _ b: [Character]) -> Double {
        guard !a.isEmpty, !b.isEmpty else { return 0 }
        var previous = [Int](repeating: 0, count: b.count + 1)
        for i in 1...a.count {
            var current = [Int](repeating: 0, count: b.count + 1)
            for j in 1...b.count {
                if a[i - 1] == b[j - 1] {
                    current[j] = previous[j - 1] + 1
                } else {
                    current[j] = max(previous[j], current[j - 1])
                }
            }
            previous = current
        }
        return 2 * Double(previous[b.count]) / Double(a.count + b.count)
    }

    private static func isAlternateRelease(_ text: String) -> Bool {
        let lowered = text.lowercased()
        let markers = ["(live", "live at", "live version", "- live", "remix",
                       "acoustic", "karaoke", "instrumental", "demo", "cover version"]
        return markers.contains { lowered.contains($0) }
    }

    private static func exactDuration(_ candidate: Candidate, _ duration: Int?) -> Bool {
        guard let read = duration, let cand = candidate.duration else { return false }
        return abs(read - cand) <= 3
    }

    private static func score(title: String, artist: String, duration: Int?, candidates: [Candidate]) -> [Candidate] {
        let titleChars = Array(fold(title))
        let artistChars = Array(fold(artist))
        guard !titleChars.isEmpty else { return [] }
        let queryIsAlternate = isAlternateRelease(title)
        var scored: [(candidate: Candidate, score: Double, order: Int)] = []
        for (order, candidate) in candidates.enumerated() {
            let t = similarity(titleChars, Array(fold(candidate.title)))
            guard t >= 0.5 else { continue }
            let a = artistChars.isEmpty ? 0.5 : similarity(artistChars, Array(fold(candidate.artist)))
            guard artistChars.isEmpty || a >= 0.3 else { continue }
            var d = 0.5
            if let read = duration, let cand = candidate.duration {
                let delta = abs(read - cand)
                d = delta <= 3 ? 1.0 : (delta <= 8 ? 0.45 : 0)
            }
            var score = t * 0.52 + a * 0.28 + d * 0.20
            if d == 0 { score *= 0.55 }
            // Live / remix releases are often transposed. Unless the user is
            // actually listening to one, prefer the studio original.
            if !queryIsAlternate, isAlternateRelease(candidate.title) { score *= 0.88 }
            scored.append((candidate, score, order))
        }
        // Swift's sort is not stable. Without a deterministic tie-break, the
        // dozens of identical catalogue entries (same song in tw/hk/jp/us and
        // Deezer) reshuffle on every run and `scored.first` changes.
        scored.sort { lhs, rhs in
            if lhs.score != rhs.score { return lhs.score > rhs.score }
            let dl = exactDuration(lhs.candidate, duration) ? 1 : 0
            let dr = exactDuration(rhs.candidate, duration) ? 1 : 0
            if dl != dr { return dl > dr }
            return lhs.order < rhs.order
        }
        return scored.map { $0.candidate }
    }

    // MARK: - Preview decoding

    private struct Decoded {
        let samples: [Float]
        let sampleRate: Double
    }

    /// Decodes preview bytes to mono Float samples. iTunes serves AAC in an
    /// M4A container ("ftyp"), Deezer serves MP3. AVAudioFile chooses its
    /// parser from the FILE EXTENSION, not the bytes — writing an M4A to a
    /// .mp3 path made ExtAudioFileOpenURL fail and every resolve returned nil.
    private static func decodePreview(_ data: Data) -> Decoded? {
        let head = [UInt8](data.prefix(12))
        let isM4A = head.count >= 8 && head[4] == 0x66 && head[5] == 0x74
            && head[6] == 0x79 && head[7] == 0x70 // "ftyp"
        let primary = isM4A ? "m4a" : "mp3"
        for ext in [primary, primary == "m4a" ? "mp3" : "m4a"] {
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("guitarpuppy-\(UUID().uuidString).\(ext)")
            do {
                try data.write(to: url)
                defer { try? FileManager.default.removeItem(at: url) }
                let file = try AVAudioFile(forReading: url)
                let format = file.processingFormat
                let channelCount = Int(format.channelCount)
                guard channelCount >= 1 else { return nil }
                let frameCapacity = AVAudioFrameCount(max(file.length, 1024))
                guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCapacity) else {
                    return nil
                }
                try file.read(into: buffer)
                guard let channels = buffer.floatChannelData else { return nil }
                let frames = Int(buffer.frameLength)
                guard frames > 4410 else { return nil }
                // Mix down to mono.
                var mono = [Float](repeating: 0, count: frames)
                for c in 0..<channelCount {
                    let ch = channels[c]
                    for i in 0..<frames { mono[i] += ch[i] / Float(channelCount) }
                }
                mono = Array(mono.prefix(44100 * 40))
                guard mono.count > 4410 else { return nil }
                return Decoded(samples: mono, sampleRate: format.sampleRate)
            } catch {
                continue
            }
        }
        return nil
    }

    // MARK: - Key estimation

    /// 24-template chroma autocorrelation on decoded samples.
    ///
    /// Goertzel runs at the EXACT semitone frequency (omega = 2*pi*f/sr), not
    /// at a rounded FFT bin. Each window is normalised before accumulation so
    /// one loud chorus can't dominate the whole 30-second preview.
    static func keyFromSamples(_ samples: [Float], sampleRate: Double) -> (Int, String)? {
        let windowSize = 4096
        let hop = 1024
        guard samples.count >= windowSize * 4 else { return nil }

        // Hamming window.
        var window = [Double](repeating: 0, count: windowSize)
        for i in 0..<windowSize {
            window[i] = 0.54 - 0.46 * cos(2 * Double.pi * Double(i) / Double(windowSize - 1))
        }

        var profile = [Double](repeating: 0, count: 12)
        // 36 chromatic frequencies C3..C6 (130.81-1046.5 Hz). Covering the
        // low register keeps bass-heavy mixes from being judged by vocals only.
        let frequencies: [(bin: Int, hz: Double)] = (0..<36).map { idx in
            (bin: idx % 12, hz: 130.81 * pow(2, Double(idx) / 12.0))
        }
        var start = 0
        while start + windowSize <= samples.count {
            var local = [Double](repeating: 0, count: 12)
            for (bin, hz) in frequencies {
                let omega = 2 * Double.pi * hz / sampleRate
                let coeff = 2 * cos(omega)
                var s1 = 0.0, s2 = 0.0
                for i in 0..<windowSize {
                    let s0 = Double(samples[start + i]) * window[i] + coeff * s1 - s2
                    s2 = s1
                    s1 = s0
                }
                let magnitude = (s1 * s1 + s2 * s2 - coeff * s1 * s2).squareRoot() / Double(windowSize)
                local[bin] += magnitude
            }
            let localTotal = local.reduce(0, +)
            if localTotal > 0 {
                for i in 0..<12 { profile[i] += local[i] / localTotal }
            }
            start += hop
        }

        let total = profile.reduce(0, +)
        guard total > 0 else { return nil }
        for i in 0..<12 { profile[i] /= total }

        let majorTemplate: [Double] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
        let minorTemplate: [Double] = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

        var ranked: [(tonic: Int, mode: String, score: Double)] = []
        for tonic in 0..<12 {
            if let r = correlate(profile, majorTemplate, tonic) { ranked.append((tonic, "major", r)) }
            if let r = correlate(profile, minorTemplate, tonic) { ranked.append((tonic, "minor", r)) }
        }
        // Fully deterministic ordering: catalogue order is fixed upstream, and
        // the preview bytes are always the same, so equal scores must still
        // resolve to the same answer on every run.
        ranked.sort { lhs, rhs in
            if lhs.score != rhs.score { return lhs.score > rhs.score }
            if lhs.tonic != rhs.tonic { return lhs.tonic < rhs.tonic }
            return lhs.mode == "major" && rhs.mode != "major"
        }
        guard var best = ranked.first, best.score > 0.5 else {
            Self.log("KEY rejected: weak r=\(ranked.first.map { String(format: "%.3f", $0.score) } ?? "-")")
            return nil
        }
        let margin = ranked.count > 1 ? best.score - ranked[1].score : 1.0
        if margin < 0.006, ranked.count > 1 {
            let second = ranked[1]
            if second.tonic == best.tonic, second.mode != best.mode {
                // Same tonic, major vs minor: let the third decide. A major
                // third (4 semitones) above the tonic means major, a minor
                // third (3 semitones) means minor. Far more reliable than
                // picking whichever template happened to correlate 0.004 higher.
                let majorThird = profile[(best.tonic + 4) % 12]
                let minorThird = profile[(best.tonic + 3) % 12]
                best.mode = majorThird >= minorThird ? "major" : "minor"
                Self.log("KEY tie same tonic -> third \(String(format: "%.3f", majorThird)) vs \(String(format: "%.3f", minorThird))")
            } else {
                // Different tonics within a hair of each other (typical for
                // relative major/minor or tonic/dominant). Prefer the one whose
                // own tonic pitch class is actually strongest in the mix.
                if profile[second.tonic] > profile[best.tonic] { best = second }
                Self.log("KEY tie by tonic energy \(best.tonic)")
            }
        }
        Self.log("KEY tonic=\(best.tonic) mode=\(best.mode) r=\(String(format: "%.3f", best.score)) margin=\(String(format: "%.3f", margin))")
        return (best.tonic, best.mode)
    }

    /// KS correlation for a candidate tonic. The template is indexed by
    /// absolute pitch class (C=0) for a C-major/C-minor profile, so a piece in
    /// key `shift` must read template[(i - shift) mod 12]. Using `+ shift`
    /// reports the COMPLEMENTARY pitch class (12 - true tonic): only C and F#
    /// happen to look correct by symmetry, the other 10 keys are all wrong.
    private static func correlate(_ profile: [Double], _ template: [Double], _ shift: Int) -> Double? {
        var num = 0.0, den1 = 0.0, den2 = 0.0
        for i in 0..<12 {
            let p = profile[i]
            let t = template[(i - shift + 12) % 12]
            num += p * t
            den1 += p * p
            den2 += t * t
        }
        guard den1 > 0, den2 > 0 else { return nil }
        return num / (den1 * den2).squareRoot()
    }
}
