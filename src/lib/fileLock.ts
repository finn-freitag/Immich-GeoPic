/**
 * Minimal in-process async mutex keyed by string (usually a file path).
 * Serializes read-modify-write cycles on the JSON/GPX stores so that
 * concurrent requests cannot overwrite each other's changes.
 */
const globalLocks = globalThis as unknown as {
  _geopic_file_locks?: Map<string, Promise<unknown>>;
};

if (!globalLocks._geopic_file_locks) {
  globalLocks._geopic_file_locks = new Map();
}

const locks = globalLocks._geopic_file_locks;

export async function withFileLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  locks.set(key, chained);

  try {
    await previous.catch(() => undefined);
    return await fn();
  } finally {
    release();
    if (locks.get(key) === chained) {
      locks.delete(key);
    }
  }
}
