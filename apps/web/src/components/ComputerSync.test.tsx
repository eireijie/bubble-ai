import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { api } from "../api.ts";
import type { ComputerInfo } from "../store.ts";
import { downloadFile, FilesPanel, sendFiles } from "./ComputerSync.tsx";
import { saveBlob } from "../save.ts";

vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), useEffect: vi.fn() }));
vi.mock("../api.ts", () => ({ api: vi.fn(), getToken: () => "token", ApiError: Error }));
vi.mock("../save.ts", () => ({ saveBlob: vi.fn() }));
vi.mock("./ui.tsx", () => ({ Button: ({ children }: any) => <button>{children}</button>, Textarea: () => null, cx: (...s: unknown[]) => s.filter(Boolean).join(" ") }));

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });
const computer = (kind: ComputerInfo["kind"]) => ({ id: "c1", name: "Computer", kind }) as ComputerInfo;

describe("computer files", () => {
  it("shows an explanation without browse/upload controls or effects for personal devices", () => {
    const html = renderToStaticMarkup(<FilesPanel computer={computer("device")} onClose={() => {}} />);
    expect(html).toContain("no longer available for personal computers");
    for (const control of ["Home", "Desktop", "Downloads", "Upload here", 'type="file"']) expect(html).not.toContain(control);
    expect(useEffect).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
  });

  it("keeps VM browse and upload controls and loads its home folder", () => {
    vi.mocked(api).mockResolvedValue({ path: "/home/user", entries: [] });
    const html = renderToStaticMarkup(<FilesPanel computer={computer("vm")} onClose={() => {}} />);
    for (const control of ["Home", "Desktop", "Downloads", "Upload here", "Agents&#x27; files", 'type="file"']) expect(html).toContain(control);
    vi.mocked(useEffect).mock.calls[0][0]();
    expect(api).toHaveBeenCalledWith("GET", "/api/computers/c1/files?path=~");
  });

  it("keeps VM upload and authenticated download working", async () => {
    const file = new File(["hello"], "hello.txt");
    vi.mocked(api).mockResolvedValue({ path: "/home/user/hello.txt" });
    expect(await sendFiles("vm1", "/home/user", [file])).toEqual(["/home/user/hello.txt"]);
    expect(api).toHaveBeenCalledWith("POST", "/api/computers/vm1/files?folder=%2Fhome%2Fuser", undefined, { raw: file, headers: { "content-type": "application/octet-stream", "x-filename": "hello.txt" } });
    const fetchFile = vi.fn().mockResolvedValue(new Response("hello"));
    vi.stubGlobal("fetch", fetchFile);
    await downloadFile("vm1", "/home/user/hello.txt");
    expect(fetchFile).toHaveBeenCalledWith("/api/computers/vm1/files/download?path=%2Fhome%2Fuser%2Fhello.txt", { headers: { authorization: "Bearer token" } });
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), "hello.txt");
  });
});
