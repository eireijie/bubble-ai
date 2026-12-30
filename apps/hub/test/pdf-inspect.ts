import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFContext, type PDFObject } from "pdf-lib";
import { inflateSync } from "node:zlib";

/**
 * What a saved PDF actually draws: each page's text (with where it was put), pictures and links, read
 * back from its content streams, so tests check the file and not what was asked for.
 */

export interface Drawn {
  text: string;
  x: number;
  y: number;
  /** the text's direction: 0 upright, 90 running up the page, ... */
  angle: number;
}

export interface PageContent {
  texts: Drawn[];
  text: string;
  images: number;
  links: string[];
  /** every drawing operator, for shapes */
  ops: string;
}

function streamText(s: PDFStream): string {
  if (s instanceof PDFRawStream) return Buffer.from(decodePDFRawStream(s).decode()).toString("latin1");
  const raw = Buffer.from((s as unknown as { getContents(): Uint8Array }).getContents());
  try {
    return inflateSync(raw).toString("latin1");
  } catch {
    return raw.toString("latin1");
  }
}

/** An embedded font's glyph numbers back to characters (its ToUnicode table). */
function cmap(context: PDFContext, font: PDFDict): Map<number, string> | null {
  const stream = font.lookup(PDFName.of("ToUnicode"));
  if (!stream) return null;
  const out = new Map<number, string>();
  const utf16 = (hex: string) => String.fromCharCode(...hex.match(/.{4}/g)!.map((h) => parseInt(h, 16)));
  for (const block of streamText(stream as PDFStream).matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const [, code, uni] of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) out.set(parseInt(code, 16), utf16(uni));
  return out;
}

export async function inspect(bytes: Uint8Array): Promise<PageContent[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const context = doc.context;
  const look = <T extends PDFObject>(o: PDFObject | undefined): T | undefined => (o instanceof PDFRef ? (context.lookup(o) as T) : (o as T | undefined));
  return doc.getPages().map((page) => {
    const content: PageContent = { texts: [], text: "", images: 0, links: [], ops: "" };
    const walk = (source: string, resources: PDFDict | undefined) => {
      content.ops += source + "\n";
      const fonts = look<PDFDict>(resources?.get(PDFName.of("Font")));
      const xobjects = look<PDFDict>(resources?.get(PDFName.of("XObject")));
      let table: Map<number, string> | null = null;
      let at = { x: 0, y: 0, angle: 0 };
      for (const m of source.matchAll(/\/([^\s/<>[\]()]+)\s+[\d.]+\s+Tf|(-?[\d.e-]+) (-?[\d.e-]+) -?[\d.e-]+ -?[\d.e-]+ (-?[\d.e-]+) (-?[\d.e-]+) Tm|<([0-9A-Fa-f]*)>\s*Tj|\/([^\s/<>[\]()]+)\s+Do/g)) {
        const [, font, a, b, e, f, hex, xobject] = m;
        if (font) {
          const dict = look<PDFDict>(fonts?.get(PDFName.of(font)));
          table = dict ? cmap(context, dict) : null;
        } else if (e !== undefined) at = { x: Math.round(Number(e) * 100) / 100, y: Math.round(Number(f) * 100) / 100, angle: Math.round((Math.atan2(Number(b), Number(a)) * 180) / Math.PI) };
        else if (hex !== undefined) {
          const text = table ? hex.match(/.{4}/g)!.map((h) => table!.get(parseInt(h, 16)) ?? "?").join("") : Buffer.from(hex, "hex").toString("latin1");
          content.texts.push({ text, ...at });
        } else {
          const x = look<PDFStream>(xobjects?.get(PDFName.of(xobject)));
          if (!x) continue;
          if (x.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) content.images++;
          else walk(streamText(x), look<PDFDict>(x.dict.get(PDFName.of("Resources"))));
        }
      }
    };
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => look<PDFStream>(r)!) : contents ? [contents as PDFStream] : [];
    walk(streams.map(streamText).join("\n"), page.node.Resources());
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const uri = look<PDFDict>(look<PDFDict>(ref)?.get(PDFName.of("A")))?.get(PDFName.of("URI"));
      if (uri) content.links.push(Buffer.from((uri as unknown as { asBytes(): Uint8Array }).asBytes()).toString("latin1"));
    }
    content.text = content.texts.map((t) => t.text).join(" ");
    return content;
  });
}
