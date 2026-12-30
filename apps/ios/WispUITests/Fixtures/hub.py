#!/usr/bin/env python3
"""Local hub for TourTests and DeclutterTests. Run on the Mac; the iOS simulator shares localhost."""
import argparse
import base64
import hashlib
import json
import struct
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

USER = dict(id="u1", email="sam@example.test", name="Sam", preferredName="Sam", timezone="America/New_York")
AGENT = dict(id="a1", name="Nova", handle="nova", harness="codex", nodeId="n1", computerId=None, model=None, groups=[], instructions="Research carefully.", settings={}, status="online")
TASK = dict(id="t1", title="Find three venues for the offsite", brief="Compare prices and accessibility. Keep it under $5k.", status="done", result="Three venues are ready for you to review.", toAgentId="a1", channelId="c1", threadId=None, createdAt="2026-10-18T12:00:00Z", updatedAt="2026-10-18T12:00:00Z", **{"from": {"kind": "user", "id": "u1"}})
NOTE = dict(path="shared/Welcome.md", title="Welcome", content="# Welcome\n\nOur team keeps plans and decisions here.\n\n**Next step:** choose a venue.\n\n[[Welcome]]", tags=["planning"], links=["Welcome"], updatedAt=1792324800000, access="manage", backlinks=[], editedBy="Sam", editedAt="2026-10-18T12:00:00Z")
CHANNEL = dict(id="c1", name="general", kind="channel", topic="Our workspace", createdAt="2026-10-18T12:00:00Z", joined=True, memberCount=2, unread=0, settings={}, pinnedIds=[])
NODE = dict(id="n1", name="Sam's Mac", ownerId="u1", ownerName="Sam", mine=True, shared=False, online=True, paused=False, role="headless", harnesses=[dict(id="codex", version="1.0")])
TEAM = dict(id="te1", name="research", emoji="🔎", description="Find answers with sources.", channelId="c1", leadId="a1", reportsTo=None, members=[dict(agentId="a1", role="Lead", roleNotes="Coordinate research", managerId=None)], baseBranch="main", folder="teams/research")
DATA = {
    "/api/me": dict(kind="user", user=USER, role="owner", workspace=dict(id="w1", name="Bubble AI Studio"), prefs=dict(experience="advanced", clock="auto", sendWith="enter", toolCalls="collapsed")),
    "/api/channels": [CHANNEL], "/api/agents": [AGENT], "/api/sections": [], "/api/nodes": [NODE], "/api/teams": [TEAM],
    "/api/members": [dict(**USER, role="owner")], "/api/computers": [], "/api/approvals": [], "/api/me/push": dict(available=False, devices=0),
    "/api/tasks": [TASK], "/api/settings/lead": dict(lead="a1", leadId=None), "/api/vault/notes": [NOTE], "/api/vault/note": NOTE,
    "/api/vault/history": [], "/api/vault/search": [NOTE], "/api/vault/resolve": dict(path=NOTE["path"]),
    "/api/memory/profile": dict(person=dict(id="u1", name="Sam"), level="manage", items=[dict(path="people/u1/preferences/short.md", kind="preference", text="Prefers short answers with examples", pinned=True, by="Nova")]),
    "/api/routines": [dict(id="r1", agentId="a1", name="Monday dinner ideas", notePath=NOTE["path"], schedule="0 9 * * 1", timezone="America/New_York", enabled=True, status="ready")],
    "/api/agents/a1/background": dict(background=dict(enabled=False, everyMinutes=60, focus="My inbox and calendar", quietStart="22:00", quietEnd="08:00", dailyCap=24), followups=[], sources=[dict(kind="memory", name="Shared", detail="Read and edit")], usage=dict(checksToday=0), defaultDailyCap=24),
    "/api/agents/a1/models": dict(catalog=dict(models=[], efforts=[])), "/api/agents/a1/runs": [],
    "/api/skills": [dict(id="s1", name="Meeting notes", description="Use when asked to summarize a meeting.", content="# Meeting notes\nList decisions and next steps.", agentIds=["a1"], tags=["work"], source="custom")],
    "/api/connectors": [dict(id="co1", name="Notion", kind="mcp-http", url="https://mcp.notion.com/mcp", enabled=True, agentIds=["a1"], auth=dict(required=True, signedIn=False))],
    "/api/invites": [], "/api/me/sessions": [dict(id="se1", label="Bubble AI on iPhone", current=True)],
    "/api/channels/c1/messages": dict(messages=[dict(id="m1", channelId="c1", author=dict(kind="agent", id="a1"), body="Done. I'll check your inbox less often and stay quiet a bit later.", parts=[dict(type="change", changeId="ch1")], createdAt="2026-10-22T12:00:00Z")], replyCounts={}),
    "/api/changes": [dict(id="ch1", userId="u1", agentId="a1", lines=["Checks: every hour → every 2 hours", "Quiet hours: 10pm – 8am"], createdAt="2026-10-22T12:00:00Z", undoneAt=None)],
    "/api/background/allowance": dict(dailyTokens=1000000, todayTokens=412000, estimated=False, agents=[dict(agentId="a1", tokens=268000, checks=7), dict(agentId="a2", tokens=144000, checks=4)]),
}
DATA["/api/agents"] = [AGENT, dict(AGENT, id="a2", name="Pip", handle="pip")]
DATA["/api/agents/a1/background"]["background"].update(enabled=True, focus="my inbox and calendar", lastAt=(datetime.now(timezone.utc) - timedelta(minutes=25)).strftime("%Y-%m-%dT%H:%M:%SZ"), lastNote="Nothing new in your inbox")
DATA["/api/agents/a1/background"]["usage"] = dict(checksToday=7, todayTokens=268000, lastTokens=38000)
DATA["/api/agents/a1/background"]["followups"] = [dict(id="f1", agentId="a1", userId="u1", dueAt="2026-10-23T12:00:00Z", note="See if the landlord replied")]
def add_agent_data():
    """Models, a computer, runs, people and apps for the agent profile pages."""
    now = datetime.now(timezone.utc)
    iso = lambda minutes: (now - timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")
    DATA["/api/agents"][0].update(name="Ghosty", handle="ghosty", computerId="cp1", model="sol-6.1", status="busy",
                                   settings=dict(effort="high", description="Release manager for the web app", role="Release manager", roleNotes="Cuts weekly releases and writes the notes.", respondTo="anyone", createdBy="u1"))
    DATA["/api/agents"][0]["instructions"] = "## What it owns\n- The release checklist\n- notes/release.md"
    DATA["/api/agents"][1].update(name="Pappy", handle="pappy", harness="claude-code")
    DATA["/api/computers"] = [dict(id="cp1", name="Ghosty's desk", kind="vm", nodeId="n1", status="ready", statusText="Ready", agents=["a1"], online=True),
                              dict(id="cp2", name="Shared desk", kind="vm", nodeId="n1", status="ready", statusText="Ready", agents=["a2"], online=True)]
    DATA["/api/members"] = [dict(**USER, role="owner"), dict(id="u2", email="maya@example.test", name="Maya Chen", preferredName="Maya Chen", role="member"), dict(id="u3", email="sam.o@example.test", name="Sam Ortiz", preferredName="Sam Ortiz", role="member")]
    DATA["/api/agents/a1/models"] = dict(catalog=dict(
        models=[dict(id="sol-6.1", label="sol 6.1", description="Newest, best for code", efforts=["low", "medium", "high", "xhigh"], defaultEffort="medium", fast=dict(description="Quicker replies, uses your allowance faster")),
                dict(id="gpt-5.2-codex", label="gpt-5.2-codex", description="Steady all-rounder", efforts=["low", "medium", "high"], defaultEffort="medium")],
        efforts=["low", "medium", "high"], defaultModel="sol-6.1", defaultEffort="medium"))
    DATA["/api/agents/a1/runs"] = [
        dict(id="run1", status="running", kind="message", trigger="Write the release notes for this week", channelName="general", channelId="c1", createdAt=iso(2), finishedAt=None),
        dict(id="run2", status="done", kind="message", trigger="Review pull request 214", channelName="general", channelId="c1", createdAt=iso(180), finishedAt=iso(176)),
        dict(id="run3", status="done", kind="background", trigger="Background check - Ghosty", channelName=None, channelId=None, createdAt=iso(400), finishedAt=iso(399)),
        dict(id="run4", status="failed", kind="message", trigger="Open the staging site", channelName="general", channelId="c1", createdAt=iso(1500), finishedAt=iso(1499), error="codex is not signed in", hint="Codex needs signing in on its device."),
        dict(id="run5", status="done", kind="message", trigger="Find a flat near the office", channelName="general", channelId="c1", createdAt=iso(2900), finishedAt=iso(2894)),
        dict(id="run6", status="done", kind="message", trigger="Plan for the day", channelName="general", channelId="c1", createdAt=iso(4300), finishedAt=iso(4299)),
    ]
    DATA["/api/channels"].append(dict(CHANNEL, id="c9", kind="dm", name="dm:u1:a1", topic=""))
    DATA["/api/channels/c9/messages"] = dict(messages=[], replyCounts={})
    DATA["/api/files"] = [dict(id=f"file{i}", name=name, mime=mime, size=20480, uploader=dict(kind="agent", id="a1"), createdAt=iso(minutes)) for i, (name, mime, minutes) in enumerate(
        [("Release notes, week 51.pdf", "application/pdf", 90), ("Flights compared.xlsx", "application/vnd.ms-excel", 1500), ("Office floor plan.png", "image/png", 3000), ("Old checklist.txt", "text/plain", 9000)])]
    DATA["/api/agents/a1/context"] = dict(harness="codex", model="sol-6.1", effort="high", contextUsed=78000, contextWindow=272000, plan=dict(window="5-hour", usedFraction=0.28, resetsAt=iso(-130)))
    DATA["/api/harnesses"] = dict(computers=[dict(id="cp1", kind="vm", name="Ghosty's desk", nodeId="n1", online=True, reported=True, harnesses=[dict(id=h, label=l, version="1.0", agents=[]) for h, l in [("claude-code", "Claude Code"), ("codex", "Codex"), ("hermes", "Hermes")]])])
    # Hermes says each model with whose it is, and many of them (its real names, 2026-12-28)
    DATA["/api/agents"].append(dict(DATA["/api/agents"][1], id="a3", name="Harry", handle="harry", harness="hermes", model="anthropic:claude-opus-5-5"))
    claude = "fable-5-2 fable-5-1 fable-5 opus-5-6 opus-5-5 opus-5 sonnet-5-6 sonnet-5-5 sonnet-5 haiku-5-5 opus-4-8 opus-4-7 opus-4-6 sonnet-4-6 opus-4-5-20251101 sonnet-4-5-20250929 opus-4-20250514 sonnet-4-20250514 haiku-4-5-20251001".split()
    gpt = [m + more for m in "6.3-astra 6.2-astra 6.2-sol 6.1-terra 6.1-sol 6-astra 6-sol 6-luna 5.6-luna".split() for more in ["", "-900k"]]
    DATA["/api/agents/a3/models"] = dict(catalog=dict(models=[dict(id="moa:default", label="Mixture of Agents \u00b7 default")] + [dict(id=f"anthropic:claude-{m}", label=f"Anthropic \u00b7 claude-{m}") for m in claude] + [dict(id=f"openai-codex:gpt-{m}", label=f"ChatGPT or Codex Subscription \u00b7 gpt-{m}") for m in gpt],
        efforts=["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"], defaultModel="openai-codex:gpt-6-luna"))
    DATA["/api/agents/a1/models"]["catalog"]["options"] = [
        dict(id="model_verbosity", label="Answer length", description="How much it writes", type="enum", choices=[dict(value="low", label="Short"), dict(value="medium", label="Medium")], default="medium"),
        dict(id="web_search", label="Web search", description="Looks things up online", type="bool", default=True)]
    DATA["/api/routines"] = [
        dict(id="r1", agentId="a1", name="Weekly release notes", notePath=NOTE["path"], schedule="0 9 * * 5", timezone="America/New_York", enabled=True, status="ready", channelId="c1"),
        dict(id="r2", agentId="a1", name="Clean up the downloads folder", notePath=NOTE["path"], schedule=None, timezone="America/New_York", enabled=False, status="ready"),
    ]
    DATA["/api/agents/a1/harness"] = dict(possible=True, inComputer=True, signedIn=True, computerId="cp1")
    DATA["/api/agents/a1/apps"] = []
    DATA["/api/access/agents/a1"] = dict(rules=[dict(path="agents/a1", subject=dict(kind="agent", id="a1"), level="manage", startup=True, builtin=True)], sharedOut=[])
    DATA["/api/settings/agents"] = dict(askBefore=["send", "spend"], maxHops=6, maxRunsPerMinute=20, defaultAccess="edit")
    DATA["/api/settings/agent-defaults"] = dict(harness="codex", model=None, computer="own-vm", nodeId="n1")
    DATA["/api/voice/settings"] = dict(listen="device", speak="device")
    DATA["/api/vault/notes"] = [NOTE, dict(path="agents/a1/Release checklist.md", title="Release checklist", content="# Release checklist", updatedAt=int(now.timestamp() * 1000), access="manage"),
                                dict(path="agents/a1/How Sam likes updates.md", title="How Sam likes updates", content="Short.", updatedAt=int((now - timedelta(days=3)).timestamp() * 1000), access="manage")]
    DATA["/api/vault/history"] = [dict(hash="h2", message="Refined", author="@ghosty", date=iso(60 * 24 * 2)), dict(hash="h1", message="First version", author="Sam", date=iso(60 * 24 * 9))]
    DATA["/api/nodes"] = [dict(NODE, capabilities=dict(vm=dict(ok=True), screen=dict(ok=True)), discovered=[dict(key="sage", harness="claude-code", name="Sage", description="Reads and summarizes", path="~/.claude/agents/sage.md", hasSoul=True, memoryCount=2)])]


def add_history(count, replies=0):
    """A chat of `count` messages of very uneven heights, ending in "newest message" (JumpTests).
    With `replies`, the message before the newest has a thread of that many, as uneven, ending in "newest reply"."""
    start = datetime(2026, 10, 1, tzinfo=timezone.utc)
    paragraph = "The venue has a step-free entrance, a room for thirty, and catering from the place next door. "
    messages = []
    for i in range(count):
        mine = i % 3 == 0
        # mostly a line or two, now and then a long reply: what a lazy list guesses badly
        body = "\n\n".join([paragraph * 3] * 6) if i % 7 == 3 else f"Message {i}: " + paragraph * (i % 3)
        if i == count - 1:
            body = "This is the newest message"
        messages.append(dict(id=f"h{i}", channelId="c1", author=dict(kind="user" if mine else "agent", id="u1" if mine else "a1"), body=body, parts=[],
                             createdAt=(start + timedelta(minutes=i)).strftime("%Y-%m-%dT%H:%M:%SZ")))
    DATA["/api/channels/c1/messages"] = dict(messages=messages, replyCounts={})
    if replies:
        root = messages[-2]
        thread = [root]
        for i in range(replies):
            body = "\n\n".join([paragraph * 3] * 6) if i % 7 == 3 else f"Reply {i}: " + paragraph * (i % 3)
            if i == replies - 1:
                body = "This is the newest reply"
            thread.append(dict(id=f"r{i}", channelId="c1", threadId=root["id"], author=dict(kind="user" if i % 3 == 0 else "agent", id="u1" if i % 3 == 0 else "a1"), body=body, parts=[],
                               createdAt=(start + timedelta(minutes=count + i)).strftime("%Y-%m-%dT%H:%M:%SZ")))
        DATA["/api/channels/c1/messages"]["replyCounts"] = {root["id"]: replies}
        Handler.thread = thread


def add_real_history(count):
    """A chat like the ones people have: long answers with headings, lists, tables, code, links and emoji, between
    short lines, and one enormous message near the end (FreezeTests)."""
    start = datetime(2026, 10, 1, tzinfo=timezone.utc)
    prose = "The venue has a **step-free entrance**, a room for thirty, and `catering` from [next door](https://example.com/menu). "
    table = "| Venue | Price | Seats |\n|---|---|---|\n" + "\n".join(f"| Hall {n} | ${n * 120} | {n * 10} |" for n in range(1, 16))
    code = "```swift\n" + "\n".join(f"let value{n} = try await fetch(\"/api/items/{n}\") // 項目 {n}" for n in range(60)) + "\n```"
    answer = "\n\n".join(["## What I found 🔎", prose * 6, "\n".join(f"- **Option {n}**: {prose}" for n in range(12)), table, code, prose * 8, "> " + prose * 3, "👨‍👩‍👧‍👦 " * 30])
    messages = []
    for i in range(count):
        mine = i % 3 == 0
        body = answer if i % 5 == 3 else f"See https://example.com/page-{i} and tell me 👍" if i % 5 == 1 else f"Message {i}: " + prose * (i % 4)
        if i == count - 4:
            body = "\n\n".join([answer] * 12)
        if i == count - 1:
            body = "This is the newest message"
        messages.append(dict(id=f"h{i}", channelId="c1", author=dict(kind="user" if mine else "agent", id="u1" if mine else "a1"), body=body, parts=[],
                             createdAt=(start + timedelta(minutes=i)).strftime("%Y-%m-%dT%H:%M:%SZ")))
    DATA["/api/channels/c1/messages"] = dict(messages=messages, replyCounts={})


class Handler(BaseHTTPRequestHandler):
    streams = False
    # how many pieces a streamed reply comes in, over two minutes
    chunks = 1200
    # the longest time the app's main thread didn't answer, and how many such stalls, since last asked (HangMeter)
    hang = dict(worst=0, stalls=0)
    quiet = False
    arrivals = False
    # seconds between two arriving messages
    every = 14
    paged = False
    thread = []

    def stream(self):
        """A websocket on which Nova writes one long reply for two minutes: ten chunks a second (JumpTests), forty with --real."""
        key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        self.wfile.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                          + base64.b64encode(hashlib.sha1(key.encode()).digest()).decode() + "\r\n\r\n").encode())
        try:
            for i in range(self.chunks):
                words = f"Still writing, part {i}. " + ("\n\n" if i % 12 == 11 else "")
                data = json.dumps(dict(type="run_event", runId="live1", agentId="a1", channelId="c1", threadId=None, event=dict(type="text", text=words))).encode()
                size = bytes([len(data)]) if len(data) < 126 else bytes([126]) + struct.pack(">H", len(data))
                self.wfile.write(b"\x81" + size + data)
                self.wfile.flush()
                time.sleep(120 / self.chunks)
        except OSError:
            pass
        self.close_connection = True

    def arrive(self):
        """A websocket on which a new message lands every few seconds, from Nova and then from you (JumpTests)."""
        key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        self.wfile.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                          + base64.b64encode(hashlib.sha1(key.encode()).digest()).decode() + "\r\n\r\n").encode())
        try:
            for i in range(1, 9):
                time.sleep(self.every)
                message = dict(id=f"new{i}", channelId="c1", author=dict(kind="agent", id="a1") if i % 2 else dict(kind="user", id="u1"), body=f"Arrived {i}", parts=[],
                               createdAt=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
                data = json.dumps(dict(type="message", message=message)).encode()
                size = bytes([len(data)]) if len(data) < 126 else bytes([126]) + struct.pack(">H", len(data))
                self.wfile.write(b"\x81" + size + data)
                self.wfile.flush()
            while self.rfile.read(1):
                pass
        except OSError:
            pass
        self.close_connection = True

    def silent(self):
        """A websocket that says it's ready and then nothing, so no "Reconnecting" banner (screenshots)."""
        key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        self.wfile.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                          + base64.b64encode(hashlib.sha1(key.encode()).digest()).decode() + "\r\n\r\n").encode())
        try:
            ready = b'{"type":"ready"}'
            self.wfile.write(b"\x81" + bytes([len(ready)]) + ready)
            self.wfile.flush()
            while self.rfile.read(1):
                pass
        except OSError:
            pass
        self.close_connection = True

    def history(self, query):
        """The chat's (or a thread's) messages; with --paged, only the newest `limit` before `before`, as the hub does."""
        page = DATA["/api/channels/c1/messages"]
        messages = self.thread if "thread" in query else page["messages"]
        if self.paged:
            if "before" in query:
                messages = [m for m in messages if m["createdAt"] < query["before"][0]]
            messages = messages[-int(query.get("limit", ["80"])[0]):]
        return dict(messages=messages, replyCounts=page["replyCounts"])

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/ws":
            if self.streams:
                return self.stream()
            if self.arrivals:
                return self.arrive()
            if self.quiet:
                return self.silent()
            self.send_error(426)
            return
        value = DATA.get(path)
        if path == "/hang":
            value = dict(Handler.hang)
            Handler.hang.update(worst=0, stalls=0)
        if path == "/api/channels/c1/messages":
            value = self.history(parse_qs(urlparse(self.path).query))
        self.send_response(200 if value is not None else 404)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(value if value is not None else {"error": "No fixture for this route"}).encode())
    def body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")
    def reply(self, value):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(value).encode())
    def do_PUT(self):
        path, patch = urlparse(self.path).path, self.body()
        if path == "/api/background/allowance":
            DATA[path]["dailyTokens"] = patch.get("dailyTokens")
            return self.reply(DATA[path])
        if path.startswith("/api/agents/") and path.endswith("/background"):
            DATA[path]["background"].update(patch)
            return self.reply(dict(ok=True))
        self.send_error(404)
    def do_PATCH(self):
        path, patch = urlparse(self.path).path, self.body()
        parts = path.strip("/").split("/")
        if len(parts) == 3 and parts[:2] == ["api", "agents"]:
            for agent in DATA["/api/agents"]:
                if agent["id"] == parts[2]:
                    settings = patch.pop("settings", None)
                    agent.update({k: v for k, v in patch.items()})
                    if settings:
                        agent["settings"] = {**(agent.get("settings") or {}), **settings}
                    return self.reply(agent)
        if len(parts) == 3 and parts[:2] == ["api", "routines"]:
            for routine in DATA["/api/routines"]:
                if routine["id"] == parts[2]:
                    routine.update(patch)
                    return self.reply(routine)
        self.send_error(404)
    def do_POST(self):
        path = urlparse(self.path).path
        sent = self.body()
        if path == "/hang":
            Handler.hang["worst"] = max(Handler.hang["worst"], sent.get("ms", 0))
            Handler.hang["stalls"] += 1
            print(datetime.now().strftime("%H:%M:%S"), "stall", sent.get("ms"), "ms", flush=True)
        if path.startswith("/api/changes/") and path.endswith("/undo"):
            for change in DATA["/api/changes"]:
                if path == f"/api/changes/{change['id']}/undo":
                    change["undoneAt"] = "2026-10-22T12:05:00Z"
            return self.reply(dict(ok=True))
        # marking read and the like: nothing to keep
        self.reply(dict(ok=True))
    def log_message(self, *args):
        pass
if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=18747)
    parser.add_argument("--empty", action="store_true")
    parser.add_argument("--agents", action="store_true", help="richer agent data: models, a computer, runs, people (for the agent screens)")
    parser.add_argument("--history", type=int, default=0, help="fill the chat with this many messages (JumpTests)")
    parser.add_argument("--real", action="store_true", help="with --history: long answers with tables, code, links and emoji instead (FreezeTests)")
    parser.add_argument("--stream", action="store_true", help="an agent's reply streams into the chat (JumpTests)")
    parser.add_argument("--thread", type=int, default=0, help="with --history: this many replies in a thread on one message")
    parser.add_argument("--paged", action="store_true", help="honour limit and before, so Show earlier messages has something to load")
    parser.add_argument("--arrive", action="store_true", help="a new message lands every few seconds (JumpTests)")
    parser.add_argument("--every", type=int, default=14, help="with --arrive: seconds between messages; more than a test spends scrolling up, as each one brings the chat to its end")
    parser.add_argument("--quiet", action="store_true", help="the websocket stays open and silent")
    args = parser.parse_args()
    Handler.streams = args.stream
    if args.real:
        Handler.chunks = 4800
    Handler.quiet = args.quiet
    Handler.arrivals = args.arrive
    Handler.every = args.every
    Handler.paged = args.paged
    if args.history:
        add_real_history(args.history) if args.real else add_history(args.history, args.thread)
    if args.agents:
        add_agent_data()
    if args.empty:
        for path in ["/api/agents", "/api/tasks", "/api/vault/notes", "/api/nodes", "/api/teams", "/api/skills", "/api/connectors", "/api/routines"]:
            DATA[path] = []
        DATA["/api/memory/profile"]["items"] = []
        DATA["/api/settings/lead"] = dict(lead=None, leadId=None)
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
