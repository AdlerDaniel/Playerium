import {songQuery} from './music-match.js';
import { normalizeTrackTitle } from "./track-title.js";
import {isInternalAudioFile} from './internal-audio-files.js';
import {retireLibraryFeatures} from './local-library.js';
import {applyTrackEdits,trackRange,validateTrackEdits} from './track-edits.js';
import {requestResult,restorePlaylistOrder,writePlaylistChanges} from './playlist-membership.js';
/**
 * Spotify Local Player - Library & Database Layer
 * IndexedDB persistence for tracks, playlists, folders, and likes.
 */

import { resizeArtwork } from "./artwork.js";
import { ID3Parser } from "./id3-parser.js";

const DB_NAME = "spotify_local_player_db";
const DB_VERSION = 3;
const MIN_REAL_FILE_DATE = Date.UTC(2000, 0, 1);
const documentKey=value=>{try{const uri=new URL(value),parts=uri.pathname.split('/'),at=parts.indexOf('document');return uri.protocol==='content:'&&at>=0&&parts[at+1]?'document:'+(uri.username?uri.username+'@':'')+uri.host+':'+decodeURIComponent(parts[at+1]):null;}catch{return null;}};
const normalizeFileName=name=>String(name||'').normalize('NFC').toLocaleLowerCase();
function fileAddedDate(f){
  const maxAllowed=Date.now()+86400000;
  const values=[f?.dateCreated,f?.birthtimeMs,f?.lastModified,f?.file?.lastModified]
    .map(Number)
    .filter(v=>Number.isFinite(v)&&v>=MIN_REAL_FILE_DATE&&v<=maxAllowed);
  return values.length?Math.min(...values):null;
}
function sameMovedAudio(existing,candidate){
  if(!existing||!candidate)return false;
  if(candidate.downloadId&&existing.downloadId)return existing.downloadId===candidate.downloadId;
  const size=Number(candidate.fileSize??candidate.size),mod=Number(candidate.lastModified);
  return normalizeFileName(existing.fileName)===normalizeFileName(candidate.fileName??candidate.name)
    &&size>0&&existing.fileSize===size
    &&Number(existing.lastModified)>0&&mod>0&&Math.abs(Number(existing.lastModified)-mod)<2000;
}

export class Library {
  constructor() {
    this.db = null;
    this.tracks = new Map(); // id -> track
    this.playlists = new Map(); // id -> playlist
    this.playlistMembershipEdits = new Map();
    this.folders = [];
    this.audioBlobs = new Map(); // id -> Blob/File (for active session playback)
    this.fileHandles = new Map(); // id -> FileSystemFileHandle (if supported)
    this.onLibraryChanged = null;
    this.importChain = Promise.resolve();
    this.coverUrls = new Map();
    this.blockedSources = new Set();
    this.removedSources = new Set();
    this.suppressedFolderPlaylists = new Set();
  }

  async init() {
    this.db = await this.openDatabase();
    await this.loadAll();
    if (window.AndroidBridge?.getLegacyLibrary) {
      const legacy = window.AndroidBridge.getLegacyLibrary();
      if (legacy) {
        const data = JSON.parse(legacy);
        for (const name of ["tracks", "playlists", "folders"]) {
          for (const item of data[name] || []) await this.putInStore(name, item);
        }
        for (const [key, value] of Object.entries(data.settings || {})) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
        this.tracks.clear(); this.playlists.clear(); await this.loadAll();
      }
      window.AndroidBridge.completeLegacyMigration();
    }
    await retireLibraryFeatures(this);
    this.ensureDefaultPlaylists();
  }

  openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };

      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "id" });
        if (!db.objectStoreNames.contains("tracks")) {
          const trackStore = db.createObjectStore("tracks", { keyPath: "id" });
          trackStore.createIndex("title", "title", { unique: false });
          trackStore.createIndex("artist", "artist", { unique: false });
          trackStore.createIndex("liked", "liked", { unique: false });
        }
        const tracks = request.transaction.objectStore("tracks");
        if (tracks.indexNames.contains("album")) tracks.deleteIndex("album");
        if (!db.objectStoreNames.contains("playlists")) {
          db.createObjectStore("playlists", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("folders")) {
          db.createObjectStore("folders", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("settings")) {
          db.createObjectStore("settings", { keyPath: "key" });
        }
      };
    });
  }

  async loadAll() {
    const removed=await this.getFromStore('settings','removedTracks');
    this.removedSources=new Set(removed?.value || []);
    const suppressed=await this.getFromStore('settings','suppressedFolderPlaylists');
    this.suppressedFolderPlaylists=new Set(suppressed?.value || []);
    const tracks = await this.getAllFromStore("tracks");
    const corrected = [];
    for (const t of tracks) {
      let reparsed = false;
      if (t.folderSource?.startsWith('web:') && /\.(m4a|mp4)$/i.test(t.fileName || '') && t.metadataVersion !== 3) {
        const stored = await this.getFromStore('files', t.id);
        try {
          const file = stored?.blob || (stored?.handle && await stored.handle.queryPermission({mode:'read'}) === 'granted' ? await stored.handle.getFile() : null);
          if (file) {
            // Some storage/structured-clone implementations return a plain Blob.
            const namedFile = typeof file.name === 'string' ? file : new File([file],t.fileName,{type:file.type});
            const metadata = await ID3Parser.parseFile(namedFile);
            for (const key of ['title','artist','album','year','genre','trackNo','duration']) if (metadata[key]) t[key] = metadata[key];
            if (metadata.pictureBlob) t.pictureBlob = await resizeArtwork(metadata.pictureBlob);
            t.metadataVersion = 3; reparsed = true;
          }
        } catch (error) { console.warn('Stored metadata repair failed', error); }
      }
      applyTrackEdits(t);
      const title = t.userEdits?.title || normalizeTrackTitle(t.title);
      if (reparsed || title !== t.title || "lyrics" in t || "lyricsModified" in t) {
        t.title = title; delete t.lyrics; delete t.lyricsModified;
        corrected.push({ ...t, pictureUrl: null });
      }
      t.pictureUrl = t.pictureBlob ? this.coverURL(t.id, t.pictureBlob) : null;
      this.tracks.set(t.id, t);
    }
    if (corrected.length) {
      const tx = this.db.transaction("tracks", "readwrite");
      const complete = new Promise((resolve, reject) => {
        tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error);
      });
      for (const t of corrected) tx.objectStore("tracks").put(t);
      await complete;
    }

    const playlists = await this.getAllFromStore("playlists");
    playlists.forEach((p) => this.playlists.set(p.id, p));

    this.folders = await this.getAllFromStore("folders");
    await this.repairInternalImports();
  }

  ensureDefaultPlaylists() {
    // Check if Liked Songs pseudo-playlist needs initial representation
    const likedTracks = this.getLikedTracks();
    // Default playlists are ready
  }

  getAllFromStore(storeName) {
    return new Promise((resolve) => {
      const tx = this.db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result || []).filter(Boolean));
      req.onerror = () => resolve([]);
    });
  }

  coverURL(id, blob) {
    this.coverBlobs||=new Map();if(this.coverBlobs.get(id)===blob&&this.coverUrls.has(id))return this.coverUrls.get(id);
    this.retiredCoverUrls||=new Set();if(this.coverUrls.has(id))this.retiredCoverUrls.add(this.coverUrls.get(id));
    const url = URL.createObjectURL(blob);
    this.coverBlobs.set(id,blob);
    this.coverUrls.set(id, url);
    return url;
  }

  putInStore(storeName, item) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, "readwrite");
      const stored = storeName === "tracks" ? { ...item, pictureUrl: null } : item;

      tx.objectStore(storeName).put(stored);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("Не удалось сохранить библиотеку"));
    });
  }

  deleteFromStore(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("Не удалось сохранить библиотеку"));
    });
  }

  getFromStore(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async getAudioFile(track) {
    if (this.audioBlobs.has(track.id)) return this.audioBlobs.get(track.id);
    const saved = await this.getFromStore("files", track.id);
    if (saved?.handle) return saved.handle.getFile();
    return saved?.blob || null;
  }

  async probeDuration(file) { return ID3Parser.probeDuration(file); }

  // --- Track Management ---

  getTracks() {
    return Array.from(this.tracks.values()).filter(t=>!isInternalAudioFile(t.fileName||t.sourceKey||t.filePath||t.nativeUri));
  }

  getUnavailableTracks() {
    return this.getTracks().filter(t=>!!t.unavailable&&!t.catalog);
  }

  getTrackById(id) {
    return this.tracks.get(id);
  }

  async editTrack(id,changes) {
    const edits=validateTrackEdits(changes);
    const task=this.importChain.catch(()=>{}).then(async()=>{
      const track=this.tracks.get(id);if(!track||track.catalog)throw Error('Трек больше не находится в медиатеке.');
       if(edits.trim&&track.duration>0&&edits.trim.end>track.duration+.05)throw Error('Конец выходит за длительность записи.');
      const editClocks={...track.editClocks};
      for(const field of Object.keys(edits)){
        if(field!=='coverBlob'&&JSON.stringify(track.userEdits?.[field])===JSON.stringify(edits[field]))continue;
        editClocks[field]={at:Math.max(Date.now(),(editClocks[field]?.at||0)+1),by:crypto.randomUUID()};
      }
      const updated=applyTrackEdits({...track,editClocks,userEdits:{...track.userEdits,...edits},metadataVersion:3});
      await this.putInStore('tracks',{...updated,pictureUrl:null});
      Object.assign(track,updated);track.pictureUrl=track.pictureBlob?this.coverURL(id,track.pictureBlob):null;
      this.onLibraryChanged?.();this.onManualTrackEdit?.();return track;
    });
    this.importChain=task;return task;
  }

  async relocateTrack(id,file){
    const task=this.importChain.catch(()=>{}).then(async()=>{
      const track=this.tracks.get(id);if(!track)return null;
      const updated={...track,filePath:file.fullPath,fileName:file.name||track.fileName,fileSize:file.size??track.fileSize,lastModified:file.lastModified??track.lastModified,sourceKey:file.fullPath,
        folderSource:file.folderSource||track.folderSource,folderName:file.folderName||track.folderName,unavailable:false,
        sourceAliases:[...new Set([...(track.sourceAliases||[]),track.sourceKey,track.filePath].filter(Boolean))]};
      await this.putInStore('tracks',{...updated,pictureUrl:null});Object.assign(track,updated);this.onLibraryChanged?.();return track;
    });this.importChain=task;return task;
  }

  async markFolderUnavailable(source){
    const task=this.importChain.catch(()=>{}).then(async()=>{
      for(const track of this.tracks.values())if(track.folderSource===source&&!track.unavailable){track.unavailable=true;await this.putInStore('tracks',{...track,pictureUrl:null});}
      this.onLibraryChanged?.();
    });this.importChain=task;return task;
  }

  async mergeDuplicateTracks(keepId,dropId) {
    const keep=this.tracks.get(keepId),drop=this.tracks.get(dropId);if(!keep||!drop||keepId===dropId)return keep;
    const aliases=[...new Set([...(keep.sourceAliases||[]),...(drop.sourceAliases||[]),drop.sourceKey,drop.filePath,drop.nativeUri].filter(Boolean))];
    const merged={...drop,...keep,id:keepId,liked:!!(keep.liked||drop.liked),dateAdded:Math.min(keep.dateAdded||Infinity,drop.dateAdded||Infinity),sourceAliases:aliases};
    if(!Number.isFinite(merged.dateAdded))delete merged.dateAdded;
    if(!keep.pictureBlob&&drop.pictureBlob){merged.pictureBlob=drop.pictureBlob;merged.pictureUrl=this.coverURL(keepId,drop.pictureBlob);}
    const keepFile=await this.getFromStore('files',keepId),dropFile=!keepFile&&await this.getFromStore('files',dropId);
    const playlists=this.getPlaylists().map(p=>({...p,trackIds:[...new Set(p.trackIds.map(id=>id===dropId?keepId:id))]}));
    const tx=this.db.transaction(['tracks','files','playlists','settings'],'readwrite'),done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});
    tx.objectStore('settings').put({key:'internal-import-repair:'+dropId,value:{at:Date.now(),keep:{...keep,pictureUrl:null},drop:{...drop,pictureUrl:null},dropFile:dropFile||null,playlists:this.getPlaylists().filter(p=>p.trackIds.includes(dropId))}});
    tx.objectStore('tracks').put({...merged,pictureUrl:null});tx.objectStore('tracks').delete(dropId);
    if(dropFile)tx.objectStore('files').put({...dropFile,id:keepId});tx.objectStore('files').delete(dropId);
    for(const p of playlists)tx.objectStore('playlists').put(p);await done;
    Object.assign(keep,merged);this.tracks.delete(dropId);for(const p of playlists)this.playlists.set(p.id,p);
    if(!this.audioBlobs.has(keepId)&&this.audioBlobs.has(dropId))this.audioBlobs.set(keepId,this.audioBlobs.get(dropId));
    if(!this.fileHandles.has(keepId)&&this.fileHandles.has(dropId))this.fileHandles.set(keepId,this.fileHandles.get(dropId));
    this.audioBlobs.delete(dropId);this.fileHandles.delete(dropId);
    return keep;
  }

  async repairInternalImports(){
    const directory=t=>String(t.sourceKey||t.filePath||'').replace(/\\/g,'/').split('/').slice(0,-1).join('/').toLocaleLowerCase();
    const text=value=>String(value||'').normalize('NFKC').toLocaleLowerCase().trim();
    for(const temp of [...this.tracks.values()]){
      if(!isInternalAudioFile(temp.fileName||temp.sourceKey))continue;
      const matches=this.getTracks().filter(t=>directory(t)===directory(temp)&&t.fileSize>0&&t.fileSize===temp.fileSize&&Number.isFinite(t.lastModified)&&Math.abs(t.lastModified-temp.lastModified)<2&&text(t.title)===text(temp.title)&&text(t.artist)===text(temp.artist)&&Math.abs((t.duration||0)-(temp.duration||0))<.1);
      if(matches.length===1)await this.mergeDuplicateTracks(matches[0].id,temp.id);
    }
  }

  async addDownloaded(file, expected) {
    if(isInternalAudioFile(file.name||file.fullPath||file.uri))throw Error('Временный аудиофайл не добавляется в медиатеку.');
    const sourceKey=file.fullPath||file.uri;
    if(this.removedSources.delete(sourceKey))await this.putInStore('settings',{key:'removedTracks',value:[...this.removedSources]});
    await this.importChain.catch(()=>{});
    const existing=this.getTracks().find(t=>t.sourceKey===sourceKey);
    const unchanged=existing&&existing.fileSize===(file.size||0)&&existing.lastModified===file.lastModified&&existing.metadataImported&&existing.metadataVersion===3&&!(file.metadata?.pictureBase64&&!existing.pictureBlob);
    if(unchanged){
      let changed=!!existing.unavailable;
      existing.unavailable=false;
      // Native restore is also called on every WebView re-entry. Keep existing
      // blobs and URLs when bytes and metadata have not changed.
      for(const [key,value] of Object.entries(file.metadata||{}))if(!['pictureBase64','picture','pictureBlob','pictureUrl','lyrics'].includes(key)&&value!==undefined&&value!==null&&value!==''&&existing[key]!==value){existing[key]=value;changed=true;}
      applyTrackEdits(existing);
      const title=existing.userEdits?.title || normalizeTrackTitle(existing.title);if(title!==existing.title){existing.title=title;changed=true;}
      if(file.downloadId&&existing.downloadId!==file.downloadId){existing.downloadId=file.downloadId;changed=true;}
      const fileDate=fileAddedDate(file);
      if(fileDate!==null&&(!existing.dateAdded||fileDate<existing.dateAdded)){existing.dateAdded=fileDate;changed=true;}
      if(expected&&existing.recordingKey!==`${expected.artist}|${expected.title}`){existing.recordingKey=`${expected.artist}|${expected.title}`;changed=true;}
      if(changed){await this.putInStore('tracks',existing);this.onLibraryChanged?.();}
      return existing;
    }
    await this.syncFolderToPlaylist(file.folderName,file.folderSource,[file],!!file.uri,null,false,{keepTracksIfSuppressed:true});
    const track=this.getTracks().find(t=>t.sourceKey===(file.fullPath||file.uri));
    if(!track)throw Error('Не удалось добавить трек');
    const {pictureBase64,...metadata}=file.metadata || {};
    Object.assign(track,metadata,{downloadId:file.downloadId,catalog:false});
    applyTrackEdits(track);

    if(expected)track.recordingKey=`${expected.artist}|${expected.title}`;
    await this.putInStore('tracks',track);this.onLibraryChanged?.();return track;
  }

  async removeTrack(id) {
    await this.importChain.catch(()=>{});
    const track=this.tracks.get(id);if(!track)return;
    const removed=new Set(this.removedSources);if(track.sourceKey)removed.add(track.sourceKey);const canonical=documentKey(track.nativeUri);if(canonical)removed.add(canonical);
    const tx=this.db.transaction(['tracks','files','playlists','settings'],'readwrite');
    const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    done.catch(()=>{});
    const store=tx.objectStore('playlists');
    const playlists=(await requestResult(store.getAll())).filter(playlist=>playlist.trackIds.includes(id));
    tx.objectStore('tracks').delete(id);tx.objectStore('files').delete(id);
    tx.objectStore('settings').put({key:'removedTracks',value:[...removed]});
    for(const p of playlists)store.put({...p,trackIds:p.trackIds.filter(t=>t!==id)});
    await done;
    this.removedSources=removed;this.tracks.delete(id);this.audioBlobs.delete(id);
    if(this.coverUrls.has(id))URL.revokeObjectURL(this.coverUrls.get(id));this.coverUrls.delete(id);
    for(const p of playlists){
      const trackIds=p.trackIds.filter(t=>t!==id);
      this.recordPlaylistMembership(p.id,p.trackIds,trackIds);
      const live=this.playlists.get(p.id);
      if(live)live.trackIds=trackIds;
    }
    this.onLibraryChanged?.();
  }

  async toggleLike(trackId) {
    const track = this.tracks.get(trackId);
    if (!track) return false;
    track.liked = !track.liked;
    await this.putInStore("tracks", track);
    if (this.onLibraryChanged) this.onLibraryChanged();
    return track.liked;
  }

  getLikedTracks() {
    return this.getTracks().filter((t) => t.liked);
  }

  // --- Playlist Management ---

  getPlaylists() {
    return Array.from(this.playlists.values());
  }

  getPlaylistById(id) {
    return this.playlists.get(id);
  }

  async createPlaylist(name, description = "") {
    const playlist = this.newPlaylistRecord(name, description);
    await writePlaylistChanges(this, [], [], (_latest, save) => save(playlist));
    return playlist;
  }

  newPlaylistRecord(name, description = "") {
    const id = "pl_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7);
    return {
      id,
      name: name || `Мой плейлист #${this.playlists.size + 1}`,
      description,
      trackIds: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      coverUrl: null
    };
  }

  changePlaylist(id, edit) {
    return writePlaylistChanges(this, [id], [], (latest, save) => {
      const playlist = latest.get(id);
      if (!playlist) return;
      const next = edit(playlist);
      if (next) save(next);
      return next;
    });
  }

  renamePlaylist(id, newName, newDesc) {
    return this.changePlaylist(id, playlist => ({
      ...playlist,
      name: newName || playlist.name,
      description: typeof newDesc === 'string' ? newDesc : playlist.description
    }));
  }

  persistSuppressedFolderPlaylists() {
    return this.putInStore('settings', { key: 'suppressedFolderPlaylists', value: [...this.suppressedFolderPlaylists] });
  }

  async deletePlaylist(id) {
    const deleted = await writePlaylistChanges(this, [id], [], (latest, _save, remove) => {
      const existing = latest.get(id);
      if (existing) remove(id);
      return existing;
    });
    if (deleted?.folderSource) {
      this.suppressedFolderPlaylists.add(deleted.folderSource);
      await this.persistSuppressedFolderPlaylists();
      if (window.electronAPI?.unwatchFolder && !deleted.isAndroid && !deleted.folderSource.startsWith("web:") && !deleted.folderSource.startsWith("content:") && deleted.folderSource !== "android-files") {
        await window.electronAPI.unwatchFolder(deleted.folderSource).catch(() => {});
      }
    }
  }

  addTrackToPlaylist(playlistId, trackId) {
    return this.changePlaylist(playlistId, playlist => {
      if (!playlist.trackIds.includes(trackId)) return { ...playlist, trackIds: [...playlist.trackIds, trackId] };
    });
  }

  removeTrackFromPlaylist(playlistId, trackId) {
    return this.changePlaylist(playlistId, playlist => {
      if (playlist.trackIds.includes(trackId)) return { ...playlist, trackIds: playlist.trackIds.filter(id => id !== trackId) };
    });
  }

  recordPlaylistMembership(playlistId, before, after) {
    const oldIds = new Set(before), newIds = new Set(after);
    const edits = this.playlistMembershipEdits.get(playlistId) || new Map();
    for (const id of oldIds) if (!newIds.has(id)) edits.set(id, (edits.get(id) || 0) + 1);
    for (const id of newIds) if (!oldIds.has(id)) edits.set(id, (edits.get(id) || 0) + 1);
    this.playlistMembershipEdits.set(playlistId, edits);
  }

  async transferPlaylistTracks({ trackIds, sourceId, destinationId, name, move = false }) {
    const ids = [...new Set(trackIds)];
    const newName = name?.trim();
    if (!ids.length || (!destinationId && !newName)) throw Error('Выберите треки и плейлист.');
    if ((move && !sourceId) || (sourceId && sourceId === destinationId)) throw Error('Выберите другой плейлист.');
    const creating = !destinationId;
    const involved = [sourceId, destinationId].filter(Boolean);
    return writePlaylistChanges(this, involved, ids, (latest, save) => {
      const source = latest.get(sourceId);
      const target = creating ? this.newPlaylistRecord(newName) : latest.get(destinationId);
      if ((sourceId && (!source || source.isFolderPlaylist)) || !target || target.isFolderPlaylist) {
        throw Error('Этот плейлист больше недоступен.');
      }
      const previous = source?.trackIds || [];
      const sourceTracks = new Set(previous);
      if (sourceId && ids.some(id => !sourceTracks.has(id))) throw Error('Состав исходного плейлиста изменился. Выберите треки снова.');

      const targeted = new Set(target.trackIds);
      const added = ids.filter(id => !targeted.has(id));
      const updatedTarget = { ...target, trackIds: [...target.trackIds, ...added] };
      if (creating) updatedTarget.manualOrder = true;
      if (added.length) save(updatedTarget);
      const result = { name: target.name, destinationId: target.id, added: added.length, already: ids.length - added.length };
      if (!move) return result;

      const selected = new Set(ids);
      save({ ...source, trackIds: previous.filter(id => !selected.has(id)) });
      // Capture the revisions this transaction will publish for the affected links.
      const expected = (playlistId, affected) => new Map(affected.map(id => [
        id, (this.playlistMembershipEdits.get(playlistId)?.get(id) || 0) + 1
      ]));
      result.moved = ids.length;
      result.undo = {
        sourceId, destinationId: target.id, previous, ids, added, creating,
        targetUpdatedAt: updatedTarget.updatedAt,
        sourceEdits: expected(sourceId, ids), targetEdits: expected(target.id, added)
      };
      return result;
    });
  }

  undoPlaylistTransfer(undo) {
    const { sourceId, destinationId, previous, ids, added, creating, targetUpdatedAt, sourceEdits, targetEdits } = undo;
    return writePlaylistChanges(this, [sourceId, destinationId], ids, (latest, save, remove) => {
      const source = latest.get(sourceId), target = latest.get(destinationId);
      const untouched = (playlistId, expected) => [...expected].every(([id, revision]) =>
        this.playlistMembershipEdits.get(playlistId)?.get(id) === revision);
      const sourceTracks = new Set(source?.trackIds), targetTracks = new Set(target?.trackIds);
      if (!source || !target || !untouched(sourceId, sourceEdits) || !untouched(destinationId, targetEdits) ||
          ids.some(id => sourceTracks.has(id)) || added.some(id => !targetTracks.has(id))) {
        throw Error('В этих треках уже есть более свежие изменения. Перенос сохранён.');
      }
      save({ ...source, trackIds: restorePlaylistOrder(source.trackIds, previous, ids) });
      if (!added.length) return;
      const additions = new Set(added);
      const remaining = target.trackIds.filter(id => !additions.has(id));
      if (creating && !remaining.length && target.updatedAt === targetUpdatedAt) remove(destinationId);
      else save({ ...target, trackIds: remaining });
    });
  }

  getPlaylistTracks(playlistId) {
    const playlist = this.playlists.get(playlistId);
    if (!playlist) return [];
    return playlist.trackIds.map((id) => this.tracks.get(id)).filter(Boolean);
  }

  // --- Artist & Album Grouping ---

  getArtists() {
    const artistMap = new Map();
    this.getTracks().forEach((track) => {
      const artist = track.artist || "Неизвестный исполнитель";
      if (!artistMap.has(artist)) {
        artistMap.set(artist, {
          name: artist,
          trackCount: 0,
          pictureUrl: track.pictureUrl || null,
          tracks: []
        });
      }
      const entry = artistMap.get(artist);
      entry.trackCount++;
      entry.tracks.push(track);
      if (!entry.pictureUrl && track.pictureUrl) {
        entry.pictureUrl = track.pictureUrl;
      }
    });
    return Array.from(artistMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  }


  // --- Sorting & Searching ---

  search(query) {
    if (!query || !query.trim()) return this.getTracks();
    const match=songQuery(query);
    return this.getTracks().map(t=>[t,match(t)]).filter(([,rank])=>rank>=0)
      .sort((a,b)=>b[1]-a[1]).map(([track])=>track);
  }

  sortTracks(tracks, sortBy = "dateAdded", sortAsc = true) {
    const list = [...tracks];
    list.sort((a, b) => {
      let valA, valB;
      switch (sortBy) {
        case "title":
          valA = (a.title || "").toLowerCase();
          valB = (b.title || "").toLowerCase();
          break;
        case "artist":
          valA = (a.artist || "").toLowerCase();
          valB = (b.artist || "").toLowerCase();
          break;
        case "duration":
          valA = trackRange(a).duration;
          valB = trackRange(b).duration;
          break;
        case "dateAdded":
        default:
          valA = a.dateAdded || 0;
          valB = b.dateAdded || 0;
          break;
      }
      if (valA < valB) return sortAsc ? -1 : 1;
      if (valA > valB) return sortAsc ? 1 : -1;
      return 0;
    });
    return list;
  }

  // --- Folder & File Import ---

  /**
   * Process a list of File objects (from directory picker or drag-and-drop)
   */
  async processFiles(files, folderName = "Локальная музыка", progressCallback = null, source = null) {
    // File objects must stay available until committed, including after a restart.
    const folderSource = source || `web:${folderName}`;
    this.blockedSources.delete(folderSource);
    for(const key of this.removedSources)if(key.startsWith(folderSource+'/'))this.removedSources.delete(key);
    await this.putInStore('settings',{key:'removedTracks',value:[...this.removedSources]});
    const descriptors = files.map(file => ({ name: file.name, size: file.size, lastModified: file.lastModified, dateCreated: file.dateCreated || file.birthtimeMs || null,
      relativePath: file.relativePath || (file.webkitRelativePath ? file.webkitRelativePath.split("/").slice(1).join("/") : file.name), file, handle: file.handle }));
    const result = await this.syncFolderToPlaylist(folderName, folderSource, descriptors, false, progressCallback, false, { allowCreateFolderPlaylist: true });
    return result.addedCount;
  }

  /**
   * Scan directory using modern File System Access API (showDirectoryPicker)
   */
  async scanDirectoryHandle(dirHandle, progressCallback) {
    const files = [];
    async function readDirectory(handle) {
      for await (const entry of handle.values()) {
        if (entry.kind === "file") {
          const file = await entry.getFile();
          files.push(file);
        } else if (entry.kind === "directory") {
          await readDirectory(entry);
        }
      }
    }
    await readDirectory(dirHandle);
    return await this.processFiles(files, dirHandle.name, progressCallback);
  }

  /**
   * Remove folder and its tracks from library
   */
  async removeFolder(folderId) {
    const folder = this.folders.find(f => f.id === folderId);
    if (!folder) return;
    if (folder.source) this.blockedSources.add(folder.source);
    await this.importChain.catch(() => {});
    if (folder.source && window.electronAPI?.unwatchFolder && !folder.source.startsWith("web:") && !folder.source.startsWith("content:") && folder.source !== "android-files")
      await window.electronAPI.unwatchFolder(folder.source);
    const removed = new Set(this.getTracks().filter(t => folder.source ? t.folderSource === folder.source : t.folderName === folder.name).map(t => t.id));
    for (const id of removed) {
      await this.deleteFromStore("tracks", id); await this.deleteFromStore("files", id);
      this.tracks.delete(id); this.audioBlobs.delete(id);
      if (this.coverUrls.has(id)) URL.revokeObjectURL(this.coverUrls.get(id));
      this.coverUrls.delete(id);
    }
    for (const p of this.getPlaylists()) {
      if (p.folderSource === folder.source && folder.source) await this.deletePlaylist(p.id);
      else if (p.trackIds.some(id => removed.has(id))) {
        await this.changePlaylist(p.id, playlist => ({...playlist,trackIds:playlist.trackIds.filter(id=>!removed.has(id))}));
      }
    }
    this.folders = this.folders.filter(f => f.id !== folderId);
    await this.deleteFromStore("folders", folderId);
    this.onLibraryChanged?.();
  }

  /**
   * Clear all tracks and library data
   */
  async clearAll() {
    await this.importChain.catch(() => {});
    for (const p of this.getPlaylists()) if (p.folderSource) {
      this.blockedSources.add(p.folderSource);
      if (window.electronAPI?.unwatchFolder && !p.isAndroid && !p.folderSource.startsWith("web:"))
        await window.electronAPI.unwatchFolder(p.folderSource).catch(() => {});
    }
    window.AndroidBridge?.clearSelectedFiles?.();
    this.tracks.clear();
    this.audioBlobs.clear();
    for (const url of this.coverUrls.values()) URL.revokeObjectURL(url);
    for(const url of this.retiredCoverUrls||[])URL.revokeObjectURL(url);this.retiredCoverUrls?.clear();this.coverBlobs?.clear();
    this.coverUrls.clear();
    this.playlists.clear();
    this.folders = [];

    this.removedSources.clear();
    this.suppressedFolderPlaylists.clear();
    const tx = this.db.transaction(["tracks", "playlists", "folders", "files", "settings"], "readwrite");
    tx.objectStore('settings').delete('removedTracks');
    tx.objectStore('settings').delete('suppressedFolderPlaylists');
    tx.objectStore("tracks").clear();
    tx.objectStore("playlists").clear();
    tx.objectStore("folders").clear();
    tx.objectStore("files").clear();
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error); });

    if (this.onLibraryChanged) this.onLibraryChanged();
  }

  // --- Folder Synced Playlists ---

  findPlaylistByFolderSource(source) {
    if (!source) return null;
    return this.getPlaylists().find((p) => p.folderSource === source);
  }

  syncFolderToPlaylist(...args) {
    // Watcher events and manual imports cannot mutate the same playlist concurrently.
    const result = this.importChain.catch(() => {}).then(async()=>{this.importing=true;this.onLibraryChanged?.();try{return await this.importFolder(...args);}finally{this.importing=false;this.onLibraryChanged?.();}});
    this.importChain = result;
    return result;
  }

  async importFolder(folderName, folderSource, files, isAndroid = false, progressCallback = null, replaceContents = true, options = {}) {
    if (this.blockedSources.has(folderSource)) return { ignored: true };
    const { allowCreateFolderPlaylist = false, keepTracksIfSuppressed = false } = options || {};
    const audio = files.filter(f => !isInternalAudioFile(f.name||f.fullPath||f.uri)&&/\.(mp3|flac|wav|ogg|m4a|aac|opus)$/i.test(f.name));
    const identity = f => f.fullPath || f.uri || `${folderSource}/${f.relativePath || f.name}`;
    let playlist = this.findPlaylistByFolderSource(folderSource);
    const suppressed = !playlist && this.suppressedFolderPlaylists.has(folderSource);
    if (suppressed) {
      if (allowCreateFolderPlaylist) {
        this.suppressedFolderPlaylists.delete(folderSource);
        await this.persistSuppressedFolderPlaylists();
      } else if (!keepTracksIfSuppressed) {
        return { ignored: true, suppressed: true };
      }
    }
    const skipPlaylistSave = suppressed && !allowCreateFolderPlaylist && keepTracksIfSuppressed;
    const isNewPlaylist = !playlist && !skipPlaylistSave;
    if (!playlist) {
      playlist = { id: `pl_fld_${crypto.randomUUID()}`, name: folderName, description: `Авто-плейлист папки: ${folderName}`,
        trackIds: [], createdAt: Date.now(), updatedAt: Date.now(), coverUrl: null, isFolderPlaylist: true, folderSource, isAndroid };
    }
    const index = new Map();for(const t of this.getTracks())for(const key of [t.sourceKey,t.filePath,t.nativeUri,documentKey(t.nativeUri),...(t.sourceAliases||[])].filter(Boolean))index.set(key,t);
    const removedDocuments=new Set([...this.removedSources].map(value=>typeof value==='string'&&value.startsWith('document:')?value:documentKey(value)).filter(Boolean));
    const legacyIndex = new Map();
    for (const t of this.getTracks()) if (!t.sourceKey && !t.filePath && !t.nativeUri) {
      const legacyKey = `${t.folderName}/${t.fileName}/${t.fileSize}`;
      const candidates = legacyIndex.get(legacyKey) || []; candidates.push(t); legacyIndex.set(legacyKey, candidates);
    }
    const restoredLegacy = new Set();
    const ids = [];
    const playlistIds = new Set(playlist.trackIds);
    let addedCount = 0;
    let failedCount = 0;
    for (let i = 0; i < audio.length; i++) {
      const f = audio[i];
      const key = identity(f);
      if(this.removedSources.has(key)||removedDocuments.has(documentKey(f.uri)))continue;
      let track = index.get(key)||index.get(documentKey(f.uri));
      if(!track){
        const savedKey=/\[([a-f0-9]+)\]\.[^.]+$/i.exec(f.name)?.[1],downloadId=f.downloadId||(savedKey?'song_'+savedKey:null);
        const candidates=this.getTracks().filter(t=>downloadId?t.downloadId===downloadId:t.unavailable&&sameMovedAudio(t,{fileName:f.name,fileSize:f.size,lastModified:f.lastModified}));
        if(candidates.length===1)track=candidates[0];
      }
      // A native download can move into a gallery-hidden directory after an update.
      // Its download ID stays stable, so likes and playlist references keep their IDs.
      if(!track&&f.downloadId)track=this.getTracks().find(t=>t.downloadId===f.downloadId);
      if(!track&&f.previousUri)track=index.get(f.previousUri);
      if (!track) {
        const candidates = legacyIndex.get(`${folderName}/${f.name}/${f.size}`);
        if (candidates?.length === 1 && !restoredLegacy.has(candidates[0].id)) {
          track = candidates[0]; restoredLegacy.add(track.id);
        }
      }
      const isNewTrack = !track;
      const changed = !track || track.sourceKey !== key || track.fileSize !== f.size || track.lastModified !== f.lastModified || !track.metadataImported || track.metadataVersion!==3;
      if (changed) {
        const cleanName = f.name.replace(/\.[^/.]+$/, "");
        const parts = cleanName.split(" - ");
        let metadata = { title: parts.length > 1 ? parts.slice(1).join(" - ") : cleanName,
          artist: parts.length > 1 ? parts[0] : "Неизвестный исполнитель", duration: 0 };
        let parsed = true;
        try {
          if (f.file) metadata = { ...metadata, ...await ID3Parser.parseFile(f.file) };
          else if (f.fullPath && window.electronAPI) {
            const native = await window.electronAPI.getMetadata(f.fullPath);
            for (const [k,v] of Object.entries(native)) if (v !== undefined && v !== null && v !== "") metadata[k] = v;
            if (native.picture) metadata.pictureBlob = new Blob([native.picture.data], { type: native.picture.type });
          } else if (f.metadata) {
            for (const [k,v] of Object.entries(f.metadata)) if (v !== undefined && v !== null && v !== "") metadata[k] = v;
            if (f.metadata.pictureBase64) {
              const bytes = Uint8Array.from(atob(f.metadata.pictureBase64), c => c.charCodeAt(0));
              metadata.pictureBlob = new Blob([bytes], { type: "image/jpeg" });
            }
          }
        } catch (error) { parsed = false; failedCount++; console.warn("Metadata import failed:", f.name, error); }
        const id = track?.id || `trk_${crypto.randomUUID()}`;
        const previous = track;
        const fileDate = fileAddedDate(f);
        const dateAdded = previous?.dateAdded && fileDate !== null
          ? Math.min(previous.dateAdded, fileDate)
          : (fileDate ?? previous?.dateAdded ?? Date.now());
        track = { ...previous, ...metadata, id, downloadId:f.downloadId || previous?.downloadId || null, fileName: f.name, fileSize: f.size || 0, lastModified: f.lastModified,
          sourceAliases:[...new Set([...(previous?.sourceAliases||[]),previous?.sourceKey,previous?.filePath,previous?.nativeUri].filter(value=>value&&value!==key))],
          sourceKey: key, folderSource, folderName, filePath: f.fullPath || null, nativeUri: f.uri || null,
          liked: previous?.liked || false, dateAdded, metadataImported: parsed, metadataVersion: 3, unavailable: false };
        if(previous&&(previous.fileSize!==track.fileSize||previous.lastModified!==track.lastModified)){
          // Keep the logical recording ID, but never certify edited bytes using an old measurement.
          for(const key of ['audioKey','normalization','normalizationStamp','normalizationGain','normalizationKey'])if(metadata[key]===undefined)delete track[key];
        }
        track.title = normalizeTrackTitle(track.title);
        applyTrackEdits(track);
     delete track.lyrics; delete track.lyricsModified;
        delete track.picture; delete track.pictureBase64;
        if (track.pictureBlob) { if(!track.userEdits?.coverBlob)track.pictureBlob = await resizeArtwork(track.pictureBlob); track.pictureUrl = this.coverURL(id, track.pictureBlob); }
        else if(previous?.pictureBlob){track.pictureBlob=previous.pictureBlob;track.pictureUrl=previous.pictureUrl;}
        else track.pictureUrl = null;
        // Never store ephemeral object URLs produced by the parser.
        if (metadata.pictureUrl) URL.revokeObjectURL(metadata.pictureUrl);
        if (f.file) await this.putInStore("files", { id, ...(f.handle ? { handle: f.handle } : { blob: f.file }) });
        await this.putInStore("tracks", track);
        this.tracks.set(id, track); index.set(key, track);
      } else {
        const fileDate = fileAddedDate(f);
        let updated = false;
        if (track.unavailable) { track.unavailable = false; updated = true; }
        if (fileDate !== null && (!track.dateAdded || fileDate < track.dateAdded)) { track.dateAdded = fileDate; updated = true; }
        if (updated) await this.putInStore("tracks", track);
      }
      if (skipPlaylistSave ? isNewTrack : !playlistIds.has(track.id)) addedCount++;
      ids.push(track.id);
      progressCallback?.(i + 1, audio.length, f.name);
      if (i % 20 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    // Preserve IDs/likes/manual playlists, relink moved files into their active folder record,
    // and mark genuinely missing files unavailable.
    const importedIds = new Set(ids);
    for (const id of (replaceContents ? playlist.trackIds.filter(id => !importedIds.has(id)) : [])) {
      const t = this.tracks.get(id);
      if (t?.folderSource!==folderSource) continue;
      const movedMatches = this.getTracks().filter(other => other.id!==t.id && !other.unavailable && other.folderSource!==folderSource && sameMovedAudio(other,t));
      if (movedMatches.length===1) {
        await this.mergeDuplicateTracks(movedMatches[0].id, t.id);
      } else {
        t.unavailable = true; await this.putInStore("tracks", t);
      }
    }
    if (skipPlaylistSave) {
      this.onLibraryChanged?.();
      return { playlist: null, addedCount, failedCount, isNewPlaylist: false, suppressed: true };
    }
    playlist.trackIds = [...new Set(replaceContents ? ids : [...playlist.trackIds, ...ids])];
    playlist.updatedAt = Date.now();
    await this.putInStore("playlists", playlist);
    this.playlists.set(playlist.id, playlist);
    let folder = this.folders.find(f => f.source === folderSource);
    if (!folder) folder = { id: `fld_${crypto.randomUUID()}`, name: folderName, source: folderSource, dateAdded: Date.now() };
    folder.count = playlist.trackIds.length;
    await this.putInStore("folders", folder);
    if (!this.folders.some(f => f.id === folder.id)) this.folders.push(folder);
    this.onLibraryChanged?.();
    return { playlist, addedCount, failedCount, isNewPlaylist };
  }

  async initFolderWatchers() {
    for (const p of this.getPlaylists()) {
      if (!p.isFolderPlaylist || !p.folderSource) continue;
      try {
        if (window.electronAPI && !p.isAndroid && !p.folderSource.startsWith("web:")) {
          const files = await window.electronAPI.watchFolder(p.folderSource);
          await this.syncFolderToPlaylist(p.name, p.folderSource, files);
        } else if (window.AndroidBridge && p.isAndroid) window.AndroidBridge.rescanFolder(p.folderSource);
      } catch (error) { await this.markFolderUnavailable(p.folderSource);this.onAccessError?.(p, error); }
    }
  }
}
