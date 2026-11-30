/*
SwiftMP3 · https://github.com/mierau/swift-mp3
Revision e849bccbb8c50a5283decb235b0b9a0753e5c9d8

MIT License

Copyright (c) 2026 Dustin Mierau

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// Upstream encoder sources combined for the single-command swiftc build.
// SwiftMP3
// BitWriter.swift

/// MSB-first bit writer.
struct BitWriter {
  private(set) var bytes: [UInt8] = []
  private var accumulator: UInt64 = 0
  private var pending = 0

  init(capacity: Int = 0) {
    bytes.reserveCapacity(capacity)
  }

  /// Total number of bits written.
  var bitCount: Int { bytes.count * 8 + pending }

  /// Writes the low `count` bits of `value` (at most 32).
  @inline(__always)
  mutating func write(_ value: UInt32, _ count: Int) {
    guard count > 0 else { return }
    accumulator = (accumulator << UInt64(count)) | UInt64(value & UInt32(truncatingIfNeeded: (UInt64(1) << UInt64(count)) - 1))
    pending += count
    while pending >= 8 {
      pending -= 8
      bytes.append(UInt8(truncatingIfNeeded: accumulator >> UInt64(pending)))
    }
  }

  @inline(__always)
  mutating func write(_ value: Int, _ count: Int) {
    write(UInt32(truncatingIfNeeded: value), count)
  }

  /// Pads with zero bits to the next byte boundary.
  mutating func alignToByte() {
    if pending > 0 {
      write(UInt32(0), 8 - pending)
    }
  }

  /// Removes and returns all complete bytes, keeping any partial byte.
  mutating func takeBytes() -> [UInt8] {
    let out = bytes
    bytes.removeAll(keepingCapacity: true)
    return out
  }
}

// SwiftMP3
// EncoderSession.swift

import Foundation

/// Mutable encoding state for synchronous MP3 encoding.
///
/// Holds all per-session state (PCM buffer, filterbank and MDCT state, bit reservoir, frame
/// statistics). Created via ``MP3Encoder/newSession()``.
///
/// Output is a sequence of complete MP3 frames. Because a frame's main data can start in
/// earlier frames (the bit reservoir) and block switching needs one granule of lookahead,
/// output lags input by a few frames; ``flush()`` emits the remainder.
public struct EncoderSession {
  private let options: MP3EncoderOptions
  private let format: StreamFormat
  private let channels: Int
  /// `bitrate_index` of the configured bitrate: the CBR rate, or the VBR average.
  private let targetBitrateIndex: Int

  // Input
  /// Converts the input to the MP3's sample rate, when they differ.
  private var resampler: Resampler?
  /// Input at the MP3's sample rate, interleaved, not yet analyzed.
  private var pcm: [Float] = []
  private var inputSamples = 0
  private var finished = false

  // Analysis
  private var analyzers: [PolyphaseAnalyzer]
  /// Subband samples for granules g-1, g, and g+1 per channel (`[channel][slot * 32 + sb]`).
  private var subbandPrevious: [[Float]]
  private var subbandCurrent: [[Float]]
  private var subbandNext: [[Float]]
  private var subbandGranules = 0
  private var transients: [TransientDetector]
  private var wantsShortCurrent: [Bool]
  private var lateAttack: [Bool]
  private var lastBlockType: [BlockType]
  private let shortOrder: [Int]
  private let lowpassHz: Int
  private let lowpassLong: Int
  private let lowpassShort: Int
  /// First long-block scalefactor band coded with intensity stereo, or `nil` for none.
  private let intensityBand: Int?

  // Granules awaiting a frame: [granule][channel]
  private var spectra: [[[Float]]]
  private var blockTypes: [[BlockType]]
  private var mdctGranules = 0

  // Coding
  private var psychoacoustics: PsychoacousticModel
  private var quantizer: Quantizer
  private var previousAllowedNoise: [[Float]]
  private var paddingRemainder = 0
  private var bitrate = BitrateController()
  /// Running average of perceptual entropy per granule and channel.
  private var averageEntropy: Float = 0

  // Bitstream
  private var reservoirBits = 0
  private var pendingFrames: [(header: [UInt8], slotSize: Int)] = []
  private var pendingFrameIndex = 0
  private var mainData: [UInt8] = []
  private var mainDataOffset = 0

  // Statistics
  private var frameCount = 0
  private var totalBytes = 0
  private var frameSizes: [UInt16] = []
  /// CRC of the audio frames, for the LAME tag.
  private var musicCRC: UInt16 = 0
  /// Loudness and peak of the input, for the LAME tag's ReplayGain fields.
  private var loudness: LoudnessMeter

  /// The sample rate of the input, in Hz.
  public var sampleRate: Int { options.sampleRate }

  /// The sample rate of the encoded MP3, in Hz.
  public var outputSampleRate: Int { format.sampleRate }

  /// The number of interleaved channels in the input.
  public var channelCount: Int { channels }

  /// The number of frames encoded so far.
  public var encodedFrameCount: Int { frameCount }

  /// The total bytes of encoded audio data so far (excluding the Xing header).
  public var encodedByteCount: Int { totalBytes }

  /// The ReplayGain 2.0 track gain of the input so far, in dB: the change in level that
  /// brings it to -18 LUFS (ITU-R BS.1770). `nil` until there's 400 ms of audible input.
  /// ``generateXingHeader()`` records it in the LAME tag.
  public var replayGain: Double? { loudness.trackGain }

  /// The largest absolute sample value of the input so far (1.0 is full scale).
  public var peakAmplitude: Float { loudness.peak }

  /// Creates a new encoding state for options that ``MP3Encoder/init(options:)`` validated.
  init(options: MP3EncoderOptions) {
    self.options = options
    channels = options.channelCount
    format = StreamFormat(sampleRate: options.encodedSampleRate, channels: channels)!
    if options.sampleRate != format.sampleRate {
      resampler = Resampler(inputRate: options.sampleRate, outputRate: format.sampleRate, channels: channels)
    }
    targetBitrateIndex = format.bitrateIndex(for: options.bitrateKbps)!

    let granule = [Float](repeating: 0, count: MPEG.samplesPerGranule)
    analyzers = Array(repeating: PolyphaseAnalyzer(), count: channels)
    subbandPrevious = Array(repeating: granule, count: channels)
    subbandCurrent = Array(repeating: granule, count: channels)
    subbandNext = Array(repeating: granule, count: channels)
    transients = Array(repeating: TransientDetector(), count: channels)
    wantsShortCurrent = Array(repeating: false, count: channels)
    lateAttack = Array(repeating: false, count: channels)
    lastBlockType = Array(repeating: .normal, count: channels)
    spectra = Array(repeating: Array(repeating: granule, count: channels), count: 2)
    blockTypes = Array(repeating: Array(repeating: .normal, count: channels), count: 2)
    previousAllowedNoise = Array(repeating: [], count: channels)

    // Map short-block MDCT output (window, line) to scalefactor band order.
    let shortBands = format.shortBands
    var order = [Int](repeating: 0, count: 3 * 192)
    for band in 0..<13 {
      let width = shortBands[band + 1] - shortBands[band]
      for w in 0..<3 {
        for line in shortBands[band]..<shortBands[band + 1] {
          order[w * 192 + line] = shortBands[band] * 3 + w * width + (line - shortBands[band])
        }
      }
    }
    shortOrder = order

    let sampleRate = format.sampleRate
    let cutoff = Self.lowpassFrequency(kbps: options.bitrateKbps, channels: channels, sampleRate: sampleRate)
    lowpassHz = Int(cutoff.rounded())
    lowpassLong = min(576, Int((cutoff / (Double(sampleRate) / 2) * 576).rounded()))
    lowpassShort = min(192, Int((cutoff / (Double(sampleRate) / 2) * 192).rounded()))
    if let start = Self.intensityStartFrequency(kbps: options.bitrateKbps), format.isMPEG1, options.mode == .jointStereo {
      let line = Int((start / (Double(sampleRate) / 2) * 576).rounded())
      intensityBand = min(format.longBands.firstIndex { $0 >= line } ?? 21, 21)
    } else {
      intensityBand = nil
    }

    loudness = LoudnessMeter(sampleRate: format.sampleRate, channels: channels)
    psychoacoustics = PsychoacousticModel(format: format, quality: options.quality)
    quantizer = Quantizer(format: format, quality: options.quality)
    frameSizes.reserveCapacity(4096)
  }

  // MARK: - Public API

  /// Appends interleaved PCM samples to the internal buffer and encodes any complete frames.
  ///
  /// Samples should be interleaved for stereo (L, R, L, R, ...) and normalized to [-1.0, 1.0].
  /// Any leftover samples that don't fill a complete granule are buffered for the next call.
  ///
  /// - Parameter samples: Interleaved PCM float samples.
  /// - Returns: Encoded MP3 data for any complete frames, or empty data if none were completed.
  public mutating func encode(samples: [Float]) -> Data {
    samples.withUnsafeBufferPointer { encode(samples: $0) }
  }

  /// Appends interleaved PCM samples from a buffer and encodes any complete frames.
  public mutating func encode(samples: UnsafeBufferPointer<Float>) -> Data {
    append(count: samples.count) { $0.append(contentsOf: samples) }
  }

  /// Appends interleaved 16-bit PCM samples and encodes any complete frames.
  public mutating func encode(samples: [Int16]) -> Data {
    samples.withUnsafeBufferPointer { encode(samples: $0) }
  }

  /// Appends interleaved 16-bit PCM samples from a buffer and encodes any complete frames.
  public mutating func encode(samples: UnsafeBufferPointer<Int16>) -> Data {
    append(count: samples.count) { pcm in
      pcm.append(contentsOf: samples.lazy.map { Float($0) * (1 / 32_768) })
    }
  }

  /// Appends non-interleaved PCM samples, one array per channel, and encodes any complete frames.
  ///
  /// A mono encoder averages any number of channels; a stereo encoder plays one channel
  /// in both.
  ///
  /// - Parameter channels: One array per channel (left then right for stereo), all the
  ///   same length, normalized to [-1.0, 1.0]. A stereo encoder takes one or two.
  public mutating func encode(planar channels: [[Float]]) -> Data {
    precondition(!channels.isEmpty, "Expected at least one channel")
    precondition(self.channels == 1 || channels.count <= 2, "Expected 1 or 2 channels, got \(channels.count)")
    let length = channels.first?.count ?? 0
    precondition(channels.allSatisfy { $0.count == length }, "Channels must have the same length")
    if self.channels == 1 {
      guard channels.count > 1 else { return encode(samples: channels[0]) }
      return append(count: length) { pcm in
        let scale = 1 / Float(channels.count)
        pcm.reserveCapacity(pcm.count + length)
        for i in 0..<length {
          var sum: Float = 0
          for channel in channels { sum += channel[i] }
          pcm.append(sum * scale)
        }
      }
    }
    return append(count: length * 2) { pcm in
      let left = channels[0]
      let right = channels[channels.count - 1]
      pcm.reserveCapacity(pcm.count + length * 2)
      for i in 0..<length {
        pcm.append(left[i])
        pcm.append(right[i])
      }
    }
  }

  /// Adds `count` samples through `body` and encodes whatever they complete.
  private mutating func append(count: Int, _ body: (inout [Float]) -> Void) -> Data {
    guard !finished else { return Data() }
    let before = pcm.count
    if resampler == nil {
      body(&pcm)
      pcm.withUnsafeMutableBufferPointer { Self.sanitize(UnsafeMutableBufferPointer(rebasing: $0[before...])) }
    } else {
      var input = [Float]()
      input.reserveCapacity(count)
      body(&input)
      input.withUnsafeMutableBufferPointer { Self.sanitize($0) }
      input.withUnsafeBufferPointer { resampler!.process($0, into: &pcm) }
    }
    inputSamples += pcm.count - before
    loudness.add(pcm[before...])
    var output: [UInt8] = []
    processBufferedInput(into: &output)
    return Data(output)
  }

  /// Largest sample magnitude passed to the encoder, far above full scale but low enough
  /// that no energy or gain computed from it overflows.
  static let sampleLimit: Float = 1_024

  /// Replaces NaN and infinite samples with silence and clamps the rest to
  /// ±``sampleLimit``, since one bad sample would otherwise poison the filterbank state.
  private static func sanitize(_ samples: UnsafeMutableBufferPointer<Float>) {
    for i in samples.indices {
      let x = samples[i]
      samples[i] = x.isFinite ? min(max(x, -sampleLimit), sampleLimit) : 0
    }
  }

  /// Encodes any remaining buffered samples and emits all pending frames.
  ///
  /// Call this once after all samples have been passed to ``encode(samples:)``. The audio
  /// is padded with silence so that every input sample is fully represented.
  ///
  /// - Returns: Encoded MP3 data for any remaining frames, or empty data if nothing was buffered.
  public mutating func flush() -> Data {
    guard !finished else { return Data() }
    finished = true
    var output: [UInt8] = []
    if resampler != nil {
      let before = pcm.count
      resampler!.finish(into: &pcm)
      inputSamples += pcm.count - before
      loudness.add(pcm[before...])
    }
    guard inputSamples > 0 else { return Data() }

    // A trailing partial sample frame is completed with silence.
    if pcm.count % channels != 0 {
      pcm.append(contentsOf: repeatElement(0, count: channels - pcm.count % channels))
    }
    // An input sample affects subband granules up to (n + 480) / 576; the MDCT needs one
    // more granule, and block-type lookahead one more after that.
    let lastSubbandGranule = (inputFrameCount - 1 + 480) / MPEG.samplesPerGranule
    let frames = (lastSubbandGranule + 2 + format.granules - 1) / format.granules
    let neededGranules = frames * format.granules + 1
    let missing = neededGranules * MPEG.samplesPerGranule - (subbandGranules * MPEG.samplesPerGranule + pcm.count / channels)
    if missing > 0 {
      pcm.append(contentsOf: repeatElement(0, count: missing * channels))
    }
    processBufferedInput(into: &output)

    // Fill the remaining main data slots.
    let outstanding = pendingFrames[pendingFrameIndex...].reduce(0) { $0 + $1.slotSize }
    let available = mainData.count - mainDataOffset
    if outstanding > available {
      mainData.append(contentsOf: repeatElement(0, count: outstanding - available))
    }
    emitReadyFrames(into: &output)
    return Data(output)
  }

  /// Number of sample frames (one sample per channel) received so far, at the MP3's rate.
  private var inputFrameCount: Int { (inputSamples + channels - 1) / channels }

  /// Generates the ID3v2.3 tag data for the configured metadata.
  ///
  /// Called after ``flush()``, the tag also carries the track's ReplayGain as
  /// `REPLAYGAIN_TRACK_GAIN` and `REPLAYGAIN_TRACK_PEAK` frames, for players that read
  /// them from ID3 rather than the LAME tag.
  ///
  /// Returns empty `Data` if no ID3 tag is configured or all fields are empty.
  public func generateID3Tag() -> Data {
    guard let tag = options.id3Tag else { return Data() }
    return ID3TagWriter.build(tag: tag, replayGain: finished ? id3ReplayGain : nil)
  }

  /// The ReplayGain to write to the ID3 tag, once there's enough audio to measure.
  var id3ReplayGain: ID3TagWriter.ReplayGain? {
    replayGain.map { ID3TagWriter.ReplayGain(gain: $0, peak: peakAmplitude) }
  }

  // MARK: - Analysis

  private mutating func processBufferedInput(into output: inout [UInt8]) {
    let granuleSamples = MPEG.samplesPerGranule * channels
    var offset = 0
    while pcm.count - offset >= granuleSamples {
      let start = offset
      pcm.withUnsafeBufferPointer { buffer in
        analyzeGranule(buffer.baseAddress! + start)
      }
      offset += granuleSamples
      encodeReadyFrame(into: &output)
    }
    if offset > 0 {
      pcm.removeFirst(offset)
    }
  }

  /// Runs the filterbank on one granule of input and transforms the previous granule.
  private mutating func analyzeGranule(_ input: UnsafePointer<Float>) {
    for ch in 0..<channels {
      subbandNext[ch].withUnsafeMutableBufferPointer { out in
        analyzers[ch].analyze(input + ch, stride: channels, scale: 1, into: out.baseAddress!)
      }
    }

    // Decide which granules need short blocks. Granule g's short windows cover the last
    // third of subband granule g-1 and the first two thirds of granule g.
    var wantsShortNext = [Bool](repeating: false, count: channels)
    for ch in 0..<channels {
      let attacks = subbandNext[ch].withUnsafeBufferPointer { transients[ch].analyze($0.baseAddress!) }
      wantsShortNext[ch] = lateAttack[ch] || attacks.early
      lateAttack[ch] = attacks.late
    }
    if options.mode == .jointStereo {
      let any = wantsShortNext.contains(true)
      wantsShortNext = Array(repeating: any, count: channels)
    }

    if subbandGranules > 0 {
      let slot = mdctGranules & 1
      for ch in 0..<channels {
        let type = Self.blockType(
          previous: lastBlockType[ch],
          wantsShort: wantsShortCurrent[ch],
          nextWantsShort: wantsShortNext[ch]
        )
        lastBlockType[ch] = type
        blockTypes[slot][ch] = type
        subbandPrevious[ch].withUnsafeBufferPointer { prev in
          subbandCurrent[ch].withUnsafeBufferPointer { cur in
            shortOrder.withUnsafeBufferPointer { order in
              spectra[slot][ch].withUnsafeMutableBufferPointer { out in
                MDCT.transform(
                  previous: prev.baseAddress!,
                  current: cur.baseAddress!,
                  blockType: type,
                  shortOrder: order.baseAddress!,
                  output: out.baseAddress!
                )
              }
            }
          }
        }
      }
      for ch in 0..<channels {
        var spectrum = [Float]()
        swap(&spectrum, &spectra[slot][ch])
        spectrum.withUnsafeMutableBufferPointer { applyLowpass($0.baseAddress!, blockType: blockTypes[slot][ch]) }
        swap(&spectrum, &spectra[slot][ch])
      }
      mdctGranules += 1
    }

    swap(&subbandPrevious, &subbandCurrent)
    swap(&subbandCurrent, &subbandNext)
    wantsShortCurrent = wantsShortNext
    subbandGranules += 1
  }

  /// Chooses a window shape that keeps the start/short/stop sequence valid.
  private static func blockType(previous: BlockType, wantsShort: Bool, nextWantsShort: Bool) -> BlockType {
    if wantsShort { return .short }
    if previous == .short {
      // There is no window that is short on both sides, so stay short.
      return nextWantsShort ? .short : .stop
    }
    return nextWantsShort ? .start : .normal
  }

  private func applyLowpass(_ spectrum: UnsafeMutablePointer<Float>, blockType: BlockType) {
    if blockType == .short {
      guard lowpassShort < 192 else { return }
      for w in 0..<3 {
        for line in lowpassShort..<192 {
          spectrum[shortOrder[w * 192 + line]] = 0
        }
      }
    } else if lowpassLong < 576 {
      for line in lowpassLong..<576 {
        spectrum[line] = 0
      }
    }
  }

  /// Lowpass frequency for a bitrate: 10% above LAME's bandwidth table for stereo, which
  /// scored better on ViSQOL at every bitrate tested (96-320 kbps).
  static func lowpassFrequency(kbps: Int, channels: Int, sampleRate: Int) -> Double {
    let table: [(Int, Double)] = [
      (8, 2000), (16, 3700), (24, 3900), (32, 5500), (40, 7000), (48, 7500), (56, 10_000),
      (64, 11_000), (80, 13_500), (96, 15_100), (112, 15_600), (128, 17_000), (160, 17_500),
      (192, 18_600), (224, 19_400), (256, 19_700), (320, 20_500),
    ]
    // A mono stream gets the bandwidth of a stereo stream with twice the bitrate.
    let equivalent = Double(channels == 1 ? kbps * 2 : kbps)
    var cutoff = table.last!.1
    if equivalent <= Double(table[0].0) {
      cutoff = table[0].1
    } else {
      for i in 1..<table.count where equivalent <= Double(table[i].0) {
        let (k0, f0) = table[i - 1]
        let (k1, f1) = table[i]
        cutoff = f0 + (f1 - f0) * (equivalent - Double(k0)) / Double(k1 - k0)
        break
      }
    }
    return min(cutoff * 1.1, Double(sampleRate) / 2)
  }

  // MARK: - Frame encoding

  private mutating func encodeReadyFrame(into output: inout [UInt8]) {
    guard mdctGranules >= format.granules else { return }
    mdctGranules = 0
    encodeFrame()
    emitReadyFrames(into: &output)
  }

  private mutating func encodeFrame() {
    // Psychoacoustic analysis of the coded channels.
    let granules = format.granules
    var masking = [[MaskingResult]]()
    for gr in 0..<granules {
      var row = [MaskingResult]()
      for ch in 0..<channels {
        row.append(analyze(granule: gr, channel: ch))
      }
      masking.append(row)
    }

    // Intensity stereo: above `intensityBand`, code only the left channel and the
    // right channel's share of each band. Short blocks keep full stereo.
    var intensity: (band: Int, positions: [[Int]])?
    if let band = intensityBand, blockTypes[..<granules].allSatisfy({ !$0.contains(.short) }) {
      intensity = (band, applyIntensityStereo(from: band, &masking))
    }

    var useMidSide = false
    var sideRatio = [Float](repeating: 0.5, count: granules)
    if options.mode == .jointStereo {
      (useMidSide, sideRatio) = decideMidSide(&masking, intensityBand: intensity?.band)
    }

    // Bitrate and frame size.
    let totalPE = masking.joined().reduce(Float(0)) { $0 + $1.perceptualEntropy }
    let sampleRate = format.sampleRate
    let crc = options.crcProtected
    var bitrateIndex = targetBitrateIndex
    // VBR: quantize every granule just finely enough to mask its noise, then pick the
    // smallest bitrate that holds the result, capped by the average-bitrate target.
    var transparent: [[GranuleInfo]]?
    if options.vbr {
      var rows = [[GranuleInfo]]()
      var demand = 0
      for gr in 0..<granules {
        var row = [GranuleInfo]()
        for ch in 0..<channels {
          quantizer.allowsPreflag = intensity == nil || ch == 0
          var info = spectra[gr][ch].withUnsafeBufferPointer { spectrum in
            quantizer.quantizeTransparent(
              spectrum: spectrum.baseAddress!,
              blockType: blockTypes[gr][ch],
              allowedNoise: masking[gr][ch].allowedNoise
            )
          }
          if let intensity, ch == 1, info != nil {
            Self.writeIntensityPositions(&info!, positions: intensity.positions[gr], from: intensity.band, format: format)
          }
          if let info {
            row.append(info)
            demand += info.part23Length
          } else {
            demand = .max / 2
          }
        }
        rows.append(row)
      }
      let ceiling = bitrate.choose(target: targetBitrateIndex, format: format, perceptualEntropy: totalPE)
      bitrateIndex = 1
      while bitrateIndex < ceiling {
        let slotBits = format.mainDataSize(frameLength: format.frameLength(bitrateIndex: bitrateIndex), crc: crc) * 8
        if demand <= slotBits + reservoirBits { break }
        bitrateIndex += 1
      }
      if rows.allSatisfy({ $0.count == channels }) {
        transparent = rows
      }
    }
    paddingRemainder += format.scaledFrameLength(bitrateIndex: bitrateIndex) % sampleRate
    let padding = paddingRemainder >= sampleRate
    if padding { paddingRemainder -= sampleRate }
    let frameLength = format.frameLength(bitrateIndex: bitrateIndex, padding: padding)
    let slotSize = format.mainDataSize(frameLength: frameLength, crc: crc)
    let slotBits = slotSize * 8
    let maxReservoir = max(0, min(format.maxMainDataBegin * 8, 7680 - frameLength * 8)) & ~7

    let mainDataBegin = reservoirBits / 8
    var reservoir = reservoirBits
    let meanBits = slotBits / granules

    for value in masking.joined().map(\.perceptualEntropy) {
      averageEntropy = averageEntropy == 0 ? max(value, 1) : averageEntropy + 0.02 * (value - averageEntropy)
    }

    var coded = [[GranuleInfo]]()
    var usedBits = 0
    if let transparent, transparent.joined().reduce(0, { $0 + $1.part23Length }) <= reservoirBits + slotBits {
      coded = transparent
      usedBits = transparent.joined().reduce(0) { $0 + $1.part23Length }
    } else {
      for gr in 0..<granules {
        let pe = masking[gr].map(\.perceptualEntropy)
        let targets = Self.allocateBits(
          meanBits: meanBits,
          reservoir: reservoir,
          maxReservoir: maxReservoir,
          perceptualEntropy: pe,
          averageEntropy: max(averageEntropy, 1),
          sideRatio: useMidSide ? sideRatio[gr] : nil,
          constantBitrate: !options.vbr
        )
        var row = [GranuleInfo]()
        for ch in 0..<channels {
          quantizer.allowsPreflag = intensity == nil || ch == 0
          // Writing intensity positions can add up to 74 scalefactor bits.
          let maxBits = intensity != nil && ch == 1 ? max(0, targets[ch] - 74) : targets[ch]
          var info = spectra[gr][ch].withUnsafeBufferPointer { spectrum in
            quantizer.quantize(
              spectrum: spectrum.baseAddress!,
              blockType: blockTypes[gr][ch],
              allowedNoise: masking[gr][ch].allowedNoise,
              maxBits: maxBits
            )
          }
          if let intensity, ch == 1 {
            Self.writeIntensityPositions(&info, positions: intensity.positions[gr], from: intensity.band, format: format)
          }
          reservoir -= info.part23Length
          usedBits += info.part23Length
          row.append(info)
        }
        reservoir += meanBits
        coded.append(row)
      }
    }

    // Share scalefactors between granules where they repeat.
    var scfsi = Array(repeating: [0, 0, 0, 0], count: channels)
    if format.isMPEG1 {
      for ch in 0..<channels {
        let saved = applySCFSI(&coded[1][ch], first: coded[0][ch], scfsi: &scfsi[ch])
        usedBits -= saved
      }
    }

    // Main data.
    var writer = BitWriter(capacity: (usedBits + 7) / 8 + 8)
    let regions = quantizer.regions
    for gr in 0..<granules {
      for ch in 0..<channels {
        let info = coded[gr][ch]
        let start = writer.bitCount
        writeScalefactors(info, granule: gr, scfsi: scfsi[ch], into: &writer)
        spectra[gr][ch].withUnsafeBufferPointer { spectrum in
          HuffmanWriter.write(info, spectrum: spectrum.baseAddress!, regions: regions, into: &writer)
        }
        assert(writer.bitCount - start == info.part23Length, "part2_3_length mismatch")
      }
    }
    writer.alignToByte()
    var data = writer.bytes

    // Reservoir bookkeeping: anything beyond the reservoir limit becomes stuffing.
    var nextReservoir = reservoirBits + slotBits - data.count * 8
    precondition(nextReservoir >= 0, "main data overflowed the frame and reservoir")
    if nextReservoir > maxReservoir {
      let stuffing = (nextReservoir - maxReservoir) / 8
      data.append(contentsOf: repeatElement(0, count: stuffing))
      nextReservoir -= stuffing * 8
    }
    reservoirBits = nextReservoir

    let header = frameHeader(
      bitrateIndex: bitrateIndex,
      padding: padding,
      midSide: useMidSide,
      intensity: intensity != nil,
      granules: coded,
      scfsi: scfsi,
      mainDataBegin: mainDataBegin
    )
    pendingFrames.append((header, slotSize))
    mainData.append(contentsOf: data)
    if options.vbr {
      bitrate.record(frameBytes: frameLength)
    }
  }

  private mutating func analyze(granule gr: Int, channel ch: Int) -> MaskingResult {
    spectra[gr][ch].withUnsafeBufferPointer { spectrum in
      if blockTypes[gr][ch] == .short {
        return psychoacoustics.analyzeShort(spectrum.baseAddress!, previous: &previousAllowedNoise[ch])
      }
      return psychoacoustics.analyzeLong(spectrum.baseAddress!, previous: &previousAllowedNoise[ch])
    }
  }

  /// Converts the frame to mid/side when that needs fewer bits. Returns whether it did,
  /// and each granule's share of energy in the side channel.
  ///
  /// From `intensityBand` up, the left channel already carries both channels and the right
  /// channel is silent, so those bands stay as they are.
  private mutating func decideMidSide(_ masking: inout [[MaskingResult]], intensityBand: Int?) -> (Bool, [Float]) {
    let granules = format.granules
    guard (0..<granules).allSatisfy({ blockTypes[$0][0] == blockTypes[$0][1] }) else {
      return (false, [Float](repeating: 0.5, count: granules))
    }
    let scale = Float(0.5).squareRoot()
    var mid = [[Float]]()
    var side = [[Float]]()
    var midSideMasking = [[MaskingResult]]()
    var ratios = [Float]()
    var entropyLR: Float = 0
    var entropyMS: Float = 0
    let limit = intensityBand.map { format.longBands[$0] } ?? 576
    for gr in 0..<granules {
      var m = spectra[gr][0]
      var s = spectra[gr][1]
      var midEnergy: Float = 0
      var sideEnergy: Float = 0
      for i in 0..<limit {
        let l = spectra[gr][0][i]
        let r = spectra[gr][1][i]
        m[i] = (l + r) * scale
        s[i] = (l - r) * scale
        midEnergy += m[i] * m[i]
        sideEnergy += s[i] * s[i]
      }
      ratios.append(midEnergy + sideEnergy > 0 ? sideEnergy / (midEnergy + sideEnergy) : 0.5)

      // Mid and side share the stricter of the left and right thresholds.
      let left = masking[gr][0]
      let right = masking[gr][1]
      var allowed = zip(left.allowedNoise, right.allowedNoise).map { min($0, $1) }
      if let intensityBand {
        allowed.replaceSubrange(intensityBand..., with: left.allowedNoise[intensityBand...])
      }
      let ms = [m, s].map { Self.masking($0, allowedNoise: allowed, psychoacoustics) }
      entropyLR += left.perceptualEntropy + right.perceptualEntropy
      entropyMS += ms[0].perceptualEntropy + ms[1].perceptualEntropy
      mid.append(m)
      side.append(s)
      midSideMasking.append(ms)
    }
    guard entropyMS < entropyLR else { return (false, ratios) }
    for gr in 0..<granules {
      spectra[gr][0] = mid[gr]
      spectra[gr][1] = side[gr]
    }
    masking = midSideMasking
    return (true, ratios)
  }

  /// Masking result of `spectrum` under `allowedNoise`, with its energy and perceptual entropy.
  private static func masking(_ spectrum: [Float], allowedNoise: [Float], _ model: PsychoacousticModel) -> MaskingResult {
    let energy = bandEnergies(spectrum, like: allowedNoise.count, model)
    var pe: Float = 0
    for b in 0..<energy.count where energy[b] > allowedNoise[b] {
      pe += Float(bandWidth(b, count: energy.count, model)) * 0.5 * log2(energy[b] / allowedNoise[b])
    }
    return MaskingResult(allowedNoise: allowedNoise, energy: energy, perceptualEntropy: pe)
  }

  // MARK: - Intensity stereo

  /// The frequency joint stereo starts intensity stereo at, by bitrate. On ViSQOL's
  /// conformance clips it raised the score of each channel and of the mono downmix at 64
  /// and 80 kbps; at 96 kbps it traded the downmix for the channels, so it stops there.
  static func intensityStartFrequency(kbps: Int) -> Double? {
    switch kbps {
    case ...64: return 6_000
    case ...80: return 10_000
    default: return nil
    }
  }

  /// Codes long-block bands from `band` up as intensity stereo: the left channel carries
  /// a downmix of both channels and the right channel is cleared. Returns
  /// each granule's intensity positions (`is_pos`, 0 to 6) by band.
  ///
  /// A decoder rebuilds the bands as L = x·k/(1+k) and R = x/(1+k), with k = tan(is_pos·π/12)
  /// (ISO/IEC 11172-3, 2.4.3.4.9.3).
  private mutating func applyIntensityStereo(from band: Int, _ masking: inout [[MaskingResult]]) -> [[Int]] {
    let bands = format.longBands
    var positions = [[Int]]()
    for gr in 0..<format.granules {
      var left = spectra[gr][0]
      var right = spectra[gr][1]
      var allowed = masking[gr][0].allowedNoise
      var granulePositions = [Int](repeating: 0, count: 22)
      for b in band..<21 {
        let lines = bands[b]..<bands[b + 1]
        var energyL: Float = 0
        var energyR: Float = 0
        var correlation: Float = 0
        for i in lines {
          energyL += left[i] * left[i]
          energyR += right[i] * right[i]
          correlation += left[i] * right[i]
        }
        let position = Int((atan2(energyL.squareRoot(), energyR.squareRoot()) * 12 / .pi).rounded())
        granulePositions[b] = position
        let k = Float(tan(Double(position) * .pi / 12))

        // Downmix in phase with the louder of the two, scaled halfway (in dB) from the plain
        // sum toward keeping each channel's energy, and by no more than 6 dB where the
        // channels cancel. Keeping the energy flatters each channel but makes the mono
        // downmix louder than the sum; halfway scored best on both.
        let sign: Float = correlation < 0 ? -1 : 1
        var energyX: Float = 0
        for i in lines {
          let x = left[i] + sign * right[i]
          left[i] = x
          energyX += x * x
        }
        let target: Float
        if position == 6 {
          target = energyL + energyR
        } else {
          target = (energyL + energyR) * (1 + k) * (1 + k) / (1 + k * k)
        }
        let gain = energyX > 0 ? min((target / energyX).squareRoot().squareRoot(), 2) : 0
        for i in lines {
          left[i] *= gain
          right[i] = 0
        }

        // Noise in the downmix reaches the left channel scaled by k/(1+k) and the right
        // by 1/(1+k); allow what keeps both under their thresholds.
        let toLeft = position == 6 ? 1 : k / (1 + k)
        let toRight = position == 6 ? 0 : 1 / (1 + k)
        var limit = Float.infinity
        if toLeft > 0 { limit = min(limit, masking[gr][0].allowedNoise[b] / (toLeft * toLeft)) }
        if toRight > 0 { limit = min(limit, masking[gr][1].allowedNoise[b] / (toRight * toRight)) }
        allowed[b] = limit
      }
      // Decoders disagree on the position for band 21, which has no scalefactor, so it
      // is left empty.
      for i in bands[21]..<576 {
        left[i] = 0
        right[i] = 0
      }
      spectra[gr][0] = left
      spectra[gr][1] = right
      masking[gr][0] = Self.masking(left, allowedNoise: allowed, psychoacoustics)
      masking[gr][1] = Self.masking(right, allowedNoise: masking[gr][1].allowedNoise, psychoacoustics)
      positions.append(granulePositions)
    }
    return positions
  }

  /// Writes intensity positions into the right channel's scalefactors and recounts its
  /// scalefactor bits. The decoder's intensity region starts above the last nonzero line,
  /// which may be below `band`; bands in between get the illegal position 7, which
  /// decodes them as ordinary stereo.
  private static func writeIntensityPositions(
    _ info: inout GranuleInfo, positions: [Int], from band: Int, format: StreamFormat
  ) {
    let bands = format.longBands
    let last = info.quantized.lastIndex { $0 != 0 }
    let start = last.map { line in bands.lastIndex { $0 <= line }! + 1 } ?? 0
    for b in start..<21 {
      info.scalefactors[b] = b >= band ? positions[b] : 7
    }
    var max1 = 0
    var max2 = 0
    for b in 0..<21 {
      if b < 11 { max1 = max(max1, info.scalefactors[b]) } else { max2 = max(max2, info.scalefactors[b]) }
    }
    var bestIndex = 0
    var bestBits = Int.max
    for (index, (slen1, slen2)) in MPEG.slen.enumerated() where max1 < (1 << slen1) && max2 < (1 << slen2) {
      let bits = 11 * slen1 + 10 * slen2
      if bits < bestBits {
        bestBits = bits
        bestIndex = index
      }
    }
    info.part23Length += bestBits - info.part2Length
    info.part2Length = bestBits
    info.scalefacCompress = bestIndex
  }

  private static func bandEnergies(_ x: [Float], like count: Int, _ model: PsychoacousticModel) -> [Float] {
    var energy = [Float](repeating: 0, count: count)
    for b in 0..<count {
      let (start, end): (Int, Int)
      if count == 22 {
        (start, end) = (model.longBands[b], model.longBands[b + 1])
      } else {
        let band = b / 3
        let width = model.shortBands[band + 1] - model.shortBands[band]
        start = model.shortBands[band] * 3 + (b % 3) * width
        end = start + width
      }
      var sum: Float = 0
      for i in start..<end { sum += x[i] * x[i] }
      energy[b] = sum
    }
    return energy
  }

  private static func bandWidth(_ b: Int, count: Int, _ model: PsychoacousticModel) -> Int {
    if count == 22 { return model.longBands[b + 1] - model.longBands[b] }
    return model.shortBands[b / 3 + 1] - model.shortBands[b / 3]
  }

  /// Distributes a granule's bits between channels (after LAME's reservoir and `on_pe` logic).
  static func allocateBits(
    meanBits: Int,
    reservoir: Int,
    maxReservoir: Int,
    perceptualEntropy pe: [Float],
    averageEntropy: Float,
    sideRatio: Float?,
    constantBitrate: Bool
  ) -> [Int] {
    let channels = pe.count
    var target = meanBits
    var add = 0
    if reservoir > maxReservoir * 9 / 10 {
      add = reservoir - maxReservoir * 9 / 10
      target += add
    } else if constantBitrate && maxReservoir > 0 {
      // Save a little in easy granules to build up the reservoir.
      target -= meanBits / 10
    }
    let extra = max(0, min(reservoir, maxReservoir * 6 / 10) - add)

    let perChannel = target / channels
    var bits = [Int](repeating: 0, count: channels)
    var extras = [Int](repeating: 0, count: channels)
    var totalExtra = 0
    for ch in 0..<channels {
      bits[ch] = min(4095, perChannel)
      var e = Int(Float(bits[ch]) * pe[ch] / averageEntropy) - bits[ch]
      e = min(max(e, 0), meanBits * 3 / 4)
      e = min(e, 4095 - bits[ch])
      extras[ch] = e
      totalExtra += e
    }
    if totalExtra > extra && totalExtra > 0 {
      for ch in 0..<channels {
        extras[ch] = extra * extras[ch] / totalExtra
      }
    }
    for ch in 0..<channels {
      bits[ch] += extras[ch]
    }

    // Give the mid channel more of the bits when the side channel is quiet.
    if let ratio = sideRatio, channels == 2 {
      let factor = min(max(0.33 * (0.5 - ratio) / 0.5, 0), 0.5)
      var move = Int(factor * 0.5 * Float(bits[0] + bits[1]))
      move = max(0, min(move, 4095 - bits[0]))
      if bits[1] >= 125 {
        if bits[1] - move > 125 {
          bits[0] += move
          bits[1] -= move
        } else {
          bits[0] += bits[1] - 125
          bits[1] = 125
        }
      }
    }
    return bits
  }

  /// Sets `scfsi` for scalefactor groups that granule 1 can copy from granule 0, and
  /// returns the bits saved.
  private func applySCFSI(_ second: inout GranuleInfo, first: GranuleInfo, scfsi: inout [Int]) -> Int {
    guard !first.isShort, !second.isShort, second.part23Length > 0 else { return 0 }
    let groups = [0..<6, 6..<11, 11..<16, 16..<21]
    var any = false
    for (g, range) in groups.enumerated() where range.allSatisfy({ first.scalefactors[$0] == second.scalefactors[$0] }) {
      scfsi[g] = 1
      any = true
    }
    guard any else { return 0 }

    // Choose the smallest slen that fits the scalefactors still transmitted.
    var max1 = 0
    var max2 = 0
    for (g, range) in groups.enumerated() where scfsi[g] == 0 {
      for band in range {
        if band < 11 { max1 = max(max1, second.scalefactors[band]) } else { max2 = max(max2, second.scalefactors[band]) }
      }
    }
    var bestIndex = second.scalefacCompress
    var bestBits = Int.max
    for (index, (slen1, slen2)) in MPEG.slen.enumerated() where max1 < (1 << slen1) && max2 < (1 << slen2) {
      var bits = 0
      for (g, range) in groups.enumerated() where scfsi[g] == 0 {
        bits += range.count * (range.lowerBound < 11 ? slen1 : slen2)
      }
      if bits < bestBits {
        bestBits = bits
        bestIndex = index
      }
    }
    let saved = second.part2Length - bestBits
    second.scalefacCompress = bestIndex
    second.part2Length = bestBits
    second.part23Length -= saved
    return saved
  }

  private func writeScalefactors(_ info: GranuleInfo, granule: Int, scfsi: [Int], into writer: inout BitWriter) {
    if !format.isMPEG1 {
      // MPEG-2: scalefactors in coding order, in groups that share an `slen`.
      let (table, slen) = LSFScalefactors.decode(info.scalefacCompress)
      var entry = 0
      for (group, count) in LSFScalefactors.groups[table][info.isShort ? 1 : 0].enumerated() {
        for e in entry..<(entry + count) {
          writer.write(info.scalefactors[e], slen[group])
        }
        entry += count
      }
      return
    }
    let (slen1, slen2) = MPEG.slen[info.scalefacCompress]
    if info.isShort {
      for band in 0..<12 {
        let slen = band < 6 ? slen1 : slen2
        for w in 0..<3 {
          writer.write(info.scalefactors[band * 3 + w], slen)
        }
      }
    } else {
      let groups = [0..<6, 6..<11, 11..<16, 16..<21]
      for (g, range) in groups.enumerated() where granule == 0 || scfsi[g] == 0 {
        for band in range {
          writer.write(info.scalefactors[band], band < 11 ? slen1 : slen2)
        }
      }
    }
  }

  // MARK: - Bitstream

  private func frameHeader(
    bitrateIndex: Int,
    padding: Bool,
    midSide: Bool,
    intensity: Bool,
    granules: [[GranuleInfo]],
    scfsi: [[Int]],
    mainDataBegin: Int
  ) -> [UInt8] {
    var bytes = headerBytes(
      bitrateIndex: bitrateIndex, padding: padding, crc: options.crcProtected, midSide: midSide, intensity: intensity
    )

    let mpeg1 = format.isMPEG1
    var side = BitWriter(capacity: format.sideInfoSize)
    if mpeg1 {
      side.write(mainDataBegin, 9)
      side.write(0, channels == 1 ? 5 : 3)
      for ch in 0..<channels {
        for g in 0..<4 { side.write(scfsi[ch][g], 1) }
      }
    } else {
      side.write(mainDataBegin, 8)
      side.write(0, channels)
    }
    for gr in 0..<format.granules {
      for ch in 0..<channels {
        let info = granules[gr][ch]
        side.write(info.part23Length, 12)
        side.write(info.bigValues, 9)
        side.write(info.globalGain, 8)
        side.write(info.scalefacCompress, mpeg1 ? 4 : 9)
        if info.blockType != .normal {
          side.write(1, 1)
          side.write(info.blockType.rawValue, 2)
          side.write(0, 1)  // mixed_block_flag
          side.write(info.tableSelect[0], 5)
          side.write(info.tableSelect[1], 5)
          side.write(0, 9)  // subblock_gain
        } else {
          side.write(0, 1)
          side.write(info.tableSelect[0], 5)
          side.write(info.tableSelect[1], 5)
          side.write(info.tableSelect[2], 5)
          side.write(info.region0Count, 4)
          side.write(info.region1Count, 3)
        }
        if mpeg1 {
          // MPEG-2 derives preflag from scalefac_compress.
          side.write(info.preflag, 1)
        }
        side.write(info.scalefacScale, 1)
        side.write(info.count1TableSelect, 1)
      }
    }
    side.alignToByte()
    assert(side.bytes.count == format.sideInfoSize)

    if options.crcProtected {
      let crc = CRC16.mpeg(bytes[2...3], side.bytes[...])
      bytes.append(UInt8(crc >> 8))
      bytes.append(UInt8(crc & 0xFF))
    }
    bytes.append(contentsOf: side.bytes)
    return bytes
  }

  /// The four-byte frame header.
  private func headerBytes(bitrateIndex: Int, padding: Bool, crc: Bool, midSide: Bool, intensity: Bool = false) -> [UInt8] {
    var header = BitWriter(capacity: 4)
    header.write(0x7FF, 11)
    header.write(format.version.headerBits, 2)
    header.write(0b01, 2)  // Layer III
    header.write(crc ? 0 : 1, 1)
    header.write(bitrateIndex, 4)
    header.write(format.sampleRateIndex, 2)
    header.write(padding ? 1 : 0, 1)
    header.write(0, 1)  // Private bit
    let modeBits: Int
    switch options.mode {
    case .mono: modeBits = 0b11
    case .jointStereo: modeBits = 0b01
    case .stereo: modeBits = 0b00
    }
    header.write(modeBits, 2)
    header.write((midSide ? 0b10 : 0) | (intensity ? 0b01 : 0), 2)
    header.write(options.copyright ? 1 : 0, 1)
    header.write(options.original ? 1 : 0, 1)
    header.write(0, 2)  // No emphasis
    return header.bytes
  }

  /// Outputs every queued frame whose main data slot can be filled.
  private mutating func emitReadyFrames(into output: inout [UInt8]) {
    while pendingFrameIndex < pendingFrames.count {
      let frame = pendingFrames[pendingFrameIndex]
      guard mainData.count - mainDataOffset >= frame.slotSize else { break }
      output.append(contentsOf: frame.header)
      output.append(contentsOf: mainData[mainDataOffset..<(mainDataOffset + frame.slotSize)])
      musicCRC = CRC16.lame(frame.header[...], continuing: musicCRC)
      musicCRC = CRC16.lame(mainData[mainDataOffset..<(mainDataOffset + frame.slotSize)], continuing: musicCRC)
      mainDataOffset += frame.slotSize
      pendingFrameIndex += 1

      let size = frame.header.count + frame.slotSize
      frameCount += 1
      totalBytes += size
      frameSizes.append(UInt16(size))
    }
    if pendingFrameIndex > 64 {
      pendingFrames.removeFirst(pendingFrameIndex)
      pendingFrameIndex = 0
    }
    if mainDataOffset > 8192 {
      mainData.removeFirst(mainDataOffset)
      mainDataOffset = 0
    }
  }

  // MARK: - Xing header

  /// Samples of delay the encoder adds before the first input sample, not counting the
  /// decoder's own 529-sample delay.
  static let encoderDelay = 528

  /// Size of the Xing/Info frame produced by ``generateXingHeader()``.
  var xingFrameSize: Int {
    format.frameLength(bitrateIndex: xingBitrateIndex)
  }

  /// Bitrate for the Xing frame: the stream's bitrate, raised if needed to fit the tags.
  private var xingBitrateIndex: Int {
    let needed = 4 + format.sideInfoSize + 120 + 36
    var index = targetBitrateIndex
    while index < 14 && format.frameLength(bitrateIndex: index) < needed {
      index += 1
    }
    return index
  }

  /// Generates a Xing/Info header frame for seeking, duration, and gapless playback.
  ///
  /// Call this after encoding is complete to get accurate frame and byte counts.
  /// The returned data should be prepended to the encoded audio data. Uses the
  /// "Xing" tag for VBR and "Info" tag for CBR streams, followed by a LAME tag that
  /// records the encoder delay and padding so players can trim them.
  ///
  /// - Returns: A complete MP3 frame containing the Xing/Info header.
  public func generateXingHeader() -> Data {
    let frameSize = xingFrameSize
    var frame = headerBytes(bitrateIndex: xingBitrateIndex, padding: false, crc: false, midSide: false)
    frame.append(contentsOf: repeatElement(0, count: format.sideInfoSize))
    frame.append(contentsOf: Array((options.vbr ? "Xing" : "Info").utf8))
    frame.append(contentsOf: UInt32(0x0F).bigEndianBytes)  // Frames, bytes, TOC, quality
    frame.append(contentsOf: UInt32(frameCount).bigEndianBytes)
    let streamBytes = UInt32(clamping: totalBytes + frameSize)
    frame.append(contentsOf: streamBytes.bigEndianBytes)
    frame.append(contentsOf: generateTOC(headerSize: frameSize))
    frame.append(contentsOf: UInt32(100 - 10 * options.quality).bigEndianBytes)
    frame.append(contentsOf: lameTag())
    frame.append(contentsOf: streamBytes.bigEndianBytes)
    frame.append(UInt8(musicCRC >> 8))
    frame.append(UInt8(musicCRC & 0xFF))
    let tagCRC = CRC16.lame(frame[...])
    frame.append(UInt8(tagCRC >> 8))
    frame.append(UInt8(tagCRC & 0xFF))
    if frame.count < frameSize {
      frame.append(contentsOf: repeatElement(0, count: frameSize - frame.count))
    }
    return Data(frame)
  }

  /// The LAME tag fields from the version string through the preset (28 bytes).
  private func lameTag() -> [UInt8] {
    var tag = Array("LAMESwMP3".utf8)
    tag.append(options.vbr ? 2 : 1)  // Revision 0; VBR method: ABR or CBR
    tag.append(UInt8(min(255, (lowpassHz + 50) / 100)))
    tag.append(contentsOf: replayGainFields())
    tag.append(0)  // Encoding flags and ATH type
    tag.append(UInt8(min(255, options.bitrateKbps)))
    let delay = Self.encoderDelay
    let padding = min(max(frameCount * format.samplesPerFrame - delay - inputFrameCount, 0), 4095)
    tag.append(UInt8(delay >> 4))
    tag.append(UInt8((delay & 0xF) << 4 | padding >> 8))
    tag.append(UInt8(padding & 0xFF))
    let sourceRate: UInt8
    switch options.sampleRate {
    case ...32_000: sourceRate = 0
    case ...44_100: sourceRate = 1
    case ...48_000: sourceRate = 2
    default: sourceRate = 3
    }
    let stereoMode: UInt8
    switch options.mode {
    case .mono: stereoMode = 0
    case .stereo: stereoMode = 1
    case .jointStereo: stereoMode = 3
    }
    tag.append(sourceRate << 6 | stereoMode << 2)
    tag.append(0)  // MP3 gain
    tag.append(contentsOf: [0, 0])  // Surround and preset
    return tag
  }

  /// Peak amplitude (fixed point, 1.0 = 2^23) and the radio (track) gain, with no
  /// audiophile (album) gain.
  private func replayGainFields() -> [UInt8] {
    let peak = UInt32(min(Double(loudness.peak), 255) * Double(1 << 23)).bigEndianBytes
    var radio: UInt16 = 0
    if let gain = loudness.trackGain {
      // Name code 1 (radio), originator 3 (automatic), sign, then tenths of a dB.
      let tenths = UInt16(min((abs(gain) * 10).rounded(), 511))
      radio = 0b001 << 13 | 0b011 << 10 | (gain < 0 ? 1 << 9 : 0) | tenths
    }
    return peak + [UInt8(radio >> 8), UInt8(radio & 0xFF), 0, 0]
  }

  /// The 100-entry seek table: byte position (scaled to 0-255) of each percent of duration.
  private func generateTOC(headerSize: Int) -> [UInt8] {
    guard !frameSizes.isEmpty else {
      return (0..<100).map { UInt8($0 * 255 / 99) }
    }
    let total = Double(totalBytes + headerSize)
    var toc = [UInt8]()
    toc.reserveCapacity(100)
    var position = headerSize
    var frame = 0
    for percent in 0..<100 {
      let target = percent * frameSizes.count / 100
      while frame < target {
        position += Int(frameSizes[frame])
        frame += 1
      }
      toc.append(UInt8(min(255, Int(Double(position) / total * 256))))
    }
    return toc
  }
}

/// Detects attacks in subband samples to trigger short blocks.
struct TransientDetector {
  private var history: [Float] = [0, 0, 0]

  /// Splits a granule of subband samples into six segments of three slots and flags
  /// segments whose high-frequency energy jumps well above the recent past.
  mutating func analyze(_ subbands: UnsafePointer<Float>) -> (early: Bool, late: Bool) {
    var early = false
    var late = false
    for segment in 0..<6 {
      var energy: Float = 0
      for slot in (segment * 3)..<(segment * 3 + 3) {
        for sb in 2..<32 {
          let v = subbands[slot * 32 + sb]
          energy += v * v
        }
      }
      let reference = max(history[0], history[1], history[2])
      if energy > reference * 10 && energy > 1e-6 {
        if segment < 4 { early = true } else { late = true }
      }
      history[0] = history[1]
      history[1] = history[2]
      history[2] = energy
    }
    return (early, late)
  }
}

/// Picks the per-frame bitrate ceiling for VBR so the average stays near the target.
struct BitrateController {
  private var averageEntropy: Float = 0
  private var targetBytes: Double = 0
  private var actualBytes: Double = 0

  mutating func choose(target targetIndex: Int, format: StreamFormat, perceptualEntropy: Float) -> Int {
    let target = Double(format.scaledFrameLength(bitrateIndex: targetIndex)) / Double(format.sampleRate)
    if averageEntropy == 0 { averageEntropy = max(perceptualEntropy, 1) }
    averageEntropy += 0.02 * (perceptualEntropy - averageEntropy)
    let ratio = Double(min(max(perceptualEntropy / max(averageEntropy, 1), 0.5), 2))
    // Steer back toward the target average over roughly 50 frames. Savings from frames
    // that needed less than the target are only banked up to half a frame's worth of boost.
    targetBytes = min(targetBytes, actualBytes + 25 * target)
    let drift = (targetBytes - actualBytes) * 0.02
    let desired = target * ratio + drift
    targetBytes += target
    var index = 1
    while index < 14 && Double(format.frameLength(bitrateIndex: index)) < desired {
      index += 1
    }
    return index
  }

  mutating func record(frameBytes: Int) {
    actualBytes += Double(frameBytes)
  }
}

/// CRC-16 with the MPEG polynomial (0x8005), initialized to 0xFFFF.
enum CRC16 {
  /// Table for the reflected form of the polynomial (0xA001) used by LAME tags.
  private static let reflectedTable: [UInt16] = (0..<256).map { byte in
    var crc = UInt16(byte)
    for _ in 0..<8 {
      crc = crc & 1 != 0 ? (crc >> 1) ^ 0xA001 : crc >> 1
    }
    return crc
  }

  /// The LAME tag's CRC-16 (reflected, initialized to 0), continued from `crc`.
  static func lame(_ bytes: ArraySlice<UInt8>, continuing crc: UInt16 = 0) -> UInt16 {
    var crc = crc
    reflectedTable.withUnsafeBufferPointer { table in
      for byte in bytes {
        crc = (crc >> 8) ^ table[Int((crc ^ UInt16(byte)) & 0xFF)]
      }
    }
    return crc
  }

  static func mpeg(_ parts: ArraySlice<UInt8>...) -> UInt16 {
    var crc: UInt16 = 0xFFFF
    for part in parts {
      for byte in part {
        var value = UInt16(byte) << 8
        for _ in 0..<8 {
          let feedback = (crc ^ value) & 0x8000
          crc <<= 1
          value <<= 1
          if feedback != 0 { crc ^= 0x8005 }
        }
      }
    }
    return crc
  }
}

extension UInt32 {
  /// The value serialized as 4 bytes in big-endian (network) byte order.
  fileprivate var bigEndianBytes: [UInt8] {
    [UInt8((self >> 24) & 0xFF), UInt8((self >> 16) & 0xFF), UInt8((self >> 8) & 0xFF), UInt8(self & 0xFF)]
  }
}

// SwiftMP3
// Filterbank.swift
//
// Polyphase analysis filterbank and MDCT (ISO/IEC 11172-3, 2.4.3.2 and Annex C.1.5.3).

import Foundation

/// Polyphase analysis filterbank state for one channel.
///
/// Splits PCM into 32 subbands, producing 18 subband samples per subband for each
/// 576-sample granule.
struct PolyphaseAnalyzer {
  /// The last 480 input samples followed by the current granule (1056 samples).
  private var buffer = [Float](repeating: 0, count: 480 + MPEG.samplesPerGranule)

  /// Filters one granule of PCM.
  ///
  /// - Parameters:
  ///   - input: 576 PCM samples, read with the given stride.
  ///   - stride: Distance between consecutive samples in `input` (2 for interleaved stereo).
  ///   - scale: Gain applied to each input sample.
  ///   - output: Receives 18 × 32 subband samples, indexed `slot * 32 + subband`.
  mutating func analyze(
    _ input: UnsafePointer<Float>,
    stride: Int,
    scale: Float,
    into output: UnsafeMutablePointer<Float>
  ) {
    buffer.withUnsafeMutableBufferPointer { buf in
      let base = buf.baseAddress!
      // Shift history and append the new granule.
      base.update(from: base + MPEG.samplesPerGranule, count: 480)
      for i in 0..<MPEG.samplesPerGranule {
        base[480 + i] = input[i * stride] * scale
      }

      Tables.reversedWindow.withUnsafeBufferPointer { window in
        Tables.matrix.withUnsafeBufferPointer { matrix in
          var y = [Float](repeating: 0, count: 64)
          var a = [Float](repeating: 0, count: 32)
          y.withUnsafeMutableBufferPointer { y in
            a.withUnsafeMutableBufferPointer { a in
              for slot in 0..<18 {
                Self.filter(
                  base + slot * 32,
                  window: window.baseAddress!,
                  matrix: matrix.baseAddress!,
                  y: y.baseAddress!,
                  a: a.baseAddress!,
                  output: output + slot * 32
                )
                // Compensate for frequency inversion in odd subbands at odd time slots.
                if slot & 1 == 1 {
                  for k in Swift.stride(from: 1, to: 32, by: 2) {
                    output[slot * 32 + k] = -output[slot * 32 + k]
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  /// Computes 32 subband samples from the 512 samples starting at `x` (oldest first).
  @inline(__always)
  private static func filter(
    _ x: UnsafePointer<Float>,
    window: UnsafePointer<Float>,
    matrix: UnsafePointer<Float>,
    y: UnsafeMutablePointer<Float>,
    a: UnsafeMutablePointer<Float>,
    output: UnsafeMutablePointer<Float>
  ) {
    // Window and partial sums. yr[r] = sum_k w[r + 64k] * x[r + 64k]; y[j] = yr[63 - j].
    let rawX = UnsafeRawPointer(x)
    let rawW = UnsafeRawPointer(window)
    for chunk in 0..<4 {
      var acc = SIMD16<Float>()
      for k in 0..<8 {
        let offset = (chunk * 16 + k * 64) * MemoryLayout<Float>.stride
        let xv = rawX.loadUnaligned(fromByteOffset: offset, as: SIMD16<Float>.self)
        let wv = rawW.loadUnaligned(fromByteOffset: offset, as: SIMD16<Float>.self)
        acc += xv * wv
      }
      for i in 0..<16 {
        y[63 - (chunk * 16 + i)] = acc[i]
      }
    }

    // Fold the 64-point matrixing into a 32-point cosine transform using the symmetry
    // of cos((2k+1)(j-16)pi/64).
    a[0] = y[16]
    for m in 1...16 {
      a[m] = y[16 - m] + y[16 + m]
    }
    for m in 17..<32 {
      a[m] = y[16 + m] - y[80 - m]
    }

    let rawA = UnsafeRawPointer(a)
    let a0 = rawA.loadUnaligned(as: SIMD16<Float>.self)
    let a1 = rawA.loadUnaligned(fromByteOffset: 16 * MemoryLayout<Float>.stride, as: SIMD16<Float>.self)
    let rawM = UnsafeRawPointer(matrix)
    for k in 0..<32 {
      let row = k * 32 * MemoryLayout<Float>.stride
      let m0 = rawM.loadUnaligned(fromByteOffset: row, as: SIMD16<Float>.self)
      let m1 = rawM.loadUnaligned(fromByteOffset: row + 16 * MemoryLayout<Float>.stride, as: SIMD16<Float>.self)
      output[k] = (m0 * a0 + m1 * a1).sum()
    }
  }

  private enum Tables {
    /// Analysis window C[i] (ISO/IEC 11172-3 Table C.1), stored reversed.
    static let reversedWindow: [Float] = Array(analysisWindow.reversed())

    /// cos((2k + 1) * m * pi / 64) for k, m in 0..<32.
    static let matrix: [Float] = {
      var m = [Float](repeating: 0, count: 32 * 32)
      for k in 0..<32 {
        for i in 0..<32 {
          m[k * 32 + i] = Float(cos(Double((2 * k + 1) * i) * Double.pi / 64))
        }
      }
      return m
    }()

    static let analysisWindow: [Float] = [
    0.000000000, -0.000000477, -0.000000477, -0.000000477, -0.000000477, -0.000000477, -0.000000477, -0.000000954,
    -0.000000954, -0.000000954, -0.000000954, -0.000001431, -0.000001431, -0.000001907, -0.000001907, -0.000002384,
    -0.000002384, -0.000002861, -0.000003338, -0.000003338, -0.000003815, -0.000004292, -0.000004768, -0.000005245,
    -0.000006199, -0.000006676, -0.000007629, -0.000008106, -0.000009060, -0.000010014, -0.000011444, -0.000012398,
    -0.000013828, -0.000014782, -0.000016689, -0.000018120, -0.000019550, -0.000021458, -0.000023365, -0.000025272,
    -0.000027657, -0.000030041, -0.000032425, -0.000034809, -0.000037670, -0.000040531, -0.000043392, -0.000046253,
    -0.000049591, -0.000052929, -0.000055790, -0.000059605, -0.000062943, -0.000066280, -0.000070095, -0.000073433,
    -0.000076771, -0.000080585, -0.000083923, -0.000087261, -0.000090599, -0.000093460, -0.000096321, -0.000099182,
    0.000101566, 0.000103951, 0.000105858, 0.000107288, 0.000108242, 0.000108719, 0.000108719, 0.000108242,
    0.000106812, 0.000105381, 0.000102520, 0.000099182, 0.000095367, 0.000090122, 0.000084400, 0.000077724,
    0.000069618, 0.000060558, 0.000050545, 0.000039577, 0.000027180, 0.000013828, -0.000000954, -0.000017166,
    -0.000034332, -0.000052929, -0.000072956, -0.000093937, -0.000116348, -0.000140190, -0.000165462, -0.000191212,
    -0.000218868, -0.000247478, -0.000277042, -0.000307560, -0.000339031, -0.000371456, -0.000404358, -0.000438213,
    -0.000472546, -0.000507355, -0.000542164, -0.000576973, -0.000611782, -0.000646591, -0.000680923, -0.000714302,
    -0.000747204, -0.000779152, -0.000809669, -0.000838757, -0.000866413, -0.000891685, -0.000915051, -0.000935555,
    -0.000954151, -0.000968933, -0.000980854, -0.000989437, -0.000994205, -0.000995159, -0.000991821, -0.000983715,
    0.000971317, 0.000953674, 0.000930786, 0.000902653, 0.000868797, 0.000829220, 0.000783920, 0.000731945,
    0.000674248, 0.000610352, 0.000539303, 0.000462532, 0.000378609, 0.000288486, 0.000191689, 0.000088215,
    -0.000021458, -0.000137329, -0.000259876, -0.000388145, -0.000522137, -0.000661850, -0.000806808, -0.000956535,
    -0.001111031, -0.001269817, -0.001432419, -0.001597881, -0.001766682, -0.001937389, -0.002110004, -0.002283096,
    -0.002457142, -0.002630711, -0.002803326, -0.002974033, -0.003141880, -0.003306866, -0.003467083, -0.003622532,
    -0.003771782, -0.003914356, -0.004048824, -0.004174709, -0.004290581, -0.004395962, -0.004489899, -0.004570484,
    -0.004638195, -0.004691124, -0.004728317, -0.004748821, -0.004752159, -0.004737377, -0.004703045, -0.004649162,
    -0.004573822, -0.004477024, -0.004357815, -0.004215240, -0.004049301, -0.003858566, -0.003643036, -0.003401756,
    0.003134727, 0.002841473, 0.002521515, 0.002174854, 0.001800537, 0.001399517, 0.000971317, 0.000515938,
    0.000033379, -0.000475883, -0.001011848, -0.001573563, -0.002161503, -0.002774239, -0.003411293, -0.004072189,
    -0.004756451, -0.005462170, -0.006189346, -0.006937027, -0.007703304, -0.008487225, -0.009287834, -0.010103703,
    -0.010933399, -0.011775017, -0.012627602, -0.013489246, -0.014358521, -0.015233517, -0.016112804, -0.016994476,
    -0.017876148, -0.018756866, -0.019634247, -0.020506859, -0.021372318, -0.022228718, -0.023074150, -0.023907185,
    -0.024725437, -0.025527000, -0.026310921, -0.027073860, -0.027815342, -0.028532982, -0.029224873, -0.029890060,
    -0.030526638, -0.031132698, -0.031706810, -0.032248020, -0.032754898, -0.033225536, -0.033659935, -0.034055710,
    -0.034412861, -0.034730434, -0.035007000, -0.035242081, -0.035435200, -0.035586357, -0.035694122, -0.035758972,
    0.035780907, 0.035758972, 0.035694122, 0.035586357, 0.035435200, 0.035242081, 0.035007000, 0.034730434,
    0.034412861, 0.034055710, 0.033659935, 0.033225536, 0.032754898, 0.032248020, 0.031706810, 0.031132698,
    0.030526638, 0.029890060, 0.029224873, 0.028532982, 0.027815342, 0.027073860, 0.026310921, 0.025527000,
    0.024725437, 0.023907185, 0.023074150, 0.022228718, 0.021372318, 0.020506859, 0.019634247, 0.018756866,
    0.017876148, 0.016994476, 0.016112804, 0.015233517, 0.014358521, 0.013489246, 0.012627602, 0.011775017,
    0.010933399, 0.010103703, 0.009287834, 0.008487225, 0.007703304, 0.006937027, 0.006189346, 0.005462170,
    0.004756451, 0.004072189, 0.003411293, 0.002774239, 0.002161503, 0.001573563, 0.001011848, 0.000475883,
    -0.000033379, -0.000515938, -0.000971317, -0.001399517, -0.001800537, -0.002174854, -0.002521515, -0.002841473,
    0.003134727, 0.003401756, 0.003643036, 0.003858566, 0.004049301, 0.004215240, 0.004357815, 0.004477024,
    0.004573822, 0.004649162, 0.004703045, 0.004737377, 0.004752159, 0.004748821, 0.004728317, 0.004691124,
    0.004638195, 0.004570484, 0.004489899, 0.004395962, 0.004290581, 0.004174709, 0.004048824, 0.003914356,
    0.003771782, 0.003622532, 0.003467083, 0.003306866, 0.003141880, 0.002974033, 0.002803326, 0.002630711,
    0.002457142, 0.002283096, 0.002110004, 0.001937389, 0.001766682, 0.001597881, 0.001432419, 0.001269817,
    0.001111031, 0.000956535, 0.000806808, 0.000661850, 0.000522137, 0.000388145, 0.000259876, 0.000137329,
    0.000021458, -0.000088215, -0.000191689, -0.000288486, -0.000378609, -0.000462532, -0.000539303, -0.000610352,
    -0.000674248, -0.000731945, -0.000783920, -0.000829220, -0.000868797, -0.000902653, -0.000930786, -0.000953674,
    0.000971317, 0.000983715, 0.000991821, 0.000995159, 0.000994205, 0.000989437, 0.000980854, 0.000968933,
    0.000954151, 0.000935555, 0.000915051, 0.000891685, 0.000866413, 0.000838757, 0.000809669, 0.000779152,
    0.000747204, 0.000714302, 0.000680923, 0.000646591, 0.000611782, 0.000576973, 0.000542164, 0.000507355,
    0.000472546, 0.000438213, 0.000404358, 0.000371456, 0.000339031, 0.000307560, 0.000277042, 0.000247478,
    0.000218868, 0.000191212, 0.000165462, 0.000140190, 0.000116348, 0.000093937, 0.000072956, 0.000052929,
    0.000034332, 0.000017166, 0.000000954, -0.000013828, -0.000027180, -0.000039577, -0.000050545, -0.000060558,
    -0.000069618, -0.000077724, -0.000084400, -0.000090122, -0.000095367, -0.000099182, -0.000102520, -0.000105381,
    -0.000106812, -0.000108242, -0.000108719, -0.000108719, -0.000108242, -0.000107288, -0.000105858, -0.000103951,
    0.000101566, 0.000099182, 0.000096321, 0.000093460, 0.000090599, 0.000087261, 0.000083923, 0.000080585,
    0.000076771, 0.000073433, 0.000070095, 0.000066280, 0.000062943, 0.000059605, 0.000055790, 0.000052929,
    0.000049591, 0.000046253, 0.000043392, 0.000040531, 0.000037670, 0.000034809, 0.000032425, 0.000030041,
    0.000027657, 0.000025272, 0.000023365, 0.000021458, 0.000019550, 0.000018120, 0.000016689, 0.000014782,
    0.000013828, 0.000012398, 0.000011444, 0.000010014, 0.000009060, 0.000008106, 0.000007629, 0.000006676,
    0.000006199, 0.000005245, 0.000004768, 0.000004292, 0.000003815, 0.000003338, 0.000003338, 0.000002861,
    0.000002384, 0.000002384, 0.000001907, 0.000001907, 0.000001431, 0.000001431, 0.000000954, 0.000000954,
    0.000000954, 0.000000954, 0.000000477, 0.000000477, 0.000000477, 0.000000477, 0.000000477, 0.000000477,
    ]
  }
}

/// MDCT for one granule of one channel.
enum MDCT {
  /// Transforms subband samples into 576 spectral lines.
  ///
  /// - Parameters:
  ///   - previous: The previous granule's subband samples (`slot * 32 + subband`).
  ///   - current: This granule's subband samples.
  ///   - blockType: Window shape.
  ///   - shortOrder: For short blocks, maps `window * 192 + line` to its position in
  ///     scalefactor-band order.
  ///   - output: Receives 576 coefficients. Long blocks are in frequency order;
  ///     short blocks are in scalefactor band, window, frequency order.
  static func transform(
    previous: UnsafePointer<Float>,
    current: UnsafePointer<Float>,
    blockType: BlockType,
    shortOrder: UnsafePointer<Int>,
    output: UnsafeMutablePointer<Float>
  ) {
    var input = [Float](repeating: 0, count: 36)
    input.withUnsafeMutableBufferPointer { inBuf in
      let x = inBuf.baseAddress!
      for sb in 0..<32 {
        for t in 0..<18 {
          x[t] = previous[t * 32 + sb]
          x[18 + t] = current[t * 32 + sb]
        }
        if blockType == .short {
          Tables.short.withUnsafeBufferPointer { table in
            for w in 0..<3 {
              let segment = x + 6 + 6 * w
              for m in 0..<6 {
                var sum: Float = 0
                let row = table.baseAddress! + m * 12
                for n in 0..<12 {
                  sum += row[n] * segment[n]
                }
                output[shortOrder[w * 192 + sb * 6 + m]] = sum
              }
            }
          }
        } else {
          let table: [Float]
          switch blockType {
          case .start: table = Tables.start
          case .stop: table = Tables.stop
          default: table = Tables.normal
          }
          table.withUnsafeBufferPointer { table in
            let rawX = UnsafeRawPointer(x)
            let x0 = rawX.loadUnaligned(as: SIMD16<Float>.self)
            let x1 = rawX.loadUnaligned(fromByteOffset: 64, as: SIMD16<Float>.self)
            let x2 = rawX.loadUnaligned(fromByteOffset: 128, as: SIMD4<Float>.self)
            let rawT = UnsafeRawPointer(table.baseAddress!)
            for m in 0..<18 {
              let row = m * 36 * MemoryLayout<Float>.stride
              let t0 = rawT.loadUnaligned(fromByteOffset: row, as: SIMD16<Float>.self)
              let t1 = rawT.loadUnaligned(fromByteOffset: row + 64, as: SIMD16<Float>.self)
              let t2 = rawT.loadUnaligned(fromByteOffset: row + 128, as: SIMD4<Float>.self)
              output[sb * 18 + m] = (t0 * x0 + t1 * x1).sum() + (t2 * x2).sum()
            }
          }
        }
      }
    }

    if blockType != .short {
      // Aliasing reduction butterflies between adjacent subbands (the inverse of the
      // decoder's butterfly).
      for sb in 1..<32 {
        let lower = output + sb * 18
        let upper = output + sb * 18 - 1
        for i in 0..<8 {
          let bu = upper[-i]
          let bd = lower[i]
          upper[-i] = bu * Tables.cs[i] + bd * Tables.ca[i]
          lower[i] = bd * Tables.cs[i] - bu * Tables.ca[i]
        }
      }
    }
  }

  private enum Tables {
    static let cs: [Float] = coefficients.map { Float(1 / (1 + $0 * $0).squareRoot()) }
    static let ca: [Float] = coefficients.map { Float($0 / (1 + $0 * $0).squareRoot()) }
    static let coefficients: [Double] = [-0.6, -0.535, -0.33, -0.185, -0.095, -0.041, -0.0142, -0.0037]

    static let normal = longTable { i in sin(Double.pi / 36 * (Double(i) + 0.5)) }
    static let start = longTable { i in
      switch i {
      case 0..<18: return sin(Double.pi / 36 * (Double(i) + 0.5))
      case 18..<24: return 1
      case 24..<30: return sin(Double.pi / 12 * (Double(i - 18) + 0.5))
      default: return 0
      }
    }
    static let stop = longTable { i in
      switch i {
      case 0..<6: return 0
      case 6..<12: return sin(Double.pi / 12 * (Double(i - 6) + 0.5))
      case 12..<18: return 1
      default: return sin(Double.pi / 36 * (Double(i) + 0.5))
      }
    }

    /// Windowed long MDCT basis, 18 × 36, including the 1/9 normalization.
    static func longTable(window: (Int) -> Double) -> [Float] {
      var table = [Float](repeating: 0, count: 18 * 36)
      for m in 0..<18 {
        for n in 0..<36 {
          let basis = cos(Double.pi / 72 * Double(2 * n + 19) * Double(2 * m + 1))
          table[m * 36 + n] = Float(window(n) * basis / 9)
        }
      }
      return table
    }

    /// Windowed short MDCT basis, 6 × 12, including the 1/3 normalization.
    static let short: [Float] = {
      var table = [Float](repeating: 0, count: 6 * 12)
      for m in 0..<6 {
        for n in 0..<12 {
          let window = sin(Double.pi / 12 * (Double(n) + 0.5))
          let basis = cos(Double.pi / 24 * Double(2 * n + 7) * Double(2 * m + 1))
          table[m * 12 + n] = Float(window * basis / 3)
        }
      }
      return table
    }()
  }
}

// SwiftMP3
// Huffman.swift
//
// Huffman table selection, bit counting, and coding for quantized spectra.

/// Largest value representable by each escape table (16-31).
private let escapeMaxValues: [Int32] = (0..<32).map { t in
  let linbits = HuffmanTables.tables[t].linbits
  return linbits > 0 ? Int32(15 + (1 << linbits) - 1) : 15
}

extension FlatHuffmanTables {
  /// Picks the cheapest table for the pairs in `[begin, end)` and returns its bit count.
  @inline(__always)
  func chooseTable(_ ix: UnsafePointer<Int32>, _ begin: Int, _ end: Int) -> (table: Int, bits: Int) {
    guard begin < end else { return (0, 0) }
    // Count the pairs in every table at once (at most 288 pairs of at most 19 bits per lane).
    var costs = SIMD16<UInt16>()
    var maxValue: Int32 = 0
    var i = begin
    while i < end {
      let x = ix[i]
      let y = ix[i + 1]
      maxValue = max(maxValue, x, y)
      costs &+= pairCosts[Int(min(x, 15)) * 16 + Int(min(y, 15))]
      i += 2
    }
    var escapes = 0
    if maxValue >= 15 {
      for i in begin..<end where ix[i] >= 15 { escapes += 1 }
    }
    return cheapest(costs, maxValue: maxValue, escapes: escapes)
  }

  /// Bits needed to code the pairs in `[begin, end)` with `table`, including sign and escape bits.
  @inline(__always)
  func count(_ ix: UnsafePointer<Int32>, _ begin: Int, _ end: Int, table: Int) -> Int {
    guard begin < end, table != 0 else { return 0 }
    let l = lengths + table * 256
    let linbits = self.linbits[table]
    var bits = 0
    var i = begin
    if linbits == 0 {
      while i < end {
        let x = Int(ix[i])
        let y = Int(ix[i + 1])
        bits += Int(l[x * 16 + y]) + (x != 0 ? 1 : 0) + (y != 0 ? 1 : 0)
        i += 2
      }
    } else {
      while i < end {
        var x = Int(ix[i])
        var y = Int(ix[i + 1])
        bits += (x != 0 ? 1 : 0) + (y != 0 ? 1 : 0)
        if x >= 15 { x = 15; bits += linbits }
        if y >= 15 { y = 15; bits += linbits }
        bits += Int(l[x * 16 + y])
        i += 2
      }
    }
    return bits
  }

  /// Bits for the count1 region with tables A and B.
  @inline(__always)
  func countQuadruples(_ ix: UnsafePointer<Int32>, from start: Int, count: Int) -> (a: Int, b: Int) {
    let a = lengths + 32 * 256
    var bitsA = 0
    var signs = 0
    var i = start
    for _ in 0..<count {
      let index = Int(ix[i]) * 8 + Int(ix[i + 1]) * 4 + Int(ix[i + 2]) * 2 + Int(ix[i + 3])
      bitsA += Int(a[index])
      signs += Int(ix[i] + ix[i + 1] + ix[i + 2] + ix[i + 3])
      i += 4
    }
    return (bitsA + signs, count * 4 + signs)
  }
}

/// Huffman costs of a big-values region, summed per scalefactor band, so that the cost of
/// any run of bands with any table is a difference of prefix sums.
struct RegionCosts {
  /// Largest value in each band.
  private var bandMax: [Int32]
  /// Line index of each band boundary, clipped to the end of the region.
  private var points: [Int]
  /// Running sums of ``FlatHuffmanTables/pairCosts`` at each boundary. A region has at
  /// most 288 pairs of at most 19 bits, so the lanes can't overflow.
  private var prefix: [SIMD16<UInt16>]
  /// Running count of values that need escape bits (15 or more) at each boundary.
  private var escapes: [Int]
  private let tables: FlatHuffmanTables

  init(_ ix: UnsafePointer<Int32>, end: Int, bands: [Int], tables: FlatHuffmanTables) {
    self.tables = tables
    let count = bands.count
    points = bands.map { min($0, end) }
    bandMax = [Int32](repeating: 0, count: count)
    prefix = [SIMD16<UInt16>](repeating: .zero, count: count)
    escapes = [Int](repeating: 0, count: count)
    var sums = SIMD16<UInt16>()
    var escapeSum = 0
    for k in 0..<(count - 1) {
      var maxValue: Int32 = 0
      var i = points[k]
      while i < points[k + 1] {
        let x = ix[i]
        let y = ix[i + 1]
        maxValue = max(maxValue, x, y)
        sums &+= tables.pairCosts[Int(min(x, 15)) * 16 + Int(min(y, 15))]
        escapeSum += (x >= 15 ? 1 : 0) + (y >= 15 ? 1 : 0)
        i += 2
      }
      bandMax[k] = maxValue
      prefix[k + 1] = sums
      escapes[k + 1] = escapeSum
    }
  }

  /// The same choice as ``FlatHuffmanTables/chooseTable(_:_:_:)`` for the lines between
  /// band boundaries `from` and `to`.
  func chooseTable(from: Int, to: Int) -> (table: Int, bits: Int) {
    guard points[from] < points[to] else { return (0, 0) }
    var maxValue: Int32 = 0
    for k in from..<to { maxValue = max(maxValue, bandMax[k]) }
    return tables.cheapest(prefix[to] &- prefix[from], maxValue: maxValue, escapes: escapes[to] - escapes[from])
  }
}

extension FlatHuffmanTables {
  /// The cheapest table for pairs whose costs sum to `costs` (lanes of ``pairCosts``),
  /// with the same choice and tie-breaking as ``chooseTable(_:_:_:)``.
  @inline(__always)
  func cheapest(_ costs: SIMD16<UInt16>, maxValue: Int32, escapes: Int) -> (table: Int, bits: Int) {
    @inline(__always)
    func bits(_ table: Int) -> Int { Int(costs[Self.lane(of: table)]) }
    @inline(__always)
    func best(_ t1: Int, _ t2: Int, _ t3: Int = -1) -> (Int, Int) {
      var result = (t1, bits(t1))
      if bits(t2) < result.1 { result = (t2, bits(t2)) }
      if t3 >= 0 && bits(t3) < result.1 { result = (t3, bits(t3)) }
      return (result.0, result.1 + Int(costs[Self.signLane]))
    }

    switch maxValue {
    case 0: return (0, 0)
    case 1: return (1, bits(1) + Int(costs[Self.signLane]))
    case 2: return best(2, 3)
    case 3: return best(5, 6)
    case 4...5: return best(7, 8, 9)
    case 6...7: return best(10, 11, 12)
    case 8...15: return best(13, 15)
    default:
      var a = 16
      while a < 23 && escapeMaxValues[a] < maxValue { a += 1 }
      var b = 24
      while b < 31 && escapeMaxValues[b] < maxValue { b += 1 }
      let signs = Int(costs[Self.signLane])
      let bitsA = bits(16) + signs + escapes * linbits[a]
      let bitsB = bits(24) + signs + escapes * linbits[b]
      return bitsA <= bitsB ? (a, bitsA) : (b, bitsB)
    }
  }
}

enum HuffmanWriter {
  /// Writes the big-values and count1 regions of a granule.
  static func write(
    _ info: GranuleInfo,
    spectrum: UnsafePointer<Float>,
    regions: RegionLayout,
    into writer: inout BitWriter
  ) {
    let tables = HuffmanTables.flat
    info.quantized.withUnsafeBufferPointer { q in
      let ix = q.baseAddress!
      let bigEnd = info.bigValues * 2
      let (a1, a2) = info.regionBoundaries(regions)
      let r1 = min(a1, bigEnd)
      let r2 = min(a2, bigEnd)
      writePairs(ix, spectrum, 0, r1, table: info.tableSelect[0], tables, &writer)
      writePairs(ix, spectrum, r1, r2, table: info.tableSelect[1], tables, &writer)
      writePairs(ix, spectrum, r2, bigEnd, table: info.tableSelect[2], tables, &writer)

      let quadTable = (32 + info.count1TableSelect) * 256
      var i = bigEnd
      for _ in 0..<info.count1 {
        let index = quadTable + Int(ix[i]) * 8 + Int(ix[i + 1]) * 4 + Int(ix[i + 2]) * 2 + Int(ix[i + 3])
        writer.write(tables.codes[index], Int(tables.lengths[index]))
        for k in 0..<4 where ix[i + k] != 0 {
          writer.write(spectrum[i + k] < 0 ? 1 : 0, 1)
        }
        i += 4
      }
    }
  }

  private static func writePairs(
    _ ix: UnsafePointer<Int32>,
    _ spectrum: UnsafePointer<Float>,
    _ begin: Int,
    _ end: Int,
    table: Int,
    _ tables: FlatHuffmanTables,
    _ writer: inout BitWriter
  ) {
    guard begin < end, table != 0 else { return }
    let linbits = tables.linbits[table]
    let base = table * 256
    var i = begin
    while i < end {
      let x = Int(ix[i])
      let y = Int(ix[i + 1])
      let cx = linbits > 0 ? min(x, 15) : x
      let cy = linbits > 0 ? min(y, 15) : y
      let entry = base + cx * 16 + cy
      writer.write(tables.codes[entry], Int(tables.lengths[entry]))
      if linbits > 0 && x >= 15 { writer.write(x - 15, linbits) }
      if x != 0 { writer.write(spectrum[i] < 0 ? 1 : 0, 1) }
      if linbits > 0 && y >= 15 { writer.write(y - 15, linbits) }
      if y != 0 { writer.write(spectrum[i + 1] < 0 ? 1 : 0, 1) }
      i += 2
    }
  }
}

// SwiftMP3
// HuffmanTables.swift
//
// Huffman code tables from ISO/IEC 11172-3 Annex B, Table B.7.

/// A Layer III Huffman code table.
struct HuffmanTable: Sendable {
  /// Number of values per dimension (the table covers `0..<xlen` for x and y).
  let xlen: Int
  /// Number of escape bits appended for values of 15 or more (tables 16-31).
  let linbits: Int
  /// Codewords indexed by `x * xlen + y`.
  let codes: [UInt32]
  /// Codeword lengths indexed by `x * xlen + y`.
  let lengths: [UInt8]

  /// The largest absolute value this table can represent.
  var maxValue: Int { linbits > 0 ? 15 + (1 << linbits) - 1 : xlen - 1 }
}

enum HuffmanTables {
  private static let codes1: [UInt32] = [
    1, 1, 1, 0,
  ]
  private static let lengths1: [UInt8] = [
    1, 3, 2, 3,
  ]
  private static let codes2: [UInt32] = [
    1, 2, 1, 3, 1, 1, 3, 2, 0,
  ]
  private static let lengths2: [UInt8] = [
    1, 3, 6, 3, 3, 5, 5, 5, 6,
  ]
  private static let codes3: [UInt32] = [
    3, 2, 1, 1, 1, 1, 3, 2, 0,
  ]
  private static let lengths3: [UInt8] = [
    2, 2, 6, 3, 2, 5, 5, 5, 6,
  ]
  private static let codes5: [UInt32] = [
    1, 2, 6, 5, 3, 1, 4, 4, 7, 5, 7, 1, 6, 1, 1, 0,
  ]
  private static let lengths5: [UInt8] = [
    1, 3, 6, 7, 3, 3, 6, 7, 6, 6, 7, 8, 7, 6, 7, 8,
  ]
  private static let codes6: [UInt32] = [
    7, 3, 5, 1, 6, 2, 3, 2, 5, 4, 4, 1, 3, 3, 2, 0,
  ]
  private static let lengths6: [UInt8] = [
    3, 3, 5, 7, 3, 2, 4, 5, 4, 4, 5, 6, 6, 5, 6, 7,
  ]
  private static let codes7: [UInt32] = [
    1, 2, 10, 19, 16, 10, 3, 3, 7, 10, 5, 3, 11, 4, 13, 17,
    8, 4, 12, 11, 18, 15, 11, 2, 7, 6, 9, 14, 3, 1, 6, 4,
    5, 3, 2, 0,
  ]
  private static let lengths7: [UInt8] = [
    1, 3, 6, 8, 8, 9, 3, 4, 6, 7, 7, 8, 6, 5, 7, 8,
    8, 9, 7, 7, 8, 9, 9, 9, 7, 7, 8, 9, 9, 10, 8, 8,
    9, 10, 10, 10,
  ]
  private static let codes8: [UInt32] = [
    3, 4, 6, 18, 12, 5, 5, 1, 2, 16, 9, 3, 7, 3, 5, 14,
    7, 3, 19, 17, 15, 13, 10, 4, 13, 5, 8, 11, 5, 1, 12, 4,
    4, 1, 1, 0,
  ]
  private static let lengths8: [UInt8] = [
    2, 3, 6, 8, 8, 9, 3, 2, 4, 8, 8, 8, 6, 4, 6, 8,
    8, 9, 8, 8, 8, 9, 9, 10, 8, 7, 8, 9, 10, 10, 9, 8,
    9, 9, 11, 11,
  ]
  private static let codes9: [UInt32] = [
    7, 5, 9, 14, 15, 7, 6, 4, 5, 5, 6, 7, 7, 6, 8, 8,
    8, 5, 15, 6, 9, 10, 5, 1, 11, 7, 9, 6, 4, 1, 14, 4,
    6, 2, 6, 0,
  ]
  private static let lengths9: [UInt8] = [
    3, 3, 5, 6, 8, 9, 3, 3, 4, 5, 6, 8, 4, 4, 5, 6,
    7, 8, 6, 5, 6, 7, 7, 8, 7, 6, 7, 7, 8, 9, 8, 7,
    8, 8, 9, 9,
  ]
  private static let codes10: [UInt32] = [
    1, 2, 10, 23, 35, 30, 12, 17, 3, 3, 8, 12, 18, 21, 12, 7,
    11, 9, 15, 21, 32, 40, 19, 6, 14, 13, 22, 34, 46, 23, 18, 7,
    20, 19, 33, 47, 27, 22, 9, 3, 31, 22, 41, 26, 21, 20, 5, 3,
    14, 13, 10, 11, 16, 6, 5, 1, 9, 8, 7, 8, 4, 4, 2, 0,
  ]
  private static let lengths10: [UInt8] = [
    1, 3, 6, 8, 9, 9, 9, 10, 3, 4, 6, 7, 8, 9, 8, 8,
    6, 6, 7, 8, 9, 10, 9, 9, 7, 7, 8, 9, 10, 10, 9, 10,
    8, 8, 9, 10, 10, 10, 10, 10, 9, 9, 10, 10, 11, 11, 10, 11,
    8, 8, 9, 10, 10, 10, 11, 11, 9, 8, 9, 10, 10, 11, 11, 11,
  ]
  private static let codes11: [UInt32] = [
    3, 4, 10, 24, 34, 33, 21, 15, 5, 3, 4, 10, 32, 17, 11, 10,
    11, 7, 13, 18, 30, 31, 20, 5, 25, 11, 19, 59, 27, 18, 12, 5,
    35, 33, 31, 58, 30, 16, 7, 5, 28, 26, 32, 19, 17, 15, 8, 14,
    14, 12, 9, 13, 14, 9, 4, 1, 11, 4, 6, 6, 6, 3, 2, 0,
  ]
  private static let lengths11: [UInt8] = [
    2, 3, 5, 7, 8, 9, 8, 9, 3, 3, 4, 6, 8, 8, 7, 8,
    5, 5, 6, 7, 8, 9, 8, 8, 7, 6, 7, 9, 8, 10, 8, 9,
    8, 8, 8, 9, 9, 10, 9, 10, 8, 8, 9, 10, 10, 11, 10, 11,
    8, 7, 7, 8, 9, 10, 10, 10, 8, 7, 8, 9, 10, 10, 10, 10,
  ]
  private static let codes12: [UInt32] = [
    9, 6, 16, 33, 41, 39, 38, 26, 7, 5, 6, 9, 23, 16, 26, 11,
    17, 7, 11, 14, 21, 30, 10, 7, 17, 10, 15, 12, 18, 28, 14, 5,
    32, 13, 22, 19, 18, 16, 9, 5, 40, 17, 31, 29, 17, 13, 4, 2,
    27, 12, 11, 15, 10, 7, 4, 1, 27, 12, 8, 12, 6, 3, 1, 0,
  ]
  private static let lengths12: [UInt8] = [
    4, 3, 5, 7, 8, 9, 9, 9, 3, 3, 4, 5, 7, 7, 8, 8,
    5, 4, 5, 6, 7, 8, 7, 8, 6, 5, 6, 6, 7, 8, 8, 8,
    7, 6, 7, 7, 8, 8, 8, 9, 8, 7, 8, 8, 8, 9, 8, 9,
    8, 7, 7, 8, 8, 9, 9, 10, 9, 8, 8, 9, 9, 9, 9, 10,
  ]
  private static let codes13: [UInt32] = [
    1, 5, 14, 21, 34, 51, 46, 71, 42, 52, 68, 52, 67, 44, 43, 19,
    3, 4, 12, 19, 31, 26, 44, 33, 31, 24, 32, 24, 31, 35, 22, 14,
    15, 13, 23, 36, 59, 49, 77, 65, 29, 40, 30, 40, 27, 33, 42, 16,
    22, 20, 37, 61, 56, 79, 73, 64, 43, 76, 56, 37, 26, 31, 25, 14,
    35, 16, 60, 57, 97, 75, 114, 91, 54, 73, 55, 41, 48, 53, 23, 24,
    58, 27, 50, 96, 76, 70, 93, 84, 77, 58, 79, 29, 74, 49, 41, 17,
    47, 45, 78, 74, 115, 94, 90, 79, 69, 83, 71, 50, 59, 38, 36, 15,
    72, 34, 56, 95, 92, 85, 91, 90, 86, 73, 77, 65, 51, 44, 43, 42,
    43, 20, 30, 44, 55, 78, 72, 87, 78, 61, 46, 54, 37, 30, 20, 16,
    53, 25, 41, 37, 44, 59, 54, 81, 66, 76, 57, 54, 37, 18, 39, 11,
    35, 33, 31, 57, 42, 82, 72, 80, 47, 58, 55, 21, 22, 26, 38, 22,
    53, 25, 23, 38, 70, 60, 51, 36, 55, 26, 34, 23, 27, 14, 9, 7,
    34, 32, 28, 39, 49, 75, 30, 52, 48, 40, 52, 28, 18, 17, 9, 5,
    45, 21, 34, 64, 56, 50, 49, 45, 31, 19, 12, 15, 10, 7, 6, 3,
    48, 23, 20, 39, 36, 35, 53, 21, 16, 23, 13, 10, 6, 1, 4, 2,
    16, 15, 17, 27, 25, 20, 29, 11, 17, 12, 16, 8, 1, 1, 0, 1,
  ]
  private static let lengths13: [UInt8] = [
    1, 4, 6, 7, 8, 9, 9, 10, 9, 10, 11, 11, 12, 12, 13, 13,
    3, 4, 6, 7, 8, 8, 9, 9, 9, 9, 10, 10, 11, 12, 12, 12,
    6, 6, 7, 8, 9, 9, 10, 10, 9, 10, 10, 11, 11, 12, 13, 13,
    7, 7, 8, 9, 9, 10, 10, 10, 10, 11, 11, 11, 11, 12, 13, 13,
    8, 7, 9, 9, 10, 10, 11, 11, 10, 11, 11, 12, 12, 13, 13, 14,
    9, 8, 9, 10, 10, 10, 11, 11, 11, 11, 12, 11, 13, 13, 14, 14,
    9, 9, 10, 10, 11, 11, 11, 11, 11, 12, 12, 12, 13, 13, 14, 14,
    10, 9, 10, 11, 11, 11, 12, 12, 12, 12, 13, 13, 13, 14, 16, 16,
    9, 8, 9, 10, 10, 11, 11, 12, 12, 12, 12, 13, 13, 14, 15, 15,
    10, 9, 10, 10, 11, 11, 11, 13, 12, 13, 13, 14, 14, 14, 16, 15,
    10, 10, 10, 11, 11, 12, 12, 13, 12, 13, 14, 13, 14, 15, 16, 17,
    11, 10, 10, 11, 12, 12, 12, 12, 13, 13, 13, 14, 15, 15, 15, 16,
    11, 11, 11, 12, 12, 13, 12, 13, 14, 14, 15, 15, 15, 16, 16, 16,
    12, 11, 12, 13, 13, 13, 14, 14, 14, 14, 14, 15, 16, 15, 16, 16,
    13, 12, 12, 13, 13, 13, 15, 14, 14, 17, 15, 15, 15, 17, 16, 16,
    12, 12, 13, 14, 14, 14, 15, 14, 15, 15, 16, 16, 19, 18, 19, 16,
  ]
  private static let codes15: [UInt32] = [
    7, 12, 18, 53, 47, 76, 124, 108, 89, 123, 108, 119, 107, 81, 122, 63,
    13, 5, 16, 27, 46, 36, 61, 51, 42, 70, 52, 83, 65, 41, 59, 36,
    19, 17, 15, 24, 41, 34, 59, 48, 40, 64, 50, 78, 62, 80, 56, 33,
    29, 28, 25, 43, 39, 63, 55, 93, 76, 59, 93, 72, 54, 75, 50, 29,
    52, 22, 42, 40, 67, 57, 95, 79, 72, 57, 89, 69, 49, 66, 46, 27,
    77, 37, 35, 66, 58, 52, 91, 74, 62, 48, 79, 63, 90, 62, 40, 38,
    125, 32, 60, 56, 50, 92, 78, 65, 55, 87, 71, 51, 73, 51, 70, 30,
    109, 53, 49, 94, 88, 75, 66, 122, 91, 73, 56, 42, 64, 44, 21, 25,
    90, 43, 41, 77, 73, 63, 56, 92, 77, 66, 47, 67, 48, 53, 36, 20,
    71, 34, 67, 60, 58, 49, 88, 76, 67, 106, 71, 54, 38, 39, 23, 15,
    109, 53, 51, 47, 90, 82, 58, 57, 48, 72, 57, 41, 23, 27, 62, 9,
    86, 42, 40, 37, 70, 64, 52, 43, 70, 55, 42, 25, 29, 18, 11, 11,
    118, 68, 30, 55, 50, 46, 74, 65, 49, 39, 24, 16, 22, 13, 14, 7,
    91, 44, 39, 38, 34, 63, 52, 45, 31, 52, 28, 19, 14, 8, 9, 3,
    123, 60, 58, 53, 47, 43, 32, 22, 37, 24, 17, 12, 15, 10, 2, 1,
    71, 37, 34, 30, 28, 20, 17, 26, 21, 16, 10, 6, 8, 6, 2, 0,
  ]
  private static let lengths15: [UInt8] = [
    3, 4, 5, 7, 7, 8, 9, 9, 9, 10, 10, 11, 11, 11, 12, 13,
    4, 3, 5, 6, 7, 7, 8, 8, 8, 9, 9, 10, 10, 10, 11, 11,
    5, 5, 5, 6, 7, 7, 8, 8, 8, 9, 9, 10, 10, 11, 11, 11,
    6, 6, 6, 7, 7, 8, 8, 9, 9, 9, 10, 10, 10, 11, 11, 11,
    7, 6, 7, 7, 8, 8, 9, 9, 9, 9, 10, 10, 10, 11, 11, 11,
    8, 7, 7, 8, 8, 8, 9, 9, 9, 9, 10, 10, 11, 11, 11, 12,
    9, 7, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 11, 11, 12, 12,
    9, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 10, 11, 11, 11, 12,
    9, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 11, 11, 12, 12, 12,
    9, 8, 9, 9, 9, 9, 10, 10, 10, 11, 11, 11, 11, 12, 12, 12,
    10, 9, 9, 9, 10, 10, 10, 10, 10, 11, 11, 11, 11, 12, 13, 12,
    10, 9, 9, 9, 10, 10, 10, 10, 11, 11, 11, 11, 12, 12, 12, 13,
    11, 10, 9, 10, 10, 10, 11, 11, 11, 11, 11, 11, 12, 12, 13, 13,
    11, 10, 10, 10, 10, 11, 11, 11, 11, 12, 12, 12, 12, 12, 13, 13,
    12, 11, 11, 11, 11, 11, 11, 11, 12, 12, 12, 12, 13, 13, 12, 13,
    12, 11, 11, 11, 11, 11, 11, 12, 12, 12, 12, 12, 13, 13, 13, 13,
  ]
  private static let codes16: [UInt32] = [
    1, 5, 14, 44, 74, 63, 110, 93, 172, 149, 138, 242, 225, 195, 376, 17,
    3, 4, 12, 20, 35, 62, 53, 47, 83, 75, 68, 119, 201, 107, 207, 9,
    15, 13, 23, 38, 67, 58, 103, 90, 161, 72, 127, 117, 110, 209, 206, 16,
    45, 21, 39, 69, 64, 114, 99, 87, 158, 140, 252, 212, 199, 387, 365, 26,
    75, 36, 68, 65, 115, 101, 179, 164, 155, 264, 246, 226, 395, 382, 362, 9,
    66, 30, 59, 56, 102, 185, 173, 265, 142, 253, 232, 400, 388, 378, 445, 16,
    111, 54, 52, 100, 184, 178, 160, 133, 257, 244, 228, 217, 385, 366, 715, 10,
    98, 48, 91, 88, 165, 157, 148, 261, 248, 407, 397, 372, 380, 889, 884, 8,
    85, 84, 81, 159, 156, 143, 260, 249, 427, 401, 392, 383, 727, 713, 708, 7,
    154, 76, 73, 141, 131, 256, 245, 426, 406, 394, 384, 735, 359, 710, 352, 11,
    139, 129, 67, 125, 247, 233, 229, 219, 393, 743, 737, 720, 885, 882, 439, 4,
    243, 120, 118, 115, 227, 223, 396, 746, 742, 736, 721, 712, 706, 223, 436, 6,
    202, 224, 222, 218, 216, 389, 386, 381, 364, 888, 443, 707, 440, 437, 1728, 4,
    747, 211, 210, 208, 370, 379, 734, 723, 714, 1735, 883, 877, 876, 3459, 865, 2,
    377, 369, 102, 187, 726, 722, 358, 711, 709, 866, 1734, 871, 3458, 870, 434, 0,
    12, 10, 7, 11, 10, 17, 11, 9, 13, 12, 10, 7, 5, 3, 1, 3,
  ]
  private static let lengths16: [UInt8] = [
    1, 4, 6, 8, 9, 9, 10, 10, 11, 11, 11, 12, 12, 12, 13, 9,
    3, 4, 6, 7, 8, 9, 9, 9, 10, 10, 10, 11, 12, 11, 12, 8,
    6, 6, 7, 8, 9, 9, 10, 10, 11, 10, 11, 11, 11, 12, 12, 9,
    8, 7, 8, 9, 9, 10, 10, 10, 11, 11, 12, 12, 12, 13, 13, 10,
    9, 8, 9, 9, 10, 10, 11, 11, 11, 12, 12, 12, 13, 13, 13, 9,
    9, 8, 9, 9, 10, 11, 11, 12, 11, 12, 12, 13, 13, 13, 14, 10,
    10, 9, 9, 10, 11, 11, 11, 11, 12, 12, 12, 12, 13, 13, 14, 10,
    10, 9, 10, 10, 11, 11, 11, 12, 12, 13, 13, 13, 13, 15, 15, 10,
    10, 10, 10, 11, 11, 11, 12, 12, 13, 13, 13, 13, 14, 14, 14, 10,
    11, 10, 10, 11, 11, 12, 12, 13, 13, 13, 13, 14, 13, 14, 13, 11,
    11, 11, 10, 11, 12, 12, 12, 12, 13, 14, 14, 14, 15, 15, 14, 10,
    12, 11, 11, 11, 12, 12, 13, 14, 14, 14, 14, 14, 14, 13, 14, 11,
    12, 12, 12, 12, 12, 13, 13, 13, 13, 15, 14, 14, 14, 14, 16, 11,
    14, 12, 12, 12, 13, 13, 14, 14, 14, 16, 15, 15, 15, 17, 15, 11,
    13, 13, 11, 12, 14, 14, 13, 14, 14, 15, 16, 15, 17, 15, 14, 11,
    9, 8, 8, 9, 9, 10, 10, 10, 11, 11, 11, 11, 11, 11, 11, 8,
  ]
  private static let codes24: [UInt32] = [
    15, 13, 46, 80, 146, 262, 248, 434, 426, 669, 653, 649, 621, 517, 1032, 88,
    14, 12, 21, 38, 71, 130, 122, 216, 209, 198, 327, 345, 319, 297, 279, 42,
    47, 22, 41, 74, 68, 128, 120, 221, 207, 194, 182, 340, 315, 295, 541, 18,
    81, 39, 75, 70, 134, 125, 116, 220, 204, 190, 178, 325, 311, 293, 271, 16,
    147, 72, 69, 135, 127, 118, 112, 210, 200, 188, 352, 323, 306, 285, 540, 14,
    263, 66, 129, 126, 119, 114, 214, 202, 192, 180, 341, 317, 301, 281, 262, 12,
    249, 123, 121, 117, 113, 215, 206, 195, 185, 347, 330, 308, 291, 272, 520, 10,
    435, 115, 111, 109, 211, 203, 196, 187, 353, 332, 313, 298, 283, 531, 381, 17,
    427, 212, 208, 205, 201, 193, 186, 177, 169, 320, 303, 286, 268, 514, 377, 16,
    335, 199, 197, 191, 189, 181, 174, 333, 321, 305, 289, 275, 521, 379, 371, 11,
    668, 184, 183, 179, 175, 344, 331, 314, 304, 290, 277, 530, 383, 373, 366, 10,
    652, 346, 171, 168, 164, 318, 309, 299, 287, 276, 263, 513, 375, 368, 362, 6,
    648, 322, 316, 312, 307, 302, 292, 284, 269, 261, 512, 376, 370, 364, 359, 4,
    620, 300, 296, 294, 288, 282, 273, 266, 515, 380, 374, 369, 365, 361, 357, 2,
    1033, 280, 278, 274, 267, 264, 259, 382, 378, 372, 367, 363, 360, 358, 356, 0,
    43, 20, 19, 17, 15, 13, 11, 9, 7, 6, 4, 7, 5, 3, 1, 3,
  ]
  private static let lengths24: [UInt8] = [
    4, 4, 6, 7, 8, 9, 9, 10, 10, 11, 11, 11, 11, 11, 12, 9,
    4, 4, 5, 6, 7, 8, 8, 9, 9, 9, 10, 10, 10, 10, 10, 8,
    6, 5, 6, 7, 7, 8, 8, 9, 9, 9, 9, 10, 10, 10, 11, 7,
    7, 6, 7, 7, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 7,
    8, 7, 7, 8, 8, 8, 8, 9, 9, 9, 10, 10, 10, 10, 11, 7,
    9, 7, 8, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 10, 7,
    9, 8, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 10, 11, 7,
    10, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 10, 11, 11, 8,
    10, 9, 9, 9, 9, 9, 9, 9, 9, 10, 10, 10, 10, 11, 11, 8,
    10, 9, 9, 9, 9, 9, 9, 10, 10, 10, 10, 10, 11, 11, 11, 8,
    11, 9, 9, 9, 9, 10, 10, 10, 10, 10, 10, 11, 11, 11, 11, 8,
    11, 10, 9, 9, 9, 10, 10, 10, 10, 10, 10, 11, 11, 11, 11, 8,
    11, 10, 10, 10, 10, 10, 10, 10, 10, 10, 11, 11, 11, 11, 11, 8,
    11, 10, 10, 10, 10, 10, 10, 10, 11, 11, 11, 11, 11, 11, 11, 8,
    12, 10, 10, 10, 10, 10, 10, 11, 11, 11, 11, 11, 11, 11, 11, 8,
    8, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 8, 8, 8, 8, 4,
  ]

  /// Big-value tables 0-31, indexed by `table_select`. Tables 4 and 14 are unused.
  static let tables: [HuffmanTable] = {
    let empty = HuffmanTable(xlen: 0, linbits: 0, codes: [], lengths: [])
    var t = [HuffmanTable](repeating: empty, count: 32)
    t[1] = HuffmanTable(xlen: 2, linbits: 0, codes: codes1, lengths: lengths1)
    t[2] = HuffmanTable(xlen: 3, linbits: 0, codes: codes2, lengths: lengths2)
    t[3] = HuffmanTable(xlen: 3, linbits: 0, codes: codes3, lengths: lengths3)
    t[5] = HuffmanTable(xlen: 4, linbits: 0, codes: codes5, lengths: lengths5)
    t[6] = HuffmanTable(xlen: 4, linbits: 0, codes: codes6, lengths: lengths6)
    t[7] = HuffmanTable(xlen: 6, linbits: 0, codes: codes7, lengths: lengths7)
    t[8] = HuffmanTable(xlen: 6, linbits: 0, codes: codes8, lengths: lengths8)
    t[9] = HuffmanTable(xlen: 6, linbits: 0, codes: codes9, lengths: lengths9)
    t[10] = HuffmanTable(xlen: 8, linbits: 0, codes: codes10, lengths: lengths10)
    t[11] = HuffmanTable(xlen: 8, linbits: 0, codes: codes11, lengths: lengths11)
    t[12] = HuffmanTable(xlen: 8, linbits: 0, codes: codes12, lengths: lengths12)
    t[13] = HuffmanTable(xlen: 16, linbits: 0, codes: codes13, lengths: lengths13)
    t[15] = HuffmanTable(xlen: 16, linbits: 0, codes: codes15, lengths: lengths15)
    let linbits16 = [1, 2, 3, 4, 6, 8, 10, 13]
    let linbits24 = [4, 5, 6, 7, 8, 9, 11, 13]
    for i in 0..<8 {
      t[16 + i] = HuffmanTable(xlen: 16, linbits: linbits16[i], codes: codes16, lengths: lengths16)
      t[24 + i] = HuffmanTable(xlen: 16, linbits: linbits24[i], codes: codes24, lengths: lengths24)
    }
    return t
  }()

  /// Count1 table A (table 32), indexed by `v * 8 + w * 4 + x * 2 + y`.
  static let count1CodesA: [UInt32] = [1, 5, 4, 5, 6, 5, 4, 4, 7, 3, 6, 0, 7, 2, 3, 1]
  static let count1LengthsA: [UInt8] = [1, 4, 4, 5, 4, 6, 5, 6, 4, 5, 5, 6, 5, 6, 6, 6]
  /// Count1 table B (table 33): fixed 4-bit codes.
  static let count1CodesB: [UInt32] = [15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
  static let count1LengthsB: [UInt8] = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4]

  /// All tables in one flat, padded layout for fast lookup: table `t` (0-31) occupies
  /// entries `t * 256 + x * 16 + y`; count1 tables A and B are tables 32 and 33,
  /// indexed by `v * 8 + w * 4 + x * 2 + y`.
  static let flat: FlatHuffmanTables = {
    let lengths = UnsafeMutablePointer<UInt8>.allocate(capacity: 34 * 256)
    let codes = UnsafeMutablePointer<UInt32>.allocate(capacity: 34 * 256)
    lengths.initialize(repeating: 0, count: 34 * 256)
    codes.initialize(repeating: 0, count: 34 * 256)
    for (t, table) in tables.enumerated() where table.xlen > 0 {
      for x in 0..<table.xlen {
        for y in 0..<table.xlen {
          lengths[t * 256 + x * 16 + y] = table.lengths[x * table.xlen + y]
          codes[t * 256 + x * 16 + y] = table.codes[x * table.xlen + y]
        }
      }
    }
    for i in 0..<16 {
      lengths[32 * 256 + i] = count1LengthsA[i]
      codes[32 * 256 + i] = count1CodesA[i]
      lengths[33 * 256 + i] = count1LengthsB[i]
      codes[33 * 256 + i] = count1CodesB[i]
    }
    let linbits = UnsafeMutablePointer<Int>.allocate(capacity: 32)
    for t in 0..<32 { linbits[t] = tables[t].linbits }
    let pairCosts = UnsafeMutablePointer<SIMD16<UInt16>>.allocate(capacity: 256)
    for index in 0..<256 {
      var costs = SIMD16<UInt16>()
      for (lane, table) in FlatHuffmanTables.pairCostTables.enumerated() {
        costs[lane] = UInt16(lengths[table * 256 + index])
      }
      costs[FlatHuffmanTables.signLane] = (index >> 4 != 0 ? 1 : 0) + (index & 15 != 0 ? 1 : 0)
      pairCosts[index] = costs
    }
    return FlatHuffmanTables(lengths: lengths, codes: codes, linbits: linbits, pairCosts: pairCosts)
  }()
}

/// Pointers into permanently allocated Huffman tables (see ``HuffmanTables/flat``).
struct FlatHuffmanTables: @unchecked Sendable {
  let lengths: UnsafePointer<UInt8>
  let codes: UnsafePointer<UInt32>
  let linbits: UnsafePointer<Int>
  /// For each pair index `min(x, 15) * 16 + min(y, 15)`, its code length in every table
  /// of ``pairCostTables`` and, in ``signLane``, its sign bits, so that one vector add
  /// counts a pair in all tables at once.
  let pairCosts: UnsafePointer<SIMD16<UInt16>>

  /// The tables with a lane in ``pairCosts``: every table that codes pairs without
  /// escapes, then 16 and 24, whose codes the other escape tables share.
  static let pairCostTables = [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 24]
  static let signLane = 15

  /// The lane of ``pairCosts`` holding `table`'s code lengths (tables 16-23 share 16's,
  /// and 24-31 share 24's).
  @inline(__always)
  static func lane(of table: Int) -> Int {
    switch table {
    case 1...3: return table - 1
    case 5...13: return table - 2
    case 15: return 12
    case 16...23: return 13
    default: return 14
    }
  }

  init(
    lengths: UnsafeMutablePointer<UInt8>,
    codes: UnsafeMutablePointer<UInt32>,
    linbits: UnsafeMutablePointer<Int>,
    pairCosts: UnsafeMutablePointer<SIMD16<UInt16>>
  ) {
    self.lengths = UnsafePointer(lengths)
    self.codes = UnsafePointer(codes)
    self.linbits = UnsafePointer(linbits)
    self.pairCosts = UnsafePointer(pairCosts)
  }
}

// SwiftMP3
// ID3Tag.swift

import Foundation

/// ID3v2.3 metadata for MP3 files.
public struct ID3Tag: Sendable, Hashable, Codable {
  /// The track title.
  public var title: String?
  /// The artist name.
  public var artist: String?
  /// The album name.
  public var album: String?
  /// The album artist, when it differs from the track artist (TPE2).
  public var albumArtist: String?
  /// The composer (TCOM).
  public var composer: String?
  /// The track number.
  public var track: UInt16?
  /// The total number of tracks.
  public var trackTotal: UInt16?
  /// The disc number (TPOS).
  public var disc: UInt16?
  /// The total number of discs.
  public var discTotal: UInt16?
  /// The release year.
  public var year: UInt16?
  /// The genre name.
  public var genre: String?
  /// A comment.
  public var comment: String?
  /// Unsynchronized lyrics (USLT).
  public var lyrics: String?
  /// Album artwork image data (JPEG or PNG).
  public var albumArt: Data?
  /// MIME type for the album artwork.
  public var albumArtMIMEType: String

  /// Creates a new ID3 tag with the given metadata.
  public init(
    title: String? = nil,
    artist: String? = nil,
    album: String? = nil,
    albumArtist: String? = nil,
    composer: String? = nil,
    track: UInt16? = nil,
    trackTotal: UInt16? = nil,
    disc: UInt16? = nil,
    discTotal: UInt16? = nil,
    year: UInt16? = nil,
    genre: String? = nil,
    comment: String? = nil,
    lyrics: String? = nil,
    albumArt: Data? = nil,
    albumArtMIMEType: String = "image/jpeg"
  ) {
    self.title = title
    self.artist = artist
    self.album = album
    self.albumArtist = albumArtist
    self.composer = composer
    self.track = track
    self.trackTotal = trackTotal
    self.disc = disc
    self.discTotal = discTotal
    self.year = year
    self.genre = genre
    self.comment = comment
    self.lyrics = lyrics
    self.albumArt = albumArt
    self.albumArtMIMEType = albumArtMIMEType
  }
}

/// Assembles ID3v2.3 binary tag data from an ``ID3Tag``.
enum ID3TagWriter {
  /// Track gain and peak written as `REPLAYGAIN_TRACK_*` TXXX frames.
  struct ReplayGain: Equatable {
    var gain: Double
    var peak: Float
  }

  /// Builds a complete ID3v2.3 tag from the given metadata, with ReplayGain frames if
  /// `replayGain` is set. The tag is padded to at least `minimumSize` bytes, so a tag
  /// written before encoding can be rewritten in place once the gain is known.
  /// Returns empty `Data` if no fields are set and no size is reserved.
  static func build(tag: ID3Tag, replayGain: ReplayGain? = nil, minimumSize: Int = 0) -> Data {
    var frames = Data()

    if let title = tag.title { frames.append(textFrame(id: "TIT2", value: title)) }
    if let artist = tag.artist { frames.append(textFrame(id: "TPE1", value: artist)) }
    if let album = tag.album { frames.append(textFrame(id: "TALB", value: album)) }
    if let albumArtist = tag.albumArtist { frames.append(textFrame(id: "TPE2", value: albumArtist)) }
    if let composer = tag.composer { frames.append(textFrame(id: "TCOM", value: composer)) }
    if let genre = tag.genre { frames.append(textFrame(id: "TCON", value: genre)) }

    if let year = tag.year {
      frames.append(textFrame(id: "TYER", value: String(year)))
    }

    if let track = tag.track {
      let value = tag.trackTotal.map { "\(track)/\($0)" } ?? "\(track)"
      frames.append(textFrame(id: "TRCK", value: value))
    }

    if let disc = tag.disc {
      let value = tag.discTotal.map { "\(disc)/\($0)" } ?? "\(disc)"
      frames.append(textFrame(id: "TPOS", value: value))
    }

    if let comment = tag.comment {
      frames.append(languageTextFrame(id: "COMM", text: comment))
    }

    if let lyrics = tag.lyrics {
      frames.append(languageTextFrame(id: "USLT", text: lyrics))
    }

    if let replayGain {
      frames.append(userTextFrame(description: "REPLAYGAIN_TRACK_GAIN", value: replayGainValue(replayGain.gain)))
      frames.append(userTextFrame(description: "REPLAYGAIN_TRACK_PEAK", value: replayPeakValue(replayGain.peak)))
    }

    if let art = tag.albumArt {
      frames.append(pictureFrame(art: art, mimeType: tag.albumArtMIMEType))
    }

    if frames.isEmpty && minimumSize == 0 { return Data() }

    // Padding: zero bytes after the last frame, counted in the tag size.
    if frames.count + 10 < minimumSize {
      frames.append(Data(count: minimumSize - 10 - frames.count))
    }

    // ID3v2.3 header: "ID3" + version 2.3 + no flags + synchsafe size
    var header = Data()
    header.append(contentsOf: [0x49, 0x44, 0x33])  // "ID3"
    header.append(contentsOf: [0x03, 0x00])  // Version 2.3
    header.append(0x00)  // Flags
    header.append(contentsOf: synchsafeSize(UInt32(frames.count)))

    return header + frames
  }

  /// Bytes the ReplayGain frames take at most, given the fixed-width values below.
  static let replayGainFramesSize: Int = {
    let widest = ReplayGain(gain: -99.99, peak: 99.999999)
    return userTextFrame(description: "REPLAYGAIN_TRACK_GAIN", value: replayGainValue(widest.gain)).count
      + userTextFrame(description: "REPLAYGAIN_TRACK_PEAK", value: replayPeakValue(widest.peak)).count
  }()

  /// Gain as foobar2000 and others write it, such as `-6.53 dB`.
  private static func replayGainValue(_ gain: Double) -> String {
    String(format: "%.2f dB", min(max(gain, -99.99), 99.99))
  }

  /// Peak as a linear amplitude, such as `0.988525`.
  private static func replayPeakValue(_ peak: Float) -> String {
    String(format: "%.6f", min(max(Double(peak), 0), 99.999999))
  }

  /// ID3v2.3 text encodings: ISO-8859-1 when possible, otherwise UTF-16 with a BOM.
  /// (UTF-8 is only defined from ID3v2.4.)
  private enum TextEncoding: UInt8 {
    case latin1 = 0x00
    case utf16 = 0x01

    init(for strings: String...) {
      let latin1 = strings.allSatisfy { $0.unicodeScalars.allSatisfy { $0.value <= 0xFF } }
      self = latin1 ? .latin1 : .utf16
    }

    func encode(_ string: String) -> Data {
      switch self {
      case .latin1:
        return Data(string.unicodeScalars.map { UInt8($0.value) })
      case .utf16:
        var data = Data([0xFF, 0xFE])
        for unit in string.utf16 {
          data.append(UInt8(unit & 0xFF))
          data.append(UInt8(unit >> 8))
        }
        return data
      }
    }

    var terminator: Data {
      self == .latin1 ? Data([0x00]) : Data([0x00, 0x00])
    }
  }

  /// Builds a text frame (TIT2, TPE1, TALB, TCON, TYER, TRCK, ...).
  private static func textFrame(id: String, value: String) -> Data {
    let encoding = TextEncoding(for: value)
    var content = Data([encoding.rawValue])
    content.append(encoding.encode(value))
    return frameHeader(id: id, size: UInt32(content.count)) + content
  }

  /// Builds a COMM (comment) or USLT (lyrics) frame, which share a layout.
  private static func languageTextFrame(id: String, text: String) -> Data {
    let encoding = TextEncoding(for: text)
    var content = Data([encoding.rawValue])
    content.append(contentsOf: [0x65, 0x6E, 0x67])  // "eng"
    content.append(encoding.encode(""))  // Empty description
    content.append(encoding.terminator)
    content.append(encoding.encode(text))
    return frameHeader(id: id, size: UInt32(content.count)) + content
  }

  /// Builds a TXXX (user-defined text) frame.
  private static func userTextFrame(description: String, value: String) -> Data {
    let encoding = TextEncoding(for: description, value)
    var content = Data([encoding.rawValue])
    content.append(encoding.encode(description))
    content.append(encoding.terminator)
    content.append(encoding.encode(value))
    return frameHeader(id: "TXXX", size: UInt32(content.count)) + content
  }

  /// Builds an APIC (attached picture) frame.
  private static func pictureFrame(art: Data, mimeType: String) -> Data {
    var content = Data([TextEncoding.latin1.rawValue])
    content.append(Data(mimeType.utf8))
    content.append(0x00)  // MIME terminator
    content.append(0x03)  // Picture type: front cover
    content.append(0x00)  // Empty description
    content.append(art)
    return frameHeader(id: "APIC", size: UInt32(content.count)) + content
  }

  /// Encodes an integer as a 4-byte synchsafe integer (7 bits per byte).
  private static func synchsafeSize(_ size: UInt32) -> [UInt8] {
    [
      UInt8((size >> 21) & 0x7F),
      UInt8((size >> 14) & 0x7F),
      UInt8((size >> 7) & 0x7F),
      UInt8(size & 0x7F),
    ]
  }

  /// Builds a 10-byte frame header: 4-char ID + 4-byte big-endian size + 2 flag bytes.
  private static func frameHeader(id: String, size: UInt32) -> Data {
    var header = Data(id.utf8)
    header.append(UInt8((size >> 24) & 0xFF))
    header.append(UInt8((size >> 16) & 0xFF))
    header.append(UInt8((size >> 8) & 0xFF))
    header.append(UInt8(size & 0xFF))
    header.append(contentsOf: [0x00, 0x00])  // No flags
    return header
  }
}

// SwiftMP3
// Loudness.swift
//
// Integrated loudness (ITU-R BS.1770-4) and sample peak of the encoded audio, for the
// ReplayGain fields of the LAME tag.

import Foundation

/// Measures integrated loudness and sample peak incrementally.
struct LoudnessMeter {
  private let channels: Int
  /// Samples per 100 ms step; gating blocks are four steps long.
  private let stepLength: Int
  private var filters: [KWeighting]
  /// Weighted mean square of each completed step, summed over channels.
  private var steps: [Double] = []
  private var stepSum = 0.0
  private var stepFill = 0
  /// Channel of the next sample, since input can end mid-frame.
  private var channel = 0
  private(set) var peak: Float = 0

  init(sampleRate: Int, channels: Int) {
    self.channels = channels
    stepLength = max(1, Int((Double(sampleRate) / 10).rounded()))
    filters = Array(repeating: KWeighting(sampleRate: Double(sampleRate)), count: channels)
  }

  /// Adds interleaved samples.
  mutating func add(_ samples: ArraySlice<Float>) {
    if channels == 2 && channel == 0 {
      addStereo(samples)
      return
    }
    var ch = channel
    defer { channel = ch }
    for sample in samples {
      peak = max(peak, abs(sample))
      let y = filters[ch].process(Double(sample))
      stepSum += y * y
      ch += 1
      if ch == channels {
        ch = 0
        stepFill += 1
        if stepFill == stepLength {
          steps.append(stepSum / Double(stepLength))
          stepSum = 0
          stepFill = 0
        }
      }
    }
  }

  /// ``add(_:)`` for stereo starting on a left sample, filtering both channels of each
  /// frame together so their filters run in parallel.
  private mutating func addStereo(_ samples: ArraySlice<Float>) {
    var left = filters[0]
    var right = filters[1]
    var peak = self.peak
    var sum = stepSum
    var fill = stepFill
    let frames = samples.count / 2
    samples.withUnsafeBufferPointer { samples in
      for i in 0..<frames {
        let l = samples[2 * i]
        let r = samples[2 * i + 1]
        peak = max(peak, abs(l))
        peak = max(peak, abs(r))
        let yl = left.process(Double(l))
        let yr = right.process(Double(r))
        sum += yl * yl
        sum += yr * yr
        fill += 1
        if fill == stepLength {
          steps.append(sum / Double(stepLength))
          sum = 0
          fill = 0
        }
      }
    }
    filters[0] = left
    filters[1] = right
    self.peak = peak
    stepSum = sum
    stepFill = fill
    if samples.count % 2 == 1 {
      // Finish with the odd left sample, leaving the next call to start on the right.
      let sample = samples[samples.endIndex - 1]
      self.peak = max(self.peak, abs(sample))
      let y = filters[0].process(Double(sample))
      stepSum += y * y
      channel = 1
    }
  }

  /// Gated integrated loudness in LUFS, or `nil` for less than 400 ms of audio or silence.
  var integratedLoudness: Double? {
    guard steps.count >= 4 else { return nil }
    var blocks = [Double]()
    for i in 0...(steps.count - 4) {
      let sum: Double = steps[i] + steps[i + 1] + steps[i + 2] + steps[i + 3]
      blocks.append(sum / 4)
    }
    func loudness(_ meanSquare: Double) -> Double { -0.691 + 10 * log10(meanSquare) }
    let audible = blocks.filter { $0 > 0 && loudness($0) > -70 }
    guard !audible.isEmpty else { return nil }
    let relativeGate = loudness(audible.reduce(0, +) / Double(audible.count)) - 10
    let gated = audible.filter { loudness($0) > relativeGate }
    return loudness(gated.reduce(0, +) / Double(gated.count))
  }

  /// ReplayGain 2.0 track gain in dB: the change that brings the audio to -18 LUFS.
  var trackGain: Double? {
    integratedLoudness.map { -18 - $0 }
  }
}

/// The two-stage K-weighting filter of BS.1770, derived for any sample rate from the
/// analog prototype of the 48 kHz coefficients (as libebur128 does).
private struct KWeighting {
  private var shelf: Biquad
  private var highpass: Biquad

  init(sampleRate: Double) {
    // High shelf: about +4 dB above 1.5 kHz, modeling the head.
    var f0 = 1681.974450955533
    let gain = 3.999843853973347
    var q = 0.7071752369554196
    var k = tan(Double.pi * f0 / sampleRate)
    let vh = pow(10, gain / 20)
    let vb = pow(vh, 0.4996667741545416)
    var a0 = 1 + k / q + k * k
    shelf = Biquad(
      b0: (vh + vb * k / q + k * k) / a0,
      b1: 2 * (k * k - vh) / a0,
      b2: (vh - vb * k / q + k * k) / a0,
      a1: 2 * (k * k - 1) / a0,
      a2: (1 - k / q + k * k) / a0
    )
    // High pass at about 38 Hz (the RLB curve).
    f0 = 38.13547087602444
    q = 0.5003270373238773
    k = tan(Double.pi * f0 / sampleRate)
    a0 = 1 + k / q + k * k
    highpass = Biquad(b0: 1, b1: -2, b2: 1, a1: 2 * (k * k - 1) / a0, a2: (1 - k / q + k * k) / a0)
  }

  mutating func process(_ x: Double) -> Double {
    highpass.process(shelf.process(x))
  }
}

private struct Biquad {
  let b0, b1, b2, a1, a2: Double
  private var z1 = 0.0
  private var z2 = 0.0

  init(b0: Double, b1: Double, b2: Double, a1: Double, a2: Double) {
    self.b0 = b0
    self.b1 = b1
    self.b2 = b2
    self.a1 = a1
    self.a2 = a2
  }

  /// Transposed direct form II.
  @inline(__always)
  mutating func process(_ x: Double) -> Double {
    let y = b0 * x + z1
    z1 = b1 * x - a1 * y + z2
    z2 = b2 * x - a2 * y
    return y
  }
}

// SwiftMP3
// MP3Encoder.swift

import Foundation

/// Configuration options for the MP3 encoder.
public struct MP3EncoderOptions: Sendable, Hashable, Codable {
  /// The channel mode for the encoded audio.
  public enum Mode: String, Sendable, Hashable, Codable, CaseIterable {
    /// A single audio channel.
    case mono
    /// Two independently encoded channels.
    case stereo
    /// Two channels encoded as mid/side on frames where that takes fewer bits.
    case jointStereo
  }

  /// Sample rate of the input in Hz. Any positive rate works: one MP3 can't store is
  /// resampled to ``outputSampleRate``.
  public var sampleRate: Int
  /// Sample rate of the MP3 in Hz, or `nil` to use ``sampleRate`` when MP3 supports it and
  /// the nearest rate that keeps the input's bandwidth when it doesn't (44100 or 48000
  /// above 48 kHz). 32000, 44100, and 48000 encode MPEG-1; 16000, 22050, and 24000 encode
  /// MPEG-2; 8000, 11025, and 12000 encode MPEG-2.5.
  public var outputSampleRate: Int?
  /// Bitrate in kbps for CBR, or the maximum average bitrate for VBR. MPEG-1 allows 32,
  /// 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, and 320. MPEG-2 and 2.5 allow
  /// 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, and 160.
  public var bitrateKbps: Int
  /// Whether to vary the bitrate frame by frame. Each frame gets the bits its masking
  /// threshold calls for, and the average stays at or below ``bitrateKbps``.
  public var vbr: Bool
  /// Channel mode (mono, stereo, or joint stereo).
  public var mode: Mode
  /// Encoding quality from 0 (best, slowest) to 9 (fastest).
  public var quality: Int
  /// Whether to include CRC error protection in each frame.
  public var crcProtected: Bool
  /// Whether to set the original bit in the frame header.
  public var original: Bool
  /// Whether to set the copyright bit in the frame header.
  public var copyright: Bool
  /// ID3v2.3 metadata tag to embed at the start of the file.
  public var id3Tag: ID3Tag?

  /// Creates a new set of encoder options.
  /// - Parameters:
  ///   - sampleRate: Sample rate of the input in Hz. Defaults to 44100.
  ///   - outputSampleRate: Sample rate of the MP3 in Hz, or `nil` to pick one from
  ///     `sampleRate`. Defaults to `nil`.
  ///   - bitrateKbps: Bitrate in kbps; one of the bitrates for the sample rate's MPEG
  ///     version. Defaults to 128.
  ///   - vbr: Vary the bitrate per frame, averaging at most `bitrateKbps`. Defaults to `false`.
  ///   - mode: Channel mode. Defaults to `.jointStereo`, which switches each frame to
  ///     mid/side coding when that needs fewer bits.
  ///   - quality: Quality level from 0 (best) to 9 (fastest). Defaults to 5.
  ///   - crcProtected: Enable CRC protection. Defaults to `false`.
  ///   - original: Set the original flag. Defaults to `true`.
  ///   - copyright: Set the copyright flag. Defaults to `false`.
  ///   - id3Tag: ID3v2.3 metadata to embed. Defaults to `nil`.
  public init(
    sampleRate: Int = 44_100,
    outputSampleRate: Int? = nil,
    bitrateKbps: Int = 128,
    vbr: Bool = false,
    mode: Mode = .jointStereo,
    quality: Int = 5,
    crcProtected: Bool = false,
    original: Bool = true,
    copyright: Bool = false,
    id3Tag: ID3Tag? = nil
  ) {
    self.sampleRate = sampleRate
    self.outputSampleRate = outputSampleRate
    self.bitrateKbps = bitrateKbps
    self.vbr = vbr
    self.mode = mode
    self.quality = quality
    self.crcProtected = crcProtected
    self.original = original
    self.copyright = copyright
    self.id3Tag = id3Tag
  }

  /// The sample rates an MP3 can store, in Hz, from lowest to highest.
  public static let supportedOutputSampleRates: [Int] = MPEGVersion.allSampleRates.sorted()

  /// The bitrates allowed at an MP3 sample rate, in kbps, from lowest to highest, or an
  /// empty array if MP3 can't store `outputSampleRate`.
  public static func supportedBitrates(outputSampleRate: Int) -> [Int] {
    MPEGVersion(sampleRate: outputSampleRate).map { Array($0.bitrates.dropFirst()) } ?? []
  }

  /// Number of interleaved channels expected in the input.
  var channelCount: Int { mode == .mono ? 1 : 2 }

  /// The rate the MP3 is encoded at: ``outputSampleRate``, or the one picked for ``sampleRate``.
  var encodedSampleRate: Int {
    if let outputSampleRate { return outputSampleRate }
    let rates = MPEGVersion.allSampleRates.sorted()
    if rates.contains(sampleRate) { return sampleRate }
    if sampleRate > 48_000 { return sampleRate % 11_025 == 0 ? 44_100 : 48_000 }
    return rates.first { $0 >= sampleRate } ?? 48_000
  }
}

/// An error from configuring the encoder or passing it input.
public enum MP3EncoderError: Error, Equatable, Sendable, CustomStringConvertible {
  /// The input sample rate isn't positive, or the output sample rate isn't one MP3 supports.
  case unsupportedSampleRate(Int)
  /// The bitrate isn't available at the sample rate's MPEG version.
  case unsupportedBitrate(Int, sampleRate: Int)
  /// The quality isn't in 0...9.
  case invalidQuality(Int)
  /// An audio buffer's sample rate, channel count, or sample format doesn't match the encoder.
  case unsupportedBufferFormat(String)
  /// An audio file can't be read, or its channels don't suit the encoder.
  case unsupportedAudioFile(String)

  public var description: String {
    switch self {
    case .unsupportedSampleRate(let rate):
      return "Unsupported sample rate \(rate) Hz; expected one of \(MP3EncoderOptions.supportedOutputSampleRates)"
    case .unsupportedBitrate(let kbps, let rate):
      let allowed = MP3EncoderOptions.supportedBitrates(outputSampleRate: rate)
      return "Unsupported bitrate \(kbps) kbps at \(rate) Hz; expected one of \(allowed)"
    case .invalidQuality(let quality):
      return "Invalid quality \(quality); expected 0 through 9"
    case .unsupportedBufferFormat(let reason):
      return "Unsupported buffer format: \(reason)"
    case .unsupportedAudioFile(let reason):
      return "Unsupported audio file: \(reason)"
    }
  }
}

/// MPEG Layer III (MP3) encoder.
///
/// A stateless, `Sendable` value type that holds encoding configuration. Create an
/// ``EncoderSession`` via ``newSession()`` for synchronous encoding, or use the async
/// ``encode(_:)`` and ``encode(_:to:)`` methods for streaming and file output.
///
/// Usage:
/// ```swift
/// let encoder = try MP3Encoder(options: MP3EncoderOptions())
/// var session = encoder.newSession()
/// var mp3Data = session.encode(samples: pcmSamples)
/// mp3Data.append(session.flush())
/// let finalData = session.generateXingHeader() + mp3Data
/// ```
public struct MP3Encoder: Sendable {
  /// The encoding configuration.
  public let options: MP3EncoderOptions

  /// Creates a new MP3 encoder with the given options.
  /// - Parameter options: Configuration for sample rate, bitrate, channel mode, etc.
  /// - Throws: ``MP3EncoderError`` if the sample rate, bitrate, or quality isn't supported.
  ///   The bitrate is checked against the output sample rate.
  public init(options: MP3EncoderOptions) throws {
    guard options.sampleRate > 0 else {
      throw MP3EncoderError.unsupportedSampleRate(options.sampleRate)
    }
    let rate = options.encodedSampleRate
    guard let version = MPEGVersion(sampleRate: rate) else {
      throw MP3EncoderError.unsupportedSampleRate(rate)
    }
    guard options.bitrateKbps > 0, version.bitrates.contains(options.bitrateKbps) else {
      throw MP3EncoderError.unsupportedBitrate(options.bitrateKbps, sampleRate: rate)
    }
    guard (0...9).contains(options.quality) else {
      throw MP3EncoderError.invalidQuality(options.quality)
    }
    self.options = options
  }

  /// Creates a mutable encoding session for synchronous use.
  public func newSession() -> EncoderSession {
    EncoderSession(options: self.options)
  }

  /// Encodes a whole clip in memory and returns a complete MP3 file: the ID3 tag (if
  /// ``MP3EncoderOptions/id3Tag`` is set, with ReplayGain), the Info frame for seeking
  /// and gapless playback, and the audio.
  ///
  /// - Parameter samples: Interleaved PCM float samples (L, R, L, R, ... for stereo),
  ///   normalized to [-1.0, 1.0].
  public func encode(samples: [Float]) -> Data {
    encodeFile { $0.encode(samples: samples) }
  }

  /// Encodes interleaved 16-bit samples in memory, like the float-sample `encode(samples:)`.
  public func encode(samples: [Int16]) -> Data {
    encodeFile { $0.encode(samples: samples) }
  }

  /// Encodes one array of samples per channel in memory, like the float-sample `encode(samples:)`.
  /// See ``EncoderSession/encode(planar:)`` for how channel counts are matched.
  public func encode(planar channels: [[Float]]) -> Data {
    encodeFile { $0.encode(planar: channels) }
  }

  /// Runs a session over `feed` and assembles the file: ID3 tag, Info frame, then audio.
  func encodeFile(_ feed: (inout EncoderSession) throws -> Data) rethrows -> Data {
    var session = newSession()
    var audio = try feed(&session)
    audio.append(session.flush())
    var file = session.generateID3Tag()
    file.append(session.generateXingHeader())
    file.append(audio)
    return file
  }

  /// Streaming encode: yields MP3 frames as `Data` chunks. No Xing header is included.
  ///
  /// - Parameter input: An async sequence of interleaved PCM float sample buffers.
  /// - Returns: An `AsyncThrowingStream` that yields encoded MP3 frame data.
  public func encode<S: AsyncSequence & Sendable>(
    _ input: S
  ) -> AsyncThrowingStream<Data, Error> where S.Element == [Float] {
    stream(input) { session, samples in session.encode(samples: samples) }
  }

  /// Streaming encode of interleaved 16-bit samples, like the float-sample `encode(_:)`.
  public func encode<S: AsyncSequence & Sendable>(
    _ input: S
  ) -> AsyncThrowingStream<Data, Error> where S.Element == [Int16] {
    stream(input) { session, samples in session.encode(samples: samples) }
  }

  /// File encode: writes MP3 frames incrementally to disk with a Xing header.
  ///
  /// Creates the file at `url`, writes encoded frames as they are produced, then
  /// seeks back to the beginning to write the Xing header for accurate seeking. If
  /// encoding fails or is cancelled, the partly written file is removed.
  ///
  /// - Parameters:
  ///   - input: An async sequence of interleaved PCM float sample buffers.
  ///   - url: The file URL to write the MP3 output to.
  public func encode<S: AsyncSequence & Sendable>(
    _ input: S, to url: URL
  ) async throws where S.Element == [Float] {
    try await write(input, to: url) { session, samples in session.encode(samples: samples) }
  }

  /// File encode of interleaved 16-bit samples, like the float-sample `encode(_:to:)`.
  public func encode<S: AsyncSequence & Sendable>(
    _ input: S, to url: URL
  ) async throws where S.Element == [Int16] {
    try await write(input, to: url) { session, samples in session.encode(samples: samples) }
  }

  /// Encodes each element of `input` with `feed`, yielding the MP3 frames.
  func stream<S: AsyncSequence & Sendable>(
    _ input: S,
    feed: @escaping @Sendable (inout EncoderSession, S.Element) throws -> Data
  ) -> AsyncThrowingStream<Data, Error> {
    let options = self.options
    return AsyncThrowingStream { continuation in
      let task = Task {
        var state = EncoderSession(options: options)
        do {
          for try await element in input {
            try Task.checkCancellation()
            let data = try feed(&state, element)
            if !data.isEmpty {
              continuation.yield(data)
            }
          }
          let final = state.flush()
          if !final.isEmpty {
            continuation.yield(final)
          }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in
        task.cancel()
      }
    }
  }

  /// Encodes each element of `input` with `feed` into a file at `url`, removing the file
  /// if anything throws.
  func write<S: AsyncSequence>(
    _ input: S,
    to url: URL,
    feed: (inout EncoderSession, S.Element) throws -> Data
  ) async throws {
    var state = EncoderSession(options: self.options)

    // Leave room in the ID3 tag for the ReplayGain frames, known only at the end.
    let id3Data = options.id3Tag.map {
      let size = max(ID3TagWriter.build(tag: $0).count, 10) + ID3TagWriter.replayGainFramesSize
      return ID3TagWriter.build(tag: $0, minimumSize: size)
    } ?? Data()
    let xingFrameSize = state.xingFrameSize

    // Create the file: [ID3 tag] + [Xing placeholder]
    var fileHeader = id3Data
    fileHeader.append(Data(count: xingFrameSize))
    try fileHeader.write(to: url)

    let handle: FileHandle
    do {
      handle = try FileHandle(forWritingTo: url)
    } catch {
      try? FileManager.default.removeItem(at: url)
      throw error
    }
    do {
      try handle.seek(toOffset: UInt64(id3Data.count + xingFrameSize))

      for try await element in input {
        try Task.checkCancellation()
        let data = try feed(&state, element)
        if !data.isEmpty {
          try handle.write(contentsOf: data)
        }
      }
      try Task.checkCancellation()

      let finalData = state.flush()
      if !finalData.isEmpty {
        try handle.write(contentsOf: finalData)
      }

      // Rewrite the ID3 tag with the ReplayGain, then the real Xing header after it.
      if let tag = options.id3Tag {
        try handle.seek(toOffset: 0)
        try handle.write(contentsOf: ID3TagWriter.build(tag: tag, replayGain: state.id3ReplayGain, minimumSize: id3Data.count))
      }
      let xingHeader = state.generateXingHeader()
      try handle.seek(toOffset: UInt64(id3Data.count))
      try handle.write(contentsOf: xingHeader)
      try handle.close()
    } catch {
      try? handle.close()
      try? FileManager.default.removeItem(at: url)
      throw error
    }
  }
}

// SwiftMP3
// Psychoacoustics.swift
//
// A compact psychoacoustic model that works on MDCT spectra. For each scalefactor band it
// estimates how much quantization noise can be hidden under the signal (simultaneous
// masking with a Bark-domain spreading function and a tonality-dependent offset), bounded
// below by the absolute threshold of hearing.

import Foundation
#if canImport(Accelerate)
import Accelerate
#endif

/// Allowed noise and perceptual entropy for one granule of one channel.
struct MaskingResult {
  /// Allowed noise energy per band. Long blocks use 22 bands; short blocks use
  /// 13 bands × 3 windows, indexed `band * 3 + window`.
  var allowedNoise: [Float]
  /// Signal energy per band, with the same layout as ``allowedNoise``.
  var energy: [Float]
  /// Perceptual entropy: an estimate of the bits needed to code the granule transparently.
  var perceptualEntropy: Float
}

/// Per-sample-rate tables for the psychoacoustic model.
struct PsychoacousticModel {
  let longBands: [Int]
  let shortBands: [Int]
  /// Absolute threshold of hearing per band (energy), long and short.
  private let longATH: [Float]
  private let shortATH: [Float]
  /// Spreading weights `[maskee * n + masker]`.
  private let longSpreading: [Float]
  private let shortSpreading: [Float]
  /// Bark value of each band's center frequency.
  private let longBark: [Float]
  private let shortBark: [Float]
  /// Multiplier applied to masking thresholds (from the quality setting).
  private let maskingScale: Float

  init(format: StreamFormat, quality: Int) {
    longBands = format.longBands
    shortBands = format.shortBands
    let sampleRate = format.sampleRate
    // Quality 0 lowers thresholds by 4 dB, quality 9 raises them by 5 dB.
    maskingScale = Float(pow(10, Double(quality - 4) / 10))

    let nyquist = Double(sampleRate) / 2
    func bark(_ f: Double) -> Double {
      13 * atan(0.00076 * f) + 3.5 * atan((f / 7500) * (f / 7500))
    }
    // Absolute threshold of hearing in dB SPL (Terhardt), clamped for the extremes.
    func athDB(_ f: Double) -> Double {
      let khz = max(f, 20) / 1000
      let db = 3.64 * pow(khz, -0.8) - 6.5 * exp(-0.6 * (khz - 3.3) * (khz - 3.3)) + 0.001 * pow(khz, 4)
      return min(db, 60)
    }
    // `fullScale` is the MDCT energy of a full-scale sine in one line for long and short
    // blocks. The playback level is unknown, so full scale is taken to be 140 dB SPL: a
    // threshold calibrated for 90 dB zeroed the 8-16 kHz bands of quiet recordings, which
    // listeners hear as dullness and which cost ViSQOL more than the bits it saved.
    func athEnergy(_ f: Double, fullScale: Double) -> Double {
      fullScale * pow(10, (athDB(f) - Self.fullScaleSPL) / 10)
    }

    func tables(bands: [Int], lines: Int, fullScale: Double) -> (ath: [Float], spreading: [Float], bark: [Float]) {
      let count = bands.count - 1
      var ath = [Float](repeating: 0, count: count)
      var barks = [Float](repeating: 0, count: count)
      for b in 0..<count {
        var minimum = Double.greatestFiniteMagnitude
        for line in bands[b]..<bands[b + 1] {
          let f = (Double(line) + 0.5) * nyquist / Double(lines)
          minimum = min(minimum, athEnergy(f, fullScale: fullScale))
        }
        ath[b] = Float(minimum * Double(bands[b + 1] - bands[b]))
        let center = Double(bands[b] + bands[b + 1]) / 2 * nyquist / Double(lines)
        barks[b] = Float(bark(center))
      }
      var spreading = [Float](repeating: 0, count: count * count)
      for maskee in 0..<count {
        for masker in 0..<count {
          // Masking spreads upward in frequency further than Schroeder's function says;
          // stretching its upper slope by 1/0.6 measured better on ViSQOL.
          var dz = Double(barks[maskee] - barks[masker])
          if dz > 0 { dz *= 0.6 }
          dz += 0.474
          let db = 15.81 + 7.5 * dz - 17.5 * (1 + dz * dz).squareRoot()
          spreading[maskee * count + masker] = db < -60 ? 0 : Float(pow(10, db / 10))
        }
      }
      return (ath, spreading, barks)
    }

    let long = tables(bands: longBands, lines: 576, fullScale: Self.fullScaleLong)
    longATH = long.ath
    longSpreading = long.spreading
    longBark = long.bark
    let short = tables(bands: shortBands, lines: 192, fullScale: Self.fullScaleShort)
    shortATH = short.ath
    shortSpreading = short.spreading
    shortBark = short.bark
  }

  /// Approximate MDCT energy of a full-scale sine, concentrated in one band.
  static let fullScaleLong: Double = 1
  static let fullScaleShort: Double = 1

  /// Sound pressure level, in dB, taken for a full-scale sine when placing the absolute
  /// threshold of hearing.
  static let fullScaleSPL: Double = 140

  /// Computes masking for a long-block (normal, start, or stop) granule.
  ///
  /// - Parameters:
  ///   - spectrum: 576 MDCT lines.
  ///   - previous: The previous granule's allowed noise for this channel, used to limit
  ///     pre-echo. Updated with this granule's thresholds.
  func analyzeLong(_ spectrum: UnsafePointer<Float>, previous: inout [Float]) -> MaskingResult {
    let count = longBands.count - 1
    var energy = [Float](repeating: 0, count: count)
    var tonalOffset = [Float](repeating: 0, count: count)
    let logs = Self.lineLogEnergies(spectrum)
    for b in 0..<count {
      let (e, offset) = bandStatistics(spectrum, logs: logs, from: longBands[b], to: longBands[b + 1], bark: longBark[b])
      energy[b] = e
      tonalOffset[b] = offset
    }
    var allowed = spread(energy: energy, offset: tonalOffset, spreading: longSpreading)
    var pe: Float = 0
    for b in 0..<count {
      var threshold = allowed[b] * maskingScale
      if previous.count == count {
        // Pre-echo control: the threshold cannot jump more than 6 dB above the last one.
        threshold = min(threshold, 4 * previous[b] + longATH[b])
      }
      allowed[b] = max(threshold, longATH[b])
      pe += entropy(energy: energy[b], allowed: allowed[b], width: longBands[b + 1] - longBands[b])
    }
    previous = allowed
    return MaskingResult(allowedNoise: allowed, energy: energy, perceptualEntropy: pe)
  }

  /// Computes masking for a short-block granule (spectrum in band, window, line order).
  func analyzeShort(_ spectrum: UnsafePointer<Float>, previous: inout [Float]) -> MaskingResult {
    let count = shortBands.count - 1
    var allowed = [Float](repeating: 0, count: count * 3)
    var energy = [Float](repeating: 0, count: count * 3)
    var pe: Float = 0
    var windowEnergy = [Float](repeating: 0, count: count)
    var tonalOffset = [Float](repeating: 0, count: count)
    let logs = Self.lineLogEnergies(spectrum)
    for w in 0..<3 {
      for b in 0..<count {
        let width = shortBands[b + 1] - shortBands[b]
        let start = shortBands[b] * 3 + w * width
        let (e, offset) = bandStatistics(spectrum, logs: logs, from: start, to: start + width, bark: shortBark[b])
        windowEnergy[b] = e
        tonalOffset[b] = offset
      }
      let thresholds = spread(energy: windowEnergy, offset: tonalOffset, spreading: shortSpreading)
      for b in 0..<count {
        let value = max(thresholds[b] * maskingScale, shortATH[b])
        allowed[b * 3 + w] = value
        energy[b * 3 + w] = windowEnergy[b]
        pe += entropy(energy: windowEnergy[b], allowed: value, width: shortBands[b + 1] - shortBands[b])
      }
    }
    // A transient resets pre-echo history; the next long block starts fresh.
    previous = []
    return MaskingResult(allowedNoise: allowed, energy: energy, perceptualEntropy: pe)
  }

  /// Energy and masking offset of one band.
  ///
  /// The offset is the signal-to-mask ratio for a masker of this band: 6 dB for noise and
  /// the band's Bark value in dB (at least 12 dB) for a pure tone, interpolated by spectral
  /// flatness. The textbook tone offset (14.5 + Bark, at least 29 dB) spent so many bits on
  /// low tonal bands that high bands were starved.
  @inline(__always)
  private func bandStatistics(_ x: UnsafePointer<Float>, logs: [Float], from start: Int, to end: Int, bark: Float) -> (Float, Float) {
    var sum: Float = 0
    var logSum: Float = 0
    if logs.isEmpty {
      for i in start..<end {
        let e = x[i] * x[i]
        sum += e
        logSum += log2(e + 1e-30)
      }
    } else {
      for i in start..<end {
        sum += x[i] * x[i]
        logSum += logs[i]
      }
    }
    let n = Float(end - start)
    guard sum > 1e-24 else { return (sum, 1) }
    // Spectral flatness in dB: 0 for white noise, strongly negative for a tone.
    let flatness = 10 * 0.30103 * (logSum / n - log2(sum / n))
    let tonality = min(max(flatness / -6, 0), 1)
    let offsetDB = tonality * max(12, bark) + (1 - tonality) * 6
    return (sum, pow(10, -offsetDB / 10))
  }

  /// log2(x² + 1e-30) for all 576 lines, or an empty array where the scalar loop in
  /// ``bandStatistics(_:logs:from:to:bark:)`` computes it instead.
  private static func lineLogEnergies(_ x: UnsafePointer<Float>) -> [Float] {
    #if canImport(Accelerate)
    var logs = [Float](repeating: 0, count: MPEG.samplesPerGranule)
    logs.withUnsafeMutableBufferPointer { logs in
      let n = vDSP_Length(MPEG.samplesPerGranule)
      var floor: Float = 1e-30
      vDSP_vsq(x, 1, logs.baseAddress!, 1, n)
      vDSP_vsadd(logs.baseAddress!, 1, &floor, logs.baseAddress!, 1, n)
      var count = Int32(MPEG.samplesPerGranule)
      vvlog2f(logs.baseAddress!, logs.baseAddress!, &count)
    }
    return logs
    #else
    return []
    #endif
  }

  /// Spreads each band's energy, attenuated by its masking offset, across neighboring bands.
  @inline(__always)
  private func spread(energy: [Float], offset: [Float], spreading: [Float]) -> [Float] {
    let count = energy.count
    var result = [Float](repeating: 0, count: count)
    for maskee in 0..<count {
      var sum: Float = 0
      let row = maskee * count
      for masker in 0..<count {
        sum += spreading[row + masker] * energy[masker] * offset[masker]
      }
      result[maskee] = sum
    }
    return result
  }

  @inline(__always)
  private func entropy(energy: Float, allowed: Float, width: Int) -> Float {
    guard energy > allowed else { return 0 }
    return Float(width) * 0.5 * log2(energy / allowed)
  }
}

// SwiftMP3
// Quantizer.swift
//
// Rate/distortion loop for one granule of one channel: chooses scalefactors and a global
// gain so that quantization noise stays under the masking threshold where the bit budget
// allows (ISO/IEC 11172-3 Annex C.1.5.4), then selects Huffman tables.

import Foundation
#if canImport(Accelerate)
import Accelerate
#endif

/// Side information and quantized values for one granule of one channel.
struct GranuleInfo {
  var blockType: BlockType = .normal
  var part2Length = 0
  var part23Length = 0
  var bigValues = 0
  var count1 = 0
  var globalGain = 0
  var scalefacCompress = 0
  var tableSelect = [0, 0, 0]
  var region0Count = 0
  var region1Count = 0
  var count1TableSelect = 0
  var preflag = 0
  var scalefacScale = 0
  /// Long blocks: 22 entries (band 21 is always 0). Short blocks: 39 entries,
  /// indexed `band * 3 + window` (band 12 is always 0).
  var scalefactors: [Int] = []
  /// Quantized magnitudes, 576 entries (signs come from the spectrum).
  var quantized: [Int32] = []

  var isShort: Bool { blockType == .short }

  /// The big-values region boundaries `(region1Start, region2Start)` in lines.
  func regionBoundaries(_ regions: RegionLayout) -> (Int, Int) {
    switch blockType {
    case .normal:
      return (regions.longBands[region0Count + 1], regions.longBands[region0Count + region1Count + 2])
    case .short:
      return (regions.shortRegion1, 576)
    case .start, .stop:
      return (regions.switchedRegion1, 576)
    }
  }
}

/// Where the big-values regions of a granule begin, for one sample rate.
struct RegionLayout {
  let longBands: [Int]
  /// `region1` start for short blocks, and for start and stop blocks.
  let shortRegion1: Int
  let switchedRegion1: Int
  /// Decoders disagree on the window-switching region boundary at 8 kHz, so both
  /// regions there use one table and the boundary doesn't matter.
  let singleSwitchedTable: Bool

  init(format: StreamFormat) {
    longBands = format.longBands
    shortRegion1 = format.shortBands[3] * 3
    switchedRegion1 = format.longBands[8]
    singleSwitchedTable = format.sampleRate == 8_000
  }
}

/// Quantization bands for one block type, in coding order.
private struct BandLayout {
  let count: Int
  let start: [Int]
  let end: [Int]
  /// Largest scalefactor each band can hold (0 for bands without a scalefactor).
  let limit: [Int]
  /// Pre-emphasis added to each band's scalefactor when `preflag` is set.
  let pretab: [Int]

  init(long bands: [Int]) {
    count = 22
    start = Array(bands[0..<22])
    end = Array(bands[1...22])
    limit = (0..<22).map { $0 < 11 ? 15 : ($0 < 21 ? 7 : 0) }
    pretab = MPEG.pretab
  }

  init(short bands: [Int]) {
    count = 39
    var start = [Int]()
    var end = [Int]()
    for band in 0..<13 {
      let width = bands[band + 1] - bands[band]
      for w in 0..<3 {
        start.append(bands[band] * 3 + w * width)
        end.append(bands[band] * 3 + (w + 1) * width)
      }
    }
    self.start = start
    self.end = end
    limit = (0..<39).map { $0 < 18 ? 15 : ($0 < 36 ? 7 : 0) }
    pretab = Array(repeating: 0, count: 39)
  }
}

/// Quantization noise relative to the allowed noise, summed over bands.
private struct Distortion {
  var overCount = 0
  var overNoise: Float = 0
  var maxNoise: Float = -.infinity

  func isBetter(than other: Distortion) -> Bool {
    if overCount == 0 && other.overCount == 0 {
      return maxNoise < other.maxNoise
    }
    if overNoise != other.overNoise {
      return overNoise < other.overNoise
    }
    return maxNoise < other.maxNoise
  }
}

/// Per-sample-rate quantizer with reusable scratch buffers.
struct Quantizer {
  static let maxQuantized: Int32 = 8206

  let regions: RegionLayout
  private let longLayout: BandLayout
  private let shortLayout: BandLayout

  /// Number of outer-loop iterations (noise shaping effort).
  private let iterations: Int
  /// Whether to search for the best big-values region split.
  private let searchRegions: Bool

  /// |x|^(3/4), then |x|, for the granule being quantized, then vector scratch.
  private var floats = [Float](repeating: 0, count: 576 * 6)
  private var ix = [Int32](repeating: 0, count: 576)

  /// `floor(v)` for `0 <= v < 2^22`, without the range checks of `Int32(_:)`.
  @inline(__always)
  static func floor(_ v: Float) -> Int32 {
    // Adding 2^23 leaves the value rounded to an integer in the low mantissa bits.
    let rounded = Int32(bitPattern: (v + 8_388_608).bitPattern) - 0x4B00_0000
    return Float(rounded) > v ? rounded - 1 : rounded
  }

  /// Whether scalefactors use the MPEG-2 coding (`scalefac_compress` with nine bits).
  private let lsf: Bool
  /// Whether granules may use pre-emphasis. Off for an intensity-stereo right channel,
  /// whose scalefactors carry intensity positions instead.
  var allowsPreflag = true

  init(format: StreamFormat, quality: Int) {
    regions = RegionLayout(format: format)
    longLayout = BandLayout(long: format.longBands)
    shortLayout = BandLayout(short: format.shortBands)
    lsf = !format.isMPEG1
    switch quality {
    case 0...2: iterations = 40
    case 3...5: iterations = 24
    case 6...7: iterations = 10
    default: iterations = 0
    }
    searchRegions = quality <= 5
  }

  /// Quantizes one granule within `maxBits` (part 2 + part 3).
  mutating func quantize(
    spectrum: UnsafePointer<Float>,
    blockType: BlockType,
    allowedNoise: [Float],
    maxBits: Int
  ) -> GranuleInfo {
    let layout = blockType == .short ? shortLayout : longLayout
    let regions = self.regions
    let lsf = self.lsf
    let iterations = self.iterations
    let searchRegions = self.searchRegions
    return floats.withUnsafeMutableBufferPointer { floats in
      ix.withUnsafeMutableBufferPointer { ix in
        var work = GranuleQuantization(
          xr34: floats.baseAddress!,
          absXR: floats.baseAddress! + 576,
          scratch: floats.baseAddress! + 1152,
          ix: ix.baseAddress!,
          layout: layout,
          regions: regions,
          lsf: lsf,
          allowsPreflag: allowsPreflag,
          allowedNoise: allowedNoise
        )
        return work.run(
          spectrum: spectrum,
          blockType: blockType,
          maxBits: maxBits,
          iterations: iterations,
          searchRegions: searchRegions
        )
      }
    }
  }
}

extension Quantizer {
  /// Quantizes one granule as coarsely as the allowed noise permits, ignoring any bit
  /// budget. Returns `nil` if the result does not fit in a granule (4095 bits).
  mutating func quantizeTransparent(
    spectrum: UnsafePointer<Float>,
    blockType: BlockType,
    allowedNoise: [Float]
  ) -> GranuleInfo? {
    let layout = blockType == .short ? shortLayout : longLayout
    let regions = self.regions
    let lsf = self.lsf
    let searchRegions = self.searchRegions
    return floats.withUnsafeMutableBufferPointer { floats in
      ix.withUnsafeMutableBufferPointer { ix in
        var work = GranuleQuantization(
          xr34: floats.baseAddress!,
          absXR: floats.baseAddress! + 576,
          scratch: floats.baseAddress! + 1152,
          ix: ix.baseAddress!,
          layout: layout,
          regions: regions,
          lsf: lsf,
          allowsPreflag: allowsPreflag,
          allowedNoise: allowedNoise
        )
        return work.runTransparent(spectrum: spectrum, blockType: blockType, searchRegions: searchRegions)
      }
    }
  }
}

/// The working state of one granule's quantization, over borrowed scratch buffers.
private struct GranuleQuantization {
  let xr34: UnsafeMutablePointer<Float>
  let absXR: UnsafeMutablePointer<Float>
  /// Four 576-line scratch vectors.
  let scratch: UnsafeMutablePointer<Float>
  let ix: UnsafeMutablePointer<Int32>
  let layout: BandLayout
  let regions: RegionLayout
  let lsf: Bool
  let allowsPreflag: Bool
  let allowedNoise: [Float]
  let huffman = HuffmanTables.flat
  let tables = QuantTables.shared

  /// Noise per band for the most recent ``distortion(_:)`` call.
  var noise: [Float]
  /// Lines past this index are zero.
  var lastLine = 0
  /// Per band, the lowest step exponent that keeps its peak below
  /// ``Quantizer/maxQuantized``, or `Int.min` for a silent band.
  var peakExponent: [Int] = []

  init(
    xr34: UnsafeMutablePointer<Float>,
    absXR: UnsafeMutablePointer<Float>,
    scratch: UnsafeMutablePointer<Float>,
    ix: UnsafeMutablePointer<Int32>,
    layout: BandLayout,
    regions: RegionLayout,
    lsf: Bool,
    allowsPreflag: Bool,
    allowedNoise: [Float]
  ) {
    self.xr34 = xr34
    self.absXR = absXR
    self.scratch = scratch
    self.ix = ix
    self.layout = layout
    self.regions = regions
    self.lsf = lsf
    self.allowsPreflag = allowsPreflag
    self.allowedNoise = allowedNoise
    self.noise = [Float](repeating: 0, count: layout.count)
  }

  mutating func run(
    spectrum: UnsafePointer<Float>,
    blockType: BlockType,
    maxBits: Int,
    iterations: Int,
    searchRegions: Bool
  ) -> GranuleInfo {
    var info = GranuleInfo()
    info.blockType = blockType
    info.scalefactors = [Int](repeating: 0, count: layout.count)

    var peak: Float = 0
    for i in 0..<576 {
      let a = abs(spectrum[i])
      absXR[i] = a
      let p = (a * a.squareRoot()).squareRoot()
      xr34[i] = p
      if p > 1e-9 { lastLine = i + 1 }
      peak = max(peak, p)
    }

    let budget = min(maxBits, 4095)
    if peak <= 1e-9 || budget <= 0 {
      ix.update(repeating: 0, count: 576)
      info.globalGain = 210
      info.part23Length = countBits(&info)
      info.quantized = Array(UnsafeBufferPointer(start: ix, count: 576))
      return info
    }

    findPeakExponents()
    info.globalGain = minimumGain(info)
    searchGain(&info, budget: budget, from: info.globalGain, coarse: true)

    var bestInfo = info
    var best = distortion(info)

    if iterations > 0 && best.overCount > 0 {
      var current = info
      for _ in 0..<iterations {
        // Amplify every band whose noise exceeds the allowed noise. `noise` holds the
        // distortion of `current`.
        var amplified = false
        var exceeded = false
        var allAmplified = true
        for band in 0..<layout.count where layout.limit[band] > 0 {
          if noise[band] > allowedNoise[band] {
            current.scalefactors[band] += 1
            amplified = true
            if current.scalefactors[band] > layout.limit[band] { exceeded = true }
          }
          if current.scalefactors[band] == 0 { allAmplified = false }
        }
        guard amplified, !allAmplified else { break }
        if exceeded {
          guard current.scalefacScale == 0 else { break }
          current.scalefacScale = 1
          for band in 0..<layout.count {
            current.scalefactors[band] = (current.scalefactors[band] + 1) >> 1
          }
        }
        current.part2Length = part2Bits(&current)
        guard current.part2Length < budget else { break }

        let start = max(current.globalGain, minimumGain(current))
        guard searchGain(&current, budget: budget, from: start, coarse: false) else { break }
        let result = distortion(current)
        if result.isBetter(than: best) {
          best = result
          bestInfo = current
        }
        if result.overCount == 0 { break }
      }
    }

    info = bestInfo
    quantizeAll(info)
    tryPreflag(&info)
    info.part2Length = part2Bits(&info)
    var huffmanBits = countBits(&info)
    if searchRegions && info.blockType == .normal {
      huffmanBits = optimizeRegions(&info, total: huffmanBits)
    }
    info.part23Length = info.part2Length + huffmanBits
    info.quantized = Array(UnsafeBufferPointer(start: ix, count: 576))
    return info
  }

  /// Picks, for every band, the coarsest step whose noise stays under the allowed noise,
  /// then expresses those steps with a global gain and scalefactors.
  mutating func runTransparent(spectrum: UnsafePointer<Float>, blockType: BlockType, searchRegions: Bool) -> GranuleInfo? {
    var peak: Float = 0
    for i in 0..<576 {
      let a = abs(spectrum[i])
      absXR[i] = a
      let p = (a * a.squareRoot()).squareRoot()
      xr34[i] = p
      if p > 1e-9 { lastLine = i + 1 }
      peak = max(peak, p)
    }
    var base = GranuleInfo()
    base.blockType = blockType
    base.scalefactors = [Int](repeating: 0, count: layout.count)
    guard peak > 1e-9 else {
      ix.update(repeating: 0, count: 576)
      base.globalGain = 210
      base.part23Length = countBits(&base)
      base.quantized = Array(UnsafeBufferPointer(start: ix, count: 576))
      return base
    }

    // Required step exponent per band; `nil` where the band may be dropped entirely.
    var required = [Int?](repeating: nil, count: layout.count)
    var floor = [Int](repeating: Int.min, count: layout.count)
    for band in 0..<layout.count {
      let start = layout.start[band]
      let end = layout.end[band]
      var m: Float = 0
      var energy: Float = 0
      for i in start..<end {
        m = max(m, xr34[i])
        energy += absXR[i] * absXR[i]
      }
      guard m > 1e-9, energy > allowedNoise[band] else { continue }
      floor[band] = Int((log2(m / 8206) / 0.1875).rounded(.up)) + 1
    }
    #if canImport(Accelerate)
    searchRequired(floor, into: &required)
    #else
    for band in 0..<layout.count where floor[band] != Int.min {
      var low = floor[band]
      var high = low + 256
      if bandNoise(band, exponent: low) > allowedNoise[band] {
        required[band] = low
        continue
      }
      while high - low > 1 {
        let mid = (low + high) / 2
        if bandNoise(band, exponent: mid) <= allowedNoise[band] { low = mid } else { high = mid }
      }
      required[band] = low
    }
    #endif

    var best: GranuleInfo?
    var bestBits = Int.max
    for scale in 0...1 {
      let shift = scale == 1 ? 4 : 2
      var gain = Int.min
      var ceiling = Int.max
      for band in 0..<layout.count {
        guard let e = required[band] else { continue }
        gain = max(gain, e)
        ceiling = min(ceiling, e + shift * layout.limit[band])
      }
      gain = min(max(min(gain, ceiling) + 210, 0), 255)
      var info = base
      info.scalefacScale = scale
      info.globalGain = gain
      for band in 0..<layout.count {
        guard let e = required[band] else { continue }
        var sf = min(max((gain - 210 - e + shift - 1) / shift, 0), layout.limit[band])
        while sf > 0 && gain - 210 - shift * sf < floor[band] { sf -= 1 }
        info.scalefactors[band] = sf
      }
      // A band that would still overflow forces a coarser global gain.
      while !quantizeAll(info) && info.globalGain < 255 { info.globalGain += 1 }
      tryPreflag(&info)
      info.part2Length = part2Bits(&info)
      var huffmanBits = countBits(&info)
      if searchRegions && info.blockType == .normal {
        huffmanBits = optimizeRegions(&info, total: huffmanBits)
      }
      info.part23Length = info.part2Length + huffmanBits
      if info.part23Length < bestBits {
        bestBits = info.part23Length
        info.quantized = Array(UnsafeBufferPointer(start: ix, count: 576))
        best = info
      }
    }
    guard bestBits <= 4095 else { return nil }
    return best
  }

  /// Quantization noise of one band at step exponent `e`.
  private func bandNoise(_ band: Int, exponent e: Int) -> Float {
    let inverse = tables.inverseStep(e)
    let scale = tables.step(e)
    let threshold = tables.roundingThreshold
    let pow43 = tables.pow43
    var sum: Float = 0
    for i in layout.start[band]..<layout.end[band] {
      let v = min(xr34[i] * inverse, 8206)
      var q = Int(Quantizer.floor(v))
      if v - Float(q) >= threshold[q] { q += 1 }
      let d = absXR[i] - pow43[q] * scale
      sum += d * d
    }
    return sum
  }

  #if canImport(Accelerate)
  /// The bisection of ``runTransparent(spectrum:blockType:searchRegions:)`` for all bands
  /// at once: each round measures every unfinished band's noise in one vector pass.
  private func searchRequired(_ floor: [Int], into required: inout [Int?]) {
    var low = floor
    var high = floor.map { $0 &+ 256 }
    var probe = floor
    var active = floor.map { $0 != Int.min }
    var measured = [Float](repeating: 0, count: layout.count)
    var first = true
    while active.contains(true) {
      if !first {
        for band in 0..<layout.count where active[band] { probe[band] = (low[band] + high[band]) / 2 }
      }
      bandNoises(exponents: probe, active: active, into: &measured)
      for band in 0..<layout.count where active[band] {
        if first {
          if measured[band] > allowedNoise[band] {
            required[band] = low[band]
            active[band] = false
          }
        } else if measured[band] <= allowedNoise[band] {
          low[band] = probe[band]
        } else {
          high[band] = probe[band]
        }
        if active[band] && high[band] - low[band] <= 1 {
          required[band] = low[band]
          active[band] = false
        }
      }
      first = false
    }
  }

  /// ``bandNoise(_:exponent:)`` for every active band, with identical results.
  private func bandNoises(exponents: [Int], active: [Bool], into noise: inout [Float]) {
    let inverse = scratch
    let scale = scratch + 576
    let v = scratch + 1152
    let f = scratch + 1728
    var n = 0
    for band in 0..<layout.count {
      let start = layout.start[band]
      let width = vDSP_Length(layout.end[band] - start)
      var i: Float = 0
      var s: Float = 0
      if active[band] {
        i = tables.inverseStep(exponents[band])
        s = tables.step(exponents[band])
        n = layout.end[band]
      }
      vDSP_vfill(&i, inverse + start, 1, width)
      vDSP_vfill(&s, scale + start, 1, width)
    }
    let count = vDSP_Length(n)
    var limit: Float = 8206
    var zero: Float = 0
    var half: Float = 0.5
    vDSP_vmul(xr34, 1, inverse, 1, v, 1, count)
    vDSP_vclip(v, 1, &zero, &limit, v, 1, count)
    // q = floor(v), plus one where the remainder reaches the rounding threshold.
    vDSP_vfrac(v, 1, f, 1, count)
    vDSP_vsub(f, 1, v, 1, v, 1, count)
    vDSP_vindex(tables.roundingThreshold, v, 1, inverse, 1, count)
    vDSP_vsub(inverse, 1, f, 1, f, 1, count)
    vDSP_vlim(f, 1, &zero, &half, f, 1, count)
    vDSP_vsadd(f, 1, &half, f, 1, count)
    vDSP_vadd(f, 1, v, 1, v, 1, count)
    // d = |x| - q^(4/3) · step, then d² summed in line order per band.
    vDSP_vindex(tables.pow43, v, 1, f, 1, count)
    vDSP_vmul(f, 1, scale, 1, f, 1, count)
    vDSP_vsub(f, 1, absXR, 1, f, 1, count)
    vDSP_vsq(f, 1, f, 1, count)
    for band in 0..<layout.count where active[band] {
      var sum: Float = 0
      for i in layout.start[band]..<layout.end[band] { sum += f[i] }
      noise[band] = sum
    }
  }
  #endif

  // MARK: - Gain search

  /// Quantizer step exponent for a band, in units of 2^(1/4).
  @inline(__always)
  func stepExponent(_ info: GranuleInfo, band: Int) -> Int {
    let shift = info.scalefacScale == 1 ? 4 : 2
    let pre = info.preflag == 1 ? layout.pretab[band] : 0
    return info.globalGain - 210 - shift * (info.scalefactors[band] + pre)
  }

  /// Fills ``peakExponent`` from `xr34`.
  mutating func findPeakExponents() {
    peakExponent = (0..<layout.count).map { band in
      var m: Float = 0
      for i in layout.start[band]..<layout.end[band] { m = max(m, xr34[i]) }
      guard m > 1e-9 else { return Int.min }
      // m * 2^(-3/16 · e) must stay below 8206 after rounding.
      return Int((log2(m / 8206) / 0.1875).rounded(.up)) + 1
    }
  }

  /// Lowest global gain at which no value exceeds ``Quantizer/maxQuantized``.
  func minimumGain(_ info: GranuleInfo) -> Int {
    var gain = 0
    var probe = info
    probe.globalGain = 210
    for band in 0..<layout.count where peakExponent[band] != Int.min {
      gain = max(gain, peakExponent[band] - stepExponent(probe, band: band) + 210)
    }
    return min(max(gain, 0), 255)
  }

  /// Finds the smallest global gain from `start` whose bit count fits `budget`, leaving
  /// `ix` quantized at that gain. Returns `false` if nothing fits.
  @discardableResult
  mutating func searchGain(_ info: inout GranuleInfo, budget: Int, from start: Int, coarse: Bool) -> Bool {
    let huffBudget = budget - info.part2Length
    guard huffBudget >= 0 else { return false }

    func fits(_ gain: Int) -> Bool {
      info.globalGain = gain
      guard quantizeAll(info) else { return false }
      return countBits(&info) <= huffBudget
    }

    if fits(start) { return true }
    // Gallop upward, then bisect.
    var low = start
    var step = coarse ? 16 : 1
    var high = min(start + step, 255)
    while !fits(high) {
      if high == 255 { return false }
      low = high
      step *= 2
      high = min(high + step, 255)
    }
    var highFits = true
    while high - low > 1 {
      let mid = (low + high) / 2
      if fits(mid) {
        high = mid
        highFits = true
      } else {
        low = mid
        highFits = false
      }
    }
    if !highFits { _ = fits(high) }
    return true
  }

  /// Quantizes all bands into `ix`. Returns `false` if any value overflows.
  @discardableResult
  func quantizeAll(_ info: GranuleInfo) -> Bool {
    #if canImport(Accelerate)
    if quantizeAllVector(info) { return true }
    #else
    if quantizeAllSIMD(info) { return true }
    #endif
    var ok = true
    let threshold = tables.roundingThreshold
    for band in 0..<layout.count {
      let start = layout.start[band]
      let end = layout.end[band]
      if start >= lastLine {
        for i in start..<end { ix[i] = 0 }
        continue
      }
      let step = tables.inverseStep(stepExponent(info, band: band))
      for i in start..<end {
        let v = xr34[i] * step
        guard v < 8206 else {
          ok = false
          ix[i] = Quantizer.maxQuantized
          continue
        }
        var q = Quantizer.floor(v)
        if v - Float(q) >= threshold[Int(q)] { q += 1 }
        ix[i] = q
      }
    }
    return ok
  }

  #if !canImport(Accelerate)
  /// ``quantizeAll(_:)`` eight lines at a time with SIMD types, producing identical
  /// values. Returns `false`, leaving `ix` unspecified, if any value overflows.
  private func quantizeAllSIMD(_ info: GranuleInfo) -> Bool {
    let steps = scratch
    // Lines up to the end of the band holding `lastLine`; the rest quantize to zero.
    var n = 0
    for band in 0..<layout.count {
      let start = layout.start[band]
      guard start < lastLine else { break }
      let step = SIMD8<Float>(repeating: tables.inverseStep(stepExponent(info, band: band)))
      n = layout.end[band]
      // Fill eight at a time; a store that runs past the band is overwritten by the next.
      var i = start
      while i < n {
        UnsafeMutableRawPointer(steps + i).storeBytes(of: step, as: SIMD8<Float>.self)
        i += 8
      }
    }
    let vectorEnd = (n + 7) & ~7
    (steps + n).update(repeating: 0, count: vectorEnd - n)
    let threshold = tables.roundingThreshold
    let zeroThreshold = threshold[0]
    let limit = SIMD8<Float>(repeating: 8206)
    let magic = SIMD8<Float>(repeating: 8_388_608)
    let one = SIMD8<Float>(repeating: 1)
    var i = 0
    while i < vectorEnd {
      let x = UnsafeRawPointer(xr34 + i).loadUnaligned(as: SIMD8<Float>.self)
      let s = UnsafeRawPointer(steps + i).loadUnaligned(as: SIMD8<Float>.self)
      let v = x * s
      if any(v .>= limit) { return false }
      // floor(v) as in ``Quantizer/floor(_:)``, then one more where the remainder reaches
      // the rounding threshold.
      var q = unsafeBitCast(v + magic, to: SIMD8<Int32>.self) &- 0x4B00_0000
      q.replace(with: q &- 1, where: SIMD8<Float>(q) .> v)
      let remainder = v - SIMD8<Float>(q)
      var t = SIMD8<Float>(repeating: zeroThreshold)
      if any(v .>= one) {
        for lane in 0..<8 { t[lane] = threshold[Int(q[lane])] }
      }
      q.replace(with: q &+ 1, where: remainder .>= t)
      UnsafeMutableRawPointer(ix + i).storeBytes(of: q, as: SIMD8<Int32>.self)
      i += 8
    }
    (ix + vectorEnd).update(repeating: 0, count: 576 - vectorEnd)
    return true
  }
  #endif

  #if canImport(Accelerate)
  /// ``quantizeAll(_:)`` with vDSP, producing identical values. Returns `false`, leaving
  /// `ix` unspecified, if any value overflows.
  private func quantizeAllVector(_ info: GranuleInfo) -> Bool {
    let steps = scratch
    let v = scratch + 576
    let f = scratch + 1152
    let t = scratch + 1728
    // Lines up to the end of the band holding `lastLine`; the rest quantize to zero.
    var n = 0
    for band in 0..<layout.count {
      let start = layout.start[band]
      guard start < lastLine else { break }
      var step = tables.inverseStep(stepExponent(info, band: band))
      n = layout.end[band]
      vDSP_vfill(&step, steps + start, 1, vDSP_Length(n - start))
    }
    let count = vDSP_Length(n)
    if n > 0 {
      vDSP_vmul(xr34, 1, steps, 1, v, 1, count)
      var peak: Float = 0
      vDSP_maxv(v, 1, &peak, count)
      guard peak < 8206 else { return false }
      // q = floor(v), plus one where the remainder reaches the rounding threshold.
      vDSP_vfix32(v, 1, ix, 1, count)
      vDSP_vflt32(ix, 1, f, 1, count)
      vDSP_vindex(tables.roundingThreshold, f, 1, t, 1, count)
      vDSP_vsub(f, 1, v, 1, v, 1, count)
      vDSP_vsub(t, 1, v, 1, v, 1, count)
      var zero: Float = 0
      var half: Float = 0.5
      vDSP_vlim(v, 1, &zero, &half, v, 1, count)
      vDSP_vsadd(v, 1, &half, v, 1, count)
      vDSP_vadd(f, 1, v, 1, v, 1, count)
      vDSP_vfix32(v, 1, ix, 1, count)
    }
    (ix + n).update(repeating: 0, count: 576 - n)
    return true
  }
  #endif

  // MARK: - Distortion

  /// Measures noise per band (stored in `noise`) for the quantization in `ix`.
  mutating func distortion(_ info: GranuleInfo) -> Distortion {
    var result = Distortion()
    let pow43 = tables.pow43
    for band in 0..<layout.count {
      let scale = tables.step(stepExponent(info, band: band))
      var sum: Float = 0
      for i in layout.start[band]..<layout.end[band] {
        let d = absXR[i] - pow43[Int(ix[i])] * scale
        sum += d * d
      }
      noise[band] = sum
      let ratio = 10 * log10(max(sum, 1e-30) / max(allowedNoise[band], 1e-30))
      result.maxNoise = max(result.maxNoise, ratio)
      if ratio > 0 {
        result.overCount += 1
        result.overNoise += ratio
      }
    }
    return result
  }

  // MARK: - Scalefactors

  /// Chooses `scalefac_compress` and returns the scalefactor bit count, or 4096 if the
  /// scalefactors can't be coded.
  func part2Bits(_ info: inout GranuleInfo) -> Int {
    if lsf { return lsfPart2Bits(&info) }
    var max1 = 0
    var max2 = 0
    let split = info.isShort ? 18 : 11
    for band in 0..<layout.count where layout.limit[band] > 0 {
      if band < split { max1 = max(max1, info.scalefactors[band]) } else { max2 = max(max2, info.scalefactors[band]) }
    }
    var bestIndex = 15
    var bestBits = Int.max
    for index in 0..<16 {
      let (slen1, slen2) = MPEG.slen[index]
      guard max1 < (1 << slen1) && max2 < (1 << slen2) else { continue }
      let bits = info.isShort ? 18 * (slen1 + slen2) : 11 * slen1 + 10 * slen2
      if bits < bestBits {
        bestBits = bits
        bestIndex = index
      }
    }
    info.scalefacCompress = bestIndex
    return bestBits == Int.max ? 4096 : bestBits
  }

  /// MPEG-2 scalefactor coding: picks the partition table and `slen` per group.
  private func lsfPart2Bits(_ info: inout GranuleInfo) -> Int {
    let kind = info.isShort ? 1 : 0
    var bestBits = Int.max
    for table in info.preflag == 1 ? [2] : [0, 1] {
      var slen = [0, 0, 0, 0]
      var bits = 0
      var entry = 0
      var fits = true
      for group in 0..<4 {
        let count = LSFScalefactors.groups[table][kind][group]
        var largest = 0
        for e in entry..<(entry + count) { largest = max(largest, info.scalefactors[e]) }
        entry += count
        while largest >= (1 << slen[group]) { slen[group] += 1 }
        if slen[group] > LSFScalefactors.maxSlen[table][group] { fits = false }
        bits += count * slen[group]
      }
      if fits && bits < bestBits {
        bestBits = bits
        info.scalefacCompress = LSFScalefactors.compress(table: table, slen: slen)
      }
    }
    return bestBits == Int.max ? 4096 : bestBits
  }

  /// Moves part of the high-band scalefactors into the pre-emphasis flag when that saves bits.
  func tryPreflag(_ info: inout GranuleInfo) {
    guard allowsPreflag, !info.isShort, info.preflag == 0 else { return }
    for band in 11..<21 where info.scalefactors[band] < layout.pretab[band] {
      return
    }
    var candidate = info
    for band in 11..<21 {
      candidate.scalefactors[band] -= layout.pretab[band]
    }
    candidate.preflag = 1
    var current = info
    if part2Bits(&candidate) < part2Bits(&current) {
      info = candidate
    }
  }

  // MARK: - Bit counting

  /// Sets the region layout and table selection from `ix`; returns the Huffman bit count.
  func countBits(_ info: inout GranuleInfo) -> Int {
    var i = min(576, (lastLine + 1) & ~1)
    while i > 1 && ix[i - 1] == 0 && ix[i - 2] == 0 { i -= 2 }
    var count1 = 0
    while i > 3 && ix[i - 1] <= 1 && ix[i - 2] <= 1 && ix[i - 3] <= 1 && ix[i - 4] <= 1 {
      i -= 4
      count1 += 1
    }
    info.count1 = count1
    info.bigValues = i / 2

    let quads = huffman.countQuadruples(ix, from: i, count: count1)
    info.count1TableSelect = quads.b < quads.a ? 1 : 0
    var bits = min(quads.a, quads.b)

    let bigEnd = i
    let longBands = regions.longBands
    if info.blockType == .normal {
      if bigEnd == 0 {
        info.region0Count = 0
        info.region1Count = 0
      } else {
        var bands = 0
        while longBands[bands] < bigEnd { bands += 1 }
        var r0 = MPEG.subdivision[bands].0
        while r0 > 0 && longBands[r0 + 1] > bigEnd { r0 -= 1 }
        var r1 = MPEG.subdivision[bands].1
        while r1 > 0 && longBands[r0 + r1 + 2] > bigEnd { r1 -= 1 }
        info.region0Count = r0
        info.region1Count = r1
      }
    } else {
      info.region0Count = 7
      info.region1Count = 0
      if regions.singleSwitchedTable {
        let t = huffman.chooseTable(ix, 0, bigEnd)
        info.tableSelect = [t.table, t.table, 0]
        return bits + t.bits
      }
    }
    let (a1, a2) = info.regionBoundaries(regions)
    let r1 = min(a1, bigEnd)
    let r2 = min(a2, bigEnd)
    let t0 = huffman.chooseTable(ix, 0, r1)
    let t1 = huffman.chooseTable(ix, r1, r2)
    let t2 = huffman.chooseTable(ix, r2, bigEnd)
    info.tableSelect = [t0.table, t1.table, t2.table]
    bits += t0.bits + t1.bits + t2.bits
    return bits
  }

  /// Searches all region splits for the fewest big-values bits; returns the Huffman bit count.
  func optimizeRegions(_ info: inout GranuleInfo, total: Int) -> Int {
    let bigEnd = info.bigValues * 2
    guard bigEnd > 0 else { return total }
    let longBands = regions.longBands
    let (a1, a2) = info.regionBoundaries(regions)
    let currentBig = huffman.count(ix, 0, min(a1, bigEnd), table: info.tableSelect[0])
      + huffman.count(ix, min(a1, bigEnd), min(a2, bigEnd), table: info.tableSelect[1])
      + huffman.count(ix, min(a2, bigEnd), bigEnd, table: info.tableSelect[2])
    let count1Bits = total - currentBig

    var bestBits = currentBig
    var best = (info.region0Count, info.region1Count, info.tableSelect)
    let costs = RegionCosts(ix, end: bigEnd, bands: longBands, tables: huffman)
    var r2Cost = [(table: Int, bits: Int)]()
    r2Cost.reserveCapacity(23)
    for boundary in 0..<23 {
      r2Cost.append(costs.chooseTable(from: boundary, to: 22))
    }
    for r0 in 0..<16 {
      let a1 = min(longBands[r0 + 1], bigEnd)
      let c0 = costs.chooseTable(from: 0, to: r0 + 1)
      if c0.bits >= bestBits { break }
      for r1 in 0..<8 where r0 + r1 + 2 <= 22 {
        let a2 = min(longBands[r0 + r1 + 2], bigEnd)
        let c1 = costs.chooseTable(from: r0 + 1, to: r0 + r1 + 2)
        let bits = c0.bits + c1.bits + r2Cost[r0 + r1 + 2].bits
        if bits < bestBits {
          bestBits = bits
          best = (r0, r1, [c0.table, c1.table, r2Cost[r0 + r1 + 2].table])
        }
        if a2 >= bigEnd { break }
      }
      if a1 >= bigEnd { break }
    }
    info.region0Count = best.0
    info.region1Count = best.1
    info.tableSelect = best.2
    return count1Bits + bestBits
  }
}

/// MPEG-2 scalefactor partitions (ISO/IEC 13818-3, 2.4.3.2), without intensity stereo.
enum LSFScalefactors {
  /// Scalefactors per group, `[table][long or short][group]`. Short-block counts are
  /// band × window entries.
  static let groups = [
    [[6, 5, 5, 5], [9, 9, 9, 9]],
    [[6, 5, 7, 3], [9, 9, 12, 6]],
    [[11, 10, 0, 0], [18, 18, 0, 0]],
  ]
  /// Largest `slen` each table can signal per group.
  static let maxSlen = [[4, 4, 3, 3], [4, 4, 3, 0], [3, 2, 0, 0]]

  /// The nine-bit `scalefac_compress` for a table and its `slen` values. Table 2 implies `preflag`.
  static func compress(table: Int, slen: [Int]) -> Int {
    switch table {
    case 0: return ((slen[0] * 5 + slen[1]) << 4) + (slen[2] << 2) + slen[3]
    case 1: return 400 + ((slen[0] * 5 + slen[1]) << 2) + slen[2]
    default: return 500 + slen[0] * 3 + slen[1]
    }
  }

  /// The table and `slen` values encoded by a `scalefac_compress`.
  static func decode(_ compress: Int) -> (table: Int, slen: [Int]) {
    if compress < 400 {
      return (0, [(compress >> 4) / 5, (compress >> 4) % 5, (compress & 15) >> 2, compress & 3])
    }
    if compress < 500 {
      let c = compress - 400
      return (1, [(c >> 2) / 5, (c >> 2) % 5, c & 3, 0])
    }
    let c = compress - 500
    return (2, [c / 3, c % 3, 0, 0])
  }
}

/// Precomputed quantization tables in permanently allocated memory.
struct QuantTables: @unchecked Sendable {
  /// q^(4/3) for q in 0...8207.
  let pow43: UnsafePointer<Float>
  /// Rounding thresholds that pick the reconstruction level closest in the linear domain:
  /// round `v` up when `v - floor(v)` is at least this value.
  let roundingThreshold: UnsafePointer<Float>
  private let inverseSteps: UnsafePointer<Float>
  private let steps: UnsafePointer<Float>
  private static let exponentOffset = 400

  static let shared = QuantTables()

  private init() {
    let count = Int(Quantizer.maxQuantized) + 2
    let pow43 = UnsafeMutablePointer<Float>.allocate(capacity: count)
    let threshold = UnsafeMutablePointer<Float>.allocate(capacity: count)
    for q in 0..<count {
      let lower = pow(Double(q), 4.0 / 3.0)
      let upper = pow(Double(q + 1), 4.0 / 3.0)
      pow43[q] = Float(lower)
      threshold[q] = Float(pow((lower + upper) / 2, 0.75) - Double(q))
    }
    let inverse = UnsafeMutablePointer<Float>.allocate(capacity: 512)
    let steps = UnsafeMutablePointer<Float>.allocate(capacity: 512)
    for i in 0..<512 {
      inverse[i] = Float(pow(2.0, -0.1875 * Double(i - Self.exponentOffset)))
      steps[i] = Float(pow(2.0, 0.25 * Double(i - Self.exponentOffset)))
    }
    self.pow43 = UnsafePointer(pow43)
    self.roundingThreshold = UnsafePointer(threshold)
    self.inverseSteps = UnsafePointer(inverse)
    self.steps = UnsafePointer(steps)
  }

  /// 2^(-3/16 · e): multiplies |x|^(3/4) to give the quantized value.
  @inline(__always)
  func inverseStep(_ e: Int) -> Float { inverseSteps[min(max(e + Self.exponentOffset, 0), 511)] }

  /// 2^(e/4): multiplies q^(4/3) to give the reconstructed value.
  @inline(__always)
  func step(_ e: Int) -> Float { steps[min(max(e + Self.exponentOffset, 0), 511)] }
}

// SwiftMP3
// Resampler.swift
//
// Streaming sample rate conversion for input at rates MP3 can't store, with a
// Kaiser-windowed sinc kernel.

import Foundation

/// Converts interleaved audio from one sample rate to another, a block at a time.
///
/// Output sample `j` sits at input time `j * inputRate / outputRate`, so the output has no
/// delay and ``finish(into:)`` brings the total to `ceil(inputFrames * outputRate / inputRate)`
/// frames. Gapless trimming in the encoder relies on both.
struct Resampler {
  let inputRate: Int
  let outputRate: Int
  let channels: Int

  /// Input samples per channel on each side of the kernel's center.
  private let halfWidth: Int
  /// The kernel at `table[i]` for `x = i / resolution` input samples from its center.
  private let table: [Float]
  private static let resolution = 512

  /// Input per channel, starting `halfWidth` samples of silence before the first sample.
  private var history: [[Float]]
  /// Index in `history` of input sample 0 of the next output's window position.
  private var discarded = 0
  private var inputFrames = 0
  /// Samples of an incomplete interleaved frame.
  private var partial: [Float] = []
  private var outputFrames = 0

  init(inputRate: Int, outputRate: Int, channels: Int) {
    self.inputRate = inputRate
    self.outputRate = outputRate
    self.channels = channels
    // Pass up to 95% of the lower Nyquist frequency; 16 zero crossings each side.
    let cutoff = 0.95 * min(1, Double(outputRate) / Double(inputRate))
    let crossings = 16.0
    let width = crossings / cutoff
    halfWidth = Int(width.rounded(.up))
    let beta = 8.0
    func besselI0(_ x: Double) -> Double {
      var sum = 1.0
      var term = 1.0
      for k in 1..<32 {
        term *= (x / (2 * Double(k))) * (x / (2 * Double(k)))
        sum += term
      }
      return sum
    }
    let count = halfWidth * Self.resolution + 2
    table = (0..<count).map { i in
      let x = Double(i) / Double(Self.resolution)
      guard x < width else { return 0 }
      let u = cutoff * x
      let sinc = u == 0 ? 1 : sin(.pi * u) / (.pi * u)
      let r = x / width
      return Float(cutoff * sinc * besselI0(beta * (1 - r * r).squareRoot()) / besselI0(beta))
    }
    history = Array(repeating: [Float](repeating: 0, count: halfWidth), count: channels)
  }

  /// Takes interleaved input and appends every output frame it completes to `output`.
  /// A trailing partial frame waits for the rest of its samples.
  mutating func process(_ input: UnsafeBufferPointer<Float>, into output: inout [Float]) {
    var index = 0
    while !partial.isEmpty && index < input.count {
      partial.append(input[index])
      index += 1
      if partial.count == channels {
        for ch in 0..<channels { history[ch].append(partial[ch]) }
        partial.removeAll(keepingCapacity: true)
        inputFrames += 1
      }
    }
    let frames = (input.count - index) / channels
    for ch in 0..<channels {
      history[ch].reserveCapacity(history[ch].count + frames)
      var i = index + ch
      for _ in 0..<frames {
        history[ch].append(input[i])
        i += channels
      }
    }
    partial.append(contentsOf: input[(index + frames * channels)...])
    inputFrames += frames
    produce(limit: nil, into: &output)
  }

  /// Ends the input and appends the remaining output. A trailing partial frame is
  /// completed with silence.
  mutating func finish(into output: inout [Float]) {
    if !partial.isEmpty {
      partial.append(contentsOf: repeatElement(0, count: channels - partial.count))
      for ch in 0..<channels { history[ch].append(partial[ch]) }
      partial.removeAll()
      inputFrames += 1
    }
    for ch in 0..<channels {
      history[ch].append(contentsOf: repeatElement(0, count: halfWidth + 1))
    }
    let total = (Int64(inputFrames) * Int64(outputRate) + Int64(inputRate) - 1) / Int64(inputRate)
    produce(limit: Int(total), into: &output)
  }

  private mutating func produce(limit: Int?, into output: inout [Float]) {
    let available = history[0].count
    let resolution = Float(Self.resolution)
    while limit.map({ outputFrames < $0 }) ?? true {
      // Center of the kernel, in input samples (exact, as a fraction of `outputRate`).
      let position = Int64(outputFrames) * Int64(inputRate)
      let whole = Int(position / Int64(outputRate))
      let fraction = Float(position % Int64(outputRate)) / Float(outputRate)
      // `history` index of input sample `whole`, and the window's last sample.
      let center = whole + halfWidth - discarded
      guard center + halfWidth + 1 < available else { break }
      for ch in 0..<channels {
        var sum: Float = 0
        history[ch].withUnsafeBufferPointer { x in
          table.withUnsafeBufferPointer { h in
            for k in -halfWidth...(halfWidth + 1) {
              let distance = abs(Float(k) - fraction) * resolution
              let index = Int(distance)
              guard index + 1 < h.count else { continue }
              let t = distance - Float(index)
              let weight = h[index] + (h[index + 1] - h[index]) * t
              sum += x[center + k] * weight
            }
          }
        }
        output.append(sum)
      }
      outputFrames += 1
    }
    // Drop input no later output can reach.
    let position = Int64(outputFrames) * Int64(inputRate)
    let next = Int(position / Int64(outputRate)) + halfWidth - discarded
    let drop = next - halfWidth
    if drop > 4096 {
      for ch in 0..<channels { history[ch].removeFirst(drop) }
      discarded += drop
    }
  }
}

// SwiftMP3
// Tables.swift
//
// Layer III constants from ISO/IEC 11172-3 (MPEG-1) and 13818-3 (MPEG-2 and 2.5).

enum MPEG {
  static let samplesPerGranule = 576
  static let subbands = 32

  /// `(slen1, slen2)` for each MPEG-1 `scalefac_compress` value.
  static let slen: [(Int, Int)] = [
    (0, 0), (0, 1), (0, 2), (0, 3), (3, 0), (1, 1), (1, 2), (1, 3),
    (2, 1), (2, 2), (2, 3), (3, 1), (3, 2), (3, 3), (4, 2), (4, 3),
  ]

  /// Pre-emphasis table applied to long-block scalefactors when `preflag` is set.
  static let pretab = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 3, 2, 0]

  /// Default `(region0_count, region1_count)` by number of bands in the big-values region.
  static let subdivision: [(Int, Int)] = [
    (0, 0), (0, 0), (0, 0), (0, 0), (0, 0), (0, 1), (1, 1), (1, 1),
    (1, 2), (2, 2), (2, 3), (2, 3), (3, 4), (3, 4), (3, 4), (4, 5),
    (4, 5), (4, 6), (5, 6), (5, 6), (5, 7), (6, 7), (6, 7),
  ]
}

/// MPEG audio version: sets the sample rates, bitrates, and frame layout.
enum MPEGVersion {
  case mpeg1
  case mpeg2
  case mpeg25

  /// Sample rates in Hz, indexed by `sampling_frequency`.
  var sampleRates: [Int] {
    switch self {
    case .mpeg1: return [44_100, 48_000, 32_000]
    case .mpeg2: return [22_050, 24_000, 16_000]
    case .mpeg25: return [11_025, 12_000, 8_000]
    }
  }

  /// Layer III bitrates in kbps, indexed by `bitrate_index`.
  var bitrates: [Int] {
    switch self {
    case .mpeg1: return [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    case .mpeg2, .mpeg25: return [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
    }
  }

  /// The two-bit version ID in the frame header.
  var headerBits: Int {
    switch self {
    case .mpeg1: return 0b11
    case .mpeg2: return 0b10
    case .mpeg25: return 0b00
    }
  }

  /// The version whose sample rates include `sampleRate`.
  init?(sampleRate: Int) {
    guard let version = [MPEGVersion.mpeg1, .mpeg2, .mpeg25].first(where: { $0.sampleRates.contains(sampleRate) }) else {
      return nil
    }
    self = version
  }

  /// Every supported sample rate.
  static let allSampleRates = [MPEGVersion.mpeg1, .mpeg2, .mpeg25].flatMap(\.sampleRates)
}

/// The fixed layout of a stream: version, sample rate, and channel count.
struct StreamFormat {
  let version: MPEGVersion
  let sampleRate: Int
  /// `sampling_frequency` in the frame header.
  let sampleRateIndex: Int
  let channels: Int
  /// Granules per frame: 2 for MPEG-1, 1 for MPEG-2 and 2.5.
  let granules: Int
  /// Side information bytes per frame.
  let sideInfoSize: Int
  /// Scalefactor band boundaries for long blocks (23 entries) and short blocks (14 entries).
  let longBands: [Int]
  let shortBands: [Int]

  init?(sampleRate: Int, channels: Int) {
    guard let version = MPEGVersion(sampleRate: sampleRate) else { return nil }
    self.version = version
    self.sampleRate = sampleRate
    self.channels = channels
    sampleRateIndex = version.sampleRates.firstIndex(of: sampleRate)!
    granules = version == .mpeg1 ? 2 : 1
    switch (version, channels) {
    case (.mpeg1, 1): sideInfoSize = 17
    case (.mpeg1, _): sideInfoSize = 32
    case (_, 1): sideInfoSize = 9
    default: sideInfoSize = 17
    }
    (longBands, shortBands) = Self.bands(sampleRate: sampleRate)
  }

  var isMPEG1: Bool { version == .mpeg1 }
  var samplesPerFrame: Int { granules * MPEG.samplesPerGranule }
  var bitrates: [Int] { version.bitrates }

  /// Returns the `bitrate_index` for a bitrate, or `nil` if the version doesn't have it.
  func bitrateIndex(for kbps: Int) -> Int? {
    guard kbps > 0 else { return nil }
    return bitrates.firstIndex(of: kbps)
  }

  /// Frame length in bytes, before padding, times the sample rate.
  func scaledFrameLength(bitrateIndex: Int) -> Int {
    samplesPerFrame / 8 * 1000 * bitrates[bitrateIndex]
  }

  /// Frame length in bytes for a bitrate index and padding bit.
  func frameLength(bitrateIndex: Int, padding: Bool = false) -> Int {
    scaledFrameLength(bitrateIndex: bitrateIndex) / sampleRate + (padding ? 1 : 0)
  }

  /// Bytes of a frame left for main data after the header, CRC, and side information.
  func mainDataSize(frameLength: Int, crc: Bool) -> Int {
    frameLength - 4 - (crc ? 2 : 0) - sideInfoSize
  }

  /// Largest `main_data_begin`, in bytes.
  var maxMainDataBegin: Int { isMPEG1 ? 511 : 255 }

  /// Scalefactor band boundaries (ISO/IEC 11172-3 Table B.8, 13818-3 Table B.2).
  private static func bands(sampleRate: Int) -> (long: [Int], short: [Int]) {
    switch sampleRate {
    case 48_000:
      return ([0, 4, 8, 12, 16, 20, 24, 30, 36, 42, 50, 60, 72, 88, 106, 128, 156, 190, 230, 276, 330, 384, 576],
              [0, 4, 8, 12, 16, 22, 28, 38, 50, 64, 80, 100, 126, 192])
    case 32_000:
      return ([0, 4, 8, 12, 16, 20, 24, 30, 36, 44, 54, 66, 82, 102, 126, 156, 194, 240, 296, 364, 448, 550, 576],
              [0, 4, 8, 12, 16, 22, 30, 42, 58, 78, 104, 138, 180, 192])
    case 22_050:
      return ([0, 6, 12, 18, 24, 30, 36, 44, 54, 66, 80, 96, 116, 140, 168, 200, 238, 284, 336, 396, 464, 522, 576],
              [0, 4, 8, 12, 18, 24, 32, 42, 56, 74, 100, 132, 174, 192])
    case 24_000:
      return ([0, 6, 12, 18, 24, 30, 36, 44, 54, 66, 80, 96, 114, 136, 162, 194, 232, 278, 332, 394, 464, 540, 576],
              [0, 4, 8, 12, 18, 26, 36, 48, 62, 80, 104, 136, 180, 192])
    case 16_000, 11_025, 12_000:
      return ([0, 6, 12, 18, 24, 30, 36, 44, 54, 66, 80, 96, 116, 140, 168, 200, 238, 284, 336, 396, 464, 522, 576],
              [0, 4, 8, 12, 18, 26, 36, 48, 62, 80, 104, 134, 174, 192])
    case 8_000:
      return ([0, 12, 24, 36, 48, 60, 72, 88, 108, 132, 160, 192, 232, 280, 336, 400, 476, 566, 568, 570, 572, 574, 576],
              [0, 8, 16, 24, 36, 52, 72, 96, 124, 160, 162, 164, 166, 192])
    default:
      return ([0, 4, 8, 12, 16, 20, 24, 30, 36, 44, 52, 62, 74, 90, 110, 134, 162, 196, 238, 288, 342, 418, 576],
              [0, 4, 8, 12, 16, 22, 30, 40, 52, 66, 84, 106, 136, 192])
    }
  }
}

/// MDCT window shape for one granule (`block_type`).
enum BlockType: Int {
  case normal = 0
  case start = 1
  case short = 2
  case stop = 3
}
