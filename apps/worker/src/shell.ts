/**
 * Requests that match neither a static asset nor a server path (docs/spec/03-architecture.md §9).
 * Workers Static Assets hands them to the Worker (`not_found_handling = "none"`), which answers as
 * the Node server does: the app shell for any GET, so the app's own routes load, but a plain `404`
 * for a missing file under `/assets/`, which would otherwise be cached as the shell for a year
 * (findings.md F-18). Needs nothing of the app, so it costs no startup.
 */
import { HASHED_ASSETS_PREFIX, securityHeaders } from "@your-move/server";

/** Where the static assets can be fetched from: the `ASSETS` binding. */
interface Assets {
  fetch(request: Request): Promise<Response>;
}

export function serveUnmatched(
  request: Request,
  assets: Assets,
  publicUrl: string,
): Promise<Response> {
  const url = new URL(request.url);
  const readsPage = request.method === "GET" || request.method === "HEAD";
  if (readsPage && !url.pathname.startsWith(HASHED_ASSETS_PREFIX)) {
    // The shell with its own headers from `_headers`, and its ETag: the request's conditions count.
    return assets.fetch(new Request(new URL("/", url), request));
  }
  // Static-file misses are outside the API error contract (05 §Errors): plain text, not JSON.
  return Promise.resolve(
    new Response("404 Not Found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=UTF-8",
        "Cache-Control": "no-store",
        ...securityHeaders({ hsts: publicUrl.startsWith("https:"), turnstile: false }),
      },
    }),
  );
}
