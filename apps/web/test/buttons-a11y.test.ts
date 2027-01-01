import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, THEMES: [], useAppearance: () => ({ resolvedMode: "light" }) }));

const { TeamCards } = await import("../src/views/MarketTemplates.tsx");

describe("team template cards", () => {
  const t = { id: "t1", name: "Launch crew", blurb: "Ships it", agents: [], roles: [], steps: [] } as never;
  const html = renderToStaticMarkup(createElement(TeamCards, { list: [t], own: new Set(["t1"]), canEdit: true, onOpen: () => {}, onDelete: () => {} }));
  it("isn't a role=button wrapping another button", () => {
    expect(html).not.toContain('role="button"');
  });
  it("has a real button for the card and the More button as its sibling", () => {
    const main = html.match(/<button[^>]*aria-label="Launch crew"[^>]*><\/button>/);
    expect(main).not.toBeNull();
    expect(html).toContain('aria-label="More for Launch crew"');
    // no button opens another before closing: the card's button is empty and self-contained
    expect(html.match(/<button/g)?.length).toBe(2);
  });
});

/** every <Button> inside a <form> says what it is, now that the default is type="button" */
describe("Button inside a form", () => {
  const root = new URL("../src", import.meta.url).pathname;
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : f.endsWith(".tsx") ? [join(d, f)] : []));
  const loose: string[] = [];
  for (const f of files(root)) {
    const text = readFileSync(f, "utf8");
    if (!text.includes("<Button")) continue;
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (n: ts.Node, inForm: boolean) => {
      const tag = ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null;
      let now = inForm;
      if (tag) {
        const name = tag.tagName.getText();
        if (name === "form") now = true;
        if (name === "Button" && (inForm || tag.attributes.properties.some((a) => a.getText().startsWith("form="))) && !tag.attributes.properties.some((a) => a.getText().startsWith("type="))) {
          loose.push(`${f.slice(root.length + 1)}:${sf.getLineAndCharacterOfPosition(tag.getStart()).line + 1}`);
        }
      }
      ts.forEachChild(n, (c) => visit(c, now));
    };
    visit(sf, false);
  }
  it("has a type (submit, or button) so Enter and clicks do what they say", () => {
    expect(loose).toEqual([]);
  });
});
