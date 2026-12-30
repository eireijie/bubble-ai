import { TaskPlan } from "@bubble-ai/core";

/** The design's own task, for this folder's tests. */
export const sales = (over: Partial<TaskPlan> = {}): TaskPlan =>
  TaskPlan.parse({
    name: "Save monthly sales",
    inputs: [
      { key: "month", label: "Month", kind: "date", usual: "last month", example: "November" },
      { key: "location", label: "Location", usual: "Maple Street", example: "Maple Street" },
    ],
    steps: [
      { id: "p1", say: "Open Monthly sales in Safari", on: { app: "Safari", url: "https://till.maplestreet.example/sales" }, from: ["s1"] },
      { id: "p2", say: "Choose {{month}}", from: ["s2"] },
      { id: "p3", say: "Choose {{location}}", from: ["s3"] },
      { id: "p4", say: "Click Export CSV in Monthly sales", from: ["s4"] },
      { id: "p5", say: "Open Sales 2026 in Numbers", on: { app: "Numbers" }, from: ["s5"] },
      { id: "p6", say: "Put the totals in the {{month}} row", final: true, from: ["s6"] },
      { id: "p7", say: "Save Sales 2026", check: "The total matches the page", from: ["s7"] },
    ],
    ...over,
  });
