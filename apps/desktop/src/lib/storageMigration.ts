/**
 * The app was called Disc Voice and kept its preferences under `discvoice.*`.
 * Moves them to `noxxie.*` once, keeping anything already saved under the new
 * name. Imported by main.tsx before any module reads the storage.
 */
const OLD_PREFIX = "discvoice.";
const PREFIX = "noxxie.";

export function migrateStorage(storage: Storage) {
  const old: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(OLD_PREFIX)) old.push(key);
  }
  for (const key of old) {
    const renamed = PREFIX + key.slice(OLD_PREFIX.length);
    const value = storage.getItem(key);
    if (value !== null && storage.getItem(renamed) === null) storage.setItem(renamed, value);
    storage.removeItem(key);
  }
}

for (const storage of [() => localStorage, () => sessionStorage]) {
  try { migrateStorage(storage()); } catch { /* Storage unavailable: nothing to move. */ }
}
