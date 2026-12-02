import Foundation

// Shared by the Apple TV and the iPhone/iPad UI tests

/// "ready|t=3.2|video=640x360|audio=yes|cues=1|text=…|err=" from the app's playback probe
struct Probe {
    var fields: [String: String] = [:]
    var status = ""
    init(_ s: String) {
        let parts = s.components(separatedBy: "|")
        status = parts.first ?? ""
        for p in parts.dropFirst() { let kv = p.split(separator: "=", maxSplits: 1).map(String.init); if kv.count == 2 { fields[kv[0]] = kv[1] } }
    }
    var playing: Bool { status == "ready" }
    var failed: Bool { status == "failed" }
    var t: Double { Double(fields["t"] ?? "") ?? 0 }
    var cues: Int { Int(fields["cues"] ?? "") ?? 0 }
    var audio: Bool { fields["audio"] == "yes" }
    var hasVideo: Bool { !(fields["video"] ?? "0x0").hasPrefix("0x") }
    /// when the first subtitle cue appeared (item time), from the app's cue log "0.52@text;…"
    var firstCueTime: Double? { (fields["cuelog"] ?? "").split(separator: ";").first.flatMap { Double($0.split(separator: "@").first ?? "") } }
}
