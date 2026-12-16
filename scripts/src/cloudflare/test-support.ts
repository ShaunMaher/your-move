/** A made-up deployment for this directory's tests. */
import type { Installed } from "@your-move/server";

import { type DeploySettings, readSettings } from "./settings.js";

export const INSTALLED: Installed = {
  example: {
    package: "@your-move/game-example",
    version: "1.0.0",
    rulesVersions: [1],
    enabledByDefault: true,
  },
};

export const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
export const DATABASE_ID = "00000000-0000-4000-8000-00000000abcd";

export const SETTINGS_ENV: Readonly<Record<string, string>> = {
  CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
  WORKER_NAME: "example-beta",
  D1_DATABASE: "example-beta-db",
  D1_DATABASE_ID: DATABASE_ID,
  PUBLIC_URL: "https://beta.example.org",
  OPERATOR_CONTACT: "ops@example.org",
  EMAIL_PROVIDER: "resend",
  EMAIL_FROM: '"Games" <no-reply@example.org>',
};

export function testSettings(env: Readonly<Record<string, string>> = {}): DeploySettings {
  return readSettings({ ...SETTINGS_ENV, ...env }, { installed: INSTALLED, exact: true });
}
