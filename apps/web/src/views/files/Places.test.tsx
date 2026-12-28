import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ComputerView } from "./Places.tsx";
import { FilesPanel } from "../../components/ComputerSync.tsx";

const state = vi.hoisted(() => ({ kind: "device" }));
vi.mock("../../store.ts", () => ({ useStore: (select: (s: any) => unknown) => select({ computers: [{ id: "c1", name: "Computer", kind: state.kind }] }) }));
vi.mock("../../components/ComputerSync.tsx", () => ({ FilesPanel: vi.fn(() => <div>Browse files</div>) }));
vi.mock("./parts.tsx", () => ({ Bar: () => null, Blank: ({ text }: { text: string }) => <p>{text}</p> }));
afterEach(() => vi.clearAllMocks());

it.each([true, false])("explains a personal computer's old file link (online=%s)", (online) => {
  state.kind = "device";
  const html = renderToStaticMarkup(<ComputerView id="c1" place={{ kind: "computer", id: "c1", name: "Computer", list: "", access: "edit", online }} />);
  expect(html).toContain("no longer available for personal computers");
  expect(FilesPanel).not.toHaveBeenCalled();
});

it("keeps the VM file panel for direct file links", () => {
  state.kind = "vm";
  expect(renderToStaticMarkup(<ComputerView id="c1" place={undefined} />)).toContain("Browse files");
  expect(FilesPanel).toHaveBeenCalledOnce();
});
