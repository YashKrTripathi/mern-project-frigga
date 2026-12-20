import { afterEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { ensureIndexes } from '../src/config/db.js';
import { reconcileInterruptedIngestion, INTERRUPTED_BY_RESTART_MESSAGE } from '../src/services/ingester.js';
import { Repo } from '../src/models/Repo.js';

/**
 * The two things `npm start` does to the database before it listens.
 *
 * WHY these are worth their own file: both run once, at boot, on the live cluster, and
 * both fail in ways the request tests cannot see - a missing index or a row stuck in
 * `pending` looks identical to success until a user hits it. No MongoDB here (same
 * reason as the rest of the suite): the model calls are the unit being tested.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reconcileInterruptedIngestion', () => {
  it('fails rows the last process left pending, with a reason the client can read', async () => {
    const update = vi.spyOn(Repo, 'updateMany').mockImplementation(
      (() => Promise.resolve({ acknowledged: true, modifiedCount: 2 })) as unknown as typeof Repo.updateMany
    );

    const marked = await reconcileInterruptedIngestion();

    expect(marked).toBe(2);
    // The filter is the whole point: only `pending` rows are stale. A `ready` or `failed`
    // row belongs to a user's screen and must survive a restart untouched. And `lastError`
    // is `select: false`, so naming it in this same $set is the only way it is written -
    // without it the user sees a failed row with no explanation at all.
    expect(update.mock.calls[0]).toEqual([
      { status: 'pending' },
      { $set: { status: 'failed', lastError: INTERRUPTED_BY_RESTART_MESSAGE } }
    ]);
  });

  it('reports zero and changes nothing when no run was interrupted', async () => {
    const update = vi.spyOn(Repo, 'updateMany').mockImplementation(
      (() => Promise.resolve({ acknowledged: true, modifiedCount: 0 })) as unknown as typeof Repo.updateMany
    );
    expect(await reconcileInterruptedIngestion()).toBe(0);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('ensureIndexes', () => {
  /** Point mongoose at one fake model and record every index method the code dares to call. */
  function fakeModel(createIndexes: () => Promise<unknown>): Record<string, unknown> {
    const model = {
      collection: { name: 'repos' },
      createIndexes,
      // Spies that throw: the destructive variants must fail a test just by being called,
      // and a spy is also what lets the test below assert they were not.
      syncIndexes: vi.fn(async () => {
        throw new Error('syncIndexes drops indexes the schema does not mention - it must never be called');
      }),
      cleanIndexes: vi.fn(async () => {
        throw new Error('cleanIndexes drops indexes the schema does not mention - it must never be called');
      })
    };
    vi.spyOn(mongoose, 'modelNames').mockImplementation(() => ['Repo']);
    vi.spyOn(mongoose, 'model').mockImplementation((() => model) as unknown as typeof mongoose.model);
    return model as unknown as Record<string, unknown>;
  }

  it('creates the indexes the schemas declare - and never drops the ones it does not know', async () => {
    // WHY the "never drops" half matters: `autoIndex` is off, so createIndexes is the only
    // thing that makes the schema's guards real. syncIndexes/cleanIndexes do the same
    // friendly-looking setup *plus* deleting every index the schema does not mention -
    // which in this project is the hand-built Atlas $vectorSearch index, i.e. search.
    const created = vi.fn(async () => undefined);
    const model = fakeModel(created);

    const ready = await ensureIndexes();

    expect(created).toHaveBeenCalledTimes(1);
    expect(model.syncIndexes).not.toHaveBeenCalled();
    expect(model.cleanIndexes).not.toHaveBeenCalled();
    expect(ready).toEqual(['Repo']);
  });

  it('throws with the fix in the message when an existing index conflicts', async () => {
    // Loud, not silent: a half-migrated collection is otherwise invisible until the
    // duplicate guard stops working. index.ts logs this and keeps serving, so the text
    // has to tell an operator what to do about it.
    fakeModel(async () => {
      throw Object.assign(new Error('Index with name: url_1 already exists with different options'), { code: 85 });
    });

    await expect(ensureIndexes()).rejects.toThrow(/db\.repos\.getIndexes\(\)/);
  });
});
