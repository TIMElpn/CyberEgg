export const favoritePrefix = "cyberegg:favorite:";
export type Progress = "pending" | "claimed";

type StorageReader = Pick<Storage, "length" | "key" | "getItem">;
type StorageWriter = Pick<Storage, "setItem" | "removeItem">;

export function readFavorites(storage: StorageReader) {
  const saved = new Map<string, Progress>();
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(favoritePrefix)) continue;
    const value = storage.getItem(key);
    const id = key.slice(favoritePrefix.length);
    if (id && (value === "pending" || value === "claimed")) saved.set(id, value);
  }
  return saved;
}

export function saveFavorite(storage: StorageWriter, id: string, value: Progress | null) {
  const key = favoritePrefix + id;
  if (value) storage.setItem(key, value);
  else storage.removeItem(key);
}
