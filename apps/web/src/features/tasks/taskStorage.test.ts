import {
  activateOfflineAccount,
  closeDatabase,
  readCache,
  transact,
  requestValue,
  clearDatabase,
  readOperations,
  needsLegacyRecovery,
  recoverLegacyData,
} from '../../offline/testing.js';
import { readFileSync } from 'node:fs';
import { IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_REPLAY_MAX_AGE_MS } from '@rodzina/shared';
import { readTaskData, updateTaskData } from './taskStorage.js';
import { importTasks } from './taskRecovery.js';
import { TASK_STORAGE_KEY } from './taskOffline.js';
import { CONTACTS_STORAGE_KEY } from '../contacts/index.js';
const fixture = JSON.parse(readFileSync('test-fixtures/offline/legacy-valid.json', 'utf8')) as {
  accountId: string;
  referenceTime: number;
  entries: { key: string; value: unknown }[];
};
const source = () =>
  Object.fromEntries(
    fixture.entries
      .filter((entry) => entry.key === TASK_STORAGE_KEY || entry.key.startsWith(`${TASK_STORAGE_KEY}:`))
      .map((entry) => [entry.key, JSON.stringify(entry.value)]),
  );
const contact = fixture.entries.find((entry) => entry.key === CONTACTS_STORAGE_KEY)!;
const journalKey = () => Object.keys(source()).find((key) => key.includes(':operation:'))!;
function seed() {
  for (const [key, value] of Object.entries(source())) localStorage.setItem(key, value);
  localStorage.setItem(contact.key, JSON.stringify(contact.value));
}
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(fixture.referenceTime);
});
afterEach(() => vi.restoreAllMocks());
describe('O.4 legacy import', () => {
  it('atomically takes over O.4, preserves review, times and discards, and keeps only the confirmed base in cache', async () => {
    seed();
    await recoverLegacyData();
    await activateOfflineAccount(fixture.accountId);
    const original = (await readTaskData(fixture.accountId))!;
    const put = IDBObjectStore.prototype.put;
    const failure = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value,
      ...args
    ) {
      if (this.name === 'metadata' && value.key === 'engine:tasks') throw new Error('Takeover interrupted');
      return put.call(this, value, ...args);
    });
    await expect(updateTaskData(fixture.accountId, () => {})).rejects.toThrow('Takeover interrupted');
    failure.mockRestore();
    expect(await readTaskData(fixture.accountId)).toEqual(original);
    expect(await transact('readonly', (tx) => readOperations(tx, fixture.accountId))).toEqual([]);
    await updateTaskData(fixture.accountId, () => {});
    expect(await readTaskData(fixture.accountId)).toEqual(original);
    const operations = await transact('readonly', (tx) => readOperations(tx, fixture.accountId));
    expect(operations.map((op) => [op.operationId, op.submittedAt, op.status])).toEqual(
      original.operations.map((op) => [op.id, op.submittedAt, op.status]),
    );
    const record = await transact('readonly', (tx) =>
      requestValue<{ payload: { operations: unknown[] } }>(
        tx.objectStore('cache').get([fixture.accountId, 'tasks', 'snapshot']),
      ),
    );
    expect(record.payload.operations).toEqual([]);
    await closeDatabase();
    await activateOfflineAccount(fixture.accountId);
    await updateTaskData(fixture.accountId, () => {});
    expect(await transact('readonly', (tx) => readOperations(tx, fixture.accountId))).toEqual(operations);
    expect(await readTaskData(fixture.accountId)).toEqual(original);
  });
  it('requires explicit exclusivity, preserves raw sources until import can run, and keeps IDs, timestamps, discards and contacts time', async () => {
    seed();
    expect(await needsLegacyRecovery()).toBe(true);
    expect(localStorage.getItem(journalKey())).toBe(source()[journalKey()]);
    await recoverLegacyData();
    await activateOfflineAccount(fixture.accountId);
    const expected = importTasks(source(), fixture.accountId);
    expect(await readTaskData(fixture.accountId)).toEqual(expected);
    expect((await readCache('contacts', fixture.accountId))?.payload).toEqual(contact.value);
    for (const key of [...Object.keys(source()), contact.key]) expect(localStorage.getItem(key)).toBeNull();
    await closeDatabase();
    await recoverLegacyData();
    await activateOfflineAccount(fixture.accountId);
    expect(await readTaskData(fixture.accountId)).toEqual(expected);
  });
  it.each(['staged', 'committed', 'verified'])(
    'resumes an interrupted %s import with expired changes without losing work',
    async (phase) => {
      vi.mocked(Date.now).mockReturnValue(fixture.referenceTime + OFFLINE_REPLAY_MAX_AGE_MS + 1);
      seed();
      const original = IDBObjectStore.prototype.put;
      let fired = false;
      const failure = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
        this: IDBObjectStore,
        value,
        ...args
      ) {
        if (!fired && this.name === 'migration' && value.module === 'tasks' && value.phase === phase) {
          fired = true;
          throw new DOMException('Interrupted', 'AbortError');
        }
        return original.call(this, value, ...args);
      });
      await expect(recoverLegacyData()).rejects.toThrow();
      failure.mockRestore();
      expect(fired).toBe(true);
      expect(localStorage.getItem(journalKey())).not.toBeNull();
      await closeDatabase();
      await recoverLegacyData();
      await activateOfflineAccount(fixture.accountId);
      const imported = await readTaskData(fixture.accountId);
      expect(imported).toEqual(importTasks(source(), fixture.accountId));
      const operation = JSON.parse(source()[journalKey()]!);
      expect(imported.operations).toEqual([
        expect.objectContaining({
          id: operation.id,
          submittedAt: operation.submittedAt,
          status: 'needs-review',
          reason: 'expired',
        }),
      ]);
      expect(await transact('readonly', async (tx) => requestValue(tx.objectStore('migration').getAll()))).toEqual([]);
    },
  );
  it('resumes cleanup after verified import even when some legacy keys were already removed', async () => {
    seed();
    const remove = Storage.prototype.removeItem;
    let removed = 0;
    const failure = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
      if (key.startsWith(TASK_STORAGE_KEY) && ++removed === 2) throw new Error('Interrupted');
      return remove.call(this, key);
    });
    await expect(recoverLegacyData()).rejects.toThrow('Interrupted');
    failure.mockRestore();
    await closeDatabase();
    await recoverLegacyData();
    await activateOfflineAccount(fixture.accountId);
    expect(await readTaskData(fixture.accountId)).toEqual(importTasks(source(), fixture.accountId));
  });
  it('aborts quota failure without changing the target or deleting the source', async () => {
    seed();
    const failure = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Quota', 'QuotaExceededError');
    });
    await expect(recoverLegacyData()).rejects.toThrow();
    failure.mockRestore();
    expect(localStorage.getItem(journalKey())).toBe(source()[journalKey()]);
    await recoverLegacyData();
    await activateOfflineAccount(fixture.accountId);
    expect(await readTaskData(fixture.accountId)).toBeDefined();
  });
  it('does not silently skip a corrupt journal or an account/key mismatch', async () => {
    seed();
    localStorage.setItem(journalKey(), '{broken');
    await expect(recoverLegacyData()).rejects.toThrow();
    expect(localStorage.getItem(journalKey())).toBe('{broken');
    const foreign = source();
    const raw = foreign[journalKey()]!;
    delete foreign[journalKey()];
    foreign[journalKey().replace(fixture.accountId, 'other:user')] = raw;
    expect(() => importTasks(foreign)).toThrow(/innego konta/);
  });
  it('rejects reintroduced legacy data after a completed migration', async () => {
    seed();
    await recoverLegacyData();
    localStorage.setItem(journalKey(), source()[journalKey()]!);
    await expect(recoverLegacyData()).rejects.toThrow('Starsza karta');
    expect(localStorage.getItem(journalKey())).not.toBeNull();
  });
  it('keeps the last valid data and pending work at the budget boundary', async () => {
    seed();
    await recoverLegacyData();
    await activateOfflineAccount(fixture.accountId);
    const before = await readTaskData(fixture.accountId);
    await expect(
      updateTaskData(fixture.accountId, (data) => {
        const op = data.operations[0]!;
        data.operations = Array.from({ length: 400 }, () => ({
          ...op,
          id: crypto.randomUUID(),
          change: { type: 'update', data: { notes: 'x'.repeat(10000) } },
        }));
      }),
    ).rejects.toThrow('budżet');
    expect(await readTaskData(fixture.accountId)).toEqual(before);
  });
  it('removes all imported account content, work and migration copies on logout', async () => {
    seed();
    await recoverLegacyData();
    await clearDatabase();
    expect((await indexedDB.databases()).map(({ name }) => name)).not.toContain(`rodzina-${fixture.accountId}`);
    expect(Object.keys(localStorage).filter((key) => key.startsWith('rodzina:'))).toEqual([]);
  });
});
