import { afterEach, describe, expect, it, vi } from "vitest";
import { saveBlob } from "./save.ts";

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) % 256);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("saveBlob in the desktop app", () => {
  it("hands the name and exact bytes to the app, and reports saved", async () => {
    const saveFile = vi.fn(async () => "site files.zip");
    vi.stubGlobal("window", { wispDesktop: { saveFile } });
    const data = bytes(5000);
    expect(await saveBlob(new Blob([data]), "site files.zip")).toBe("saved");
    const [name, sent] = saveFile.mock.calls[0] as unknown as [string, ArrayBuffer];
    expect(name).toBe("site files.zip");
    expect(new Uint8Array(sent)).toEqual(data);
  });

  it("fails when the app couldn't write the file", async () => {
    vi.stubGlobal("window", { wispDesktop: { saveFile: async () => null } });
    await expect(saveBlob(new Blob(["x"]), "a.txt")).rejects.toThrow();
  });
});

describe("saveBlob in the Android app", () => {
  function bridge() {
    const chunks: string[] = [];
    const b = {
      saveBegin: vi.fn((_name: string, _mime: string) => "save-1"),
      saveChunk: vi.fn((_id: string, chunk: string) => (chunks.push(chunk), true)),
      saveEnd: vi.fn(),
      saveFailed: vi.fn(),
    };
    return { b, received: () => Buffer.concat(chunks.map((c) => Buffer.from(c, "base64"))) };
  }

  it("streams the bytes over the bridge in pieces and finishes the file", async () => {
    const { b, received } = bridge();
    vi.stubGlobal("WispAndroid", b);
    const data = bytes(2_000_000);
    expect(await saveBlob(new Blob([data], { type: "application/zip" }), "site files.zip")).toBe("saved");
    expect(b.saveBegin).toHaveBeenCalledWith("site files.zip", "application/zip");
    expect(b.saveChunk.mock.calls.length).toBeGreaterThan(1);
    // byte-for-byte, without a deep compare of two million entries (slow enough to time out in CI)
    expect(Buffer.compare(received(), Buffer.from(data))).toBe(0);
    expect(b.saveEnd).toHaveBeenCalledWith("save-1");
    expect(b.saveFailed).not.toHaveBeenCalled();
    // two megabytes of base64, one bridge chunk at a time; a loaded CI runner can take longer than the default 5s
  }, 20_000);

  it("drops a half-written file when a piece fails", async () => {
    const { b } = bridge();
    b.saveChunk.mockReturnValueOnce(false);
    vi.stubGlobal("WispAndroid", b);
    await expect(saveBlob(new Blob([bytes(10)]), "a.bin")).rejects.toThrow();
    expect(b.saveFailed).toHaveBeenCalledWith("save-1");
    expect(b.saveEnd).not.toHaveBeenCalled();
  });

  it("fails when Downloads can't be written", async () => {
    const { b } = bridge();
    b.saveBegin.mockReturnValueOnce("");
    vi.stubGlobal("WispAndroid", b);
    await expect(saveBlob(new Blob([bytes(10)]), "a.bin")).rejects.toThrow();
    expect(b.saveChunk).not.toHaveBeenCalled();
  });
});

describe("saveBlob in a browser", () => {
  it("clicks a download link named for the file, holding plain bytes", async () => {
    vi.useFakeTimers();
    const clicked: { href: string; download: string; type: string }[] = [];
    const made: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(Object.create(URL), { createObjectURL: (b: Blob) => (made.push(b), "blob:test/1"), revokeObjectURL: vi.fn() }));
    const body = { appendChild: vi.fn(), removeChild: vi.fn() };
    vi.stubGlobal("document", {
      body,
      createElement: () => {
        const a = { href: "", download: "", rel: "", click() { clicked.push({ href: a.href, download: a.download, type: made.at(-1)!.type }); }, remove: vi.fn() };
        return a;
      },
    });
    const data = bytes(64);
    expect(await saveBlob(new Blob([data], { type: "text/html" }), "Q4 report.md")).toBe("started");
    expect(clicked).toEqual([{ href: "blob:test/1", download: "Q4 report.md", type: "application/octet-stream" }]);
    expect(new Uint8Array(await made[0].arrayBuffer())).toEqual(data);
    expect(body.appendChild).toHaveBeenCalled();
  });
});
