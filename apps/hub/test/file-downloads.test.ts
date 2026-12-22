import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildHub } from "../src/app.ts";
import { contentDisposition } from "../src/api.ts";

/** A chat file comes back with the bytes, a type a phone can use and a name its Files app can keep. */

let dir: string;
let app: FastifyInstance;
let token: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-file-downloads-"));
  ({ app } = await buildHub({ dataDir: dir, setupCode: false }));
  const r = await app.inject({ method: "POST", url: "/api/setup", payload: { email: "me@example.com", name: "Me", password: "password123", features: "everything" } });
  token = r.json().token;
});
afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true });
});

async function upload(name: string, mime: string, bytes: Buffer) {
  const r = await app.inject({
    method: "POST",
    url: "/api/files",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", "x-filename": encodeURIComponent(name), "x-mime-type": mime },
    payload: bytes,
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as { id: string };
}

const get = (id: string, headers: Record<string, string> = { authorization: `Bearer ${token}` }) => app.inject({ method: "GET", url: `/api/files/${id}`, headers });

describe("downloading a chat file", () => {
  it("sends the same bytes back, as an attachment with the name and a plain fallback name", async () => {
    const docx = Buffer.from("PK\u0003\u0004 pretend word file");
    const f = await upload("My report – résumé (final).docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx);
    const r = await get(f.id);
    expect(r.statusCode).toBe(200);
    expect(r.rawPayload.equals(docx)).toBe(true);
    expect(r.headers["content-type"]).toBe("application/octet-stream");
    const cd = String(r.headers["content-disposition"]);
    expect(cd.startsWith("attachment;")).toBe(true);
    expect(cd).toContain(`filename="My report _ r_sum_ (final).docx"`);
    expect(cd).toContain("filename*=UTF-8''My%20report%20%E2%80%93%20r%C3%A9sum%C3%A9%20%28final%29.docx");
  });

  it("keeps a picture's or PDF's own type and shows it inline", async () => {
    const pdf = await upload("b.pdf", "application/pdf", Buffer.from("%PDF-1.1\n%%EOF\n"));
    const r = await get(pdf.id);
    expect(r.headers["content-type"]).toBe("application/pdf");
    expect(String(r.headers["content-disposition"])).toMatch(/^inline; filename="b\.pdf"; filename\*=UTF-8''b\.pdf$/);
  });

  it("doesn't let an apostrophe in a name break the extended name", async () => {
    const f = await upload("it's a note.txt", "text/plain", Buffer.from("hi"));
    const cd = String((await get(f.id)).headers["content-disposition"]);
    expect(cd).toContain("filename*=UTF-8''it%27s%20a%20note.txt");
    expect(cd).toContain(`filename="it's a note.txt"`);
  });

  it("refuses a download without the token", async () => {
    const f = await upload("x.txt", "text/plain", Buffer.from("x"));
    expect((await get(f.id, {})).statusCode).toBe(401);
  });

  it("escapes quotes and backslashes in the plain name", () => {
    expect(contentDisposition("attachment", `a"b\\c.txt`)).toContain(`filename="a_b_c.txt"`);
  });
});
