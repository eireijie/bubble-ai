# Mods

A mod is a small tool inside Bubble AI: one JavaScript function that takes input and returns a simple view (text, input boxes, buttons), and can, with permission, search, read and write memory notes. Owners and members open it under Marketplace → More → Community mods; agents assigned to it use `mod_list` and `mod_run`.

A mod cannot change Bubble AI's screens or settings, add themes or colours (not even to its own view, which is plain text, boxes and buttons), reach the internet, files, apps or devices, run by itself or on a timer, or keep secrets. For those, say so and suggest a connected app, a skill or a routine. (A routine can tell you to run a mod on a schedule.)

## Making one

1. Write the package.
2. `mod_check` it with sample input, once for `open` and once for each button, until every result is right. Nothing real is read or written: memory requests get made-up results.
3. `mod_propose` it: say why, which agents (handles) and which memory access. The owner sees its code and reach on a card. Then end your turn.
4. After a yes it is installed exactly as shown. To change it, raise `version` and propose again.

## Package

Only these fields; anything else is refused.

| Field | Rule |
| --- | --- |
| format | "bubble-mod" |
| apiVersion | 1 (a number) |
| id | 3 to 80 of a-z, 0-9, dot, dash; starts with a letter or digit. Keep it the same across versions |
| name | 1 to 80 characters |
| publisher | 1 to 80 characters (you) |
| version | three numbers, "1.0.0" |
| description | up to 240 characters: what it does, for the owner |
| capabilities | a list from "memory.search", "memory.read", "memory.write"; [] if none |
| code | up to 64,000 characters: one function expression, `(input) => ({ … })`. A new line in it is one backslash and an n; two backslashes means it was escaped twice and is refused |

## Input

`{ "event": string, "fields": object, "state": any, "results": array }`

- `event`: "open" when opened, otherwise the id of the button pressed.
- `fields`: what is typed in the view's boxes, by field id. Empty on open. At most 8, each up to 4,000 characters.
- `state`: what this mod returned as `state` last time for this person or agent (each has their own); null at first.
- `results`: answers to requests from the previous call; [] otherwise.

## Output

Return an object with only these keys, all optional:

- `title`: up to 120 characters.
- `text`: up to 16,000 characters of plain text (no HTML or markdown; newlines are kept).
- `state`: any JSON up to 32,000 characters, saved for next time.
- `fields`: up to 8 `{ "id", "label", "value" }`; id is 1 to 40 letters, digits, _ or -; label up to 80; value up to 4,000 (default "").
- `actions`: up to 8 buttons `{ "id", "label" }`.
- `requests`: up to 4 memory requests `{ "id", "method", "query"?, "path"?, "content"? }`; id and query up to 40 and 500 characters, path up to 500, content up to 16,000.

## Memory requests

Return `requests`; Bubble AI does them and calls the function again with the same event, fields and state, plus `results: [{ "id", "data" }]` for those requests only (earlier rounds' results are gone). Return the final view with no requests. At most 3 rounds of requests. `state` returned along with requests is ignored, so save it in the final view.

| method | needs | data |
| --- | --- | --- |
| memory.search | query | up to 10 of `{ "path", "title", "snippet" }` |
| memory.read | path | `{ "path", "title", "content", "frontmatter" }`, or null when there is no such note yet: handle that |
| memory.write | path, content | `{ "path" }`; replaces the whole note |

Paths are full ones such as "shared/list.md" (no `me/`). Each method must be in `capabilities` and granted by the owner, and runs with the access of whoever opened the mod, so a note they can't read or edit is refused. One result may be up to 32,000 characters. Writes happen one at a time and are not undone if something later fails; don't write again while handling a write's result.

## The sandbox and its limits

Each call starts fresh: nothing is kept except `state`. No `require`, `import`, `process`, `fetch`, `console`, timers, `window`, `document` or `Intl`. No `async` or promises. JSON, Math, Date, RegExp, Map, Set and ordinary JavaScript work. Each call has 100 ms, 16 MB of memory, a 512 KB stack and 64,000 characters of output.
