export function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Read the latest records inside the same transaction that writes them.
export async function writePlaylistChanges(library, playlistIds, trackIds, edit) {
  const tx = library.db.transaction(trackIds.length ? ['playlists', 'tracks'] : ['playlists'], 'readwrite');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || Error('Не удалось сохранить плейлисты.'));
  });
  done.catch(() => {});
  const store = tx.objectStore('playlists');
  const reads = playlistIds.map(id => requestResult(store.get(id)));
  const trackReads = trackIds.map(id => requestResult(tx.objectStore('tracks').getKey(id)));
  const writes = new Map();
  let latest, result;
  try {
    const [records, tracks] = await Promise.all([Promise.all(reads), Promise.all(trackReads)]);
    if (tracks.some(id => id === undefined)) throw Error('Некоторые треки уже удалены из медиатеки.');
    latest = new Map(playlistIds.map((id, index) => [id, records[index]]));
    const save = record => {
      record.updatedAt = Math.max(Date.now(), (latest.get(record.id)?.updatedAt || 0) + 1);
      writes.set(record.id, record);
      store.put(record);
    };
    const remove = id => {
      writes.set(id, null);
      store.delete(id);
    };
    result = edit(latest, save, remove);
  } catch (error) {
    try { tx.abort(); } catch { /* An unsuccessful request may already have aborted. */ }
    await done.catch(() => {});
    throw error;
  }
  await done;

  for (const [id, record] of writes) {
    library.recordPlaylistMembership(id, latest.get(id)?.trackIds || [], record?.trackIds || []);
    const live = library.playlists.get(id);
    if (record && live) Object.assign(live, record);
    else if (record) library.playlists.set(id, record);
    else library.playlists.delete(id);
  }
  if (writes.size) library.onLibraryChanged?.();
  return result;
}

export function restorePlaylistOrder(current, previous, restoredIds) {
  const restored = new Set(restoredIds);
  const anchors = new Map();
  let nextExisting;
  const present = new Set(current);
  for (let index = previous.length - 1; index >= 0; index--) {
    const id = previous[index];
    if (present.has(id)) nextExisting = id;
    else if (restored.delete(id)) {
      const group = anchors.get(nextExisting) || [];
      group.push(id);
      anchors.set(nextExisting, group);
    }
  }
  const result = [];
  for (const id of current) {
    result.push(...(anchors.get(id) || []).reverse(), id);
    anchors.delete(id);
  }
  return [...result, ...(anchors.get(undefined) || []).reverse()];
}
