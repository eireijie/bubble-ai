import { describe, expect, it } from "vitest";
import { looksPrivate, namesSecret } from "../src/index.ts";

describe("private text", () => {
  it("a box says it's private in its own words", () => {
    for (const s of ["Password", "userPin", "card_number", "CVC2", "#one-time-code", "[name=\"otp\"]", "Enter your 6 digit code", "Security code", "API key", "ccNumber"]) expect(namesSecret(s), s).toBe(true);
    for (const s of ["Shipping", "Pinterest link", "Opinion", "Discount", "Account name", "Email", "Search", "Order number", "Zip code"]) expect(namesSecret(s), s).toBe(false);
  });
  it("text looks like a password or a code by itself, and ordinary text doesn't", () => {
    for (const s of ["hunter2!", "Tr0ub4dor&3", "correct-horse-7", "482913", "sk-abcdefghijklmnop1234", "4242 4242 4242 4242", "password: x"]) expect(looksPrivate(s), s).toBe(true);
    for (const s of ["receipts", "last month", "Q3 report 2024", "2026-12-23", "12/23/2026", "1,204.50", "$45", "+44 20 7946 0958", "sam@example.com", "example.com/reports", "https://example.com/a1", "sales-2026.csv", "Maple Street 12", "well-known", "", "ab1"]) expect(looksPrivate(s), s).toBe(false);
  });
});
