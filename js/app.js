import {restoreSort} from './sort-preferences.js';
import {startWifi,migrateRust} from './wifi-sync.js';
import { bindUpdateController } from "./update-controller.js";
import './input-modality.js';
import {updateProfileAvatar} from './profile-avatar.js';
/**
 * Spotify Local Player - Main Entry Point
 */

import { Library } from "./library.js";
import { AudioPlayer } from "./audio-player.js";
import { UIController } from "./ui-controller.js";
import { ShortcutsManager } from "./shortcuts.js";
import { MusicCatalog } from './music-catalog.js';
import {initWindowFrame} from './window-frame.js';
import {installVisualExperience} from './visual-experience.js';
import {hydratePortraits,hydrateCollectionArtwork} from './visual-art.js';
import {installInterfaceV2} from './interface-v2.js';
import {installAlbumArtGenerator} from './album-art-generator.js';
import {installInterfaceRefresh} from './interface-refresh.js';
import {LyricsService} from './lyrics-service.js';
import {LyricsCatalogs} from './lyrics-catalogs.js';

class App {
  constructor() {
    this.library = new Library();
    this.player = new AudioPlayer(this.library);
    this.ui = new UIController(this.library, this.player);
    this.music = new MusicCatalog(this.library, this.ui);
    this.lyrics=new LyricsService(this.library,{catalogs:this.music.available?new LyricsCatalogs(payload=>this.music.request('lyricsPage',payload)):null});this.music.lyrics=this.lyrics;this.ui.lyrics=this.lyrics;
    this.ui.music = this.music;
    this.shortcuts = new ShortcutsManager(this.player, this.ui);
    this.player.onError = message => this.ui.showToast(message, "error");
    this.library.onAccessError = p => this.ui.showToast(`Нет доступа к папке «${p.name}». Нажмите «Добавить папку», чтобы восстановить доступ.`, "error");
  }

  async start() {
    try {
      // Expose globally for native Android WebView bridge & Electron IPC
      window.playerApp = this;
      initWindowFrame();

      updateProfileAvatar();
      await migrateRust(this.library);
      window.desktopIntro?.stage('Открываем медиатеку…');
      await this.library.init();
      window.desktopIntro?.stage('Загружаем обложки…');
      await hydratePortraits(this.library);
      await hydrateCollectionArtwork(this.library);
      // Build the first desktop view from one snapshot. Folder scans and download
      // restoration otherwise toggle importing and replace the same rows repeatedly.
      const desktop=!!window.electronAPI?.watchFolder;
      if(desktop){
        window.desktopIntro?.stage('Проверяем папки с музыкой…');
        this.library.initialScan=true;
        const scan=Promise.allSettled([this.library.initFolderWatchers(),this.music.restore()])
          .then(results=>{
            for(const result of results)if(result.status==='rejected')console.warn(result.reason);
            this.library.initialScan=false;
            this.library.onLibraryChanged?.();
          });
        // A sleeping network drive must not keep the player behind the splash.
        let timeout;
        await Promise.race([scan,new Promise(resolve=>{timeout=setTimeout(resolve,3000);})]);
        clearTimeout(timeout);
      }
      const previousNativeUris = new Map(this.library.getTracks().map(track => [track.id,track.nativeUri]));
      // Android can relocate old downloads before exposing playable library rows.
      const restoreTask=window.AndroidBridge?this.music.restore():null;
      window.desktopIntro?.stage('Готовим плеер…');
      restoreSort(this.ui);
      this.player.loadSavedPreferences();
      this.ui.init();
      installVisualExperience(this.ui);
      installInterfaceV2(this.ui);
      installInterfaceRefresh(this.ui);
      this.albumArt=installAlbumArtGenerator(this.ui);
      if(!window.AndroidBridge&&!desktop)this.music.restore();
      if (window.AndroidBridge?.getPlaybackState) {
        let relocated = false;
        const restorePlayback = () => {
          try {
            this.player.applyNativeState(JSON.parse(window.AndroidBridge.getPlaybackState()));
            if (relocated && this.player.nativePlayback) { this.player.syncNativeQueue(this.player.isPlaying,false,this.player.getCurrentTime()); relocated = false; }
            this.ui.syncPlayerDisplay();
          } catch (error) { console.warn('Playback display restoration failed', error); }
        };
        restorePlayback();
        restoreTask?.then(()=>{relocated=this.library.getTracks().some(track=>previousNativeUris.has(track.id)&&previousNativeUris.get(track.id)!==track.nativeUri);restorePlayback();}).catch(console.warn);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) restorePlayback(); });
        window.addEventListener('pageshow', restorePlayback);
      }

      // Hook UI folder picker to universal selector
      this.ui.triggerFolderPicker = () => this.selectMusicFolder();

      bindUpdateController.call(this);

      // Hook hidden fallback inputs
      const hiddenFolder = document.getElementById("hiddenFolderPicker");
      if (hiddenFolder) {
        hiddenFolder.addEventListener("change", async (e) => {
          const files = Array.from(e.target.files);
          if (files.length > 0) {
            const folderName = files[0].webkitRelativePath ? files[0].webkitRelativePath.split("/")[0] : "Локальная музыка";
            await this.library.processFiles(files, folderName);
            this.ui.refreshCurrentView();
          }
        });
      }

      const hiddenAudio = document.getElementById("hiddenAudioFilesPicker");
      if (hiddenAudio) {
        hiddenAudio.addEventListener("change", async (e) => {
          const files = Array.from(e.target.files);
          if (files.length > 0) {
            const count = await this.library.processFiles(files, "Мои треки");
            this.ui.showToast(`Добавлено аудиофайлов: ${count}`, "success");
            this.ui.renderSidebar();
            this.ui.refreshCurrentView();
          }
        });
      }

      // Electron directory watcher events
      if (window.electronAPI) {
        window.electronAPI.onFolderUpdated?.(async (data) => {
          if (data?.error) this.ui.showToast(data.error, "error");
          if (data && data.files) {
            await this.handleFolderFilesReceived(data.folderName, data.folderPath, data.files, false, data.isInitial);
          }
        });

        if(!desktop)this.library.initFolderWatchers();
      }

      // Android folder watcher callback
      if (window.AndroidBridge) {
        this.library.initFolderWatchers();
      }

      startWifi(this).catch(console.warn);
      window.desktopIntro?.finish();
      console.log("Playerium initialized successfully.");
      setTimeout(()=>this.music.repairCovers().catch(console.warn),1000);
    } catch (e) {
      window.desktopIntro?.fail();
      console.error("Failed to start Playerium:", e);
      const container=document.getElementById('mainViewContent');container.replaceChildren();const message=document.createElement('p');message.className='artist-profile-status';message.textContent='Не удалось загрузить медиатеку. Попробуйте открыть приложение ещё раз.';container.append(message);
    }
  }

  /**
   * Called by native Android bridge when folder files are scanned
   */
  async onFolderImported(data) {
    if (!data || !data.files) return;
    await this.handleFolderFilesReceived(data.folderName, data.folderUri, data.files, true, data.isInitial);
  }

  async handleFolderFilesReceived(folderName, folderSource, files, isAndroid, isInitial) {
    if (isInitial) this.library.blockedSources.delete(folderSource);
    const res = await this.library.syncFolderToPlaylist(folderName, folderSource, files, isAndroid, null, true, { allowCreateFolderPlaylist: !!isInitial });
    if (res.ignored) return;
    if (res.failedCount) this.ui.showToast(`Не удалось прочитать метаданные ${res.failedCount} файлов. Повторите импорт.`, "error");
    if (res.addedCount > 0) this.ui.showToast(`В «Добавленные» добавлено ${res.addedCount} треков`, "success");

    this.ui.renderSidebar();
    this.ui.refreshCurrentView({background:true});
  }

  /**
   * Universal folder selector for Android, PC (Electron), or Web
   */
  async selectMusicFolder() {
    // 1. Android Native Document Tree
    if (window.AndroidBridge && typeof window.AndroidBridge.openFolderPicker === "function") {
      window.AndroidBridge.openFolderPicker();
      return;
    }

    // 2. PC Electron Dialog
    if (window.electronAPI && typeof window.electronAPI.selectFolder === "function") {
      const data = await window.electronAPI.selectFolder();
      if (data && data.folderPath) {
        await this.handleFolderFilesReceived(data.folderName, data.folderPath, data.files, false, true);
      }
      return;
    }

    // 3. Web File System Access API
    if ("showDirectoryPicker" in window) {
      try {
        const dirHandle = await window.showDirectoryPicker();
        const files = [];
        async function readDir(handle, prefix = "") {
          for await (const entry of handle.values()) {
            if (entry.kind === "file") {
              const file = await entry.getFile();
              file.relativePath = prefix + file.name;
              file.handle = entry;
              files.push(file);
            } else if (entry.kind === "directory") {
              await readDir(entry, prefix + entry.name + "/");
            }
          }
        }
        await readDir(dirHandle);
        const count = await this.library.processFiles(files, dirHandle.name);
        this.ui.showToast(`Импортировано ${count} треков из ${dirHandle.name}`, "success");
        this.ui.renderSidebar();
        this.ui.refreshCurrentView();
      } catch (err) {
        if (err.name !== "AbortError") {
          console.warn("Folder picker error:", err);
        }
      }
      return;
    }

    // 4. Fallback: Hidden folder input
    const input = document.getElementById("hiddenFolderPicker");
    if (input) {
      input.click();
    }
  }
}

window.addEventListener("DOMContentLoaded", () => {
  const app = new App();
  app.start();
});
