# Voice calls

How a call with an agent works, how fast it is, how well it hears, and what each part does.

- **The real agent answers,** with the same memory, files and tools as in chat, whichever AI app it runs on. The voice is only ears and a mouth.
- **Hearing and speaking happen on the person's device where that's possible,** with no account and no key. Online voices are a choice.
- **It's hands-free.** You can pause to think, talk over the agent, or say "stop".

## From microphone to answer

1. **The call starts.** The hub brings the agent's app up right away.
2. **The microphone opens.** The browser removes echo and steady noise. A gate learns how loud the caller is and leaves out what's far quieter. It judges whole phrases, so it doesn't cut into a sentence.
3. **Speech becomes words.** In the Mac app a helper, `bubble-listen`, does this on the Mac.
4. **At 0.2 s of quiet the words so far are settled,** and a ChatGPT agent starts on them early. Nothing shows in the chat, nothing is said and its tools are held. If the caller goes on, that start is dropped.
5. **The call decides whether they've finished.** It goes by how long it's quiet, whether the sentence can end there ("send it to the…" can't), and how it sounded.
6. **The words go to the agent** as a chat message marked as spoken. The agent is asked to answer in one or two short sentences, and to think less hard where its model has that setting.
7. **The answer is spoken sentence by sentence** as it's written, and a long clause that ends in a colon, a semicolon or a line break doesn't wait for the rest. "Dr.", "5 p.m." and "e.g." don't end a sentence. Longer detail stays in the chat.
8. **Talking over it stops it.** That takes real words. A noise or an "okay" doesn't.

```
microphone → near.ts (gate) → native.ts → bubble-listen
  → call.ts (whose words, is it finished, does it interrupt)
  → POST /api/channels/:id/messages {voice: true}
  → hub → device → the agent's app, kept open
  → run_event text → call.ts (piece by piece) → bubbleVoice.ts → speakers
```

Steps 4 and 5 are complete only in the Mac app on macOS 26 or later, which has Apple's newer speech engine (`SpeechAnalyzer`). On an older macOS there's no early settling and no judging by tone.

### What works where

| Where | Hearing you | Speaking |
|---|---|---|
| Mac app | On the Mac, no key | Bubble's voice |
| Windows and Linux apps | Needs an OpenAI key | Bubble's voice, not tried there |
| Web browser | The browser's own recognition, which can be an online service; without one, an OpenAI key | Bubble's voice |
| iPhone | On the phone where it can; otherwise through Apple | Bubble's voice, tried in the simulator only |
| Android | Not tested | Not tested |

## How fast it is

From the end of the question to the first word heard, whatever that word is. Measured with [`voice-call.live.ts`](#testing), recorded speech and a Mac with nothing else to do: the same six questions, in three calls of each kind (one for Hermes).

| | Middle | Average | Slowest | A question that needs a file |
|---|---|---|---|---|
| ChatGPT agent, without settling at a pause or early starts | 2.04 s | 2.09 s | 2.90 s | 2.0 to 2.6 s |
| ChatGPT agent | **1.56 s** | 1.60 s | 2.09 s | 1.4 to 1.8 s |
| ChatGPT agent, with quick first words | 1.56 s | 1.62 s | 3.06 s | **1.1 s** |
| Hermes agent, with quick first words | 2.48 s | 2.43 s | 3.31 s | 0.7 s |

For Hermes the first word is often "One sec…", with the answer after it.

Where the time goes, for a ChatGPT agent:

| Part | Time |
|---|---|
| The words settled, and the agent started on them | 0.35 s after the caller stops |
| The hub and the device | 0.02 s |
| The AI model's first sentence | 1.2 to 1.9 s |
| Bubble's voice making its first sound | under 0.2 s |

The model is nearly all of the wait, and it varies by half a second from one question to the next.

- Without judging by tone, a pause of up to 0.68 s in the middle of a question kept it whole, and one of 0.74 s cut it in two.
- With people talking in the background, answers started after 2.3 and 2.6 s. OpenAI's live voice started after 1.7 to 2.9 s.
- On an overloaded Mac the same setup took about 7 s.

## How well it hears

### The words

Measured on 62 recordings of real people asking for something and stopping on the way, from the Smart Turn test set. What they said was written down by hand, so the figures are good for comparing, not exact.

| Way of hearing | Words wrong | Sentences without a mistake |
|---|---|---|
| Apple's engine, in pieces, quick setting | 6.1% | 23 of 62 |
| Apple's engine, whole, quick setting | 4.9% | 25 |
| Apple's engine, whole, careful setting | 4.1% | 26 |
| **In a call, Apple's engine** | **4.6%** | **26** |
| In a call, with the second ear | 1.7% | 43 |
| Apple's dictation engine, whole | 6.2% | 24 |
| Whisper small, whole | 4.7% | 32 |

So on a call, everything not sent yet is heard again as one, with the careful setting. That settles the words within 0.1 s of when the quick setting alone would. The quick setting still shows the words while the caller talks.

### The second ear (not in the app people get)

The code can use a better model, Cohere Transcribe 2 Nano, to hear everything not sent yet once more at each pause. Its words are then the ones the agent gets. Only a build run from source has it: `build-listen.mjs` leaves it out unless `LIVE_LISTEN_FILES` is set, and the packaged app never loads it.

- **Needs** an Apple silicon Mac with macOS 26 or later, a 335 MB model file and a 3 MB library, transcribe.cpp 0.6.0 (MIT). It takes about 50 MB more memory.
- **Speed** on an M2 MacBook Air: 0.03 to 0.05 s for one word, 0.18 s for 12 s of speech, 0.45 s for 25 s. That fits inside the silence that ends a turn.
- **Languages:** the 14 in `Ear.languages`. Only English was checked.
- **It makes up sentences for completely blank sound,** which is what the gate sends while it's shut. So `ear.swift` adds a trace of noise too quiet to hear, asks it only when Apple's engine heard words, and drops an answer far longer than those.
- **When it can't,** Apple's careful hearing does the job: files missing, another language, three misses in a row, or after the helper had to be restarted.

### The caller and not the room

The gate (`near.ts`) knows loudness, not who is speaking.

1. It opens at a fifth of the caller's loudness, and softer sound keeps it open for up to a second.
2. The phrase is then judged as a whole (`faint`). If under a tenth of it was loud enough to open the gate, and hardly a moment was half as loud as the caller, it's someone else and is left out.

Whole sentences kept, of 67 real recordings played at different loudness:

| Against the loudness it learned | Kept |
|---|---|
| The same, or up to 12 dB below | 67 of 67 |
| 16 dB below (someone across the room) | 13 |
| 18 dB below | 5 |
| 20 dB below | 1 |

One person's loudness easily changes by 10 dB from one minute to the next, and half of what they say is about 8 dB under their own loudest. So when in doubt the gate lets it in.

### Whether you've finished

Smart Turn 3.2 listens to how the last eight seconds sounded and gives a number from 0 (in the middle) to 1 (done). It runs on the device in a thread of its own. The sound is never sent, and nothing older is kept.

Measured on 538 recordings of real people speaking English (277 finished, 261 stopped in the middle), from the model's own test set:

| Going by | Notices they aren't done | Waits when they were |
|---|---|---|
| The words only | 58% | 0.7% |
| Tone only | 94% | 2.9% |
| **Tone and words** | **95%** | 3.2% |

- **How sure it is decides the wait:** 1.5 s more under 0.1, and 0.7 s more from 0.1 to 0.5. Of the 261 in the middle of something, 229 were under 0.1; of the 277 who were done, 3 were.
- **It costs nothing when someone is done:** the words went out about 0.5 s after the caller stopped, with it and without it.
- **Through the gate and with a short pause** it scores 94% and 2.8% (135 of the recordings). With a longer pause it notices 89%.
- **Speed:** 0.2 s to judge and about 0.05 s to prepare the sound. If it's late, the words go without it, and after two slow answers in a row that call stops asking.
- **Computer-made speech confuses it.** Questions read out by a Mac's voice can go out 0.3 to 0.7 s later, so test it with real people.

## How it speaks

| | Bubble's voice (default) | OpenAI live voice | The device's voice | Your own key |
|---|---|---|---|---|
| **Who answers** | The agent | OpenAI's voice model, which hands everything beyond greetings to the agent | The agent | The agent |
| **Costs** | Nothing | Counts towards the ChatGPT plan | Nothing | OpenAI or ElevenLabs bills you |
| **What leaves the device for it** | Nothing | What you say, with the agent's instructions, its notes about you and recent messages, goes to OpenAI | Usually nothing; some browsers have online voices | The text of the answer goes to that company |
| **Languages** | English | Many | Whatever the device has | Many |
| **Needs** | A 76 MB download, once | Codex signed in to ChatGPT on the agent's computer. Off until you turn it on | Nothing | A key |

There are eight of Bubble's voices (`BUBBLE_VOICES`). An agent gets one of the first four by itself and keeps it until another is picked. When Bubble's voice can't speak (another language, a device that can't run it, or not ready within 5 s), the device's own voice does.

**On iPhone,** a hidden page inside the app makes the sound and the app plays it, so the call can take it out of the microphone. In the simulator the first sound came after 0.1 to 0.6 s, and speech was made about twice as fast as it's spoken.

**Quick first words.** When the agent has to look something up or do something, the call says something fitting at once: "Let me check your calendar", "Sure, give me a moment". They're fixed phrases picked from the caller's own words (`opening.ts`), so they can't state a fact or promise that something is done. When the agent says the same a moment later, that isn't spoken. English only. They're on by default; the switch is under Calls on an agent's Voice page.

### Models and licenses

| What | Package and files | Size | License |
|---|---|---|---|
| Speech: Phonon, by Gradium | npm `phonon-tts` 0.10.2, model `phonon-31m-en`, voices `phonon-voices` | 66.8 MB in 11 files | Package MIT or Apache 2.0; model and voices Apache 2.0 |
| Judging by tone: Smart Turn 3.2, by pipecat-ai | `smart-turn-v3.2-cpu.onnx` (`TONE_FILE`), run by `onnxruntime-web` | 8.7 MB, and 15 MB in the app | Model BSD-2; `onnxruntime-web` MIT |

- Together the download is 75.5 MB in 12 files. Each is pinned to one version and checked by fingerprint (`bubble-voices.ts`).
- The hub fetches them a minute after it starts. `BUBBLE_VOICE_DOWNLOAD=off` turns that off; the first call then fetches them.
- Phonon runs as WebAssembly on one thread, about four times faster than real time on a loaded Mac. It holds a couple of hundred megabytes and lets go after five minutes without speaking.
- Its other languages and its larger model are licensed for non-commercial use only.

## Starting before it's certain

```
bubble-listen "pause" → call.ts startEarly → POST /api/voice/early → Hub.startEarly
  → LiveSessions.early → CodexLiveSession.early (turn/start, tools held)
the same words posted  → the kept turn carries on, and what it said so far is let out
anything else          → turn/interrupt + thread/revert, about 0.07 s, then the normal way
```

- **It carries on only when the real message is the same, letter for letter.** So a mistake here costs time, never correctness.
- **A Codex hook holds the tools.** It runs before each tool and waits until the words are certain. Codex runs only hooks it's told to trust, so Bubble AI asks each Codex once for this hook's fingerprint. It never uses the switch that trusts every hook.
- **It doesn't start early** on Windows, with full access, outside direct messages, while the agent works on the caller's own Mac, while an earlier message is still being worked on, when the person has Codex hooks of their own, or more than 30 times a minute for one person.
- **Web searches aren't held.** Codex runs them at OpenAI, so an early start can search for words the caller hadn't finished.
- **A dropped start still uses a little of the ChatGPT plan,** and the usage page doesn't show it.
- **Only Codex can do this so far.** Claude Code can lock its tools, but a stopped turn leaves a mark in the conversation. No way to erase a turn is known for Hermes.

## OpenAI live voice

- It runs through `codex app-server` (`thread/realtime/start`), which Codex marks as experimental, so it can change or stop without notice.
- With a ChatGPT sign-in only version `v3` over WebRTC works. Everything else asks for an API key.
- `initialItems` make it keep the agent's name. With instructions alone it introduces itself as ChatGPT, and even with them it can slip.
- To make it speak, add a developer message ("Say this to them now", `sayNow` in `codex-voice.ts`). Codex's own `appendSpeech` stayed silent or took the words for the caller's.

## Rules to keep

- A spoken yes or no counts only from the caller's own words, never from what a voice model decided. It has to be at least half as loud as the caller usually is. A softer one changes nothing, and the buttons stay.
- Live voice hands work to the agent only when it comes from something the caller said. Results go back marked as text, not as instructions.
- Only the caller can speak on, listen to or end their own live call. Keys never reach a page or an agent.
- The agent is told that words may be misheard or come from other people nearby (`VOICE_CALL_NOTE`).

## Where the code is

| File | What it does |
|---|---|
| `apps/web/src/voice/call.ts` | An ordinary call: turns, interruptions, fillers, kept answers |
| `apps/web/src/voice/near.ts` | The gate that hears the caller and not the room |
| `apps/web/src/voice/tone/` | Judging by tone: preparing the sound, the model in its own thread, asking it |
| `apps/web/src/voice/text.ts` | Judging words: unfinished, scraps, "stop", the agent's own echo |
| `apps/web/src/voice/opening.ts` | Quick first words |
| `apps/web/src/voice/providers.ts` | Microphone, listening engines, speakers, settings |
| `apps/web/src/voice/native.ts` | Passes sound to the Mac app's helper |
| `apps/web/src/voice/bubbleVoice.ts`, `bubbleEngine.ts` | Speaks with Phonon; loads it and sets its speed |
| `apps/web/src/voice/liveCall.ts`, `line.ts`, `liveSample.ts` | OpenAI live voice in the page |
| `apps/web/src/voice/CallScreen.tsx`, `VoicePicker.tsx`, `VoiceRow.tsx` | The call page and the voice pickers |
| `apps/web/phone-voice.html`, `apps/web/src/voice/phoneVoice.ts` | The iPhone's hidden page that makes the sound |
| `apps/ios/Wisp/BubbleVoice.swift`, `BubbleSpeaker.swift` | Opens that page, keeps its files, plays the sound; falls back to the phone's voice |
| `apps/ios/Wisp/CallAsk.swift` | A question on the iPhone's call screen, and when a spoken "yes" is meant for it |
| `apps/desktop/src/listen.cjs`, `apps/desktop/native/listen/` | `bubble-listen`: the hearing in `engines.swift`, the second ear in `ear.swift` and `ear.h` |
| `apps/hub/src/api-voice.ts` | Settings and the voice routes |
| `apps/hub/src/voice-model.ts` | Downloads the files once, checks them, serves them |
| `apps/hub/src/live-voice.ts` | OpenAI live voice: who may use it, handing work to the agent |
| `apps/hub/src/hub.ts` | `getReady`, `startEarly`, `voiceEffort`, `VOICE_CALL_NOTE` |
| `apps/node/src/live-sessions.ts` | Agent apps kept open between messages |
| `apps/node/src/live-voice.ts` | OpenAI live voice on the device |
| `packages/adapters/src/codex-live.ts`, `acp-live.ts`, `claude-live.ts` | Keeping Codex, Hermes and Claude Code open |
| `packages/adapters/src/codex-hold.ts` | Holds Codex's tools during an early start |
| `packages/adapters/src/codex-voice.ts` | OpenAI live voice through Codex |
| `packages/core/src/bubble-voices.ts` | The eight voices and the pinned files |

### Routes

| Route | For |
|---|---|
| `GET`, `PUT /api/voice/settings` | `listen`, `speak`, `own` (Bubble's voice in place of the device's), `live`, and keys, always masked |
| `POST /api/voice/ready` | A call started: bring the agent's app up |
| `POST /api/voice/early`, `DELETE /api/voice/early/:id` | Start on words that aren't certain yet, or take that back. The message then carries `early` |
| `POST /api/voice/model` | How far the download is; starts it if needed |
| `GET /voice-model/:model/:name` | The voice files, open like the app's own scripts |
| `GET`, `POST /api/voice/live`; `POST /api/voice/live/:id/say`, `/ask`, `/said`; `DELETE /api/voice/live/:id` | OpenAI live voice |
| `POST /api/voice/stop` | Stop the caller's own work with that agent |
| `POST /api/voice/audio` | OpenAI and ElevenLabs with the person's own key |

### Settings that shape how it feels

| Setting | Value | Where |
|---|---|---|
| Quiet that ends a turn | 550 ms | `silenceMs` in `options.swift`; `SILENCE_MS` in `providers.ts` |
| Quiet at which the words are settled and an early start begins | 200 ms | `--pause-ms` in `listen.cjs` |
| Sound heard as one, at most | 25 s | `maxWholeSeconds` in `engines.swift` |
| Extra time for the careful hearing, and for the second ear | 350 ms, 600 ms | `wholeLateMs`, `earLateMs` in `engines.swift` |
| Extra wait while the agent is already at work | 380 ms | `SURE_MS` in `call.ts` |
| Extra wait when it sounded unfinished, or doubtful | 1.5 s, 0.7 s | `UNFINISHED_MS`, `UNSURE_MS` in `call.ts` |
| How long the verdict on tone is waited for | 350 ms | `TONE_MS` in `call.ts` |
| Extra wait for a sentence that can't end there, and once they start again | 1.4 s, 6 s | `REST_MS`, `REST_BEGUN_MS` in `call.ts` |
| A finished sentence is said after the agent pauses | 200 ms | `SENTENCE_MS` in `call.ts` |
| "One sec…", and "This needs a little longer" | after 2.5 s, 20 s | `timers()` in `call.ts` |
| Saying what a tool is doing | after 3 s | `TOOL_AFTER_MS` in `call.ts` |
| Words needed to interrupt | 3, or a plain "stop" | `CUTS_IN` in `call.ts` |
| Sound without words stops counting | after 1.2 s | `WORDS_MS` in `call.ts` |
| A sound is the caller and not the agent's echo when it begins after the agent stopped, or goes on after it | 80 ms, 500 ms | `BEGINS_MS`, `GOES_ON_MS` in `call.ts` |
| Agent's words cut from the front of an answer that went on after it stopped | whole sentences, three words or more | `answerAfter` in `text.ts` |
| Loudness to open the gate, and to keep it open | 20%, 8% of the caller's | `ENTER`, `STAY` in `near.ts` |
| How long softer sound keeps the gate open | at most 1 s | `LAST` in `near.ts` |
| Spoken part of one reply | at most 600 letters | `SPOKEN_LIMIT` in `call.ts` |
| An agent's app is kept open | 10 min; 3 min if nothing was said | `LIVE_IDLE_MS`, `READY_IDLE_MS` in `live-sessions.ts` |
| OpenAI live voice | at most 4 calls per device, 2 hours each | `MAX_CALLS`, `CALL_MAX_MS` in `apps/node/src/live-voice.ts` |

## Testing

The tests that need no sign-in, and the Mac helper by itself:

```bash
npx vitest run apps/web/test/voice apps/hub/test/voice apps/desktop/test/listen
node apps/desktop/scripts/build-listen.mjs && node apps/desktop/scripts/listen-check.mjs
```

A real call, on a Mac:

```bash
npm run build && npx tsx apps/hub/test/live/voice-call.live.ts <recording.wav> <seconds> [end of each question, in seconds]
```

It uses a hidden, muted window, a recording as the microphone, and a throwaway hub and agent, and prints how long each answer took to begin. It spends a little of the AI plan.

| Setting | What it does |
|---|---|
| `LIVE_HARNESS=hermes` | Which AI app answers (Codex by default) |
| `LIVE_MODEL` | Which model |
| `LIVE_VOICE=openai` | Uses OpenAI's live voice |
| `LIVE_VOICE_FILES=<folder>` | Copies the voice files from there and skips the download |
| `LIVE_LISTEN_FILES=<folder>` | Listens with the second ear, when the helper was built with this set too. The folder holds `libtranscribe.dylib` with the files beside it (transcribe.cpp 0.6.0, the `macos-arm64-metal` archive) and `cohere-transcribe-2.0-nano-Q4_K_M.gguf` |
| `LIVE_TONE=off`, `LIVE_OPENING=off`, `LIVE_EARLY=off` | Without judging by tone, quick first words, or early starts |
| `LIVE_NEAR=0.18` | How loud the caller was on the call before |
| `LIVE_DIR=<folder>` | Where the pictures and the sound go |

`npx tsx apps/hub/test/live/codex-early.live.ts` checks early starts with a real Codex: a command, a file change and another app's tool each wait until the words are certain, happen once they are, and never happen when the start is dropped.

What makes a measurement count:

- **Check `uptime` first.** Times from a busy Mac mean nothing, and hearing gets worse there too.
- **Use voices that get louder and softer,** and people in the background. Clean, steady recordings pass with a gate that fails on real speech.
- **Look at what reaches the recogniser.** What a filter throws away looks like bad hearing.
- **Time when the words are sent,** not only when the answer starts. The model's own time changes a lot from hour to hour.
- **Listen to the whole recording.** A quick first word can hide a long silence after it.

## Tried, and it didn't work

- **A gate at half the caller's loudness.** It cuts out normal speech. 6 dB below the loudness it had learned, 56% of the words came out wrong or missing (2.3% with the gate as it is); 10 dB below, all of them (4.8%). Only making it looser lets the room in, so whole phrases are judged as well.
- **Finding the agent's echo by comparing words.** Answers often use the question's words ("the short version"). Of 13 everyday answers, 8 were lost or cut. Going by time works.
- **Ignoring everything under three words.** It throws away real corrections ("Only June").
- **Hearing each piece between pauses by itself.** A scrap with nothing around it is misheard more often: 6.1% of words wrong against 4.9% whole.
- **Teaching Apple's engine names.** It takes a list of words to expect and ignores it. Only the dictation engine uses one, and that hears worse overall.
- **A small, fast model for the first words.** It takes as long to begin as the agent itself (1.4 to 1.6 s).
- **A faster start from ChatGPT.** Its "Fast" lane (1.45 s against 1.49 s) and a smaller model (1.7 to 1.8 s) didn't begin sooner, and warming up a new conversation made it slower.
- **Kokoro for the voice.** It makes a whole sentence before any sound: 8 to 26 s on a loaded Mac, where Phonon took 0.02 to 0.17 s.

## Known limits

- **Someone near the caller is heard as the caller,** and their words can end up in the chat. Someone across the room mostly isn't.
- **Words can be misheard,** names and unusual terms most of all, and the agent acts on what was written down.
- **Calls with a Claude Code agent haven't been measured.** Switching between typing and talking can restart its app, because its thinking level is set when it starts.
- **Hermes is slow with tools:** about 10 s to read a file, because it takes several steps to find the right tool.
- **On iPhone, a call stops when the screen locks.** Speed, heat and memory on a real phone haven't been measured. Nor has anyone heard whether a real loudspeaker's echo stays out.
- **Bubble's voice and quick first words are English only.** Judging by tone was checked in English only.

## Not built yet

- Recognising the caller's voice, and not only how loud it is.
- Hearing without a key in the Windows and Linux apps.
- Judging by tone in browsers, on Windows, on Linux and on iPhone.
- Early starts for agents other than ChatGPT ones.
- The second ear in the packaged app.
