/**
 * A fake Mongoose Query: chainable *and* awaitable, like the real one.
 *
 * WHY this exists instead of `mockImplementation(async () => doc)`: a plain async function
 * works only while the handler simply awaits the model call. The moment a handler adds a
 * step off the query (`Repo.findById(id).select('+lastError')`), the returned promise has no
 * `.select`, the route throws, and the test reports a bare 500 that looks like a server bug
 * rather than a stub lying about the shape of a Query. The real Query is both, so the doubles
 * are both - `select/sort/limit` return the same object, awaiting it gives the document.
 */
export interface QueryDouble<T> extends PromiseLike<T> {
  select(projection?: string): QueryDouble<T>;
  sort(spec?: unknown): QueryDouble<T>;
  limit(count: number): QueryDouble<T>;
  lean(): PromiseLike<T>;
}

export function queryDouble<T>(result: T): QueryDouble<T> {
  const promise = Promise.resolve(result);
  const query: QueryDouble<T> = {
    select: () => query,
    sort: () => query,
    limit: () => query,
    lean: () => promise,
    then: promise.then.bind(promise) as PromiseLike<T>['then']
  };
  return query;
}
