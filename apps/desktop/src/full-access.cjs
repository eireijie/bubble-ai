// Full access for one agent on this computer: any file, any command. The yes is given here, in the
// app's own question, and kept in this computer's settings (node.json). The page that asks comes from
// the hub, so nothing it says counts as one: it only names the agent and the card the question is for.
const JOB_MAX_MS = 2 * 60 * 60_000;

/** A name or word from the page as one short line: it's shown inside the app's own question. */
const line = (v, max) => String(v ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, max);
const id = (v) => (typeof v === "string" && /^[\w-]{1,100}$/.test(v) ? v : null);

/** What the page asked for, or null when it isn't a question this app asks. */
function wanted(o) {
  const agentId = id(o?.agentId);
  if (!agentId || (o.approvalId != null && !id(o.approvalId))) return null;
  return { agentId, name: line(o.name, 40) || "this agent", approvalId: o.approvalId ?? null };
}

/**
 * The question. Without a card there's no job it would end with, so it's until you turn it off, or not. A page can
 * bring it up while its person is typing, so Enter and Esc both mean Don't Allow.
 */
function question(w, platform = process.platform) {
  const here = platform === "darwin" ? "this Mac" : platform === "win32" ? "this PC" : "this computer";
  const answers = [...(w.approvalId ? [["Just This Job", "job"]] : []), [w.approvalId ? "Until I Turn It Off" : "Allow Until I Turn It Off", "off"], ["Don’t Allow", null]];
  return {
    box: { type: "question", message: `Give ${w.name} full access to ${here}?`, detail: "It can open any file and run any command.", buttons: answers.map(([label]) => label), defaultId: answers.length - 1, cancelId: answers.length - 1, noLink: true },
    until: (i) => answers[i]?.[1] ?? null,
  };
}

/** node.json's fullAccess with this yes in it. What was given to others stays; jobs that ran out go. */
function given(before, w, until, now = Date.now()) {
  const kept = Object.entries(before && typeof before === "object" && !Array.isArray(before) ? before : {}).filter(([, g]) => g?.until === "off" || (g?.until === "job" && now - Date.parse(g.at) <= JOB_MAX_MS));
  return { ...Object.fromEntries(kept), [w.agentId]: { until, at: new Date(now).toISOString(), ...(until === "job" ? { approvalId: w.approvalId } : {}) } };
}

module.exports = { wanted, question, given };
