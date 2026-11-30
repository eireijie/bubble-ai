#!/usr/bin/env node
// A connected app on this device, run behind the hub's action check (apps/node/src/gate-wrapper.ts).
import { register } from "tsx/esm/api";
register();
await import("../apps/node/src/gate-main.ts");
