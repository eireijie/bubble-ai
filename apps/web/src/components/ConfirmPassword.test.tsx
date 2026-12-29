import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark", toggleMode: () => {} }) }));
const { ApiError, api } = await import("../api.ts");
const { useOwnPassword } = await import("./ConfirmPassword.tsx");

/** The hook's own function, from a page drawn once. */
function drawn() {
  let got!: ReturnType<typeof useOwnPassword>;
  const Page = () => ((got = useOwnPassword("Continue")), null);
  renderToStaticMarkup(<Page />);
  return got;
}

describe("your own password again", () => {
  it("does what it can without asking, and passes other problems on", async () => {
    const { withPassword, prompt } = drawn();
    expect(prompt).toBeNull();
    const sent: object[] = [];
    expect(await withPassword(async (own) => sent.push(own))).toBe(true);
    expect(sent).toEqual([{}]);
    await expect(withPassword(() => Promise.reject(new ApiError("not a member", 404)))).rejects.toThrow("not a member");
  });

  it("knows from the hub when it's wanted", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 403, statusText: "", text: async () => JSON.stringify({ error: "Anything about owners needs your password.", needsPassword: "true" }) }));
    await expect(api("PATCH", "/api/members/x", { role: "owner" })).rejects.toMatchObject({ status: 403, needsPassword: true });
    vi.unstubAllGlobals();
  });
});
