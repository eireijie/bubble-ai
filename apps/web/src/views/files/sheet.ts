/**
 * The first rows of a spreadsheet (.xlsx), for its small picture: the zip is opened here, only the
 * first sheet and the words it uses are read, and nothing in it (formulas, macros, links) ever runs.
 */

const u16 = (d: DataView, at: number) => d.getUint16(at, true);
const u32 = (d: DataView, at: number) => d.getUint32(at, true);

interface Part {
  name: string;
  method: number;
  size: number;
  at: number;
}

/** The files in a zip, from the list at its end. */
export function zipParts(bytes: Uint8Array): Part[] {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && u32(d, end) !== 0x06054b50) end--;
  if (end < 0) return [];
  const out: Part[] = [];
  let at = u32(d, end + 16);
  for (let n = u16(d, end + 10); n > 0 && at + 46 <= bytes.length && u32(d, at) === 0x02014b50; n--) {
    const nameSize = u16(d, at + 28);
    out.push({ name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameSize)), method: u16(d, at + 10), size: u32(d, at + 20), at: u32(d, at + 42) });
    at += 46 + nameSize + u16(d, at + 30) + u16(d, at + 32);
  }
  return out;
}

/** One file out of the zip as text, at most `max` characters: a small zip can hold something enormous. */
export async function zipText(bytes: Uint8Array, part: Part, max: number): Promise<string> {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (part.at + 30 > bytes.length || u32(d, part.at) !== 0x04034b50) return "";
  const from = part.at + 30 + u16(d, part.at + 26) + u16(d, part.at + 28);
  const raw = bytes.slice(from, from + part.size);
  if (part.method === 0) return new TextDecoder().decode(raw.subarray(0, max));
  if (part.method !== 8) return "";
  const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const words = new TextDecoder();
  let text = "";
  while (text.length < max) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += words.decode(value, { stream: true });
  }
  void reader.cancel().catch(() => {});
  return text.slice(0, max);
}

const plain = (s: string) => s.replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const words = (xml: string) => plain([...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(""));
/** "C12" → 2 */
const column = (ref: string) => [...ref.replace(/\d+$/, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** The first `rows` × `cols` cells of a sheet's XML. `strings` are the words its cells point at. */
export function sheetCells(xml: string, strings: string[], rows: number, cols: number): string[][] {
  const out: string[][] = [];
  for (const row of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)(?:<\/row>|$))/g)) {
    if (out.length >= rows) break;
    const line: string[] = [];
    for (const cell of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const at = column(/\br="([A-Z]+\d+)"/.exec(cell[1]!)?.[1] ?? "") >= 0 ? column(/\br="([A-Z]+\d+)"/.exec(cell[1]!)![1]!) : line.length;
      if (at >= cols) continue;
      const type = /\bt="(\w+)"/.exec(cell[1]!)?.[1];
      const value = /<v>([^<]*)<\/v>/.exec(cell[2] ?? "")?.[1] ?? "";
      while (line.length < at) line.push("");
      line[at] = type === "s" ? (strings[Number(value)] ?? "") : type === "inlineStr" ? words(cell[2] ?? "") : plain(value);
    }
    if (line.some(Boolean) || out.length) out.push(line);
  }
  return out;
}

export async function sheetHead(bytes: Uint8Array, rows = 7, cols = 4): Promise<string[][]> {
  const parts = zipParts(bytes);
  const sheets = parts.filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!sheets[0]) return [];
  const shared = parts.find((p) => /^xl\/sharedStrings\.xml$/i.test(p.name));
  const [xml, strings] = await Promise.all([zipText(bytes, sheets[0], 200_000), shared ? zipText(bytes, shared, 400_000) : ""]);
  return sheetCells(xml, [...strings.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => words(m[1]!)), rows, cols);
}
