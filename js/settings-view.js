import {renderWifi} from './wifi-settings.js';
import {renderProfileSettings} from './profile-avatar.js';
import {renderThemePicker} from './theme-picker.js';
import {organizeSettings} from './settings-layout.js';
import {THEMES,applyTheme,currentTheme} from './themes.js';
import {deleteUnavailableTracks} from './unavailable-tracks.js';
export function renderSettingsView(container) {
    const settingsDiv = document.createElement("div");
    settingsDiv.className = "settings-container";

    const foldersListHtml = this.library.folders.map((f) => `
      <div class="folder-item">
        <div class="folder-path-wrap">
          <svg viewBox="0 0 24 24"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>
          <span class="folder-path">${this.escapeHTML(f.name)}</span>
          <span class="folder-count">(${f.count} файлов)</span>
        </div>
        <button class="btn-remove-folder" data-folder-id="${f.id}" title="Удалить из медиатеки">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
        </button>
      </div>
    `).join("");

    settingsDiv.innerHTML = `
      <div class="settings-header">
        <h1>Настройки</h1>
      </div>

      <!-- Folders Management -->
      <div class="settings-section">
        <h2 class="settings-section-title">
          <svg viewBox="0 0 24 24"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>
          Локальные файлы и папки
        </h2>
        <div class="settings-card">
          <div class="settings-row">
            <div class="settings-label-wrap">
              <span class="settings-label">Папки с музыкой на устройстве</span>
              <span class="settings-desc">Укажите каталоги, где хранятся ваши MP3, FLAC, WAV или M4A треки.</span>
            </div>
            <button class="settings-btn-primary" id="btnSettingsAddFolder">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
              Добавить папку
            </button>
          </div>
          <div class="folder-list" id="settingsFolderList">
            ${foldersListHtml || `<div style="color: var(--sp-text-subdued); font-size: 13px;">Папки пока не добавлены. Нажмите «Добавить папку» или перетащите аудиофайлы в окно плеера.</div>`}
          </div>
          <div style="display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px;">
            <button class="settings-btn-secondary" id="btnRemoveUnavailable" ${this.library.getUnavailableTracks().length?'':'disabled'}>Удалить недоступные (${this.library.getUnavailableTracks().length})</button>
            <button class="settings-btn-secondary" id="btnClearAllLibrary">Очистить всю медиатеку</button>
          </div>
        </div>
      </div>

      <!-- Appearance & UI Scaling -->
      <div class="settings-section">
        <h2 class="settings-section-title">
          <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L4.35 19.4c-.39.39-.39 1.02 0 1.41.39.39 1.02.39 1.41 0l1.9-1.9C9.22 19.59 10.57 20 12 20c4.97 0 9-4.03 9-9s-4.03-9-9-9zm0 15c-3.31 0-6-2.69-6-6s2.69-6 6-6 6 2.69 6 6-2.69 6-6 6z"/></svg>
          Оформление
        </h2>
        <div class="settings-card">
          <div class="theme-settings-picker"></div>
        </div>
      </div>

      <section class="settings-section">
        <h2 class="settings-section-title">Воспроизведение</h2>
        <div class="settings-card">
          <div class="crossfade-setting">
            <label for="crossfadeSeconds">Плавный переход</label>
            <output for="crossfadeSeconds"></output>
            <input id="crossfadeSeconds" type="range" min="0" max="10" step="1">
          </div>
        </div>
      </section>

      <footer class="settings-version">
        <span>v${this.updater.currentVersion}</span>
        <button type="button" id="btnCheckUpdatesManual" aria-label="Проверить обновления" title="Проверить обновления">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/></svg>
        </button>
        <div id="updateCheckStatusWrap" role="status"></div>
      </footer>
    `;

    container.replaceChildren(settingsDiv);
    renderThemePicker(settingsDiv.querySelector('.theme-settings-picker'));
    renderProfileSettings(this,settingsDiv);
    renderWifi(settingsDiv);
    organizeSettings(settingsDiv);
    const crossfade=settingsDiv.querySelector('#crossfadeSeconds');
    const crossfadeOutput=settingsDiv.querySelector('output[for="crossfadeSeconds"]');
    crossfade.value=this.player.crossfadeSeconds;
    const syncCrossfade=()=>{crossfadeOutput.value=Number(crossfade.value)?crossfade.value+' с':'Выкл.';crossfade.setAttribute('aria-valuetext',crossfadeOutput.value);};
    crossfade.oninput=()=>{this.player.setCrossfade(Number(crossfade.value));syncCrossfade();};
    syncCrossfade();

    const btnCheck = settingsDiv.querySelector('#btnCheckUpdatesManual');
    const statusWrap = settingsDiv.querySelector('#updateCheckStatusWrap');
    btnCheck.addEventListener('click', async () => {
      btnCheck.disabled = true;
      statusWrap.textContent = 'Проверка обновлений…';
      try {
        const res = await this.updater.checkForUpdates(true);
        if (res.hasUpdate) {
          statusWrap.textContent = '';
          this.showUpdateModal(res);
        } else {
          statusWrap.textContent = res.error || 'Установлена последняя версия';
        }
      } catch (error) {
        statusWrap.textContent = error.message || 'Не удалось проверить обновления';
      } finally {
        btnCheck.disabled = false;
      }
    });

    settingsDiv.querySelectorAll('.theme-dot').forEach(dot=>{dot.tabIndex=0;dot.setAttribute('role','button');dot.setAttribute('aria-label',dot.title);dot.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();dot.click();}};});
    // Bind settings event listeners
    document.getElementById("btnSettingsAddFolder").addEventListener("click", () => this.triggerFolderPicker());

    // Remove folder buttons
    settingsDiv.querySelectorAll(".btn-remove-folder").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const folderId = btn.dataset.folderId;
        if (this.player.currentTrack?.folderSource === this.library.folders.find(f => f.id === folderId)?.source) this.player.stop();
        await this.library.removeFolder(folderId);
        this.showToast("Папка удалена из медиатеки");
        this.renderSettingsView(container);
      });
    });

    settingsDiv.querySelector('#btnRemoveUnavailable')?.addEventListener('click', () => {
      const missing = this.library.getUnavailableTracks();
      deleteUnavailableTracks(this, missing, { onDone: () => this.renderSettingsView(container) });
    });

    // Clear all
    document.getElementById("btnClearAllLibrary").addEventListener("click", async () => {
      if (confirm("Вы действительно хотите очистить всю локальную медиатеку? Все треки и плейлисты будут удалены из базы плеера.")) {
        this.player.stop();
        await this.library.clearAll();
        this.showToast("Медиатека очищена", "danger");
        this.renderSettingsView(container);
      }
    });


}
