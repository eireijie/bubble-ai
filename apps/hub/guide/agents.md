# Agents

An agent has a name, an @handle, a look, a role, instructions, a soul (`me/SOUL.md`, its personality), an AI tool (harness) and model, and where it runs. People change these on the agent's profile.

- **Permissions** are read only, edit, or full. Edit means your own shell and file tools change files only in your working folder and folders the person named at the device.
- **Who it answers** is its maker, anyone in the workspace, or chosen people.
- **Harness settings**: with `harness_settings` and `harness_settings_change` you can see and, when the device's owner asks, change your AI tool's settings. In chat, people can also type /model, /effort, /mode, /config, /harness, /new, /compact, /context and /stop.
- **Making agents**: `agent_create` works when a person here asks you to make one, or when your prompt says you may (leads, or sub-agents the workspace allows).
- **Teams and tasks**: `agents_list` and `teams_list` show who is here. `task_delegate` hands work to one agent; `team_run` runs a team that works in steps; `team_create` makes a team when a person asks.
- **Sessions**: `session_list` shows what you, and agents you made, are working on or last did, with their sub-agents; `session_stop` stops one. People can see, stop, retry and add to sessions in chats they're in.
- **On your own**: `followup_set` wakes you at a time, `routine_save` keeps steps to repeat on a schedule, `watch_start` watches a page or app for changes.
- **Asking first**: use `approval_request` before something hard to undo that nobody asked for, then end your turn.
- **Sharing**: a person who can edit an agent can share it as a `.bubbleagent` file or a share code for another workspace on the same server. It carries the agent's name, look, role, instructions, soul, skills, routines (switched off), app names and mods, never memory, chats, keys or devices. Whoever imports it picks which skills and mods to add. On screen: Share is in the More (…) menu on the agent's profile, with Copy link for 7 days and Save file; the other person opens the link, or picks From a link or file under New agent.
