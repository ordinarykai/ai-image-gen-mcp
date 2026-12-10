// Allow the same pixel count as a 128 MiB, four-byte-per-pixel image.
const MAX_PIXELS = 32 * 1024 * 1024
const MAX_SCANS = 256
const BLOCK_EDGE = 8
const COEFFICIENTS = 64

class InvalidJpeg extends Error {}

function requireJpeg(valid: unknown): asserts valid {
  if (!valid) {
    throw new InvalidJpeg()
  }
}

interface HuffmanTable {
  readonly limits: Int32Array
  readonly offsets: Int32Array
  readonly symbols: Buffer
}

interface FrameComponent {
  readonly h: number
  readonly v: number
  readonly quantization: number
  readonly wide: number
  readonly high: number
  readonly approximation: Int8Array
  nonzero?: Uint32Array
}

interface Frame {
  readonly progressive: boolean
  readonly mcusWide: number
  readonly mcusHigh: number
  readonly components: Map<number, FrameComponent>
}

interface ScanComponent {
  readonly frame: FrameComponent
  readonly dc: HuffmanTable | undefined
  readonly ac: HuffmanTable | undefined
}

interface Scan {
  readonly progressive: boolean
  readonly first: number
  readonly last: number
  readonly highBit: number
  readonly lowBit: number
  readonly components: readonly ScanComponent[]
}

function quantizationTables(data: Buffer, tables: Set<number>): void {
  for (let offset = 0; offset < data.length; ) {
    const descriptor = data.readUInt8(offset)
    const precision = descriptor >> 4
    const id = descriptor & 15
    const bytes = precision + 1
    offset += 1
    requireJpeg(id < 4 && precision <= 1 && offset + COEFFICIENTS * bytes <= data.length)
    for (let index = 0; index < COEFFICIENTS; index += 1) {
      requireJpeg(data.readUIntBE(offset, bytes) > 0)
      offset += bytes
    }
    tables.add(id)
  }
}

function huffmanTable(counts: Buffer, symbols: Buffer): HuffmanTable {
  const limits = new Int32Array(16)
  const offsets = new Int32Array(16)
  let first = 0
  let used = 0
  for (const [index, count] of counts.entries()) {
    const next = first + count
    // A code made entirely of ones is reserved for padding before a marker.
    requireJpeg(next < 2 ** (index + 1))
    limits[index] = next - 1
    offsets[index] = used - first
    used += count
    first = next * 2
  }
  return { limits, offsets, symbols }
}

function huffmanTables(data: Buffer, tables: Map<number, HuffmanTable>): void {
  for (let offset = 0; offset < data.length; ) {
    const descriptor = data.readUInt8(offset)
    requireJpeg((descriptor & 0xec) === 0 && offset + 17 <= data.length)
    const counts = data.subarray(offset + 1, offset + 17)
    const total = counts.reduce((sum, count) => sum + count, 0)
    const end = offset + 17 + total
    requireJpeg(total > 0 && total <= 256 && end <= data.length)
    tables.set(descriptor, huffmanTable(counts, data.subarray(offset + 17, end)))
    offset = end
  }
}

function readFrame(data: Buffer, progressive: boolean): Frame {
  requireJpeg(data.length >= 9 && data[0] === 8)
  const height = data.readUInt16BE(1)
  const width = data.readUInt16BE(3)
  const count = data.readUInt8(5)
  requireJpeg(width > 0 && height > 0 && width * height <= MAX_PIXELS)
  requireJpeg(count >= 1 && count <= 4 && data.length === 6 + count * 3)
  const descriptors = new Map<number, { h: number; v: number; quantization: number }>()
  for (let offset = 6; offset < data.length; offset += 3) {
    const id = data.readUInt8(offset)
    const sampling = data.readUInt8(offset + 1)
    const h = sampling >> 4
    const v = sampling & 15
    const quantization = data.readUInt8(offset + 2)
    requireJpeg(!descriptors.has(id) && h >= 1 && h <= 4 && v >= 1 && v <= 4 && quantization < 4)
    descriptors.set(id, { h, v, quantization })
  }
  const horizontal = BLOCK_EDGE * Math.max(...Array.from(descriptors.values(), ({ h }) => h))
  const vertical = BLOCK_EDGE * Math.max(...Array.from(descriptors.values(), ({ v }) => v))
  const components = new Map<number, FrameComponent>()
  for (const [id, descriptor] of descriptors) {
    components.set(id, {
      ...descriptor,
      wide: Math.ceil((width * descriptor.h) / horizontal),
      high: Math.ceil((height * descriptor.v) / vertical),
      approximation: new Int8Array(COEFFICIENTS).fill(-1),
    })
  }
  return {
    progressive,
    components,
    mcusWide: Math.ceil(width / horizontal),
    mcusHigh: Math.ceil(height / vertical),
  }
}

function validateScanRange(scan: Scan): void {
  const { progressive, first, last, highBit, lowBit, components } = scan
  if (!progressive) {
    requireJpeg(first === 0 && last === 63 && highBit === 0 && lowBit === 0)
    return
  }
  if (first === 0) {
    requireJpeg(last === 0)
  } else {
    requireJpeg(first <= last && last < COEFFICIENTS && components.length === 1)
  }
  requireJpeg(lowBit <= 13 && (highBit === 0 || highBit === lowBit + 1))
}

function readScan(
  data: Buffer,
  frame: Frame,
  quantization: Set<number>,
  huffman: Map<number, HuffmanTable>
): Scan {
  requireJpeg(data.length >= 6)
  const count = data.readUInt8(0)
  requireJpeg(count >= 1 && count <= frame.components.size && data.length === 4 + count * 2)
  const components: ScanComponent[] = []
  const approximation = data.readUInt8(data.length - 1)
  const scan = {
    progressive: frame.progressive,
    first: data.readUInt8(data.length - 3),
    last: data.readUInt8(data.length - 2),
    highBit: approximation >> 4,
    lowBit: approximation & 15,
    components,
  }
  for (let index = 0; index < count; index += 1) {
    const component = frame.components.get(data.readUInt8(1 + index * 2))
    const tables = data.readUInt8(2 + index * 2)
    requireJpeg(component && quantization.has(component.quantization))
    requireJpeg(!components.some((item) => item.frame === component) && (tables & 0xcc) === 0)
    components.push({
      frame: component,
      dc: huffman.get(tables >> 4),
      ac: huffman.get(16 + (tables & 15)),
    })
  }
  validateScanRange(scan)
  for (const component of components) {
    registerScanComponent(scan, component)
  }
  return scan
}

function registerScanComponent(scan: Scan, component: ScanComponent): void {
  if (scan.first === 0 && scan.highBit === 0) {
    requireJpeg(component.dc)
  }
  if (scan.last > 0) {
    requireJpeg(component.ac)
  }
  const frame = component.frame
  if (scan.first > 0) {
    requireJpeg(frame.approximation[0] !== -1)
    // Refinement only needs to remember which coefficients are nonzero in each block.
    frame.nonzero ??= new Uint32Array(frame.wide * frame.high * 2)
  }
  const expected = scan.highBit === 0 ? -1 : scan.highBit
  for (let band = scan.first; band <= scan.last; band += 1) {
    requireJpeg(frame.approximation[band] === expected)
    frame.approximation[band] = scan.lowBit
  }
}

class ScanBits {
  private byte = 0
  private remaining = 0
  eobRun = 0

  constructor(
    private readonly bytes: Buffer,
    private offset: number
  ) {}

  read(count: number): number {
    let value = 0
    for (let index = 0; index < count; index += 1) {
      if (this.remaining === 0) {
        const byte = this.bytes[this.offset]
        requireJpeg(byte !== undefined)
        this.offset += 1
        if (byte === 0xff) {
          requireJpeg(this.bytes[this.offset] === 0)
          this.offset += 1
        }
        this.byte = byte
        this.remaining = 8
      }
      this.remaining -= 1
      value = (value << 1) | ((this.byte >> this.remaining) & 1)
    }
    return value
  }

  symbol(table: HuffmanTable | undefined): number {
    requireJpeg(table)
    let code = 0
    for (let index = 0; index < 16; index += 1) {
      code = (code << 1) | this.read(1)
      if (code <= (table.limits[index] ?? -1)) {
        return table.symbols.readUInt8(code + (table.offsets[index] ?? 0))
      }
    }
    throw new InvalidJpeg()
  }

  finish(): number {
    const padding = (1 << this.remaining) - 1
    requireJpeg(this.eobRun === 0 && (this.byte & padding) === padding)
    requireJpeg(this.bytes[this.offset] === 0xff)
    this.remaining = 0
    return this.offset
  }

  restart(expected: number): void {
    const marker = afterMarkerPrefix(this.bytes, this.finish())
    requireJpeg(this.bytes[marker] === 0xd0 + expected)
    this.offset = marker + 1
  }
}

function isNonzero(bits: Uint32Array, block: number, coefficient: number): boolean {
  return ((bits[block + (coefficient >>> 5)] ?? 0) & (1 << (coefficient & 31))) !== 0
}

function setNonzero(bits: Uint32Array, block: number, coefficient: number): void {
  const index = block + (coefficient >>> 5)
  bits[index] = (bits[index] ?? 0) | (1 << (coefficient & 31))
}

function firstAcScan(
  reader: ScanBits,
  scan: Scan,
  component: ScanComponent,
  blockOffset: number
): void {
  if (reader.eobRun > 0) {
    reader.eobRun -= 1
    return
  }
  for (let coefficient = Math.max(1, scan.first); coefficient <= scan.last; ) {
    const symbol = reader.symbol(component.ac)
    const run = symbol >> 4
    const magnitude = symbol & 15
    if (magnitude === 0 && run < 15) {
      requireJpeg(scan.progressive || run === 0)
      reader.eobRun = (1 << run) + reader.read(run) - 1
      return
    }
    coefficient += run
    requireJpeg(coefficient <= scan.last && magnitude <= 10)
    if (magnitude > 0) {
      reader.read(magnitude)
      if (component.frame.nonzero) {
        setNonzero(component.frame.nonzero, blockOffset, coefficient)
      }
    }
    coefficient += 1
  }
}

function skipRefinedCoefficients(
  reader: ScanBits,
  range: { first: number; last: number; zeros: number },
  nonzero: Uint32Array,
  blockOffset: number
): number {
  let zeros = range.zeros
  for (let coefficient = range.first; coefficient <= range.last; coefficient += 1) {
    if (isNonzero(nonzero, blockOffset, coefficient)) {
      reader.read(1)
    } else if (zeros === 0) {
      return coefficient
    } else {
      zeros -= 1
    }
  }
  return range.last + 1
}

function refineAcScan(
  reader: ScanBits,
  scan: Scan,
  component: ScanComponent,
  blockOffset: number
): void {
  const { nonzero } = component.frame
  requireJpeg(nonzero)
  let coefficient = scan.first
  while (reader.eobRun === 0 && coefficient <= scan.last) {
    const symbol = reader.symbol(component.ac)
    const zeros = symbol >> 4
    const magnitude = symbol & 15
    requireJpeg(magnitude <= 1)
    if (magnitude === 0 && zeros < 15) {
      reader.eobRun = (1 << zeros) + reader.read(zeros)
      break
    }
    reader.read(magnitude)
    coefficient = skipRefinedCoefficients(
      reader,
      { first: coefficient, last: scan.last, zeros },
      nonzero,
      blockOffset
    )
    requireJpeg(coefficient <= scan.last)
    if (magnitude === 1) {
      setNonzero(nonzero, blockOffset, coefficient)
    }
    coefficient += 1
  }
  if (reader.eobRun > 0) {
    skipRefinedCoefficients(
      reader,
      { first: coefficient, last: scan.last, zeros: COEFFICIENTS },
      nonzero,
      blockOffset
    )
    reader.eobRun -= 1
  }
}

function decodeBlock(reader: ScanBits, scan: Scan, component: ScanComponent, index: number): void {
  if (scan.first === 0) {
    const size = scan.highBit === 0 ? reader.symbol(component.dc) : 1
    requireJpeg(size <= 11)
    reader.read(size)
  }
  if (scan.last === 0) {
    return
  }
  if (scan.highBit > 0) {
    refineAcScan(reader, scan, component, index * 2)
  } else {
    firstAcScan(reader, scan, component, index * 2)
  }
}

function scanLayout(frame: Frame, scan: Scan): { count: number; blocks: number[] } {
  const interleaved = scan.components.length > 1
  const first = scan.components[0]?.frame
  requireJpeg(first)
  const count = interleaved ? frame.mcusWide * frame.mcusHigh : first.wide * first.high
  const blocks = scan.components.map(({ frame: item }) => (interleaved ? item.h * item.v : 1))
  requireJpeg(blocks.reduce((total, value) => total + value, 0) <= 10)
  return { count, blocks }
}

function decodeScan(
  reader: ScanBits,
  scan: Scan,
  layout: ReturnType<typeof scanLayout>,
  interval: number
): number {
  const { count, blocks } = layout
  for (let index = 0; index < count; index += 1) {
    if (interval > 0 && index > 0 && index % interval === 0) {
      reader.restart((index / interval - 1) % 8)
    }
    for (const [position, component] of scan.components.entries()) {
      const componentBlocks = blocks[position] ?? 0
      for (let block = 0; block < componentBlocks; block += 1) {
        decodeBlock(reader, scan, component, index)
      }
    }
  }
  return reader.finish()
}

function afterMarkerPrefix(bytes: Buffer, start: number): number {
  requireJpeg(bytes[start] === 0xff)
  let offset = start + 1
  while (bytes[offset] === 0xff) {
    offset += 1
  }
  return offset
}

class JpegSegments {
  private readonly quantization = new Set<number>()
  private readonly huffman = new Map<number, HuffmanTable>()
  private frame: Frame | undefined
  private scans = 0
  private interval = 0
  // At most four full-resolution components with eight passes over each coefficient.
  private remainingWork = 32 * MAX_PIXELS

  constructor(private readonly bytes: Buffer) {}

  finished(): boolean {
    const frame = this.frame
    return Boolean(
      frame && [...frame.components.values()].every((item) => item.approximation[0] !== -1)
    )
  }

  segment(marker: number, start: number, end: number): number {
    const data = this.bytes.subarray(start, end)
    switch (marker) {
      case 0xc0:
      case 0xc1:
      case 0xc2:
        requireJpeg(!this.frame)
        this.frame = readFrame(data, marker === 0xc2)
        break
      case 0xc4:
        requireJpeg(data.length > 0)
        huffmanTables(data, this.huffman)
        break
      case 0xdb:
        requireJpeg(data.length > 0)
        quantizationTables(data, this.quantization)
        break
      case 0xdd:
        requireJpeg(data.length === 2)
        this.interval = data.readUInt16BE(0)
        break
      case 0xda: {
        this.scans += 1
        requireJpeg(this.frame && this.scans <= MAX_SCANS)
        const scan = readScan(data, this.frame, this.quantization, this.huffman)
        const layout = scanLayout(this.frame, scan)
        const blocks = layout.blocks.reduce((total, value) => total + value, 0)
        this.remainingWork -= layout.count * blocks * (scan.last - scan.first + 1)
        requireJpeg(this.remainingWork >= 0)
        return decodeScan(new ScanBits(this.bytes, end), scan, layout, this.interval)
      }
      default:
        requireJpeg((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe)
    }
    return end
  }
}

/** Validate 8-bit Huffman JPEG scans without reconstructing or allocating pixel planes. */
export function validateJpeg(bytes: Buffer): boolean {
  try {
    const segments = new JpegSegments(bytes)
    for (let offset = 2; offset < bytes.length; ) {
      const markerOffset = afterMarkerPrefix(bytes, offset)
      const marker = bytes[markerOffset]
      const start = markerOffset + 1
      requireJpeg(marker !== undefined)
      if (marker === 0xd9) {
        return start === bytes.length && segments.finished()
      }
      requireJpeg(start + 2 <= bytes.length)
      const size = bytes.readUInt16BE(start)
      const end = start + size
      requireJpeg(size >= 2 && end <= bytes.length)
      offset = segments.segment(marker, start + 2, end)
    }
  } catch (error) {
    if (!(error instanceof InvalidJpeg)) {
      throw error
    }
  }
  return false
}
