## Example 1: state, a box and buttons

```json
{
  "format": "bubble-mod",
  "apiVersion": 1,
  "id": "guide.done-list",
  "name": "Done list",
  "publisher": "Bubble AI guide",
  "version": "1.0.0",
  "description": "Keeps a short list of what you finished today.",
  "capabilities": [],
  "code": "(i) => {\n  const s = i.state || { total: 0, log: [] };\n  const what = (i.fields.what || \"\").trim();\n  if (i.event === \"add\" && what) { s.total += 1; s.log = [what, ...s.log].slice(0, 20); }\n  if (i.event === \"reset\") { s.total = 0; s.log = []; }\n  return {\n    title: \"Done today\",\n    text: s.total ? s.total + \" finished:\\n- \" + s.log.join(\"\\n- \") : \"Nothing yet.\",\n    state: s,\n    fields: [{ id: \"what\", label: \"What did you finish?\" }],\n    actions: [{ id: \"add\", label: \"Add\" }, { id: \"reset\", label: \"Start over\" }]\n  };\n}"
}
```

Check it with `{"event":"open"}`, then `{"event":"add","fields":{"what":"Sent the invoice"}}`, then `{"event":"reset"}`.

## Example 2: memory requests in two rounds

It searches, reads the first hit, then shows it. Needs `memory.search` and `memory.read`.

```json
{
  "format": "bubble-mod",
  "apiVersion": 1,
  "id": "guide.note-finder",
  "name": "Note finder",
  "publisher": "Bubble AI guide",
  "version": "1.0.0",
  "description": "Finds a note and shows the first match.",
  "capabilities": [
    "memory.search",
    "memory.read"
  ],
  "code": "(i) => {\n  const query = (i.fields.query || \"\").trim();\n  const view = (text, more) => ({\n    title: \"Note finder\", text, state: i.state,\n    fields: [{ id: \"query\", label: \"Search for\", value: query }],\n    actions: [{ id: \"find\", label: \"Find\" }],\n    ...more\n  });\n  const got = Object.fromEntries(i.results.map((r) => [r.id, r.data]));\n  if (\"note\" in got && !got.note) return view(\"That note is gone.\");\n  if (got.note) return view(got.note.path + \"\\n\\n\" + got.note.content.slice(0, 2000), { state: { last: query } });\n  if (got.hits) {\n    if (!got.hits.length) return view(\"No note mentions \" + query + \".\");\n    return view(\"Reading.\", { requests: [{ id: \"note\", method: \"memory.read\", path: got.hits[0].path }] });\n  }\n  if (i.event === \"find\" && query) return view(\"Searching.\", { requests: [{ id: \"hits\", method: \"memory.search\", query }] });\n  return view(i.state ? \"Last search: \" + i.state.last : \"Type a word and press Find.\");\n}"
}
```

Check it with `{"event":"open"}`, then `{"event":"find","fields":{"query":"invoice"}}`.
