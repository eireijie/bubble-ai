import { beforeEach, describe, expect, it, vi } from "vitest";
import { drive, upload } from "./driveApi.ts";
import { addUploads, dismiss, keepBoth, replace, uploads } from "./uploads.tsx";

vi.mock("./driveApi.ts", () => ({
  upload: vi.fn(),
  drive: { list: vi.fn() },
  tooBig: (f: { name: string; size: number }) => (f.size > 100 * 1024 * 1024 ? `${f.name} is over 100 MB.` : null),
}));

vi.mock("../../components/ui.tsx", () => ({ cx: () => "" }));

const file = (name: string, size = 3) => ({ name, size }) as File;
const settle = () => new Promise((r) => setTimeout(r, 0));
beforeEach(() => {
  for (const u of uploads()) dismiss(u.key);
  vi.mocked(upload).mockReset().mockResolvedValue({} as never);
});

describe("uploading", () => {
  it("turns a too-big file away without sending it", () => {
    addUploads("shared", [file("film.mov", 200 * 1024 * 1024)]);
    expect(uploads()[0]).toMatchObject({ state: "error", error: "film.mov is over 100 MB." });
    expect(upload).not.toHaveBeenCalled();
  });

  it("asks when the name is taken, then replaces or keeps both", async () => {
    vi.mocked(upload).mockRejectedValueOnce(Object.assign(new Error("there already"), { status: 409 }));
    addUploads("shared", [file("a.txt")]);
    await settle();
    expect(uploads()[0].state).toBe("exists");
    vi.mocked(drive.list).mockResolvedValue({ path: "shared", entries: [{ name: "a.txt" }] } as never);
    await keepBoth(uploads()[0]);
    expect(vi.mocked(upload).mock.calls.at(-1)).toMatchObject(["shared", expect.anything(), "a (2).txt", { replace: undefined }]);
    replace({ ...uploads()[0], name: "a.txt" });
    await settle();
    expect(vi.mocked(upload).mock.calls.at(-1)![3]).toMatchObject({ replace: true });
  });

  it("sends nothing when Keep both is stopped while it looks for a free name", async () => {
    vi.mocked(upload).mockRejectedValueOnce(Object.assign(new Error("there already"), { status: 409 }));
    addUploads("shared", [file("a.txt")]);
    await settle();
    let listed!: (v: never) => void;
    vi.mocked(drive.list).mockReturnValueOnce(new Promise((r) => { listed = r; }));
    const u = uploads()[0];
    const both = keepBoth(u);
    expect(uploads()[0].state).toBe("up");
    dismiss(u.key);
    listed({ path: "shared", entries: [{ name: "a.txt" }] } as never);
    await both;
    expect(upload).toHaveBeenCalledTimes(1);
    expect(uploads()).toEqual([]);
  });

  it("shows what went wrong", async () => {
    vi.mocked(upload).mockRejectedValueOnce(Object.assign(new Error("Couldn't reach Bubble AI."), { status: 0 }));
    addUploads("shared", [file("a.txt")]);
    await settle();
    expect(uploads()[0]).toMatchObject({ state: "error", error: "Couldn't reach Bubble AI." });
  });
});
