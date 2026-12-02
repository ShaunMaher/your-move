/** OpenAPI's `{id}` path parameters as Hono's `:id`, for middleware registration and route keys. */
export function honoPath(path: string): string {
  return path.replace(/\{([a-zA-Z]+)\}/gu, ":$1");
}
