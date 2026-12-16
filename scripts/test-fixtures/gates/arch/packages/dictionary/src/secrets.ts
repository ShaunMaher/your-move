// Deliberate violation: only the Worker imports workerd's own modules.
import { env } from "cloudflare:workers";

export const everything: unknown = env;
