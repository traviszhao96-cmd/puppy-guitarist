import AppKit
import CoreAudio
import Foundation

private let netEase = "com.netease.163music"
private let systemObject = AudioObjectID(kAudioObjectSystemObject)

private struct CaptureError: Error {
    let code: String
    let status: OSStatus?
    init(_ code: String, _ status: OSStatus? = nil) {
        self.code = code
        self.status = status
    }
}

private func check(_ status: OSStatus, _ step: String) throws {
    if status != noErr { throw CaptureError(step, status) }
}

private func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                               mElement: kAudioObjectPropertyElementMain)
}

private func readProperty<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, into value: inout T) -> OSStatus {
    var property = address(selector)
    var size = UInt32(MemoryLayout<T>.size)
    return withUnsafeMutableBytes(of: &value) { bytes in
        AudioObjectGetPropertyData(object, &property, 0, nil, &size, bytes.baseAddress!)
    }
}

@available(macOS 14.2, *)
private func playerObjects() throws -> [AudioObjectID] {
    let players = NSRunningApplication.runningApplications(withBundleIdentifier: netEase)
    let playerPIDs = Set(players.map(\.processIdentifier))
    let roots = players.compactMap { $0.bundleURL?.resolvingSymlinksInPath().path }
    var property = address(kAudioHardwarePropertyProcessObjectList)
    var size: UInt32 = 0
    try check(AudioObjectGetPropertyDataSize(systemObject, &property, 0, nil, &size), "audio-process-list")
    var objects = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    if !objects.isEmpty {
        try check(objects.withUnsafeMutableBytes { bytes in
            AudioObjectGetPropertyData(systemObject, &property, 0, nil, &size, bytes.baseAddress!)
        }, "audio-process-list")
    }
    return objects.filter { object in
        var pid: pid_t = 0
        guard object != 0, readProperty(object, kAudioProcessPropertyPID, into: &pid) == noErr else { return false }
        if playerPIDs.contains(pid) { return true }
        var bundle: Unmanaged<CFString>?
        if readProperty(object, kAudioProcessPropertyBundleID, into: &bundle) == noErr, let bundle {
            let identifier = bundle.takeRetainedValue() as String
            if identifier == netEase || identifier.hasPrefix(netEase + ".") { return true }
        }
        guard !roots.isEmpty, let path = NSRunningApplication(processIdentifier: pid)?.executableURL?.resolvingSymlinksInPath().path else { return false }
        return roots.contains { path.hasPrefix($0 + "/") }
    }
}

// The HAL callback writes into fixed storage. The main thread reads counters on the same serial queue.
private final class SampleBuffer: @unchecked Sendable {
    private let samples: UnsafeMutablePointer<Float>
    let capacity: Int
    var count = 0
    var audibleFrames = 0
    var rms = 0.0

    init(capacity: Int) {
        self.capacity = capacity
        samples = .allocate(capacity: capacity)
        samples.initialize(repeating: 0, count: capacity)
    }

    deinit {
        samples.deinitialize(count: capacity)
        samples.deallocate()
    }

    func append(_ input: UnsafePointer<AudioBufferList>) {
        let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
        guard let channel = buffers.first(where: { $0.mNumberChannels == 1 && $0.mData != nil }),
              let source = channel.mData?.assumingMemoryBound(to: Float.self) else { return }
        let length = min(Int(channel.mDataByteSize) / MemoryLayout<Float>.stride, capacity - count)
        guard length > 0 else { return }
        var energy = 0.0
        for i in 0..<length {
            let value = Double(source[i])
            energy += value * value
        }
        rms = (energy / Double(length)).squareRoot()
        let audible = rms.isFinite && rms >= 0.00025
        if count == 0 && !audible { return }
        samples.advanced(by: count).update(from: source, count: length)
        count += length
        if audible { audibleFrames += length }
    }

    func wave(sampleRate: Int) -> Data {
        var wave = Data(capacity: 44 + 2 * count)
        func field<T: FixedWidthInteger>(_ value: T) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { wave.append(contentsOf: $0) }
        }
        wave.append(contentsOf: "RIFF".utf8)
        field(UInt32(36 + 2 * count))
        wave.append(contentsOf: "WAVEfmt ".utf8)
        field(UInt32(16))
        field(UInt16(1))
        field(UInt16(1))
        field(UInt32(sampleRate))
        field(UInt32(2 * sampleRate))
        field(UInt16(2))
        field(UInt16(16))
        wave.append(contentsOf: "data".utf8)
        field(UInt32(2 * count))
        var pcm = [Int16](repeating: 0, count: count)
        for index in pcm.indices {
            let sample = samples[index]
            if sample.isFinite {
                pcm[index] = Int16((max(-1, min(1, sample)) * 32767).rounded()).littleEndian
            }
        }
        pcm.withUnsafeBytes { wave.append(contentsOf: $0) }
        return wave
    }
}

private func send(_ object: [String: Any]) throws {
    var line = try JSONSerialization.data(withJSONObject: object)
    line.append(10)
    try FileHandle.standardOutput.write(contentsOf: line)
}

@available(macOS 14.2, *)
private func capture(seconds: Int) throws {
    let processes = try playerObjects()
    if processes.isEmpty { throw CaptureError("player-not-playing") }
    let description = CATapDescription(monoMixdownOfProcesses: processes)
    description.name = "Puppy Guitarist · 网易云音乐"
    description.isPrivate = true
    description.muteBehavior = .unmuted

    var tap: AudioObjectID = 0
    try check(AudioHardwareCreateProcessTap(description, &tap), "create-tap")
    defer { AudioHardwareDestroyProcessTap(tap) }

    var format = AudioStreamBasicDescription()
    try check(readProperty(tap, kAudioTapPropertyFormat, into: &format), "tap-format")
    guard format.mFormatID == kAudioFormatLinearPCM, format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
          format.mFormatFlags & kAudioFormatFlagIsBigEndian == 0, format.mBitsPerChannel == 32,
          format.mBytesPerFrame == 4, format.mChannelsPerFrame == 1,
          (8000...384000).contains(format.mSampleRate) else { throw CaptureError("unsupported-format") }
    let rate = Int(format.mSampleRate.rounded())
    var uid: Unmanaged<CFString>?
    try check(readProperty(tap, kAudioTapPropertyUID, into: &uid), "tap-uid")
    guard let uid = uid?.takeRetainedValue() else { throw CaptureError("tap-uid") }

    let configuration: [String: Any] = [
        kAudioAggregateDeviceNameKey: "Puppy Guitarist Audio Capture",
        kAudioAggregateDeviceUIDKey: "com.puppyguitarist.tap." + UUID().uuidString,
        kAudioAggregateDeviceIsPrivateKey: true,
        kAudioAggregateDeviceSubDeviceListKey: [],
        kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: uid as String,
                                          kAudioSubTapDriftCompensationKey: true]]
    ]
    var device: AudioObjectID = 0
    try check(AudioHardwareCreateAggregateDevice(configuration as CFDictionary, &device), "create-device")
    defer { AudioHardwareDestroyAggregateDevice(device) }

    let queue = DispatchQueue(label: "com.puppyguitarist.tap.read")
    let samples = SampleBuffer(capacity: seconds * rate)
    var ioProc: AudioDeviceIOProcID?
    try send(["type": "connecting"])
    try check(AudioDeviceCreateIOProcIDWithBlock(&ioProc, device, queue) { _, input, _, _, _ in
        samples.append(input)
    }, "create-recorder")
    guard let ioProc else { throw CaptureError("create-recorder") }
    defer { AudioDeviceDestroyIOProcID(device, ioProc) }

    try check(AudioDeviceStart(device, ioProc), "start-recorder")
    var running = true
    defer { if running { AudioDeviceStop(device, ioProc) } }

    let started = ProcessInfo.processInfo.systemUptime
    let inputDeadline = started + 8
    let deadline = inputDeadline + Double(seconds) + 2
    var snapshot = (received: 0, audible: 0, rms: 0.0)
    while snapshot.received < samples.capacity && ProcessInfo.processInfo.systemUptime < deadline {
        Thread.sleep(forTimeInterval: 0.4)
        snapshot = queue.sync { (samples.count, samples.audibleFrames, samples.rms) }
        let db = max(-100, min(0, 20 * log10(snapshot.rms)))
        try send(["type": "progress", "seconds": Double(snapshot.received) / Double(rate),
                  "heard": snapshot.audible > 0, "levelDb": db.isFinite ? db : -100])
        if snapshot.audible == 0 && ProcessInfo.processInfo.systemUptime >= inputDeadline { break }
    }
    try check(AudioDeviceStop(device, ioProc), "stop-recorder")
    running = false
    let wasHeard = queue.sync { samples.count >= 3 * rate && samples.audibleFrames >= rate }
    if !wasHeard { throw CaptureError("no-signal") }
    let wave = queue.sync { samples.wave(sampleRate: rate) }
    try send(["type": "audio", "wav": wave.base64EncodedString()])
}

do {
    guard #available(macOS 14.2, *) else { throw CaptureError("os-not-supported") }
    switch CommandLine.arguments.dropFirst().first {
    case "probe":
        let objects = try playerObjects()
        var active = 0
        for object in objects {
            var playing: UInt32 = 0
            if readProperty(object, kAudioProcessPropertyIsRunningOutput, into: &playing) == noErr && playing != 0 { active += 1 }
        }
        try send(["type": "probe", "matches": objects.count, "active": active])
    case "capture":
        // The fallback identifier only needs enough audio to fingerprint, and
        // eight seconds of a dense mix already yields ~85 chroma frames. The
        // manual path keeps the longer window because it profiles key and tempo.
        let seconds = Int(CommandLine.arguments.dropFirst(2).first ?? "") ?? 15
        try capture(seconds: max(4, min(30, seconds)))
    default:
        throw CaptureError("invalid-command")
    }
} catch let error as CaptureError {
    var report: [String: Any] = ["type": "error", "code": error.code]
    if let status = error.status { report["status"] = status }
    try? send(report)
    exit(1)
} catch {
    try? send(["type": "error", "code": "native-failure"])
    exit(1)
}
