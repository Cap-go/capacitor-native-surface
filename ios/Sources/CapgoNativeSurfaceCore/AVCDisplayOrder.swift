import Foundation

/// Signal zero reorder depth for our progressive, no-B-frame VideoToolbox stream.
/// Some decoders otherwise reserve the level's full decoded picture buffer before
/// displaying the first frame. Preserve unfamiliar formats and existing restrictions.
enum AVCDisplayOrder {
    static func signalingNoReordering(_ config: Data) -> Data {
        let bytes = Array(config)
        guard bytes.count >= 10, bytes[0] == 1, bytes[5] & 31 == 1, bytes[8] & 31 == 7 else { return config }
        let end = 8 + Int(bytes[6]) * 256 + Int(bytes[7])
        guard end > 9, end < bytes.count else { return config }

        var rbsp = [UInt8]()
        var zeros = 0
        for byte in bytes[9..<end] {
            if zeros == 2 && byte == 3 { zeros = 0; continue }
            rbsp.append(byte)
            zeros = byte == 0 ? zeros + 1 : 0
        }
        var reader = SPSReader(bytes: rbsp)
        guard let refs = try? reader.readToRestriction(), !reader.bits.isEmpty else { return config }

        // H.264 E.1.1. Leave byte, motion vector and reference limits permissive.
        var bits = reader.bits
        bits += [1, 1] // bitstream_restriction_flag, motion_vectors_over_pic_boundaries_flag
        for value in [0, 0, 16, 16, 0, max(1, refs)] {
            let code = value + 1
            let length = Int.bitWidth - code.leadingZeroBitCount
            bits += Array(repeating: 0, count: length - 1)
            for shift in (0..<length).reversed() { bits.append(UInt8((code >> shift) & 1)) }
        }
        bits.append(1)
        while bits.count % 8 != 0 { bits.append(0) }
        var nal = [bytes[8]]
        zeros = 0
        for i in stride(from: 0, to: bits.count, by: 8) {
            let byte = bits[i..<(i + 8)].reduce(UInt8(0)) { ($0 << 1) | $1 }
            if zeros == 2 && byte <= 3 { nal.append(3); zeros = 0 }
            nal.append(byte)
            zeros = byte == 0 ? zeros + 1 : 0
        }
        guard nal.count <= Int(UInt16.max) else { return config }
        var result = Data(bytes.prefix(6))
        result.append(UInt8(nal.count >> 8))
        result.append(UInt8(truncatingIfNeeded: nal.count))
        result.append(contentsOf: nal)
        result.append(contentsOf: bytes[end...])
        return result
    }

    private struct SPSReader {
        enum Invalid: Error { case unsupported }
        let bytes: [UInt8]
        var position = 0
        var bits: [UInt8] = []

        @discardableResult
        mutating func read(_ count: Int = 1) throws -> Int {
            guard position + count <= bytes.count * 8 else { throw Invalid.unsupported }
            var value = 0
            for _ in 0..<count {
                let bit = (bytes[position / 8] >> (7 - position % 8)) & 1
                bits.append(bit)
                position += 1
                value = value << 1 | Int(bit)
            }
            return value
        }

        @discardableResult
        mutating func ue() throws -> Int {
            var n = 0
            while try read() == 0 {
                n += 1
                guard n <= 24 else { throw Invalid.unsupported }
            }
            return try (1 << n) - 1 + read(n)
        }

        mutating func readToRestriction() throws -> Int {
            let profile = try read(8)
            try read(16)
            try ue()
            if profile == 100 {
                guard try ue() == 1 else { throw Invalid.unsupported }
                try ue(); try ue(); try read()
                guard try read() == 0 else { throw Invalid.unsupported } // scaling matrices
            } else if profile != 66 && profile != 77 { throw Invalid.unsupported }
            try ue()
            switch try ue() {
            case 0: try ue()
            case 2: break
            default: throw Invalid.unsupported
            }
            let refs = try ue()
            guard refs <= 16 else { throw Invalid.unsupported }
            try read(); try ue(); try ue()
            guard try read() == 1 else { throw Invalid.unsupported } // progressive pictures
            try read()
            if try read() == 1 { for _ in 0..<4 { try ue() } }
            if try read() == 0 {
                bits[bits.count - 1] = 1 // add VUI with only bitstream restrictions
                bits += Array(repeating: 0, count: 8)
            } else {
                if try read() == 1, try read(8) == 255 { try read(32) }
                if try read() == 1 { try read() }
                if try read() == 1 {
                    try read(4)
                    if try read() == 1 { try read(24) }
                }
                if try read() == 1 { try ue(); try ue() }
                if try read() == 1 { try read(32); try read(32); try read() }
                var hasHRD = false
                for _ in 0..<2 {
                    if try read() == 0 { continue }
                    hasHRD = true
                    let cpbCountMinusOne = try ue()
                    guard cpbCountMinusOne < 32 else { throw Invalid.unsupported }
                    try read(8)
                    for _ in 0...cpbCountMinusOne {
                        try ue()
                        try ue()
                        try read()
                    }
                    try read(20)
                }
                if hasHRD { try read() }
                try read()
                guard try read() == 0 else { throw Invalid.unsupported }
                bits.removeLast()
            }
            let prefix = bits
            guard try read() == 1, bytes.count * 8 - position < 8,
                  try read(bytes.count * 8 - position) == 0 else { throw Invalid.unsupported }
            bits = prefix
            return refs
        }
    }
}
