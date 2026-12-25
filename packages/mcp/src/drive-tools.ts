import fs from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WispError, type WispClient } from "@bubble-ai/sdk";
import { frameOutside, type DriveEntry } from "@bubble-ai/core";
import { savable } from "./save-dirs.ts";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Safe = <A>(fn: (a: A) => Promise<{ content: Content[] }>) => (a: A) => Promise<{ content: Content[] }>;

const text = (t: string): { content: Content[] } => ({ content: [{ type: "text" as const, text: t }] });
const TEXT_MIME = /^text\/|json|xml|yaml/;
const MAX_SHOWN = 60_000;

/**
 * The drive for agents: the workspace's folders of files, docs and PDFs. Every tool costs tokens on
 * every turn, so descriptions stay short and the PDF pair shows only when there's a PDF in reach.
 * The hub decides what this agent may open and change; nothing here deletes for good.
 */
export async function registerDriveTools(
  server: McpServer,
  client: WispClient,
  safe: Safe,
  opts: {
    localFiles: boolean;
    /** the folders files may be saved in; unset: any */
    saveDirs?: string[];
    /** a file where the agent works or on its computer */
    readMine(p: string): Promise<{ name: string; data: Uint8Array }>;
    channel(ref: string): Promise<{ id: string; name: string }>;
  },
) {
  const where = z.string().describe("drive path, e.g. shared/notes.md");
  const row = (e: DriveEntry) =>
    e.kind === "folder" ? `${e.path}/${e.id ? "" : `  (${e.name})`}` : `${e.path}  v${e.version}, ${e.size} B`;

  const showPdfTools = (paths: string[]) => {
    if (!paths.some((p) => /\.pdf$/i.test(p))) return;
    for (const t of pdfTools) if (!t.enabled) t.enable();
  };

  server.registerTool(
    "drive_list",
    {
      description: "Files in the workspace drive: shared/, me/ (yours), person/ (whoever you're working for), teams/<name>/, agents/<handle>/. No path lists the top folders; search finds by name.",
      inputSchema: { path: z.string().optional(), search: z.string().optional() },
    },
    safe(async ({ path: p, search }: { path?: string; search?: string }) => {
      const entries = search ? (await client.driveSearch(search, p)).entries : (await client.driveList(p)).entries;
      showPdfTools(entries.map((e) => e.path));
      return text(entries.map(row).join("\n") || (search ? "Nothing found." : "(empty)"));
    }),
  );

  server.registerTool(
    "drive_read",
    {
      description: `Read a drive file: text comes with its version, pictures are shown.${opts.localFiles ? " dest_dir saves a copy on your computer instead." : ""}`,
      inputSchema: { path: where, offset: z.number().int().min(1).optional().describe("start at this line"), ...(opts.localFiles ? { dest_dir: z.string().optional() } : {}) },
    },
    safe(async ({ path: p, offset, dest_dir }: { path: string; offset?: number; dest_dir?: string }) => {
      const info = await client.driveInfo(p);
      showPdfTools([info.path]);
      if (dest_dir && opts.localFiles) {
        const f = await client.driveDownload(p);
        await savable(path.join(dest_dir, path.basename(f.name)), opts.saveDirs);
        await fs.mkdir(dest_dir, { recursive: true });
        const dest = path.join(dest_dir, path.basename(f.name));
        await fs.writeFile(dest, f.data);
        return text(`Saved to ${dest}.`);
      }
      if (info.kind === "folder") return text("That's a folder; use drive_list.");
      if (info.mime === "application/pdf") return text(`${info.path} is a PDF; use pdf_read.`);
      if (/^image\/(png|jpeg|gif|webp)$/.test(info.mime!) && info.size! <= 5_000_000) {
        const f = await client.driveDownload(p);
        return { content: [{ type: "image" as const, data: Buffer.from(f.data).toString("base64"), mimeType: info.mime! }, { type: "text" as const, text: info.path }] };
      }
      if (!TEXT_MIME.test(info.mime!) && info.mime !== "application/octet-stream") return text(`${info.path} is ${info.mime} (${info.size} bytes), not text.`);
      const doc = await client.driveText(p);
      const lines = doc.text.split("\n");
      const from = offset ?? 1;
      let shown = lines.slice(from - 1).join("\n");
      let more = "";
      if (shown.length > MAX_SHOWN) {
        shown = shown.slice(0, shown.lastIndexOf("\n", MAX_SHOWN) + 1 || MAX_SHOWN);
        more = `\n(more from offset ${from + shown.split("\n").length - 1})`;
      }
      return text(`${doc.entry.path} (version ${doc.entry.version})\n${frameOutside(`the drive file ${doc.entry.name}`, shown)}${more}`);
    }),
  );

  server.registerTool(
    "drive_write",
    {
      description: `Make a drive file (docs are .md), replace one (needs if_version) or append to it. Give content, or for other files a file_id${opts.localFiles ? " or local_path" : ""}.`,
      inputSchema: {
        path: where,
        content: z.string().optional(),
        append: z.boolean().optional(),
        if_version: z.number().int().min(0).optional().describe("the version you read"),
        file_id: z.string().optional(),
        ...(opts.localFiles ? { local_path: z.string().optional() } : {}),
      },
    },
    safe(async ({ path: p, content, append, if_version, file_id, local_path }: { path: string; content?: string; append?: boolean; if_version?: number; file_id?: string; local_path?: string }) => {
      const version = if_version === undefined ? {} : { ifVersion: if_version };
      let saved: DriveEntry;
      try {
        if (content !== undefined) saved = append ? await client.driveAppend(p, content) : await client.driveSaveText(p, content, version);
        else if (file_id) saved = await client.driveImport(p, file_id, version);
        else if (local_path && opts.localFiles) {
          const at = p.lastIndexOf("/");
          if (at < 1 || at === p.length - 1) throw new Error("give the whole path, with the file's name");
          saved = await client.driveUpload(p.slice(0, at), p.slice(at + 1), (await opts.readMine(local_path)).data, version);
        } else throw new Error(`give content, file_id${opts.localFiles ? " or local_path" : ""}`);
      } catch (e) {
        if (e instanceof WispError && e.status === 409 && if_version === undefined && !append) throw new Error(`${e.message} To replace it, drive_read it and pass if_version.`);
        throw e;
      }
      showPdfTools([saved.path]);
      return text(`Saved ${saved.path} (version ${saved.version}).`);
    }),
  );

  server.registerTool(
    "drive_edit",
    {
      description: "Change part of a drive text file. find must match exactly once (or set all).",
      inputSchema: { path: where, find: z.string().min(1), replace: z.string(), all: z.boolean().optional() },
    },
    safe(async ({ path: p, find, replace, all }: { path: string; find: string; replace: string; all?: boolean }) => {
      const r = await client.driveReplace(p, find, replace, all ? { all } : {});
      return text(`Replaced ${r.replaced} in ${r.entry.path} (version ${r.entry.version}).`);
    }),
  );

  server.registerTool(
    "drive_move",
    { description: 'Rename or move a drive file or folder. to: "trash" throws it away (a person can restore it).', inputSchema: { path: where, to: z.string() } },
    safe(async ({ path: p, to }: { path: string; to: string }) => {
      if (to === "trash") return text(`Moved ${(await client.driveTrash(p)).path} to the trash.`);
      return text(`Now at ${(await client.driveMove(p, to)).path}.`);
    }),
  );

  server.registerTool(
    "drive_share_to_chat",
    {
      description: "Send a drive file with your reply in this chat, or (with channel) post it in another chat you're in. as_pdf sends a .md doc as a PDF.",
      inputSchema: { path: where, channel: z.string().optional().describe("only for another chat: its name"), message: z.string().optional().describe("words to post with it in another chat"), as_pdf: z.boolean().optional() },
    },
    safe(async ({ path: p, channel, message, as_pdf }: { path: string; channel?: string; message?: string; as_pdf?: boolean }) => {
      if (!channel) {
        const sent = await client.driveShare(p, undefined, as_pdf);
        return text(`Sent ${sent.name}. It's attached to your reply.`);
      }
      const ch = await opts.channel(channel).catch((e: Error) => {
        throw new Error(`${e.message}. To send it in the chat you're answering in, leave channel out.`);
      });
      const file = await client.driveShare(p, ch.id, as_pdf);
      await client.send(ch.id, message ?? "", { fileIds: [file.id] });
      return text(`Posted ${file.name} in ${ch.name}.`);
    }),
  );

  const pdfTools = [
    server.registerTool(
      "pdf_read",
      { description: "What a drive PDF says, page by page, with its page sizes and form fields. from_page: start there, for a long one.", inputSchema: { path: where, from_page: z.number().int().min(1).optional() } },
      safe(async ({ path: p, from_page }: { path: string; from_page?: number }) => {
        // a PDF whose words can't be read still has its pages and boxes
        const r = await client.drivePdf(p, true).catch(() => client.drivePdf(p));
        const pages = r.pages.map((g) => `${g.page}: ${g.width}x${g.height}${g.rotation ? ` turned ${g.rotation}` : ""}`).join(", ");
        const fields = r.fields.map((f) => `${f.name} (${f.type}${f.readOnly ? ", read-only" : ""}${f.options ? `: ${f.options.join("|")}` : ""}) = ${JSON.stringify(f.value)}`).join("\n");
        const from = from_page ?? 1;
        let words = "", next = 0;
        for (let n = from; n <= (r.text?.pages.length ?? 0) && !next; n++) {
          const page = `--- page ${n}\n${r.text!.pages[n - 1] || "(no text: a picture or a scan)"}\n`;
          if (words && words.length + page.length > MAX_SHOWN) next = n; else words += page.slice(0, MAX_SHOWN);
        }
        const said = !r.text ? "Its text can't be read." : words.trim() || "There's no such page.";
        const more = next ? `\n(more from from_page ${next})` : r.text?.more ? "\n(there's more than can be shown)" : "";
        return text(`${r.entry.path} (version ${r.entry.version}), pages ${pages}\n${frameOutside(`the PDF ${r.entry.name}`, `${said}\n\nForm fields:\n${fields || "none"}`)}${more}`);
      }),
    ),
    server.registerTool(
      "pdf_edit",
      {
        description:
          "Edit a drive PDF (the original is kept). ops: fill{fields:{name:value}}, text{page,x,y,text,size?,width?}, check{page,x,y}, highlight|whiteout{page,x,y,width,height}, image{page,x,y,width,image: drive path or file id}, add_page{at?}, delete_pages{pages}, reorder{order}, rotate{pages?,degrees}, flatten. x,y: points from the top left. whiteout only covers; the text stays in the file. merge joins more PDFs after path, into `to`.",
        inputSchema: {
          path: where,
          ops: z.array(z.object({ type: z.string() }).passthrough()).optional(),
          merge: z.array(z.string()).optional(),
          to: z.string().optional().describe("save as this file instead"),
        },
      },
      safe(async ({ path: p, ops, merge, to }: { path: string; ops?: Record<string, unknown>[]; merge?: string[]; to?: string }) => {
        if (merge?.length) {
          if (!to || ops?.length) throw new Error("merge needs to, and no ops");
          const made = await client.drivePdfMerge([p, ...merge], to);
          return text(`Merged into ${made.path}.`);
        }
        if (!ops?.length) throw new Error("give ops or merge");
        const saved = await client.drivePdfEdit(p, ops, to ? { to } : {});
        return text(`Saved ${saved.path} (version ${saved.version}).`);
      }),
    ),
  ];

  if (!(await client.driveHasPdf().catch(() => false))) for (const t of pdfTools) t.disable();
}
