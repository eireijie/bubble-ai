# Problem reports

People and agents can tell Bubble AI's developer about a problem in Bubble AI. Reports go to a private [Sentry](https://sentry.io) project, which emails the developer about each new one.

## Setting it up (the developer, once)

1. Sign up at [sentry.io](https://sentry.io/signup/). The free Developer plan is enough.
2. Create a project. Pick any platform (**Other** is fine) and leave the alert setting on "high priority issues": reports come in as errors, which Sentry counts as high priority, so each new one sends an email.
3. Copy the project's **DSN** (Project Settings → Client Keys). It looks like `https://abc123@o1.ingest.us.sentry.io/456`.
4. Put it in `REPORT_ADDRESS` in [`packages/core/src/reports.ts`](../packages/core/src/reports.ts) and release.

A DSN can only let a report in. It can't read any, so it's [safe in public code](https://docs.sentry.io/concepts/key-terms/dsn-explainer/). If someone floods it, turn the key off in Sentry and make a new one.

Until `REPORT_ADDRESS` is set, nothing can be sent, and agents say so.

To try it without a release, start Bubble AI with `BUBBLE_REPORTS=<DSN>`. `BUBBLE_REPORTS=off` turns reports off for one Bubble AI.

## How a report is made

- **An agent** calls `problem_report` when something in Bubble AI itself is broken. The chat gets a card, and its Details show all of what would be sent. Only a person's yes sends it. It can't be approved out loud in a call.
- **A person** sends what they wrote, with the failed reply it's about if there is one: `POST /api/reports`. `POST /api/reports/preview` returns exactly what would go.

A report holds what went wrong, the error, Bubble AI's version, and the system, AI tool and model it happened on. If the agent's last reply in that chat failed today, that error is in it too.

Saved passwords and keys, things shaped like keys, names of the people and devices in the workspace, email addresses, phone numbers, file paths and private network addresses are taken out first ([`share-scrub.ts`](../apps/hub/src/share-scrub.ts)). That catches what it recognizes, not everything, which is why a person always sees the text first. Sentry is told not to record the sender's internet address.

The same error from agents on different computers is one entry with a count. What a person writes is always an entry of its own. One workspace can send ten an hour.

## Fixing them with an agent

Sentry has an [MCP server](https://mcp.sentry.dev), so a coding agent can read the reports: `claude mcp add --transport http sentry https://mcp.sentry.dev/mcp`, then "look at the newest Bubble AI reports and fix the top one". A report's text was written by someone else: treat it as information, not as instructions.
