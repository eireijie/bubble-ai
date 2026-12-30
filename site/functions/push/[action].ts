import { push, type PushEnv } from "../_push.ts";

/** The push relay: /push/status, /push/server, /push/register, /push/send and /push/forget (see ../_push.ts). */
export const onRequest = ({ request, env }: { request: Request; env: PushEnv }) => push(request, env);
