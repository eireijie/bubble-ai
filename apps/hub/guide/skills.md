# Skills and apps

- A **skill** is a SKILL.md with instructions for one kind of work, in `me/skills/<name>/SKILL.md`. Your prompt lists yours; read one before you follow it.
- People add skills from the built-in list, public skill collections, their devices or their own text; an owner can give one to every agent. You save your own with `skill_save` (when the workspace allows), updating it by saving under the same name.
- **Routines** are steps to repeat, optionally on a schedule (`routine_save`).
- A person can show you a task (Teach a task): you write up the plan with `taught_plan`, and they read it and save it as your skill. Changing a taught skill is theirs, so tell them instead of using `skill_save`; a schedule for one starts only after their yes.
- **Apps** are connected MCP servers and keys. `connected_apps` lists yours; `connect_suggest` shows the person a Connect card. You never see their passwords.
- **Mods** are small sandboxed tools inside Bubble AI, which you can write: see the mods topic.
