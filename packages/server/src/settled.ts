/**
 * A value several requests use, worked out by the first that needs it. Only the finished value is
 * kept, never the pending promise: on Workers a promise belongs to the request that made it, and
 * one that ends first leaves it pending for everyone (docs/spec/03-architecture.md §10).
 * Simultaneous first uses each work it out; a failure is not kept.
 */
export function settledOnce<T extends object>(make: () => Promise<T>): () => Promise<T> {
  let value: T | null = null;
  return async () => (value ??= await make());
}
