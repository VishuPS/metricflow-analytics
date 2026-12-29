import { LIMITS } from "../types";
export const utf8 = (bytes: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (const value of bytes) c = crcTable[(c ^ value) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/** Bounded OOXML ZIP reader: no filesystem extraction, ZIP64, encryption or executable content. */
export async function unzipWorkbook(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer),
    view = new DataView(buffer);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (
      view.getUint32(i, true) === 0x06054b50 &&
      i + 22 + view.getUint16(i + 20, true) === bytes.length
    ) {
      end = i;
      break;
    }
  if (end < 0)
    throw new Error(
      "Invalid XLSX archive. Encrypted, old XLS and corrupted files are unsupported.",
    );
  const count = view.getUint16(end + 10, true),
    offset = view.getUint32(end + 16, true),
    size = view.getUint32(end + 12, true);
  if (
    view.getUint16(end + 4, true) ||
    view.getUint16(end + 6, true) ||
    count !== view.getUint16(end + 8, true) ||
    !count ||
    count > 512 ||
    offset + size !== end
  )
    throw new Error("Unsupported multipart, ZIP64 or excessive XLSX archive.");
  const entries: {
    name: string;
    start: number;
    compressed: number;
    original: number;
    method: number;
    crc: number;
  }[] = [];
  const names = new Set<string>();
  let cursor = offset,
    total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50)
      throw new Error("Corrupted XLSX directory.");
    const flags = view.getUint16(cursor + 8, true),
      method = view.getUint16(cursor + 10, true),
      compressed = view.getUint32(cursor + 20, true),
      original = view.getUint32(cursor + 24, true),
      n = view.getUint16(cursor + 28, true),
      extra = view.getUint16(cursor + 30, true),
      comment = view.getUint16(cursor + 32, true),
      local = view.getUint32(cursor + 42, true);
    if (cursor + 46 + n + extra + comment > end)
      throw new Error("Corrupted XLSX entry.");
    const name = utf8(bytes.subarray(cursor + 46, cursor + 46 + n));
    if (flags & 1)
      throw new Error(
        "Encrypted XLSX files are unsupported. Save an unencrypted copy.",
      );
    if (
      ![0, 8].includes(method) ||
      compressed === 0xffffffff ||
      original === 0xffffffff ||
      local === 0xffffffff ||
      view.getUint16(cursor + 34, true) !== 0
    )
      throw new Error("Unsupported XLSX compression or ZIP64.");
    if (
      name.includes("..") ||
      name.includes("\\") ||
      name.startsWith("/") ||
      name.includes("\0") ||
      names.has(name)
    )
      throw new Error("Unsafe or duplicate XLSX archive path.");
    names.add(name);
    total += original;
    if (
      total > LIMITS.zipBytes ||
      original > LIMITS.xmlBytes ||
      original / Math.max(1, compressed) > 200
    )
      throw new Error(
        "XLSX expanded content or compression ratio exceeds safety limits.",
      );
    if (
      local + 30 > offset ||
      view.getUint32(local, true) !== 0x04034b50 ||
      view.getUint16(local + 8, true) !== method ||
      view.getUint16(local + 6, true) & 1
    )
      throw new Error("Corrupted XLSX local entry.");
    const ln = view.getUint16(local + 26, true),
      le = view.getUint16(local + 28, true),
      start = local + 30 + ln + le;
    if (
      start + compressed > offset ||
      utf8(bytes.subarray(local + 30, local + 30 + ln)) !== name
    )
      throw new Error("Invalid XLSX local size or filename.");
    entries.push({
      name,
      start,
      compressed,
      original,
      method,
      crc: view.getUint32(cursor + 16, true),
    });
    cursor += 46 + n + extra + comment;
  }
  if (cursor !== end) throw new Error("Invalid XLSX directory size.");
  const ranges = [...entries].sort((a, b) => a.start - b.start);
  if (
    ranges.some(
      (entry, i) =>
        i > 0 && entry.start < ranges[i - 1].start + ranges[i - 1].compressed,
    )
  )
    throw new Error("Overlapping XLSX entries.");
  if (
    entries.some((e) =>
      /vbaProject|externalLinks|embeddings|activeX/i.test(e.name),
    )
  )
    throw new Error(
      "Macros, embedded objects and external workbook links are unsupported.",
    );
  const result = new Map<string, string>();
  let expanded = 0;
  for (const entry of entries) {
    if (
      !/^(\[Content_Types\]\.xml|xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/worksheets\/[^/]+\.xml)$/.test(
        entry.name,
      )
    )
      continue;
    const source = bytes.slice(entry.start, entry.start + entry.compressed);
    let data: Uint8Array;
    if (entry.method === 0) data = source;
    else {
      if (typeof DecompressionStream === "undefined")
        throw new Error(
          "This browser lacks secure XLSX decompression. Use current Chrome, Edge, Firefox or Safari, or export CSV.",
        );
      const reader = new Blob([source.buffer])
        .stream()
        .pipeThrough(new DecompressionStream("deflate-raw"))
        .getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          length += part.value.length;
          if (length > entry.original || length > LIMITS.xmlBytes)
            throw new Error("XLSX decompression exceeds declared size.");
          chunks.push(part.value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      data = new Uint8Array(length);
      let at = 0;
      for (const chunk of chunks) {
        data.set(chunk, at);
        at += chunk.length;
      }
    }
    expanded += data.length;
    if (
      data.length !== entry.original ||
      crc32(data) !== entry.crc ||
      expanded > LIMITS.zipBytes
    )
      throw new Error("XLSX integrity check failed.");
    result.set(entry.name, utf8(data));
  }
  if (
    !result.has("[Content_Types].xml") ||
    !result.has("xl/workbook.xml") ||
    !result.has("xl/_rels/workbook.xml.rels")
  )
    throw new Error("The ZIP file is not a supported XLSX workbook.");
  return result;
}
