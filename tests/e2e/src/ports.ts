/**
 * The second e2e server's port (playwright.config.ts): the build with `CHILD_PROFILES` on (alpha
 * A34), on a database of its own.
 */
export const CHILDREN_PORT = 4174;

/** The base URL the child-profile specs use (`test.use({ baseURL: CHILDREN_URL })`). */
export const CHILDREN_URL = `http://localhost:${String(CHILDREN_PORT)}`;
