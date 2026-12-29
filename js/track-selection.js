import {icons} from './design-icons.js';
import {actionToast,openPlaylistPicker} from './playlist-actions.js';
import {openPlaylistTransfer} from './playlist-transfer.js';
import {restorePlaylistOrder} from './playlist-membership.js';
import {showFormDialog,showSurfaceMenu} from './surface-menu.js';
import {formatTrackCount} from './track-count.js';
import {deleteUnavailableTracks,unavailableTracks} from './unavailable-tracks.js';

export function attachTrackSelection(ui, table, tracks, playlist) {
  const view = ui.currentView;
  const key = JSON.stringify([view.type, view.id, view.type === 'search' ? ui.searchQuery : '']);
  const eligible = view.type === 'allTracks' || (view.type === 'playlist' && playlist && !playlist.isFolderPlaylist);
  const sourceId = eligible ? playlist?.id : undefined;
  if (ui.trackSelection?.key !== key) ui.trackSelection = {key, active:false, ids:new Set(), anchor:null};
  const state = ui.trackSelection;
  const indices = new Map(tracks.map((track, index) => [track.id, index]));
  for (const id of state.ids) if (!indices.has(id)) state.ids.delete(id);
  const chosen = () => tracks.filter(track => state.ids.has(track.id));

  const header = table.querySelector('.track-table-header');
  const top = document.createElement('div');
  top.className = 'track-table-tools';
  header.before(top);
  const mobileHeader = document.createElement('div');
  mobileHeader.className = 'track-selection-mobile-entry';
  mobileHeader.innerHTML = '<span>Треки</span><button type="button">Выбрать</button>';
  const bar = document.createElement('div');
  bar.className = 'track-selection-bar';
  bar.setAttribute('role','group');
  bar.setAttribute('aria-label','Действия с выбранными треками');
  bar.innerHTML = `
    <strong class="selection-count" role="status"></strong>
    <button type="button" class="selection-delete" aria-label="${playlist ? 'Удалить из плейлиста' : 'Удалить выбранные треки'}" title="${playlist ? 'Удалить из плейлиста' : 'Удалить выбранные треки'}">${icons.trash}</button>
    <button type="button" class="selection-save">В плейлист</button>
    <button type="button" class="selection-cancel" aria-label="Закрыть выделение">${icons.close}</button>`;
  top.append(header, mobileHeader, bar);
  table.classList.toggle('transfer-track-table', !!eligible);

  const primary = bar.querySelector('.selection-save');
  const removeBtn = bar.querySelector('.selection-delete');
  const cancel = bar.querySelector('.selection-cancel');
  const count = bar.querySelector('.selection-count');
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.className = 'selection-entry';
  entry.textContent = '#';
  entry.title = 'Выделить все треки';
  entry.setAttribute('aria-label', entry.title);
  header.querySelector('.th-num').replaceChildren(entry);

  function syncRow(row) {
    const selected = state.ids.has(row.dataset.trackId);
    row.classList.toggle('track-selected', selected);
    if (state.active) row.setAttribute('aria-selected', String(selected));
    else row.removeAttribute('aria-selected');
    row.querySelector('.track-select').checked = selected;
  }
  function sync() {
    bar.hidden = !state.active;
    header.inert = mobileHeader.inert = state.active;
    table.classList.toggle('selecting', state.active);
    count.textContent = `Выбрано: ${state.ids.size}`;
    primary.disabled = !state.ids.size;
    if (removeBtn) removeBtn.disabled = !state.ids.size;
    for (const row of table.querySelectorAll('.track-row')) syncRow(row);
  }
  function start(trackId) {
    state.active = true;
    if (indices.has(trackId)) {
      state.ids.add(trackId);
      state.anchor = trackId;
    }
    sync();
  }
  function clear(focus = true) {
    if (!state.active) return false;
    const active = document.activeElement;
    state.active = false;
    state.ids.clear();
    state.anchor = null;
    sync();
    if (focus && (bar.contains(active) || active?.classList.contains('track-select'))) {
      (active.closest('.track-row') || (ui.isMobile ? mobileHeader.lastElementChild : entry)).focus({preventScroll:true});
    }
    return true;
  }
  function select(index, range) {
    const track = tracks[index];
    if (!track) return;
    state.active = true;
    const anchor = indices.get(state.anchor);
    if (range && anchor !== undefined) {
      for (let i = Math.min(anchor, index); i <= Math.max(anchor, index); i++) state.ids.add(tracks[i].id);
    } else {
      if (!range && state.ids.has(track.id)) state.ids.delete(track.id);
      else state.ids.add(track.id);
      state.anchor = track.id;
    }
    sync();
  }
  function selectAll() {
    state.active = true;
    state.anchor ||= tracks[0].id;
    for (const id of indices.keys()) state.ids.add(id);
    sync();
  }
  function selectUnavailable() {
    const missing = unavailableTracks(tracks);
    if (!missing.length) return 0;
    state.active = true;
    state.ids.clear();
    state.anchor = missing[0].id;
    for (const track of missing) state.ids.add(track.id);
    sync();
    return missing.length;
  }

  const refresh = () => { ui.renderSidebar(); ui.refreshCurrentView(); };
  const destination = (move, opener, list = chosen()) => {
    if (!eligible) return openPlaylistPicker(ui, list, opener);
    openPlaylistTransfer(ui, list.map(track => track.id), {
      sourceId, move, opener,
      onDone: () => {
        clear(false);
        requestAnimationFrame(() => {
          if (!['BODY', 'HTML'].includes(document.activeElement?.tagName)) return;
          const target = document.querySelector(ui.isMobile ? '.track-selection-mobile-entry button' : '.selection-entry');
          (target || document.querySelector('.collection-more'))?.focus({preventScroll:true});
        });
      }
    });
  };
  function groupMenu(anchor, rowActions = false) {
    if (!state.ids.size) return;
    const items = sourceId ? [
      {label:'Копировать в плейлист',icon:icons.list,action:()=>destination(false,anchor)},
      {label:'Перенести в плейлист',icon:icons.arrowRight,action:()=>destination(true,anchor)}
    ] : [
      {label:'Добавить в плейлист',icon:icons.plus,action:()=>destination(false,anchor)}
    ];
    if (rowActions) {
      items.forEach(item => {item.group = 'Плейлисты';});
      items.push({
        label:'Добавить в очередь',group:'Другие действия',icon:icons.queue,action:async ()=>{
          const saved=[];
          for (const track of chosen()) saved.push(track.catalog ? await ui.music.ensureTrack(track) : track);
          ui.player.addTracksToQueue(saved);
          ui.showToast(`Добавлено в очередь: ${formatTrackCount(saved.length)}`);
          clear();
        }
      });
      items.push({
        label:playlist ? 'Удалить из этого плейлиста' : 'Удалить треки',
        group:'Другие действия',icon:icons.trash,danger:true,action:removeSelected
      });
    }
    showSurfaceMenu(ui, {title:`Выбрано: ${state.ids.size}`, items, anchor});
  }
  async function removeSelected() {
    const list = chosen();
    const ids = list.filter(track => !track.catalog).map(track => track.id);
    if (!ids.length) return;
    if (playlist) {
      let previous;
      const selected = new Set(ids);
      await ui.library.changePlaylist(playlist.id, live => {
        previous = live.trackIds;
        return {...live,trackIds:previous.filter(id=>!selected.has(id))};
      });
      if (!previous) return;
      clear();
      refresh();
      actionToast(ui,{message:`Удалено из плейлиста: ${formatTrackCount(ids.length)}`,onAction:async()=>{
        await ui.library.changePlaylist(playlist.id, live => ({
          ...live,trackIds:restorePlaylistOrder(live.trackIds, previous, ids.filter(id=>ui.library.getTrackById(id)))
        }));
        refresh();
      }});
      return;
    }
    const onlyMissing = list.filter(track => !track.catalog).every(track => track.unavailable);
    if (!await showFormDialog(ui, {
      title: onlyMissing ? `Удалить недоступные треки (${ids.length})?` : `Удалить треки (${ids.length})?`,
      message: onlyMissing
        ? 'Записи с ошибкой доступа будут удалены из медиатеки. Рабочие треки не пострадают. Действие можно отменить в течение 8 секунд.'
        : 'Треки будут удалены из медиатеки и файлов. Действие можно отменить в течение 8 секунд.',
      confirm:'Удалить', danger:true
    })) return;
    ui.pendingTrackRemoval ||= new Set();
    ids.forEach(id=>ui.pendingTrackRemoval.add(id));
    clear();
    refresh();
    const restore = () => {ids.forEach(id=>ui.pendingTrackRemoval.delete(id));refresh();};
    actionToast(ui,{message:`Треки будут удалены: ${ids.length}`,onAction:restore,onExpire:async()=>{
      const errors=[];
      for (const id of ids) {
        const track = ui.library.getTrackById(id);
        try { if (track) await ui.music.removeTrack(track, { libraryOnly: !!track.unavailable, refresh: false }); }
        catch (error) { errors.push(error.message); }
        finally { ui.pendingTrackRemoval.delete(id); }
      }
      refresh();
      if (errors.length) ui.showToast(`Не удалось удалить ${errors.length} треков. ${errors[0]}`,'error');
    }});
  }

  entry.onclick = () => { selectAll(); primary.focus({preventScroll:true}); };
  mobileHeader.lastElementChild.onclick = () => { start(); cancel.focus({preventScroll:true}); };
  cancel.onclick = () => clear();
  if (removeBtn) removeBtn.onclick = () => removeSelected();
  primary.onclick = () => sourceId ? groupMenu(primary) : destination(false,primary);
  let hold = null, suppressRow = null;
  table.addEventListener('click', event => {
    const row = event.target.closest('.track-row');
    if (!row) return;
    if (suppressRow === row) {
      suppressRow = null;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const modifiers = event.ctrlKey || event.metaKey || event.shiftKey;
    if ((!state.active && !modifiers) || event.target.closest('button')) return;
    if (!event.target.matches('.track-select')) event.preventDefault();
    event.stopImmediatePropagation();
    select(indices.get(row.dataset.trackId), event.shiftKey);
  }, true);
  table.addEventListener('keydown', event => {
    const row = event.target.closest('.track-row');
    if (event.target.matches('input:not(.track-select),textarea,[contenteditable="true"]')) return;
    const multiKey = event.ctrlKey || event.metaKey;
    if (multiKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      selectAll();
      return;
    }
    if (!row || event.target !== row) return;
    const axis = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if ((event.key === ' ' || event.key === 'Enter') && (state.active || multiKey) || (event.shiftKey && axis && !multiKey)) {
      const index = indices.get(row.dataset.trackId);
      const target = Math.max(0, Math.min(tracks.length - 1, index + axis));
      state.anchor ||= row.dataset.trackId;
      event.preventDefault();
      event.stopImmediatePropagation();
      select(target, event.shiftKey);
      table.querySelector(`.track-row[data-track-id="${CSS.escape(tracks[target].id)}"]`)?.focus();
    }
  }, true);
  const cancelHold = () => { if (hold) clearTimeout(hold.timer); hold = null; };
  table.addEventListener('pointerdown', event => {
    cancelHold();
    if (event.pointerType !== 'touch') return;
    suppressRow = null;
    if (event.target.closest('button,input,label')) return;
    const row = event.target.closest('.track-row');
    if (!row) return;
    hold = {id:event.pointerId,x:event.clientX,y:event.clientY,timer:setTimeout(()=>{
      if (!row.isConnected) return;
      suppressRow = row;
      select(indices.get(row.dataset.trackId), false);
      navigator.vibrate?.(12);
    },450)};
  },{passive:true});
  table.addEventListener('pointermove', event => {
    if (hold?.id === event.pointerId && Math.hypot(event.clientX-hold.x,event.clientY-hold.y)>8) cancelHold();
  },{passive:true});
  for (const type of ['pointerup','pointercancel','lostpointercapture']) table.addEventListener(type,cancelHold);

  const selection = {
    state, syncRow, start, selectUnavailable,
    matches: playlistId => eligible && table.isConnected && sourceId === playlistId,
    close: () => table.isConnected && clear(),
    menu(track, anchor) {
      if (!state.active || !state.ids.has(track.id)) return false;
      groupMenu(anchor,true);
      return true;
    },
    suppressMenu: () => !!suppressRow,
    trackMenuOptions: eligible ? {
      onSelect: track => start(track.id),
      onAdd: (track, opener) => destination(false,opener,[track])
    } : {}
  };
  ui.listTrackSelection = selection;
  if (table.closest('.track-table')) {
    const missingBanner = table.querySelector('.unavailable-tracks-banner');
    if (missingBanner) {
      missingBanner.querySelector('.unavailable-select-btn').onclick = () => {
        if (selectUnavailable()) (removeBtn || primary).focus({ preventScroll: true });
      };
      missingBanner.querySelector('.unavailable-delete-btn').onclick = () => {
        deleteUnavailableTracks(ui, unavailableTracks(tracks), { onDone: () => clear(false) });
      };
    }
  }
  sync();
  return selection;
}
