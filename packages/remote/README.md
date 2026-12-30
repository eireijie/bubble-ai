# Bubble Remote (engine)

Use another computer from this one, and let agents you choose do the same. Bubble Remote is its own
app, separate from Bubble AI. This package is its engine: there are no screens yet.

## What it does

- **A computer plugged in with a USB KVM box** (Sipeed NanoKVM-USB, or Bubble Pocket). The other
  computer's picture arrives as a USB camera; keyboard and mouse go to it over a USB serial port.
  Nothing is installed on the other computer.
- **Your other computers**: it keeps a list and opens them in the app you already use (RustDesk,
  TeamViewer, AnyDesk, Remote Desktop, Screen Sharing/VNC, Chrome Remote Desktop, or a JetKVM, NanoKVM
  or PiKVM web page).
- **Agents**, over MCP, with a key each. You decide per computer whether an agent may look, control,
  or neither.

## What it can't do

- **Agents can only see and drive the plugged-in box.** For RustDesk, TeamViewer and the rest, Bubble
  Remote only opens the other app.
- It never stores a password. Each service's own app asks.
- TeamViewer on macOS and Linux, and Chrome Remote Desktop, have no documented way to open straight to
  one computer: the app or page opens and you pick (or paste the ID).
- Text is typed as key presses, so the layout (`us` or `uk`, Windows/Linux style) must match the other
  computer's. Characters outside it are refused, not guessed. A Mac set to "British" should use `us`
  on both sides.

## The rules for agents

- Off until you allow it. Control ends after an hour unless you choose otherwise. One agent controls a
  computer at a time.
- Your own mouse or keys stop an agent at once; it waits for 10 quiet seconds or until you hand back.
- Stop ends control and releases every key.
- With the box's hands-off switch on, nothing an agent does goes through.
- What agents do and are refused is kept in a log of the last 200 entries.
- A key only opens this app's own door, on `127.0.0.1`. To use it from an agent, add
  `http://127.0.0.1:<port>/mcp` with the header `Authorization: Bearer <key>` as an MCP connector. The
  agent has to run on this computer (not inside a virtual machine or on a server).

## How the pieces fit

| File | What it is |
| --- | --- |
| `src/ch9329.ts` | The box's serial protocol and `Kvm`, which makes sure no key stays held |
| `src/layout.ts` | Text and browser key events to keys; paste |
| `src/web-serial.ts`, `src/video.ts` | The window's side: serial port, camera, picture numbers, screenshot |
| `src/computers.ts`, `src/launch.ts` | The saved list and how each service opens |
| `src/agents.ts`, `src/mcp.ts` | `Desk` (grants, pause, stop, log) and the MCP server |

`src/browser.ts` exports what runs in a window; `src/index.ts` adds what needs Node. `Port` is only
`write`, `onData`, `close`, so an app can keep `Kvm` and `Desk` in its main process and pass the bytes
to and from the window that holds the serial port.

A screen must send the person's input through `desk.person(computerId)`, not straight to the `Kvm`,
so agents notice; call its `releaseAll` when the window loses focus (`releaseOnLostFocus`), and
`kvm.close()` when the app quits. If the app is killed, or the box loses its link to this computer
while a key is held, nothing can release it until the box is opened again.

## Try it with the pretend box

```
npx tsx packages/remote/scripts/try-fake.ts
```

It prints an MCP address and a key, and shows what the pretend box receives.

## Sources for the protocol

WCH's CH9329 serial protocol manual:
<https://www.wch.cn/uploads/file/20190508/1557278355473027.pdf>. Baud rate and USB serial ids match
Sipeed's <https://github.com/sipeed/NanoKVM-USB> (the code here is our own).
