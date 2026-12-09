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
    private static let baseHz: [Double] = [16.35, 17.31, 18.35, 19.45, 20.60, 21.83, 23.12, 24.50, 25.96, 27.50, 29.13, 30.87]
    private static let octaves: [Double] = [2.0, 4.0, 8.0, 16.0]

    /// A resolved key: tonic 0-11 plus "major"/"minor".
    struct ResolvedKey {
        let tonic: Int
        let mode: String
    }

    private let lock = NSLock()
    private var inflight: String?
    private var pending: [(String, (ResolvedKey?) -> Void)] = []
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
        if let inflightKey = inflight {
            if inflightKey == key {
                pending.append((key, completion))
            }
            lock.unlock()
            return
        }
        inflight = key
        lock.unlock()

        resolveNow(key: key, title: title, artist: artist, duration: duration) { [weak self] result in
            guard let self else { return }
            self.lock.lock()
            if let result { self.cache[key] = result }
            self.inflight = nil
            let sameKeyHandlers = self.pending.filter { $0.0 == key }
            self.pending.removeAll()
            self.lock.unlock()
            DispatchQueue.main.async {
                completion(result)
                for handler in sameKeyHandlers { handler.1(result) }
            }
        }
    }

    private func resolveNow(key: String, title: String, artist: String, duration: Int?,
                            completion: @escaping (ResolvedKey?) -> Void) {
        let queue = DispatchQueue.global(qos: .userInitiated)
        let group = DispatchGroup()
        let candidatesLock = NSLock()
        var candidates: [Candidate] = []

        for country in Self.countries {
            group.enter()
            queue.async {
                defer { group.leave() }
                let rows = Self.itunesSearch(term: "\(title) \(artist)", country: country)
                candidatesLock.lock()
                candidates.append(contentsOf: rows)
                candidatesLock.unlock()
            }
        }
        group.enter()
        queue.async {
            defer { group.leave() }
            let rows = Self.deezerSearch(term: "\(title) \(artist)")
            candidatesLock.lock()
            candidates.append(contentsOf: rows)
            candidatesLock.unlock()
        }

        group.notify(queue: queue) { [weak self] in
            guard let self else { return }
            let scored = Self.score(title: title, artist: artist, duration: duration, candidates: candidates)
            guard let best = scored.first, let preview = best.preview, let url = URL(string: preview) else {
                completion(nil)
                return
            }
            var request = URLRequest(url: url, timeoutInterval: Self.timeout)
            request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
            URLSession.shared.dataTask(with: request) { data, _, _ in
                var result: ResolvedKey?
                if let data {
                    if let wav = Self.decodePreview(data),
                       let (tonic, mode) = Self.keyFromSamples(wav.samples, sampleRate: wav.sampleRate) {
                        result = ResolvedKey(tonic: tonic, mode: mode)
                    }
                }
                DispatchQueue.main.async { completion(result) }
            }.resume()
        }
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

    /// LCS-based similarity, robust to reordered words in Chinese titles.
    private static func similarity(_ a: [Character], _ b: [Character]) -> Double {
        guard !a.isEmpty, !b.isEmpty else { return 0 }
        var previous = [Double](repeating: 0, count: b.count + 1)
        for i in 1...a.count {
            var current = [Double](repeating: 0, count: b.count + 1)
            for j in 1...b.count where a[i - 1] == b[j - 1] {
                current[j] = previous[j - 1] + 1
            }
            previous = current
        }
        return 2 * previous[b.count] / Double(a.count + b.count)
    }

    private static func score(title: String, artist: String, duration: Int?, candidates: [Candidate]) -> [Candidate] {
        let titleChars = Array(fold(title))
        let artistChars = Array(fold(artist))
        guard !titleChars.isEmpty else { return [] }
        var scored: [(Candidate, Double)] = []
        for candidate in candidates {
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
            scored.append((candidate, score))
        }
        scored.sort { $0.1 > $1.1 }
        return scored.map { $0.0 }
    }

    // MARK: - Preview decoding

    private struct Decoded {
        let samples: [Float]
        let sampleRate: Double
    }

    /// Decodes MP3 preview bytes to mono Float samples. AVAudioFile reads MP3
    /// directly; the processing format is converted to standard PCM.
    private static func decodePreview(_ data: Data) -> Decoded? {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("guitarpuppy-\(UUID().uuidString).mp3")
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
            return nil
        }
    }

    // MARK: - Key estimation

    /// 24-template chroma autocorrelation on decoded samples.
    static func keyFromSamples(_ samples: [Float], sampleRate: Double) -> (Int, String)? {
        let windowSize = 1024
        let hop = 256
        guard samples.count >= windowSize * 4 else { return nil }

        // Hamming window.
        var window = [Double](repeating: 0, count: windowSize)
        for i in 0..<windowSize {
            window[i] = 0.54 - 0.46 * cos(2 * Double.pi * Double(i) / Double(windowSize - 1))
        }

        var profile = [Double](repeating: 0, count: 12)
        // 27 chromatic frequencies C4..C6 (88.5-1244Hz), each mapped to its
        // pitch-class bin. Direct frequencies avoid the integer-octave aliasing
        // that smears energy across unrelated bins.
        let frequencies: [(bin: Int, hz: Double)] = (0...27).compactMap { idx in
            guard idx < 27 else { return nil }
            let hz = 261.63 * pow(2, Double(idx) / 12.0)
            return (bin: idx % 12, hz: hz)
        }
        var start = 0
        while start + windowSize <= samples.count {
            for (bin, hz) in frequencies {
                let k = Int((Double(windowSize) * hz / sampleRate).rounded())
                guard (1...windowSize / 2).contains(k) else { continue }
                let omega = 2 * Double.pi * Double(k) / Double(windowSize)
                let coeff = 2 * cos(omega)
                var s1 = 0.0, s2 = 0.0
                for i in 0..<windowSize {
                    let s0 = Double(samples[start + i]) * window[i] + coeff * s1 - s2
                    s2 = s1
                    s1 = s0
                }
                let magnitude = (s1 * s1 + s2 * s2 - coeff * s1 * s2).squareRoot()
                profile[bin] += magnitude
            }
            start += hop
        }

        let total = profile.reduce(0, +)
        guard total > 0 else { return nil }
        for i in 0..<12 { profile[i] /= total }

        let majorTemplate: [Double] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
        let minorTemplate: [Double] = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

        var bestScore = -1.0
        var bestTonic = 0
        var bestMode = "major"
        for tonic in 0..<12 {
            if let r = correlate(profile, majorTemplate, tonic), r > bestScore {
                bestScore = r; bestTonic = tonic; bestMode = "major"
            }
            if let r = correlate(profile, minorTemplate, tonic), r > bestScore {
                bestScore = r; bestTonic = tonic; bestMode = "minor"
            }
        }
        guard bestScore > 0.3 else { return nil }
        return (bestTonic, bestMode)
    }

    private static func correlate(_ profile: [Double], _ template: [Double], _ shift: Int) -> Double? {
        var num = 0.0, den1 = 0.0, den2 = 0.0
        for i in 0..<12 {
            let p = profile[i]
            let t = template[(i + shift) % 12]
            num += p * t
            den1 += p * p
            den2 += t * t
        }
        guard den1 > 0, den2 > 0 else { return nil }
        return num / (den1 * den2).squareRoot()
    }
}
