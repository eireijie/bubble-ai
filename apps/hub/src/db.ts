import crypto from "node:crypto";
import Database from "better-sqlite3";
import { atLeast, pathKey, splitConversations, type ChatPoint, type MemoryLevel } from "@bubble-ai/core";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  password_hash TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','member','guest')),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE IF NOT EXISTS device_invites (
  hash TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, last_seen TEXT, catalog_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  handle TEXT NOT NULL, name TEXT NOT NULL, harness TEXT NOT NULL, model TEXT,
  node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
  groups_json TEXT NOT NULL DEFAULT '[]', instructions TEXT NOT NULL DEFAULT '',
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, handle)
);
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('session','agent','node')),
  subject_id TEXT NOT NULL, workspace_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, last_used TEXT
);
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('channel','dm')), topic TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, name)
);
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  member_kind TEXT NOT NULL CHECK (member_kind IN ('user','agent')), member_id TEXT NOT NULL,
  PRIMARY KEY (channel_id, member_kind, member_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  thread_id TEXT, author_kind TEXT NOT NULL, author_id TEXT NOT NULL,
  body TEXT NOT NULL, parts_json TEXT NOT NULL DEFAULT '[]', hop INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel_id, created_at);
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id, created_at);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL, thread_id TEXT, trigger_message_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed','cancelled')),
  hop INTEGER NOT NULL, error TEXT, created_at TEXT NOT NULL, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  from_kind TEXT NOT NULL, from_id TEXT NOT NULL, to_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  title TEXT NOT NULL, brief TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','in_progress','done','failed')),
  result TEXT, channel_id TEXT, thread_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  team_id TEXT, branch TEXT, review_of TEXT, merged_at TEXT, parent_id TEXT
);
CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_json TEXT NOT NULL, grantee_json TEXT NOT NULL, perms_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS access_rules (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path TEXT NOT NULL, path_key TEXT NOT NULL, subject TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('none','read','edit','manage')), startup INTEGER NOT NULL DEFAULT 0,
  created_by_kind TEXT, created_by_id TEXT, created_at TEXT NOT NULL,
  UNIQUE (workspace_id, path_key, subject)
);
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  lead_id TEXT REFERENCES agents(id) ON DELETE SET NULL, reports_to TEXT REFERENCES agents(id) ON DELETE SET NULL,
  channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL, folder TEXT NOT NULL,
  repo TEXT, base_branch TEXT NOT NULL DEFAULT 'main', created_at TEXT NOT NULL,
  UNIQUE (workspace_id, name)
);
CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT '', role_notes TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (team_id, agent_id)
);
CREATE TABLE IF NOT EXISTS discussions (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE, thread_id TEXT NOT NULL,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL, topic TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '',
  participants_json TEXT NOT NULL, moderator_id TEXT NOT NULL, rounds INTEGER NOT NULL, round INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('running','summarizing','done','cancelled')), decision_path TEXT,
  started_by_kind TEXT NOT NULL, started_by_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reactions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, emoji TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, actor_kind, actor_id, emoji)
);
CREATE TABLE IF NOT EXISTS channel_reads (
  user_id TEXT NOT NULL, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  last_read_at TEXT NOT NULL,
  PRIMARY KEY (user_id, channel_id)
);
CREATE TABLE IF NOT EXISTS sections (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS computers (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('device','vm','window','orgo')),
  node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE, config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ready', status_text TEXT NOT NULL DEFAULT '',
  help_json TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  thread_id TEXT, summary TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied')), decided_by TEXT, note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, decided_at TEXT
);
CREATE TABLE IF NOT EXISTS storage_connections (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, service TEXT NOT NULL, kind TEXT NOT NULL, url TEXT, account TEXT NOT NULL DEFAULT '',
  sign_in TEXT NOT NULL, login_item_id TEXT, secret_enc TEXT, folders_json TEXT NOT NULL DEFAULT '[]',
  all_agents INTEGER NOT NULL DEFAULT 0, always_json TEXT NOT NULL DEFAULT '[]', problem TEXT,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS storage_agents (
  connection_id TEXT NOT NULL REFERENCES storage_connections(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY (connection_id, agent_id)
);
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, name TEXT NOT NULL, note_path TEXT NOT NULL,
  schedule TEXT, timezone TEXT NOT NULL DEFAULT 'UTC', channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'ready',
  created_by_kind TEXT NOT NULL, created_by_id TEXT NOT NULL, last_run_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace_settings (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, key)
);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK (role IN ('owner','member','guest')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  used_by TEXT, used_at TEXT, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL, counter INTEGER NOT NULL DEFAULT 0, transports_json TEXT NOT NULL DEFAULT '[]',
  rp_id TEXT NOT NULL, name TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, last_used TEXT
);
CREATE INDEX IF NOT EXISTS passkeys_by_user ON passkeys(user_id);
-- codes that let someone choose a new password (password-reset.ts); one per person
CREATE TABLE IF NOT EXISTS password_resets (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT, created_by TEXT, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS computer_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
  actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS computer_log_by_computer ON computer_log(computer_id, id);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  uploader_kind TEXT NOT NULL, uploader_id TEXT NOT NULL, channel_id TEXT, created_at TEXT NOT NULL
);
-- the drive (drive.ts): folders and files; bytes live under <data>/drive, named by their hash
CREATE TABLE IF NOT EXISTS drive_items (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path TEXT NOT NULL, path_key TEXT NOT NULL, parent_key TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file','folder')), mime TEXT, size INTEGER, sha256 TEXT, version INTEGER,
  updated_by_kind TEXT NOT NULL, updated_by_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  trashed_at TEXT, trash_id TEXT, trashed_by_kind TEXT, trashed_by_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS drive_items_live ON drive_items(workspace_id, path_key) WHERE trashed_at IS NULL;
CREATE INDEX IF NOT EXISTS drive_items_parent ON drive_items(workspace_id, parent_key);
CREATE INDEX IF NOT EXISTS drive_items_trash ON drive_items(workspace_id, trash_id);
CREATE TABLE IF NOT EXISTS drive_versions (
  item_id TEXT NOT NULL REFERENCES drive_items(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, by_kind TEXT NOT NULL, by_id TEXT NOT NULL,
  at TEXT NOT NULL, source TEXT NOT NULL DEFAULT '', kept INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, version)
);
CREATE INDEX IF NOT EXISTS drive_versions_blob ON drive_versions(sha256);
CREATE TABLE IF NOT EXISTS connectors (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mcp-stdio','mcp-http','secret')), catalog_id TEXT,
  command TEXT, args_json TEXT NOT NULL DEFAULT '[]', url TEXT, headers_json TEXT NOT NULL DEFAULT '{}',
  env_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT NOT NULL,
  UNIQUE (workspace_id, name)
);
CREATE TABLE IF NOT EXISTS agent_connectors (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  connector_id TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, connector_id)
);
CREATE TABLE IF NOT EXISTS connector_told (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  connector_id TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
  told_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, connector_id)
);
CREATE TABLE IF NOT EXISTS device_tools (
  connector_id TEXT PRIMARY KEY REFERENCES connectors(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL, tools_json TEXT NOT NULL DEFAULT '[]', error TEXT, checked_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, slug TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL CHECK (source IN ('catalog','custom','taught','learned')), catalog_id TEXT, tags_json TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (workspace_id, slug)
);
CREATE TABLE IF NOT EXISTS push_devices (
  token TEXT PRIMARY KEY, session_hash TEXT NOT NULL REFERENCES tokens(hash) ON DELETE CASCADE,
  user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, platform TEXT NOT NULL DEFAULT 'ios',
  bundle_id TEXT, environment TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS push_devices_by_user ON push_devices(user_id);
CREATE TABLE IF NOT EXISTS agent_skills (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, skill_id)
);
CREATE TABLE IF NOT EXISTS background (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1, every_minutes INTEGER NOT NULL DEFAULT 60,
  quiet_start TEXT NOT NULL DEFAULT '22:00', quiet_end TEXT NOT NULL DEFAULT '07:00',
  next_at TEXT, next_reason TEXT NOT NULL DEFAULT '', last_at TEXT, last_note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, user_id)
);
CREATE TABLE IF NOT EXISTS followups (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, user_id TEXT,
  due_at TEXT NOT NULL, note TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','cancelled')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS followups_due ON followups(status, due_at);
CREATE TABLE IF NOT EXISTS chat_loops (
  channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('open','waiting','done','closed')), summary TEXT NOT NULL DEFAULT '',
  nudges INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS checkback_off (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, user_id)
);
CREATE TABLE IF NOT EXISTS connector_auth (
  connector_id TEXT PRIMARY KEY REFERENCES connectors(id) ON DELETE CASCADE,
  required INTEGER NOT NULL DEFAULT 1, redirect_url TEXT, client_json TEXT, tokens_json TEXT, expires_at TEXT,
  verifier TEXT, state TEXT, signed_in_by TEXT, error TEXT, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY, secret_hash TEXT, name TEXT NOT NULL DEFAULT '', redirect_uris_json TEXT NOT NULL,
  auth_method TEXT NOT NULL DEFAULT 'none', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_grants (
  id TEXT PRIMARY KEY, client_id TEXT NOT NULL, client_name TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL, refresh_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used TEXT
);
CREATE TABLE IF NOT EXISTS vault_tokens (
  id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, last_used TEXT
);
CREATE TABLE IF NOT EXISTS channel_prefs (
  user_id TEXT NOT NULL, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  notify TEXT NOT NULL DEFAULT 'default', starred INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, channel_id)
);
CREATE TABLE IF NOT EXISTS pins (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  pinned_by_kind TEXT NOT NULL, pinned_by_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (channel_id, message_id)
);
CREATE TABLE IF NOT EXISTS changes (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, lines_json TEXT NOT NULL, undo_json TEXT NOT NULL,
  created_at TEXT NOT NULL, undone_at TEXT
);
CREATE INDEX IF NOT EXISTS changes_by_user ON changes(workspace_id, user_id, created_at);
-- what each chat run was asked and which tools it used, so the hub sees an agent doing the same kind of task again
CREATE TABLE IF NOT EXISTS community_mods (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, id TEXT NOT NULL,
  package_json TEXT NOT NULL, hash TEXT NOT NULL, grants_json TEXT NOT NULL, agents_json TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 0, installed_at TEXT NOT NULL, PRIMARY KEY(workspace_id,id)
);
-- A share code for an agent: only its hash, with the package as it was when the code was made.
CREATE TABLE IF NOT EXISTS agent_share_codes (
  id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  package_json TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL, revoked_at TEXT, uses INTEGER NOT NULL DEFAULT 0
);
-- State survives uninstall/reinstall; removing executable code never deletes a person's work.
CREATE TABLE IF NOT EXISTS community_mod_state (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, mod_id TEXT NOT NULL,
  actor TEXT NOT NULL, state_json TEXT NOT NULL, PRIMARY KEY(workspace_id,mod_id,actor)
);
CREATE TABLE IF NOT EXISTS auto_memory_state (
  key TEXT PRIMARY KEY, value_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_shapes (
  run_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  words TEXT NOT NULL, tools TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_shapes_by_agent ON task_shapes(agent_id, created_at);
CREATE TABLE IF NOT EXISTS model_connections (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('oauth','key')), label TEXT NOT NULL,
  account TEXT, plan TEXT, secret_json TEXT NOT NULL, usage_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT, last_error TEXT
);
CREATE INDEX IF NOT EXISTS model_connections_by_user ON model_connections(workspace_id, user_id);
CREATE TABLE IF NOT EXISTS computer_catalogs (
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, computer_id TEXT NOT NULL,
  catalog_json TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (node_id, computer_id)
);
CREATE TABLE IF NOT EXISTS watches (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, service TEXT NOT NULL, label TEXT NOT NULL,
  connector_id TEXT REFERENCES connectors(id) ON DELETE CASCADE, secret_json TEXT NOT NULL DEFAULT '{}', config_json TEXT NOT NULL DEFAULT '{}',
  cursor TEXT, every_minutes INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
  last_polled_at TEXT, next_poll_at TEXT, last_error TEXT, created_by TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_agents (
  watch_id TEXT NOT NULL REFERENCES watches(id) ON DELETE CASCADE, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY (watch_id, agent_id)
);
CREATE TABLE IF NOT EXISTS app_events (
  id TEXT PRIMARY KEY, watch_id TEXT NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, user_id TEXT NOT NULL,
  service TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, title TEXT NOT NULL, url TEXT, actor TEXT, preview TEXT,
  happened_at TEXT NOT NULL, created_at TEXT NOT NULL, run_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS app_events_once ON app_events(watch_id, agent_id, item_id, happened_at);
CREATE INDEX IF NOT EXISTS app_events_waiting ON app_events(run_id, agent_id);
-- what agents raised with a person on their own, one row per thing across all agents: raised once, reminded at most once
CREATE TABLE IF NOT EXISTS person_mentions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, about TEXT NOT NULL,
  agent_id TEXT, message_id TEXT, said_at TEXT NOT NULL, due_at TEXT, answered_at TEXT,
  reminded_at TEXT, reminder_agent_id TEXT, reminder_message_id TEXT,
  PRIMARY KEY (user_id, about)
);
CREATE INDEX IF NOT EXISTS person_mentions_messages ON person_mentions(message_id);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  keys_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_placements (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, stamp TEXT NOT NULL, handoff TEXT NOT NULL DEFAULT '',
  handoff_pending INTEGER NOT NULL DEFAULT 0, moved_from TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, channel_id)
);
-- whose screen the session an agent's app keeps for a chat was shown, and what that session is called (screen-sessions.ts)
CREATE TABLE IF NOT EXISTS screen_sessions (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL DEFAULT '', base TEXT NOT NULL, stamp TEXT NOT NULL DEFAULT '', seen_json TEXT NOT NULL DEFAULT '[]',
  used_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, channel_id, thread_id, base)
);
-- a task someone showed an agent once (core taught.ts): what was recorded, the plan made from it, and where it was asked
CREATE TABLE IF NOT EXISTS taught_tasks (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, created_by TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','review','saved')), recording_json TEXT NOT NULL, plan_json TEXT,
  skill_id TEXT, version INTEGER NOT NULL DEFAULT 0, write_run_id TEXT, channel_id TEXT, thread_id TEXT,
  -- the message that last asked for the plan, while it hasn't been handed in
  asked_message_id TEXT,
  -- plan_rev counts a person's own changes; asked_rev is what it was when the agent was last asked, so its answer never writes over them
  plan_rev INTEGER NOT NULL DEFAULT 0, asked_rev INTEGER NOT NULL DEFAULT 0,
  reviewed_version INTEGER, reviewed_at TEXT, reviewed_by TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS taught_tasks_by_agent ON taught_tasks(agent_id, thread_id);
-- every saved version of a task, so an older one can be brought back and a schedule runs the one its person looked over
CREATE TABLE IF NOT EXISTS skill_versions (
  task_id TEXT NOT NULL REFERENCES taught_tasks(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  plan_json TEXT NOT NULL, skill_md TEXT NOT NULL, by_kind TEXT NOT NULL, by_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, version)
);
-- one run-through of a task: which plan (and step) was tried, and how each step went
CREATE TABLE IF NOT EXISTS taught_tries (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES taught_tasks(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  plan_hash TEXT NOT NULL, plan_json TEXT NOT NULL, step_id TEXT, inputs_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('waiting','running','worked','failed')), steps_json TEXT NOT NULL DEFAULT '[]', note TEXT,
  run_id TEXT, message_id TEXT, channel_id TEXT, asked_by TEXT NOT NULL, say TEXT, created_at TEXT NOT NULL, ended_at TEXT
);
CREATE INDEX IF NOT EXISTS taught_tries_by_task ON taught_tries(task_id, created_at);
CREATE TABLE IF NOT EXISTS agent_workspace_grants (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  access TEXT NOT NULL CHECK (access IN ('read','edit')), granted_by TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, workspace_id)
);
CREATE TABLE IF NOT EXISTS visitor_names (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, agent_id TEXT NOT NULL,
  name TEXT NOT NULL, handle TEXT NOT NULL, appearance_json TEXT, from_workspace_id TEXT NOT NULL, from_workspace_name TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, agent_id)
);
CREATE TABLE IF NOT EXISTS vault_items (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('login','credential','note')), name TEXT NOT NULL,
  site TEXT, username TEXT, hosts_json TEXT NOT NULL DEFAULT '[]', keys_json TEXT NOT NULL DEFAULT '[]',
  sealed TEXT NOT NULL, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS vault_grants (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, item_ref TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, granted_by TEXT, granted_at TEXT NOT NULL, until TEXT,
  PRIMARY KEY (workspace_id, item_ref, agent_id)
);
-- an agent a person said "No" to for one item: it can't use it and can't ask
CREATE TABLE IF NOT EXISTS vault_blocks (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, item_ref TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, blocked_by TEXT, blocked_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, item_ref, agent_id)
);
CREATE TABLE IF NOT EXISTS vault_audit (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  item_ref TEXT NOT NULL, item_name TEXT NOT NULL, action TEXT NOT NULL, agent_id TEXT,
  actor_kind TEXT NOT NULL, actor_id TEXT, detail TEXT NOT NULL DEFAULT '', at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS vault_audit_item ON vault_audit(workspace_id, item_ref, at);
CREATE TABLE IF NOT EXISTS handoff_reads (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, path TEXT NOT NULL, read_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, path)
);
-- what a run is doing and the sub-agents its app started (sessions.ts)
CREATE TABLE IF NOT EXISTS run_activity (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  started_at TEXT, last_at TEXT, step TEXT, steps_json TEXT NOT NULL DEFAULT '[]', subagents_json TEXT NOT NULL DEFAULT '[]',
  steerable INTEGER NOT NULL DEFAULT 0,
  -- a device that was offline when its run was stopped: it's told when it's back
  stop_node TEXT
);
-- devices that went away and aren't back to stay (absences.ts)
CREATE TABLE IF NOT EXISTS device_absences (
  node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE, since TEXT NOT NULL,
  quit INTEGER NOT NULL DEFAULT 0, needed_by TEXT, told_at TEXT
);
CREATE INDEX IF NOT EXISTS runs_by_chat ON runs(agent_id, channel_id, thread_id, created_at);
-- sessions a person paused (sessions.ts); run_id: the run that was interrupted, or the one still waiting to start
CREATE TABLE IF NOT EXISTS paused_sessions (
  session_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  paused_by_kind TEXT NOT NULL, paused_by TEXT NOT NULL, paused_at TEXT NOT NULL
);
-- when someone last opened a session an agent has besides its main chat (that one is in channel_reads)
CREATE TABLE IF NOT EXISTS session_reads (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, thread_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL, PRIMARY KEY (user_id, thread_id)
);
`;

/** Columns added after a table first shipped. CREATE TABLE IF NOT EXISTS won't add them to existing databases. */
const ADDED_COLUMNS: [table: string, column: string, definition: string][] = [
  // the device whose own sign-in a connection shares ("Use this sign-in"), kept in step both ways
  ["model_connections", "shared_node_id", "TEXT"],
  // the message a reply quotes (an inline quote, not a thread)
  ["messages", "reply_to_id", "TEXT"],
  // a key's hosts for vault_fetch (secret connectors)
  ["connectors", "hosts_json", "TEXT NOT NULL DEFAULT '[]'"],
  // the chat a top-level message is part of (chats split after a quiet break), and an earlier one it brings back
  ["messages", "conversation_id", "TEXT"],
  ["messages", "context_id", "TEXT"],
  ["push_subscriptions", "prefs_json", "TEXT NOT NULL DEFAULT '{}'"],
  ["agents", "settings_json", "TEXT NOT NULL DEFAULT '{}'"],
  ["nodes", "catalog_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["channels", "section_id", "TEXT"],
  ["channels", "private", "INTEGER NOT NULL DEFAULT 0"],
  ["channels", "archived_at", "TEXT"],
  ["channels", "settings_json", "TEXT NOT NULL DEFAULT '{}'"],
  // not shared with the workspace: for whoever uploaded it, and the people in its chat when it has one
  ["files", "private", "INTEGER NOT NULL DEFAULT 0"],
  // it was in a private chat that's gone, or was taken back there: once it's in no chat, it's for whoever sent it and the owners
  ["files", "closed", "INTEGER NOT NULL DEFAULT 0"],
  // a picture of its uploader's own screen (screen-content.ts), whatever becomes of the message it came with
  ["files", "own_screen", "INTEGER NOT NULL DEFAULT 0"],
  ["runs", "usage_json", "TEXT"],
  ["runs", "discussion_id", "TEXT"],
  ["runs", "phase", "TEXT"],
  ["tasks", "team_id", "TEXT"],
  ["tasks", "branch", "TEXT"],
  ["tasks", "review_of", "TEXT"],
  ["tasks", "merged_at", "TEXT"],
  ["teams", "emoji", "TEXT NOT NULL DEFAULT ''"],
  ["team_members", "manager_id", "TEXT"],
  ["team_members", "x", "REAL"],
  ["team_members", "y", "REAL"],
  ["agents", "computer_id", "TEXT"],
  ["nodes", "capabilities_json", "TEXT"],
  ["nodes", "discovered_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["nodes", "owner_id", "TEXT"],
  ["nodes", "shared", "INTEGER NOT NULL DEFAULT 0"],
  ["runs", "requested_by", "TEXT"],
  ["tokens", "created_by", "TEXT"],
  ["tokens", "expires_at", "TEXT"],
  ["tokens", "passkey_at", "TEXT"],
  ["nodes", "role", "TEXT"],
  ["users", "preferred_name", "TEXT"],
  ["users", "timezone", "TEXT"],
  ["users", "prefs_json", "TEXT NOT NULL DEFAULT '{}'"],
  // their picture: a hub file ("/api/files/<id>"); NULL shows their initials
  ["users", "photo", "TEXT"],
  ["discussions", "requested_by", "TEXT"],
  ["tasks", "parent_id", "TEXT"],
  // where the agent that handed a task out was working (its chat or thread), so the result comes back there
  ["tasks", "origin_channel_id", "TEXT"],
  ["tasks", "origin_thread_id", "TEXT"],
  // its chat was deleted, and was open to everyone here. (Every task starts in a chat; where an older version deleted
  // it, nothing says any more whether it was a private one, so those count as if it was.)
  ["tasks", "was_open", "INTEGER NOT NULL DEFAULT 0"],
  ["runs", "kind", "TEXT"],
  ["background", "focus", "TEXT NOT NULL DEFAULT ''"],
  ["background", "model", "TEXT"],
  ["background", "effort", "TEXT"],
  // NULL means no limit, so existing rows get the default of 24 from the column itself
  ["background", "daily_cap", "INTEGER DEFAULT 24"],
  ["background", "quiet_streak", "INTEGER NOT NULL DEFAULT 0"],
  // tokens a day this agent's unattended work may use for this person; NULL = the default (DEFAULT_AGENT_DAILY_TOKENS)
  ["background", "daily_tokens", "INTEGER"],
  // the agent picked `next_at` itself (next_check): that look happens even when the hub sees nothing to look at
  ["background", "next_picked", "INTEGER NOT NULL DEFAULT 0"],
  // its first look that worked since "nothing wakes an agent just to look around": where it starts watches for what
  // matters on its computer. NULL on rows from before, so those agents get that look once too
  ["background", "looked_at", "TEXT"],
  // someone (the person, or the agent for them) set it on or off; 0 = Bubble AI's own default, so once the agent has an
  // app connected it may turn on by itself. Rows from before count as chosen: nobody's off is turned on behind their back
  ["background", "chosen", "INTEGER NOT NULL DEFAULT 1"],
  // what a sort decided, in a few words ("no: a small edit")
  ["runs", "note", "TEXT"],
  // a reply that takes in more than its trigger: follow-ups folded in while the agent was busy, edits to answer again (RunExtra)
  ["runs", "extra_json", "TEXT"],
  // a sort (triage.ts) already said these changes are worth a check, so they aren't sorted again
  ["app_events", "sorted", "INTEGER NOT NULL DEFAULT 0"],
  // from when agents could borrow a device's screen; only migrateLoans reads it now
  ["approvals", "loan_json", "TEXT"],
  ["approvals", "login_json", "TEXT"],
  // an ask-me step of a team's flow: which request and step this approval answers
  ["approvals", "flow_json", "TEXT"],
  // an agent asking to change a file on a storage (the Storage mod)
  ["approvals", "storage_json", "TEXT"],
  // an agent asking to use a person's own computer for a task
  ["approvals", "device_json", "TEXT"],
  // an agent asking for full access to the computer it runs on
  ["approvals", "full_access_json", "TEXT"],
  // an agent asking to send a text or change an event or reminder (the Apple mod)
  ["approvals", "apple_json", "TEXT"],
  // an agent asking to turn on mods that widen its reach (Apple, Storage, ...)
  ["approvals", "mods_json", "TEXT"],
  // an agent asking to move a chat to another device
  ["approvals", "move_json", "TEXT"],
  // an agent asking to add or update a mod it wrote, with the package itself
  ["approvals", "mod_json", "TEXT"],
  // an agent asking to report a problem to Bubble AI's developer, with the report itself
  ["approvals", "report_json", "TEXT"],
  // last_run_at is when a run was requested; this is when one actually finished
  ["routines", "last_completed_at", "TEXT"],
  ["messages", "edited_at", "TEXT"],
  ["messages", "deleted_at", "TEXT"],
  ["discussions", "kind", "TEXT"],
  // the remote desktop app its owner already uses (OwnRemoteDesktop), shown to them only
  ["nodes", "remote_desktop_json", "TEXT"],
  // what a follow-up looks like under the reply that set it, and whose move it is
  ["followups", "label", "TEXT"],
  ["followups", "waiting_on", "TEXT NOT NULL DEFAULT 'agent'"],
  ["followups", "condition", "TEXT NOT NULL DEFAULT ''"],
  ["followups", "kind", "TEXT NOT NULL DEFAULT 'followup'"],
  ["followups", "channel_id", "TEXT"],
  ["followups", "message_id", "TEXT"],
  ["followups", "run_id", "TEXT"],
  // on for every agent in the workspace, including ones made later
  ["skills", "all_agents", "INTEGER NOT NULL DEFAULT 0"],
  ["connectors", "all_agents", "INTEGER NOT NULL DEFAULT 0"],
  // when an agent got a connector, and when one went on for every agent: for its one-time "You can now use …" line
  ["agent_connectors", "connected_at", "TEXT"],
  ["connectors", "all_agents_at", "TEXT"],
  // a command that lives on one device: agents elsewhere reach its tools through the hub while that device is online
  ["connectors", "node_id", "TEXT"],
  // signed in through Bubble AI's own app with GitHub, Slack or Google (null: the server's own MCP sign-in)
  ["connector_auth", "provider", "TEXT"],
  // where the browser goes after signing in ("#/connectors", or "close")
  ["connector_auth", "return_to", "TEXT"],
  // a secret in a cookie of the browser that started the sign-in, so only that browser finishes it without asking
  ["connector_auth", "browser_nonce", "TEXT"],
  // a skill an agent saved on its own: who, and how often runs read it
  ["skills", "learned_by", "TEXT"],
  ["skills", "uses", "INTEGER NOT NULL DEFAULT 0"],
  ["skills", "last_used_at", "TEXT"],
  // "relay": `token` is a handle at Bubble AI's push relay (push-relay.ts), not the phone's Apple token
  ["push_devices", "via", "TEXT"],
  // whose a workspace is: "personal" or "business" (null until set; the oldest counts as personal)
  ["workspaces", "kind", "TEXT"],
  // what a device is for: "server" | "compute" | "personal" | "thin" (null: worked out from the home device)
  ["nodes", "kind", "TEXT"],
  // a routine that does a taught task: which one, the version a person looked over (NULL: nobody has), and its blanks
  ["routines", "taught_id", "TEXT"],
  ["routines", "taught_version", "INTEGER"],
  ["routines", "taught_inputs_json", "TEXT"],
  // shown from an app with no page to read a plan on: saved as the skill once it passes its checks
  ["taught_tasks", "saves_itself", "INTEGER NOT NULL DEFAULT 0"],
  // a taught task asking to run on a schedule
  ["approvals", "taught_json", "TEXT"],
];

/** How long a connection token for an agent lasts (POST /api/agents/:id/token). */
export const AGENT_TOKEN_TTL_MS = 90 * 86_400_000;

export function openDb(file: string): Database.Database {
  const db = new Database(file);
  db.exec(SCHEMA);
  const added = new Set<string>();
  // in one go, so an update that's cut short closes the old files the next time
  db.transaction(() => {
    for (const [table, column, definition] of ADDED_COLUMNS) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        added.add(`${table}.${column}`);
      }
    }
    if (added.has("files.closed")) closeOldFiles(db);
  })();
  // however a phone goes (signed out, removed, its organization deleted), the relay still has to hear about it,
  // from whoever this workspace was there at the time (push-relay.ts)
  db.exec(`CREATE TABLE IF NOT EXISTS push_relay_gone (handle TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, server TEXT, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TRIGGER IF NOT EXISTS push_devices_relay_gone AFTER DELETE ON push_devices WHEN OLD.via = 'relay'
    BEGIN INSERT OR REPLACE INTO push_relay_gone (handle, workspace_id, server) VALUES (OLD.token, OLD.workspace_id,
      (SELECT value FROM workspace_settings WHERE workspace_id = OLD.workspace_id AND key = 'push.relay')); END;`);
  db.exec("CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id, created_at)");
  rememberFileChats(db);
  migrateScreenSessions(db);
  db.exec("CREATE INDEX IF NOT EXISTS tasks_by_giver ON tasks(from_id, to_agent_id)");
  // run again until every top-level message has its chat (an upgrade cut short picks up where it stopped)
  if (db.prepare("SELECT 1 FROM messages WHERE thread_id IS NULL AND conversation_id IS NULL LIMIT 1").get()) migrateConversations(db);
  migrateGrants(db);
  migrateRuleKeys(db);
  migrateGroups(db);
  migrateNodeOwners(db);
  if (added.has("nodes.role")) migrateNodeRoles(db);
  if (added.has("workspaces.kind")) migrateWorkspaceKinds(db);
  migrateTaskAssignee(db);
  migrateSkillSources(db);
  migrateComputerKinds(db);
  migrateLoans(db);
  migrateMentions(db);
  dropOrphanChannelMembers(db);
  dropTakenBack(db);
  dropLeftBehind(db);
  expireOldAgentTokens(db);
  reusePrepared(db);
  return db;
}

/**
 * The same few hundred statements run on every request, and compiling one costs more than running
 * it: keep the compiled ones and hand them out again. One that's in the middle of an iterate() is
 * left alone, and the least recently used go once there are too many (lists of ids make new ones).
 */
function reusePrepared(db: Database.Database, max = 500) {
  const prepare = db.prepare.bind(db);
  const kept = new Map<string, Database.Statement>();
  db.prepare = ((sql: string) => {
    const have = kept.get(sql);
    if (have) {
      if (have.busy) return prepare(sql);
      kept.delete(sql);
      kept.set(sql, have);
      return have;
    }
    const made = prepare(sql);
    kept.set(sql, made);
    if (kept.size > max) kept.delete(kept.keys().next().value!);
    return made;
  }) as typeof db.prepare;
}

/**
 * Things agents raised used to be kept per agent, so a second agent could raise the same thing again.
 * Now they're kept per person: the first time anyone raised it wins, and an answer to any of them settles it.
 */
export function migrateMentions(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mentions'").get()) return;
  db.transaction(() => {
    // MIN(said_at) makes SQLite take agent_id and message_id from that earliest row
    db.exec(`INSERT OR IGNORE INTO person_mentions (user_id, about, agent_id, message_id, said_at, answered_at)
      SELECT user_id, about, agent_id, message_id, MIN(said_at), (SELECT MAX(o.answered_at) FROM mentions o WHERE o.user_id = m.user_id AND o.about = m.about)
      FROM mentions m WHERE user_id IN (SELECT id FROM users) GROUP BY user_id, about`);
    db.exec("DROP TABLE mentions");
  })();
}

/** channel, file, who sends it (kind, id): see Store.sendFile. (What an agent put up in its chat with somebody is theirs to send on.) */
export const SEND_FILE = `INSERT OR IGNORE INTO file_chats (file_id, channel_id)
  WITH sent(channel, file, kind, id) AS (VALUES (?, ?, ?, ?))
  SELECT f.id, c.id FROM sent JOIN files f ON f.id = sent.file JOIN channels c ON c.id = sent.channel AND c.workspace_id = f.workspace_id
  WHERE f.channel_id IS NOT c.id AND (f.channel_id IS NULL OR (f.uploader_kind = sent.kind AND f.uploader_id = sent.id) OR (f.uploader_kind = 'agent' AND EXISTS (
    SELECT 1 FROM channels own JOIN channel_members m ON m.channel_id = own.id AND m.member_kind = sent.kind AND m.member_id = sent.id WHERE own.id = f.channel_id AND own.kind = 'dm' AND sent.kind = 'user')))`;

/**
 * The chats a file was sent in, besides the one it was put up in (files.channel_id): people there may open it. Each start
 * adds what was sent since the last message that was seen to (Store.filesSentUpto; at first, everything), which are those
 * an older version saved in between: files in messages, and the screenshots of a task somebody taught, which go with the
 * chat where they handed it over.
 */
function rememberFileChats(db: Database.Database) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS file_chats (
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      PRIMARY KEY (file_id, channel_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS file_chats_channel ON file_chats(channel_id);
    CREATE TABLE IF NOT EXISTS file_chats_upto (at TEXT NOT NULL);`);
    const started = new Date().toISOString();
    const { since } = db.prepare("SELECT COALESCE(MAX(at), '') AS since FROM file_chats_upto").get() as { since: string };
    db.exec("DELETE FROM file_chats_upto");
    db.prepare("INSERT INTO file_chats_upto (at) VALUES (?)").run(started);
    const add = db.prepare(SEND_FILE);
    const sent: string[][] = [];
    const lessons: { channel: string; by: string; at: string; type: string }[] = [];
    // (the first desktop apps handed a taught task over as a routine, in the person's own chat with the agent)
    const rows = db.prepare(`SELECT channel_id, author_kind, author_id, parts_json, created_at FROM messages WHERE created_at > ? AND (parts_json LIKE '%"type":"file"%' OR parts_json LIKE '%"type":"lesson"%'
      OR (parts_json LIKE '%"type":"routine"%' AND channel_id IN (SELECT id FROM channels WHERE kind = 'dm'))) ORDER BY created_at`);
    for (const m of rows.iterate(since) as Iterable<{ channel_id: string; author_kind: string; author_id: string; parts_json: string; created_at: string }>)
      for (const p of JSON.parse(m.parts_json) as { type: string; fileId?: string }[]) {
        if (p.type === "file" && p.fileId) sent.push([m.channel_id, p.fileId, m.author_kind, m.author_id]);
        else if ((p.type === "lesson" || p.type === "routine") && m.author_kind === "user") lessons.push({ channel: m.channel_id, by: m.author_id, at: m.created_at, type: p.type });
      }
    for (const s of sent) add.run(...s);
    // (they're put up one by one, right before the lesson is handed over)
    const shots = db.prepare("SELECT id, uploader_id AS by, created_at AS at FROM files WHERE created_at > ? AND channel_id IS NULL AND uploader_kind = 'user' AND name GLOB 'step-[0-9]*.jpg'");
    for (const f of lessons.length ? (shots.all(since) as { id: string; by: string; at: string }[]) : []) {
      const next = lessons.filter((l) => l.by === f.by && l.at >= f.at && Date.parse(l.at) - Date.parse(f.at) < 30 * 60_000);
      const lesson = next.find((l) => l.type === "lesson") ?? next[0];
      if (lesson) add.run(lesson.channel, f.id, "user", f.by);
    }
  })();
}

/**
 * What agents sent before anybody kept track: one in no chat now may have been in a private one that was deleted, or was
 * taken back there. Nothing says so any more, so it doesn't open up to the agent's people; nor does one that's still in
 * another chat, once it leaves that too.
 */
function closeOldFiles(db: Database.Database) {
  db.exec("UPDATE files SET closed = 1 WHERE uploader_kind = 'agent' AND channel_id IS NULL");
}

/** Messages from before chats split after a quiet break: each top-level run of them is split the same way. */
function migrateConversations(db: Database.Database) {
  const channels = db.prepare("SELECT DISTINCT channel_id AS id FROM messages WHERE thread_id IS NULL AND conversation_id IS NULL").all() as { id: string }[];
  const rows = db.prepare("SELECT id, created_at, author_id, conversation_id FROM messages WHERE channel_id = ? AND thread_id IS NULL ORDER BY created_at, rowid");
  const set = db.prepare("UPDATE messages SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL");
  // one channel at a time, so a long history never sits in memory at once
  for (const { id } of channels) {
    const run: ChatPoint[] = [];
    for (const r of rows.iterate(id) as Iterable<{ id: string; created_at: string; author_id: string; conversation_id: string | null }>) run.push({ id: r.id, createdAt: r.created_at, authorId: r.author_id });
    db.transaction(() => {
      for (const [message, conversation] of splitConversations(run)) set.run(conversation, message);
    })();
  }
}

/** Connection tokens for agents used to last forever; ones from then get the same limit as new ones. */
function expireOldAgentTokens(db: Database.Database) {
  db.prepare("UPDATE tokens SET expires_at = ? WHERE kind = 'agent' AND label = 'mcp' AND expires_at IS NULL").run(new Date(Date.now() + AGENT_TOKEN_TTL_MS).toISOString());
}

const owns = (user: string, workspace: string) => `EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = ${user} AND m.workspace_id = ${workspace} AND m.role = 'owner')`;
/** Whether a grant (g) that lets an agent into another workspace still stands: whoever gave it owns both. */
export const GRANT_STANDS = `${owns("g.granted_by", "g.workspace_id")} AND ${owns("g.granted_by", "(SELECT a.workspace_id FROM agents a WHERE a.id = g.agent_id)")}`;

/** What somebody could only give as an owner ends with that: invites and agents let in, left over from before that was so. */
function dropTakenBack(db: Database.Database) {
  db.exec(`UPDATE invites SET revoked = 1 WHERE used_by IS NULL AND revoked = 0 AND NOT ${owns("created_by", "invites.workspace_id")}`);
  db.exec(`DELETE FROM agent_workspace_grants AS g WHERE NOT (${GRANT_STANDS})`);
}

/**
 * What runs for somebody, or lets them in, in an organization they aren't in any more: agents' checks and promises, watches
 * on their apps, keys to its notes. (Somebody who's in no other loses their account, and most of this with it.)
 */
export function dropLeftBehind(db: Database.Database) {
  const gone = (user: string, workspace: string) => `NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = ${user} AND m.workspace_id = ${workspace})`;
  const home = "(SELECT a.workspace_id FROM agents a WHERE a.id = agent_id)";
  db.exec(`
    DELETE FROM background WHERE ${gone("background.user_id", home)};
    UPDATE followups SET status = 'cancelled' WHERE status = 'pending' AND user_id IS NOT NULL AND ${gone("followups.user_id", home)};
    DELETE FROM watches WHERE ${gone("watches.user_id", "watches.workspace_id")};
    DELETE FROM vault_tokens WHERE ${gone("vault_tokens.user_id", "vault_tokens.workspace_id")};
  `);
}

/**
 * Deleted agents and removed people used to stay in channel_members, inflating member counts. And an owner who wrote in
 * somebody else's chat with an agent became one of its people, for good.
 */
function dropOrphanChannelMembers(db: Database.Database) {
  db.exec(`
    DELETE FROM channel_members WHERE member_kind = 'agent' AND NOT EXISTS
      (SELECT 1 FROM agents a JOIN channels c ON c.workspace_id = a.workspace_id WHERE a.id = member_id AND c.id = channel_id);
    DELETE FROM channel_members WHERE member_kind = 'user' AND NOT EXISTS
      (SELECT 1 FROM memberships s JOIN channels c ON c.workspace_id = s.workspace_id WHERE s.user_id = member_id AND c.id = channel_id);
    DELETE FROM channel_members WHERE member_kind = 'user' AND EXISTS
      (SELECT 1 FROM channels c WHERE c.id = channel_id AND c.kind = 'dm' AND instr(c.name, 'dm:') = 1 AND instr(c.name, 'dm:' || member_id || ':') != 1);
  `);
}

/**
 * Agents used to borrow a device's screen, or have it lent to them. Now only agents that run on a
 * device use its screen, so old lends and loans go, and requests nobody answered are turned down.
 */
function migrateLoans(db: Database.Database) {
  db.prepare(`UPDATE approvals SET status = 'denied', note = 'Agents no longer borrow devices; run an agent on the device instead.', decided_at = ? WHERE status = 'pending' AND loan_json IS NOT NULL`).run(new Date().toISOString());
  const rows = db.prepare(`SELECT id, config_json FROM computers WHERE kind = 'device' AND (config_json LIKE '%"lend"%' OR config_json LIKE '%"loan"%')`).all() as { id: string; config_json: string }[];
  const update = db.prepare("UPDATE computers SET config_json = ? WHERE id = ?");
  for (const r of rows) {
    const { lend: _lend, loan: _loan, ...config } = JSON.parse(r.config_json) as Record<string, unknown>;
    update.run(JSON.stringify(config), r.id);
  }
}

/**
 * Tasks used to vanish with their agent (ON DELETE CASCADE on a NOT NULL to_agent_id). Finished
 * work should outlive the agent that did it, so the column becomes nullable and is cleared instead.
 * SQLite can't change a column's constraints in place, so the table is rebuilt once.
 */
function migrateTaskAssignee(db: Database.Database) {
  const fk = (db.prepare("PRAGMA foreign_key_list(tasks)").all() as { from: string; on_delete: string }[]).find((f) => f.from === "to_agent_id");
  if (!fk || fk.on_delete === "SET NULL") return;
  const columns = (db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name).join(", ");
  db.pragma("foreign_keys = OFF");
  db.transaction(() => {
    db.exec(`CREATE TABLE tasks_new (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      from_kind TEXT NOT NULL, from_id TEXT NOT NULL, to_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
      title TEXT NOT NULL, brief TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','in_progress','done','failed')),
      result TEXT, channel_id TEXT, thread_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      team_id TEXT, branch TEXT, review_of TEXT, merged_at TEXT, parent_id TEXT,
      origin_channel_id TEXT, origin_thread_id TEXT, was_open INTEGER NOT NULL DEFAULT 0
    )`);
    db.exec(`INSERT INTO tasks_new (${columns}) SELECT ${columns} FROM tasks`);
    db.exec("DROP TABLE tasks");
    db.exec("ALTER TABLE tasks_new RENAME TO tasks");
  })();
  db.pragma("foreign_keys = ON");
}

/** One note for each app's session, not one for each chat: a session left behind on another device is still there to go back to. */
function migrateScreenSessions(db: Database.Database) {
  if ((db.prepare("PRAGMA table_info(screen_sessions)").all() as { name: string }[]).some((c) => c.name === "used_at")) return;
  db.transaction(() => {
    db.exec(`ALTER TABLE screen_sessions RENAME TO screen_sessions_old;
      ${/CREATE TABLE IF NOT EXISTS screen_sessions \([\s\S]*?\n\);/.exec(SCHEMA)![0]}
      INSERT INTO screen_sessions (agent_id, channel_id, thread_id, base, stamp, seen_json) SELECT agent_id, channel_id, thread_id, base, stamp, seen_json FROM screen_sessions_old;
      DROP TABLE screen_sessions_old;`);
  })();
}

/**
 * Skills agents learn on their own are source 'learned', which the first CHECK on skills.source
 * didn't allow. SQLite can't change a CHECK in place, so the table is rebuilt once; agent_skills
 * points at it by id and keeps its rows (foreign keys are off while it's swapped).
 */
function migrateSkillSources(db: Database.Database) {
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'skills'").get() as { sql: string } | undefined)?.sql ?? "";
  if (sql.includes("'learned'")) return;
  const columns = (db.prepare("PRAGMA table_info(skills)").all() as { name: string }[]).map((c) => c.name).join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`CREATE TABLE skills_new (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL, slug TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL CHECK (source IN ('catalog','custom','taught','learned')), catalog_id TEXT, tags_json TEXT NOT NULL DEFAULT '[]',
        content TEXT NOT NULL, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        all_agents INTEGER NOT NULL DEFAULT 0, learned_by TEXT, uses INTEGER NOT NULL DEFAULT 0, last_used_at TEXT,
        UNIQUE (workspace_id, slug)
      )`);
      db.exec(`INSERT INTO skills_new (${columns}) SELECT ${columns} FROM skills`);
      db.exec("DROP TABLE skills");
      db.exec("ALTER TABLE skills_new RENAME TO skills");
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

/** Agents' own windows are kind 'window', which the first CHECK on computers.kind didn't allow: rebuilt once, like skills above. */
function migrateComputerKinds(db: Database.Database) {
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'computers'").get() as { sql: string } | undefined)?.sql ?? "";
  if (sql.includes("'window'")) return;
  const columns = (db.prepare("PRAGMA table_info(computers)").all() as { name: string }[]).map((c) => c.name).join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      // the table as it is, whatever columns it has gained, with the one word added
      const made = sql.replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?["`]?computers["`]?/i, "CREATE TABLE computers_new").replace("'vm','orgo'", "'vm','window','orgo'");
      if (!made.startsWith("CREATE TABLE computers_new") || !made.includes("'window'")) throw new Error("the computers table isn't in a form this version knows");
      db.exec(made);
      db.exec(`INSERT INTO computers_new (${columns}) SELECT ${columns} FROM computers`);
      db.exec("DROP TABLE computers");
      db.exec("ALTER TABLE computers_new RENAME TO computers");
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

/** Devices from before they had a role: the ones already running agents' VMs do that. */
function migrateNodeRoles(db: Database.Database) {
  db.prepare(`UPDATE nodes SET role = 'vms' WHERE role IS NULL AND EXISTS (SELECT 1 FROM computers c WHERE c.node_id = nodes.id AND c.kind = 'vm')`).run();
}

/** Workspaces from before they had a kind: the oldest is the person's own, the rest are businesses. */
function migrateWorkspaceKinds(db: Database.Database) {
  const first = db.prepare("SELECT id FROM workspaces ORDER BY created_at, rowid LIMIT 1").get() as { id: string } | undefined;
  if (!first) return;
  db.prepare("UPDATE workspaces SET kind = CASE WHEN id = ? THEN 'personal' ELSE 'business' END WHERE kind IS NULL").run(first.id);
}

/** Devices from before they had owners belong to the workspace's first owner. */
function migrateNodeOwners(db: Database.Database) {
  db.prepare(
    `UPDATE nodes SET owner_id = (SELECT m.user_id FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = nodes.workspace_id AND m.role = 'owner' ORDER BY u.created_at LIMIT 1)
     WHERE owner_id IS NULL`,
  ).run();
}

/**
 * v0.1 groups were free-text labels on agents sharing groups/<name>/. They become teams that
 * keep that folder, and rules naming a group now name the team.
 */
function migrateGroups(db: Database.Database) {
  const agents = db.prepare("SELECT id, workspace_id, groups_json FROM agents WHERE groups_json != '[]'").all() as { id: string; workspace_id: string; groups_json: string }[];
  db.transaction(() => {
    for (const a of agents) {
      for (const raw of JSON.parse(a.groups_json) as string[]) {
        const name = raw.trim().toLowerCase();
        if (!name) continue;
        let team = db.prepare("SELECT id FROM teams WHERE workspace_id = ? AND name = ?").get(a.workspace_id, name) as { id: string } | undefined;
        if (!team) {
          team = { id: `team_${crypto.randomBytes(9).toString("base64url")}` };
          db.prepare("INSERT INTO teams (id, workspace_id, name, folder, created_at) VALUES (?, ?, ?, ?, ?)").run(team.id, a.workspace_id, name, `groups/${raw.trim()}`, new Date().toISOString());
        }
        db.prepare("INSERT OR IGNORE INTO team_members (team_id, agent_id) VALUES (?, ?)").run(team.id, a.id);
      }
      db.prepare("UPDATE agents SET groups_json = '[]' WHERE id = ?").run(a.id);
    }
    db.prepare("UPDATE OR IGNORE access_rules SET subject = 'team:' || substr(subject, 7) WHERE subject LIKE 'group:%'").run();
    db.prepare("DELETE FROM access_rules WHERE subject LIKE 'group:%'").run();
  })();
}

/**
 * Rules are found by pathKey(), which came to fold more than capitals (accents written apart, ß): older
 * ones follow. Two that turn out to name one path for the same people or agents become one, the stricter.
 */
function migrateRuleKeys(db: Database.Database) {
  const rules = db.prepare("SELECT id, workspace_id AS ws, path, path_key AS key, subject, level FROM access_rules").all() as { id: string; ws: string; path: string; key: string; subject: string; level: MemoryLevel }[];
  const older = rules.filter((r) => pathKey(r.path) !== r.key);
  if (!older.length) return;
  const drop = db.prepare("DELETE FROM access_rules WHERE id = ?");
  db.transaction(() => {
    for (const r of older) {
      const there = db.prepare("SELECT id, level FROM access_rules WHERE workspace_id = ? AND path_key = ? AND subject = ?").get(r.ws, pathKey(r.path), r.subject) as { id: string; level: MemoryLevel } | undefined;
      if (there && atLeast(r.level, there.level)) drop.run(r.id);
      else {
        if (there) drop.run(there.id);
        db.prepare("UPDATE access_rules SET path_key = ? WHERE id = ?").run(pathKey(r.path), r.id);
      }
    }
  })();
}

/** v0.1 shared memory per scope ("grants"); those become access rules on the scope's folder. */
function migrateGrants(db: Database.Database) {
  const rows = db.prepare("SELECT id, workspace_id, scope_json, grantee_json, perms_json, created_at FROM grants").all() as {
    id: string;
    workspace_id: string;
    scope_json: string;
    grantee_json: string;
    perms_json: string;
    created_at: string;
  }[];
  if (!rows.length) return;
  const insert = db.prepare(
    "INSERT OR IGNORE INTO access_rules (id, workspace_id, path, path_key, subject, level, startup, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
  );
  db.transaction(() => {
    for (const r of rows) {
      const scope = JSON.parse(r.scope_json) as { kind: string; name?: string; id?: string };
      const grantee = JSON.parse(r.grantee_json) as { kind: string; name?: string; id?: string };
      const path = scope.kind === "workspace" ? "shared" : scope.kind === "group" ? `groups/${scope.name}` : `agents/${scope.id}`;
      const subject = grantee.kind === "all_agents" ? "all_agents" : grantee.kind === "group" ? `team:${grantee.name?.toLowerCase()}` : `agent:${grantee.id}`;
      const level = (JSON.parse(r.perms_json) as string[]).includes("write") ? "edit" : "read";
      insert.run(r.id.replace(/^grt_/, "rule_"), r.workspace_id, path, pathKey(path), subject, level, r.created_at);
    }
    db.prepare("DELETE FROM grants").run();
  })();
}

export type Db = Database.Database;
