/**
 * The instance's source link (`SOURCE_URL`, 09 §1; alpha A31). The host's name is shown only for
 * the few well-known hosts, to say where the code lives; any other host gets no name.
 */

const HOSTS: Readonly<Record<string, string>> = {
  "github.com": "GitHub",
  "gitlab.com": "GitLab",
  "codeberg.org": "Codeberg",
};

/** The host's name for a source URL, or `null` for an unknown host or an unreadable URL. */
export function sourceHostName(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
    return Object.hasOwn(HOSTS, host) ? (HOSTS[host] ?? null) : null;
  } catch {
    return null;
  }
}

/** "Source code on GitHub", or just "Source code" for another host. */
export function sourceLabel(url: string): string {
  const host = sourceHostName(url);
  return host === null ? "Source code" : `Source code on ${host}`;
}

/** The corner ribbon's words: "Fork me on GitHub", or just "Fork me". */
export function ribbonLabel(url: string): string {
  const host = sourceHostName(url);
  return host === null ? "Fork me" : `Fork me on ${host}`;
}

/** The URL when it is an https one, else `undefined`: the client's own check before it is a link. */
export function httpsUrl(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    return new URL(url).protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}
