import { Suspense } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { lazyView } from "./lazy.tsx";

const Hello = () => <b>hello</b>;

describe("lazyView", () => {
  it("renders a preloaded view at once, without the fallback", async () => {
    const V = lazyView<object>(async () => Hello);
    await V.preload();
    expect(renderToString(<Suspense fallback="wait"><V /></Suspense>)).toContain("hello");
  });

  it("shows the fallback while loading", () => {
    const V = lazyView<object>(() => new Promise(() => {}));
    expect(renderToString(<Suspense fallback="wait"><V /></Suspense>)).toContain("wait");
  });

  it("marks a failed load as rejected for React, and asks again on the next render", async () => {
    let calls = 0;
    let first: Promise<never> | undefined;
    const V = lazyView<object>(() => {
      if (++calls === 1) return (first = Promise.reject(new Error("offline")));
      return Promise.resolve(Hello);
    });
    expect(renderToString(<Suspense fallback="wait"><V /></Suspense>)).toContain("wait");
    await first?.catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(renderToString(<Suspense fallback="wait"><V /></Suspense>)).toContain("wait");
    await V.preload();
    expect(renderToString(<V />)).toContain("hello");
    expect(calls).toBe(2);
  });
});
