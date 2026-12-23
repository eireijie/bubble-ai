# iPhone watchdog crash (0x8BADF00D) in long chats: fix notes

Two rounds. The first (2026-12-21, below) made it rarer and shipped in 0.1.17. This one takes out what caused it.

## 2026-12-23: the lists and the text box replaced

Four reports from 0.1.17 (202612212327) on iOS 26.7.3, in six minutes on 2026-12-22, on four launches in a row. In
each the chat had already frozen, and iOS ended the app as it was left:

- two in `LazySubviewPlacements.updateValue` (`PositionState.mainID`, `motionVectors`): the chat's lazy list
- two in `TextViewAdaptor._overrideSizeThatFits` → `enumerateCaretOffsets`: the message box, measuring the draft

### What it does now

- **The lists are plain stacks over a window of messages** (`MessageWindow.swift`), never lazy ones. A `LazyVStack`
  anchored at the bottom guesses the heights of rows it hasn't built, and with rows this uneven it can go on
  guessing. A plain stack measures everything it holds, so what it holds is bounded at both ends, by length of text as
  well as number of messages: three pages, however long the chat and however far back you read.
- **`PlaceKeeper` is the only thing that moves the scroll when the content changes size**, as UIKit sets the new size.
  SwiftUI's own anchor does it differently on iOS 26 and 27. Never make a scroll anchor depend on where the scroll is:
  that lays out without end.
- **Boxes that can hold long text are TextKit 1** (`PlainTextBox.swift`). `TextField(axis: .vertical)` and `TextEditor`
  are TextKit 2, and SwiftUI sizes them by walking every caret position of the text, several times per layout. Don't
  use them for anything that can be long.
- **One message is built at most 48 KB at a time** (`MarkdownText.shown`, "Show more"). The hub doesn't cap a reply.
- **Pictures, files and videos are read and decoded away from the main thread**, and bounded (`Picture`, `Store.read`).

### Measured

The real chat screen on the iOS 26.5 simulator, built with release optimization: the longest the main thread was busy
in one go (`ChatOpenTests`). iOS ends an app at 10 seconds.

| | 0.1.17 | now |
| --- | --- | --- |
| Open a long chat with a 60,000-character draft | 59.7 s | 0.5 s |
| Leave the app with that draft | 56.2 s | 0.6 s |
| Leave the app from a long chat | 3.5 s | 0.6 s |

### Crashes found by reading the code

Not in any report, but each ended the app at once:

- the microphone in the message box: the audio thread called a closure that belonged to the main actor
  (`Dictation.tap`; `SuddenEndTests` fails without the fix)
- a reply typed into a notification: UIKit's completion handler called off the main thread
- places turned on: `CLMonitor` opened twice under one name at launch
- a link to a picture with huge dimensions, and several long videos picked at once: out of memory
- values that trapped: the same agent twice, a repeated header, a number too big for `Int`, a logo with a huge arc

### Tests

- `WindowScrollTests`: 400 messages scrolled up and down, thrown about, and jumped through; what's on screen must not
  move by a point, and only a few pages may be built. Run it on every iOS version: 26 and 27 differ.
- `ChatOpenTests`: how long the main thread is busy opening, leaving, reading back and typing.
- `FreezeTests`, `JumpTests`, `ComposerStressTests`: the same with real gestures, against `Fixtures/hub.py`. The app
  times its own main thread (`HangMeter`, debug builds with `BUBBLE_HANGS=1`).

## 2026-12-21: the first round


Branch `fix/ios-watchdog-crash`, from `origin/main` at `cc0f860a`. Pushed up to `d7bd2c8b` as draft PR #255;
the review follow-ups below are local commits on top of it.

### The crash

Three TestFlight crash logs, build Wisp 0.1.16 (202612160040), iOS 26.7.3:

- `EXC_CRASH (SIGKILL)`, termination code `0x8BADF00D`: FrontBoard's watchdog killed an app whose
  main thread didn't answer a scene update or process exit in time.
- The main thread was at ~100% CPU for the whole window: 10.37 s of 10 s (Dec 19), 5.87 s of 5 s
  (Dec 20) and 9.86 s of 10 s (Dec 21).
- Where it was stuck:
  - Dec 20: `InsetViewLayout.sizeThatFits` → `ScrollViewLayoutComputer.sizeThatFits` →
    `_PaddingLayout.sizeThatFits` → `LazyVStackLayout.sizeThatFits` → `LazyStack.measureEstimates` →
    `ForEachState.applyNodes`
  - Dec 19: `StackPlacement.place` → `LazyHVStack.lengthAndSpacing` → `_LazyLayout_Subviews.applyNodes`
  - Dec 21: `ViewGraphRootValueUpdater.render` → `LazyLayoutViewCache.updateItemPhases()` →
    `AG::Graph::propagate_dirty`

## Root cause

All three are SwiftUI re-laying out the chat's lazy message list, over and over, on the main thread.
The list in `ChannelView.swift` (`ChannelView`, and `ThreadView` with the same shape) is
`.safeAreaInset(edge: .bottom) { bar }` around `ScrollView { LazyVStack { ForEach(Array(list.enumerated()), id: \.element.id) … }.padding(.bottom) }`.
The Dec 20 stack is exactly that nesting, read from the outside in. Several things fed it work:

1. **The bottom safe-area inset.** Every time the bar, the keyboard or the chat's state changed, the
   inset layout asked the scroll view for its size, and the lazy stack walked and estimated every row
   of the loaded history again (`measureEstimates` / `applyNodes`).
2. **The jump-down button's `away` flag.** It flipped at a single 320 pt threshold, inside
   `withAnimation`. While rows are being measured the content height wobbles, so near the threshold
   it could flip every frame, each time opening an animated transaction around the list's own layout.
3. **Following a streaming reply.** `.onChange(of: store.liveLength) { Bottom.follow(proxy) }` ran an
   animated `scrollTo` on *every streamed chunk*, for every run in every chat, whether or not you were
   at the end. Each animated scroll makes the lazy stack lay out and estimate rows; the next chunk
   started another before the last one settled.
4. **Observation too wide.** `ChannelView.body` / `ThreadView.body` read the live runs' words
   (`store.streaming(...)`, `store.liveLength`). `Store` is `@Observable`, so each streamed token
   re-ran the body, rebuilt the `ForEach` over every message and invalidated the lazy layout cache
   for all of them (the Dec 21 stack).

Each one is cheap on a short chat. On a long chat with a reply streaming in, together they kept the
main thread busy for longer than the watchdog allows.

## Reproduced, and the two causes the first pass missed (2026-12-21)

A fake hub with a 240-message, 700,000-character chat, streaming a reply in 40-character chunks every 25 ms for
20 s, froze 0.1.17 in the simulator (iPhone 17 Pro, iOS 26.5, debug builds): the chat went blank and the app sat at
100% CPU without ever recovering. The changes 1a to 1d below kept the chat on screen but **did not stop the
freeze**. A sample showed why:

- **Every chunk still redrew the message list.** `Store.handle` wrote `activityChannel`, `activityThread`,
  `activityPath` and `activity` for each `run_event`, and writing the same value into an observed dictionary still
  counts as a change. The chat reads them (`inThreads`). They are now written only when they differ (`Store.note`).
- **Each redraw took longer than a frame.** 85% of the main thread was `Message.date`: about five ISO formatter
  passes per message, for every message. An animated scroll then never got to finish. `Wire.date` now reads the
  hub's own format straight from the digits (`Wire.utc`) and leaves anything else to the formatters.

| Build | App CPU during the 20 s reply | CPU once it ended | List redraws during the reply |
| --- | --- | --- | --- |
| 0.1.17 | 21.2 s | 100%, never settles | not counted |
| 1a to 1d only | 21.5 to 21.9 s | 100%, never settles | not counted |
| with both fixes | 11.2 s | 0% | 6 |

## Changes

Each is its own commit. Revert several in reverse order, as later ones touch the same lines. One
dependency: `75fdbb92` (1c) uses the `ChatScroll` helpers added in `2057f4ec` (1b): the `ChatScroll`
enum itself, `ChatScroll.distance(_:)` and `band`/`away`. Reverting `2057f4ec` on its own breaks the
build: revert `75fdbb92` first, or keep those helpers when reverting `2057f4ec`.

### 1a. Message bar under the list, not in a bottom inset (`ChannelView.swift`)

`ChannelView` and `ThreadView` are now `VStack(spacing: 0) { messages; bottomBar }`. The keyboard
still pushes the bar up (the stack sits in the keyboard safe area), `.scrollDismissesKeyboard`,
`.defaultScrollAnchor(.bottom)`, the wall, the top inset and header are unchanged. The top
`.safeAreaInset` stays: it's the header, it doesn't change while you read or type, and the crash stacks
don't point at it.

- The jump-down button now floats over the bottom of the list (an overlay) instead of sitting in the
  bar's stack, so showing or hiding it no longer resizes the list. It sits in the same place, 6 pt
  above the bar.
- `.safeAreaInset` added a default 8 pt between the list and the bar (measured on the iOS 26.5
  simulator: a 50 pt inset gave 58 pt). The list keeps that as bottom padding (`Bottom.barGap`), so
  the last message rests the same distance above the bar as before.

### 1b. Hysteresis for `away`, no animated layout change (`ChannelView.swift`)

- `ChatScroll.band(distance)` turns the distance from the end into `near` (< 240 pt) / `between` /
  `far` (> 360 pt). The scroll-geometry watcher returns the band, so its action runs only when the
  band changes, not on every scrolled point.
- `ChatScroll.away(band, was:)`: far turns it on, near turns it off, between keeps the last value.
- `away` is set without `withAnimation`. The button's fade is an `.animation(_, value: away)` scoped
  to the button's own container inside the overlay, so it never reaches the list.

### 1c. Throttled, non-animated follow while a reply streams (`ChannelView.swift`, `ChatLive.swift`)

`ChatScroll.StreamFollow` (a pure value type) decides what to do with each streamed chunk:

- at most one follow per 180 ms; a chunk inside the interval asks for one trailing follow when the
  interval ends, so the last words are never left below the fold;
- no follow while the chat is away from its end, or after you start scrolling yourself, until a scroll
  of yours stops back at the end (within 32 pt);
- no follow when the content height hasn't changed since the last one (nothing new below);
- once the height comes back to a value it had at an earlier follow (the lazy list flipping between
  estimates, e.g. 3594 / 3649 / 3594), it stops following until something real happens: a new
  message, a send, or the down button (`reset`).

This adapts the `ChatScroll.EndHold` idea from `9da7fe3a` on `origin/claude/mobile-bug-notis`. That
branch reworked the chat's scroll model (scroll positions instead of `ScrollViewReader`), so the
commit was not cherry-picked; the idea was rebuilt for main's model.

`StreamFollower` (a class kept in `@State`, so its bookkeeping never redraws the chat) carries the
decisions out and scrolls with animations disabled. `followsStreaming(_:)` feeds it the content height
(`onScrollGeometryChange`) and your own scrolling (`onScrollPhaseChange`). `StreamWatch`, a tiny child
view, is the only thing that observes this chat's streamed length (`Store.liveLength(in:thread:)`,
which counts only this chat's runs). Discrete events (a new message, a send, the down button) scroll
with the same animation as before.

### 1d. Streamed words don't rebuild the message list (`Store.swift`, `ChatLive.swift`, `ChatBubbles.swift`, `ChannelView.swift`)

- `Store.liveSlots` lists which runs are writing where, without their words. `liveRuns`' `didSet`
  updates it, and assigns it only when it actually differs, so it changes when a run starts or ends,
  not per token.
- `Store.streamingIds(in:thread:)` reads `liveSlots`. The chat bodies use it for the streaming rows'
  ids, the empty-chat check and the arrival animation.
- `LiveReplyRow(runId:)` looks its run up itself and draws the same `StreamingRow`, so only that row
  observes the words. `WorkingRows` already observed `liveRuns` in its own body.
- `liveLength(in:thread:)` counts UTF-8 bytes (O(1) per run) instead of Characters.

Same rows, same order, same transitions; a streamed word now re-runs `LiveReplyRow` and `StreamWatch`,
not the chat.

### Secondary guards

Each was checked against `origin/main` (`cc0f860a`) first; all three were still unpatched there.
`origin/claude/mobile-bug-notis` has versions of these; only what is correct for main was taken (its
fenced-code-block renderer in `MarkdownText.attributed` is a feature change and was left out).

- **`MessageRow.swift`, `MarkdownText.pieces`.** A long message is drawn as paragraph-sized pieces so
  it never becomes one image as tall as the reply (a memory / Jetsam risk). On main, three shapes of
  message still came out as one piece: CRLF text (split on `"\n"`, but `"\r\n"` is a single
  Character in Swift), a ``` block whose lines are separated by blank lines (inside a block it only cut
  at a line with no blank line before it), and one huge line with no break. Now: `\r\n` → `\n`, split
  on `Character.isNewline`, and no piece ever exceeds `hardCap` (4,500 UTF-8 bytes): cut at the line
  break before the cap, inside a ``` block too (closed there and opened again with the same fence, so
  both halves render as code), and inside a line longer than that at Character boundaries (Unicode
  scalars only for a single Character larger than a piece). `Piece` gains `continues` and `reopened`
  to describe those cuts. Soft cuts at blank lines and an unclosed block at the end behave as before.
- **`AppLogo.swift`, `SVGShape.parse`** (runs on the main thread inside `path(in:)`). A character it
  didn't know (`"\r"`, `"\r\n"`, junk, numbers after `Z`) was neither skipped nor read, so the loop
  spun forever. Also `Character(cmd.uppercased())` trapped on a non-ASCII letter (`"ß"` → `"SS"`), and
  an arc cut off before its flags stepped past the end and sliced out of range. Now every whitespace is
  skipped, numbers are ASCII, a repeated command needs a number after it (never after `Z`), only ASCII
  letters are commands, `flag()` stays at the end, and an iteration that reads nothing ends the parse.
- **`TeamFlow.swift`.** Four `Dictionary(uniqueKeysWithValues:)` built from step ids (`stepGraph`,
  `stepOrder`, `graphProblem`, `inserting(after:)`) trap on a repeated id. They now keep the first value
  (`uniquingKeysWith:`), as `byId` in the same file already did, and `inserting(after:)` de-duplicates
  followers with the existing `uniq()`. Teams with unique ids give the same results.

## Commits

In order, oldest first (each a separate, revertible commit; the doc is the last commit):

- `43857ad9` iPhone: chat and thread lay the message bar out under the list, not in a bottom safe-area inset (1a)
- `2057f4ec` iPhone: the jump-down button's "away" state has hysteresis and no animated layout change (1b)
- `75fdbb92` iPhone: a streaming reply follows the end at most every 180 ms, without animation, and stops chasing a flipping height (1c)
- `4345bfb3` iPhone: streamed words redraw only the reply being written, not the chat's whole message list (1d)
- `8379513c` iPhone: a huge reply is always cut into capped pieces (CRLF, code blocks with blank lines, one giant line)
- `8a3f44b7` iPhone: an SVG logo with a stray character can no longer freeze the app in SVGShape.parse
- `109bce45` iPhone: a team with a repeated step id can no longer crash the app in the flow chart
- `d7bd2c8b` docs: iPhone watchdog crash (0x8BADF00D) fix notes

### Review follow-ups (local Codex review, round 2)

- `2b119187` iPhone: a chat that leaves the screen or switches conversation drops its waiting stream
  follow. `StreamFollower`'s trailing follow ran in an unstructured `Task` nothing cancelled; navigation
  can keep a chat alive, so `[weak self]` still resolved and the late follow scrolled a hidden chat.
  `StreamFollower.cancel()` drops the waiting follow (keeping the follow state); `StreamWatch` calls it
  on `.onDisappear` and calls `reset()` when its `channelId`/`thread` changes, which covers both
  `ChannelView` and `ThreadView`. The follow action and clock are injectable for tests.
- `9be4a781` iPhone: a code fence too long to copy at every cut no longer makes oversize pieces.
  `pieces` gave the code `max(256, hardCap - 2 fences)` bytes, so a long fence overshot `hardCap`
  (a 3,000-backtick fence around 1,000 characters gave 6,001- and 6,258-byte pieces, copying the fence
  at every cut). A block is now closed and opened again at a cut only when both fence copies plus
  `minLine` (256) bytes fit in `hardCap` (fences up to 2,121 backticks); a longer fence is never copied
  and that block is cut like plain lines. Ordinary fences behave as before. This still missed a case
  (fixed in `830c6215`, below): it counted only the backticks, not the info string.
- `9ab24817` This doc update.
- `830c6215` iPhone: a long fence with an info string no longer makes an oversize first piece.
  Codex found that `9be4a781` counted only the fence's backticks. The opening line (fence plus info
  string) can land alone in an empty piece, and the closing fence added at the next cut pushed that
  piece past `hardCap`: a 2,121-backtick fence with a 300-character info string gave a 4,543-byte piece
  (reproduced in a test before the fix, along with variants up to 6,622 bytes). Whether a block is
  closed and opened again at cuts is now decided once, when it opens, and also needs the whole opening
  line plus the closing fence to fit in `hardCap`. Otherwise the block is cut like plain lines. Every
  piece now stays within `hardCap` whatever the fence length or info string, and the text reassembles
  exactly. `~~~` fences aren't code blocks to the splitter (only ``` lines are), so their lines are
  cut like any other lines and stay capped as well. Only `NoteMarkdown` treats `~~~` as code.

## Tests

New tests:

- `WispTests/ChatScrollTests.swift` (new file; the project is generated by XcodeGen, so
  `xcodegen` was re-run in `apps/ios` and the regenerated `project.pbxproj` committed):
  - `ChatScrollTests`: bands, hysteresis, distances wobbling around 240, 360 and the old 320;
    `StreamFollow`: first chunk, the interval and the trailing follow, a 2 s burst of 100 chunks/s
    following at most once per interval, unchanged height, a height coming back
    (3172, 3594, 3649, 3594 …), 1,000 alternating heights, forgetting old heights, away, and holding
    while you scroll until you're back at the end.
  - `LiveSlotsTests`: with `withObservationTracking`, a streamed word does not notify readers of
    `streamingIds`, while the per-chat length does; a run starting / ending does.
- `WispTests/LongMessageTests.swift`: CRLF, CRLF paragraphs, lone CR / U+2028, a double-spaced code
  block, a 5-backtick fence, one giant line alone / between paragraphs (with a multi-scalar emoji) /
  inside a block, a 10 KB single Character, 12,000 blank lines and an unclosed trailing block. Every
  piece is within `hardCap`, and the pieces reassemble to the original (with `\r\n` as `\n`).
- `WispTests/SVGShapeTests.swift` (new file): parses on a detached thread with a 5 s timeout, so a
  regression fails instead of hanging the run: CR / CRLF / NBSP / U+2028, junk, numbers after Z,
  non-ASCII letters and digits, cut-off input, and 300 random junk strings.
- `WispTests/TeamFlowTests.swift`: a team that repeats a step id, and inserting after a step whose
  `nexts` repeat a follower.

### Full run

```
xcodebuild test -project apps/ios/Wisp.xcodeproj -scheme Wisp \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro,OS=26.5' \
  -derivedDataPath /tmp/wisp-ios-fix-dd
```

`** TEST SUCCEEDED **` (about 23 minutes, mostly the existing BubbleFit geometry tests):

| Bundle | Run | Passed | Failed | Skipped |
| --- | --- | --- | --- | --- |
| WispTests | 563 | 562 | 0 | 1 (`LiveHubChatTests`, needs `BUBBLE_HUB` / `BUBBLE_TOKEN`) |
| WispUITests | 9 | 0 | 0 | 9 (all need `BUBBLE_HUB` / `BUBBLE_TOKEN`) |

That full run was before the review follow-ups. The new tests all ran: ChatScrollTests 15, LiveSlotsTests 2, SVGShapeTests 7, LongMessageTests 15
(11 new), TeamFlowTests 45 (2 new). A partial baseline run of `WispTests` on unmodified main
(stopped after 48 tests to free the simulator) had no failures either.

### Targeted run after the review follow-ups

```
xcodebuild test -project apps/ios/Wisp.xcodeproj -scheme Wisp \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro,OS=26.5' \
  -derivedDataPath /tmp/wisp-ios-fix-dd \
  -only-testing:WispTests/ChatScrollTests -only-testing:WispTests/LiveSlotsTests \
  -only-testing:WispTests/LongMessageTests -only-testing:WispTests/SVGShapeTests \
  -only-testing:WispTests/TeamFlowTests
```

`** TEST SUCCEEDED **`: 91 tests, 0 failures. ChatScrollTests 19, LiveSlotsTests 2, LongMessageTests 18,
SVGShapeTests 7, TeamFlowTests 45.

After `830c6215` (same command): `** TEST SUCCEEDED **`, 95 tests, 0 failures. ChatScrollTests 19,
LiveSlotsTests 2, LongMessageTests 22, SVGShapeTests 7, TeamFlowTests 45. The 4 new LongMessageTests
cover Codex's info-string case, fence lengths 3 to 3,000 (either side of the limit) with info strings
from 0 bytes to almost a whole piece, an ordinary ```` ```swift ```` block that still wraps, and `~~~`
fences (3, 2,121 and 3,000 tildes with info strings). With the old `pieces`, the first two fail
(4,543 bytes in Codex's case).

New in the follow-ups: ChatScrollTests 4 (`StreamFollower`: a waiting follow fires when the interval
ends; `cancel()` stops it; `cancel()` keeps the follow state; `reset()` stops it), LongMessageTests 3
(Codex's 3,000-backtick case, a 5,000-backtick fence, and fence lengths 3 to 5,000 either side of the
limit). With the old `pieces`, the 3,000-backtick and limit tests fail (1,387 assertion failures); the
5,000-backtick case was already bounded (a fence longer than `hardCap` is hard-split and never opens a
block) and stays as a guard. BubbleFitTests were not re-run.

### In the simulator, against the fixture hub

`WispUITests/Fixtures/hub.py` (a local fake hub with made-up data, port 18791, no real hub or real
data) on the iPhone 17 Pro simulator, iOS 26.5:

- `TypingTests.testTypingInTheMessageBar` passed on this branch (it opens the chat and types plain
  text, `/`, `@`, emoji and edits in the message bar).
- A throwaway screenshot test (not committed) opened the chat at rest, focused and typing, on this
  branch and on unmodified main. The message bar sits in the same place, rises above the keyboard,
  and the gap between the last message and the bar is the same within a point on both.
- `NavigationTests.testFourTabsSettingsAndChat` **fails on both this branch and unmodified main**,
  at the same line (`NavigationTests.swift:47`): there's no navigation-bar back button on the profile's
  "Needs you" page, before the test ever opens a chat. Pre-existing and unrelated; not changed here.

## Caveats

- Not reproduced on a device. The crash is a timing problem on a long chat with a reply streaming in;
  the fix removes each source of repeated layout the stacks point at, and the pure pieces are unit
  tested, but no test measures main-thread time. The real check is a TestFlight build on a long chat
  (and the crash reports going quiet).
- The jump-down button now floats over the bottom of the list instead of pushing the composer area
  up by its height when it appears. It sits in the same place.
- Messages no longer draw under the bar's transparent margins while scrolling: the list now ends at
  the top of the bar (the scroll view clips there). At rest, the last message sits where it did.
- If you scroll yourself while a reply streams in and stop more than 32 pt above the end, following
  stops until you scroll back to the end, tap the down button (shown past 360 pt) or a new message
  arrives. Before, every chunk pulled you back to the end. If the content height ever repeats an
  earlier value during a stream (the loop guard), following also stops until one of those.
- A new message or a send still scrolls to the end with the old animation, even when you're far up
  (unchanged from main).
- `MarkdownText.pieces`: a ``` block inside a longer ````` fence is still treated as closing it (the
  splitter's fence tracking was already that simple), and a line that looks like a fence but is
  longer than a whole piece is cut as ordinary text. A single Character bigger than a piece (thousands
  of combining marks) is cut between its scalars. All pathological.
- `SVGShape.parse` now stops at the first thing it can't read, so a logo with junk in its path draws
  up to that point instead of freezing.
- `TeamFlow`: a team with a repeated step id no longer crashes; the first step with that id wins, so
  the duplicate is effectively ignored (and the checks may call the team a circle). No duplicate id
  check was added for the person editing it.
- Committed only, nothing pushed. The new test file needed `xcodegen` (the project is generated from
  `apps/ios/project.yml`); the regenerated `project.pbxproj` only adds the two new test files.
