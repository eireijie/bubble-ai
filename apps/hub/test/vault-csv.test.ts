import { describe, expect, it } from "vitest";
import { CsvError, csvToItems, detectCsvFormat, itemsToCsv, parseCsv, parseCsvDetailed } from "../src/vault-csv.ts";

describe("parseCsv", () => {
  it("reads quoted commas, escaped quotes and newlines", () => {
    expect(parseCsv('a,"b,c","say ""hi""","x\r\ny","p\nq"\r\n')).toEqual([["a", "b,c", 'say "hi"', "x\r\ny", "p\nq"]]);
  });
  it("strips a BOM and accepts CRLF, LF and CR line ends", () => {
    expect(parseCsv("\uFEFFa,b\r\n1,2\n3,4\r5,6")).toEqual([["a", "b"], ["1", "2"], ["3", "4"], ["5", "6"]]);
  });
  it("skips blank lines and a trailing newline, keeps empty cells", () => {
    expect(parseCsv("a,b\n\n,\n\n1,\n")).toEqual([["a", "b"], ["", ""], ["1", ""]]);
  });
  it("keeps ragged rows as they are", () => {
    expect(parseCsv("a,b,c\n1\n1,2,3,4")).toEqual([["a", "b", "c"], ["1"], ["1", "2", "3", "4"]]);
  });
  it("throws with the line of an unterminated quote", () => {
    try {
      parseCsv('a,b\n1,"oops\nmore');
      throw new Error("no throw");
    } catch (e) {
      expect(e).toBeInstanceOf(CsvError);
      expect((e as CsvError).line).toBe(2);
      expect((e as Error).message).toContain("line 2");
    }
  });
  it("numbers rows like a spreadsheet, counting blank lines and multi-line cells as one", () => {
    const r = parseCsvDetailed('h\n\n"a\nb"\nz');
    expect(r.rows).toEqual([["h"], ["a\nb"], ["z"]]);
    expect(r.numbers).toEqual([1, 3, 4]);
  });
  it("keeps unicode and emoji", () => {
    expect(parseCsv('名前,😀\n"пароль","é🔑"')).toEqual([["名前", "😀"], ["пароль", "é🔑"]]);
  });
});

describe("detectCsvFormat", () => {
  const f = (h: string) => detectCsvFormat(h.split(","))?.format ?? null;
  it("recognises the real-world headers", () => {
    expect(f("name,url,username,password,note")).toBe("chrome");
    expect(f("name,url,username,password")).toBe("chrome");
    expect(f("Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes")).toBe("1password");
    expect(f("folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp")).toBe("bitwarden");
    expect(f("Title,URL,Username,Password,Notes,OTPAuth")).toBe("apple");
    expect(f("url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged")).toBe("firefox");
    expect(f("site,login,password,extra")).toBe("generic");
    expect(f("name,url,username,password,notes,totp")).toBe("bubble-csv");
  });
  it("returns null without a password column", () => {
    expect(f("foo,bar,baz")).toBeNull();
    expect(f("name,url,username")).toBeNull();
  });
  it("maps columns", () => {
    expect(detectCsvFormat(["\uFEFFName", "URL", "Username", "Password", "Note"])?.columns).toEqual({ name: 0, url: 1, username: 2, password: 3, notes: 4 });
  });
});

const run = (csv: string) => {
  const { rows, numbers } = parseCsvDetailed(csv);
  const det = detectCsvFormat(rows[0]!)!;
  return csvToItems(rows.slice(1), det, numbers.slice(1));
};

describe("csvToItems", () => {
  it("maps Chrome rows and reports a missing password with its row", () => {
    const r = run('name,url,username,password,note\nGitHub,https://github.com/login,me,pw1,"two\nlines, ok"\nNoPw,https://x.com,me,,\n');
    expect(r.items).toEqual([{ type: "login", name: "GitHub", url: "https://github.com/login", username: "me", password: "pw1", notes: "two\nlines, ok" }]);
    expect(r.invalid).toEqual([{ row: 3, reason: expect.stringContaining("no password") }]);
  });
  it("maps 1Password rows with totp and tags", () => {
    const r = run("Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nBank,https://bank.example.com,me,pw,otpauth://totp/x?secret=ABC,0,0,\"a, b\",n");
    expect(r.items[0]).toMatchObject({ name: "Bank", url: "https://bank.example.com", totp: "otpauth://totp/x?secret=ABC", tags: ["a", "b"], notes: "n" });
  });
  it("maps Bitwarden logins and notes", () => {
    const r = run('folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nWork,0,login,Mail,,,0,https://mail.example.com,me,pw,\n,0,note,Wifi,"the code is 42",,0,,,,\n,0,card,Visa,,,0,,,,');
    expect(r.items).toEqual([
      { type: "login", name: "Mail", url: "https://mail.example.com", username: "me", password: "pw", tags: ["Work"] },
      { type: "note", name: "Wifi", body: "the code is 42" },
    ]);
    expect(r.invalid).toEqual([{ row: 4, reason: expect.stringContaining("card") }]);
  });
  it("maps Apple and Firefox rows, with name fallbacks", () => {
    const a = run("Title,URL,Username,Password,Notes,OTPAuth\n,https://shop.example.com/a,u,p,,\n");
    expect(a.items[0]!.name).toBe("shop.example.com");
    const ff = run("url,username,password,httpRealm\nexample.org,u2,p2,\n");
    expect(ff.items[0]).toMatchObject({ name: "example.org", site: "example.org", username: "u2" });
    expect(run("url,username,password\n,,pw").items[0]!.name).toBe("Imported login");
  });
  it("keeps a non-web address in the notes instead of failing (without anything before an @)", () => {
    const r = run("name,url,username,password\nApp,android://abc@com.app/,u,p");
    expect(r.items[0]!.url).toBeUndefined();
    expect(r.items[0]!.notes).toContain("android://com.app/");
    expect(r.items[0]!.notes).not.toContain("abc@");
  });
  it("drops a sign-in written into an address, and names an item by its host, never its authority", () => {
    const r = run("name,url,username,password\n,https://alice:hunter2SECRET@example.com/login,alice,pw\nhttps://bob:s3cret@b.example/x,,bob,pw2\n,carol:topSECRET@c.example/path,carol,pw3\n,ftp://dan:ftpSECRET@files.example/,dan,pw4");
    expect(r.invalid).toEqual([]);
    expect(r.items[0]).toMatchObject({ name: "example.com", url: "https://example.com/login", username: "alice", password: "pw" });
    expect(r.items[1]!.name).toBe("https://b.example/x");
    expect(r.items[2]).toMatchObject({ name: "c.example/path", site: "c.example/path" });
    expect(r.items[3]!.notes).toBe("Original address: ftp://files.example/");
    const all = JSON.stringify(r);
    for (const s of ["hunter2SECRET", "s3cret", "topSECRET", "ftpSECRET"]) expect(all).not.toContain(s);
  });
  it("reads other managers' values exactly as they are, apostrophes included", () => {
    const r = run("name,url,username,password,note\n'=x,https://a.example,'+u,'=secret,'@n\n");
    expect(r.items[0]).toMatchObject({ name: "'=x", username: "'+u", password: "'=secret", notes: "'@n" });
    const bw = run("folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,0,login,Mail,,,0,https://m.example,me,''-pw,\n");
    expect(bw.items[0]!.password).toBe("''-pw");
  });
  it("refuses more than 10,000 rows", () => {
    const rows = Array.from({ length: 10_001 }, () => ["a", "b"]);
    expect(() => csvToItems(rows, { columns: { name: 0, password: 1 } })).toThrow(CsvError);
  });
});

describe("itemsToCsv", () => {
  it("quotes per RFC 4180 and guards formulas", () => {
    const csv = itemsToCsv([
      { name: "=SUM(A1)", url: "https://a.example", username: "+1", password: "-1", notes: "@x", totp: "\tt" },
      { name: 'q"uote, comma', site: "b.example", username: "u", password: "line\nbreak", notes: "", totp: "" },
    ]);
    expect(csv.split("\r\n")[0]).toBe("name,url,username,password,notes,totp");
    expect(csv).toContain("'=SUM(A1),https://a.example,'+1,'-1,'@x,'\tt");
    expect(csv).toContain('"q""uote, comma",b.example,u,"line\nbreak",,');
  });
  it("round-trips back to identical values", () => {
    const src = [
      { name: "=SUM(A1)", url: "https://a.example", username: "+1", password: "-1", notes: "@x\nmulti, line", totp: "@t" },
      { name: "Ünï 😀", url: "https://b.example", username: "名前", password: 'pa"ss,word', notes: "", totp: "" },
    ];
    const { items, invalid } = run(itemsToCsv(src));
    expect(invalid).toEqual([]);
    expect(items[0]).toMatchObject({ name: "=SUM(A1)", username: "+1", password: "-1", notes: "@x\nmulti, line", totp: "@t" });
    expect(items[1]).toMatchObject({ name: "Ünï 😀", username: "名前", password: 'pa"ss,word' });
  });
  it("round-trips values that start with an apostrophe or a formula character, byte for byte", () => {
    const values = ["'", "''", "'x", "'=secret", "''=x", "=", "=secret", "+1", "-1", "@x", "'+1", "'-1", "'@x", "a'b", "plain"];
    const csv = itemsToCsv(values.map((v, i) => ({ name: `n${i}`, url: "https://a.example", username: "u", password: v, notes: v, totp: "" })));
    // every cell a spreadsheet could run as a formula starts with the guard
    for (const line of csv.split("\r\n").slice(1).filter(Boolean)) expect(line.split(",")[3]).not.toMatch(/^[=+\-@]/);
    expect(csv).toContain(",''=secret,");
    expect(csv).toContain(",'=secret,");
    const { items, invalid } = run(csv);
    expect(invalid).toEqual([]);
    expect(items.map((i) => i.password)).toEqual(values);
    expect(items.map((i) => i.notes)).toEqual(values);
  });
});
