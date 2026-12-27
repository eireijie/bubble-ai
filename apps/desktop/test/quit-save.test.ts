import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { createQuitSave } = createRequire(import.meta.url)("../src/quit-save.cjs");

/** A page with words the server doesn't have for its first `dirty` answers. */
function setup(dirty: number, page = true) {
  const asked = vi.fn(async (_script: string) => dirty-- > 0);
  const events: { preventDefault: () => void }[] = [];
  const event = () => {
    const e = { preventDefault: vi.fn() };
    events.push(e);
    return e;
  };
  const quit = vi.fn(() => hold(event()));
  const hold = createQuitSave({ page: () => (page ? { executeJavaScript: asked } : null), quit, every: 1, most: 50 });
  return { asked, quit, hold, event };
}

describe("quitting right after typing", () => {
  it("waits for the page to save, then quits", async () => {
    const t = setup(3);
    expect(t.hold(t.event())).toBe(true);
    expect(t.hold(t.event())).toBe(true); // pressed again meanwhile
    await vi.waitFor(() => expect(t.quit).toHaveBeenCalledOnce());
    expect(t.asked).toHaveBeenCalledTimes(4);
    expect(t.quit.mock.results[0]!.value).toBe(false);
  });

  it("quits anyway when it can't save", async () => {
    const t = setup(Infinity);
    t.hold(t.event());
    await vi.waitFor(() => expect(t.quit).toHaveBeenCalledOnce());
  });

  it("quits anyway when the page doesn't answer", async () => {
    const t = setup(0);
    t.asked.mockImplementation(() => new Promise<boolean>(() => {}));
    t.hold(t.event());
    await vi.waitFor(() => expect(t.quit).toHaveBeenCalledOnce());
  });

  it("holds nothing when there is no page", () => {
    const t = setup(0, false);
    const e = t.event();
    expect(t.hold(e)).toBe(false);
    expect(e.preventDefault).not.toHaveBeenCalled();
  });
});
