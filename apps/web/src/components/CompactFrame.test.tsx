// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CompactFrame, inCompactFrame } from "./CompactFrame.tsx";

vi.mock("../views/compact.css", () => ({}));

const close = vi.fn();
const desktop = (platform: string) => vi.stubGlobal("window", { wispDesktop: { platform, chatWindow: { close } } });
afterEach(() => { vi.unstubAllGlobals(); close.mockReset(); });

/** Walks a React element tree (calling function components) to find a node. */
function find(node: any, match: (n: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  if (typeof node.type === "function") return find(node.type(node.props), match);
  return [node.props?.children].flat(Infinity).map((c) => find(c, match)).find(Boolean) ?? null;
}

describe("CompactFrame", () => {
  it("has a drag header with the title and a Close button that closes the window", () => {
    desktop("win32");
    const tree = CompactFrame({ title: "Ada", actions: <button>Pin</button>, children: <p>body</p> });
    expect(find(tree, (n) => n.type === "header")?.props.className).toBe("compact-head");
    find(tree, (n) => n.type === "button" && n.props["aria-label"] === "Close").props.onClick();
    expect(close).toHaveBeenCalledOnce();
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("Ada");
    expect(html).toContain("Pin");
    expect(html).toContain("body");
    expect(html.indexOf("Pin")).toBeLessThan(html.indexOf('aria-label="Close"'));
  });

  it("has Close on the Mac too: the window has no traffic lights", () => {
    desktop("darwin");
    const tree = CompactFrame({ title: "Ada", children: <p>body</p> });
    find(tree, (n) => n.type === "button" && n.props["aria-label"] === "Close").props.onClick();
    expect(close).toHaveBeenCalledOnce();
    expect(tree.props["data-mac"]).toBeUndefined();
  });

  it("puts what stands for the title, like the chat's switcher, in its place", () => {
    desktop("darwin");
    const html = renderToStaticMarkup(CompactFrame({ title: "Ada", who: <button>Ada v</button> }));
    expect(html).toContain("<button>Ada v</button>");
    expect(html).not.toContain("compact-title");
  });
});

describe("inCompactFrame", () => {
  it("wraps a loading or error screen in the frame in a compact window, with a Close button", () => {
    desktop("linux");
    const node = <button>Retry</button>;
    const wrapped = inCompactFrame(true, node);
    const html = renderToStaticMarkup(wrapped);
    expect(html).toContain("compact-head");
    expect(html).toContain("Bubble AI");
    expect(html).toContain("Retry");
    expect(html).toContain('aria-label="Close"');
  });

  it("leaves the screen alone in a normal window", () => {
    const node = <button>Retry</button>;
    expect(inCompactFrame(false, node)).toBe(node);
  });
});
