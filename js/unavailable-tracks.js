import { actionToast } from './playlist-actions.js';
import { showFormDialog } from './surface-menu.js';
import { formatTrackCount } from './track-count.js';

export function unavailableTracks(list) {
  return (list || []).filter(track => !!track?.unavailable && !track.catalog);
}

export async function deleteUnavailableTracks(ui, tracks, { onDone } = {}) {
  const unique = [...new Map(unavailableTracks(tracks).map(track => [track.id, track])).values()];
  if (!unique.length) return false;
  const ids = unique.map(track => track.id);
  const confirmed = await showFormDialog(ui, {
    title: `Удалить недоступные треки (${ids.length})?`,
    message: `Из медиатеки будут убраны записи с ошибкой доступа (${formatTrackCount(ids.length)}). Рабочие треки останутся на месте. Действие можно отменить в течение 8 секунд.`,
    confirm: 'Удалить',
    danger: true
  });
  if (!confirmed) return false;

  ui.pendingTrackRemoval ||= new Set();
  ids.forEach(id => ui.pendingTrackRemoval.add(id));
  const refresh = () => { ui.renderSidebar(); ui.refreshCurrentView(); };
  onDone?.();
  refresh();

  actionToast(ui, {
    message: `Будет удалено недоступных треков: ${ids.length}`,
    onAction: () => {
      ids.forEach(id => ui.pendingTrackRemoval.delete(id));
      refresh();
    },
    onExpire: async () => {
      const errors = [];
      let removed = 0;
      for (const id of ids) {
        const track = ui.library.getTrackById(id);
        try {
          if (track) {
            if (ui.music?.removeTrack) await ui.music.removeTrack(track, { libraryOnly: true, refresh: false });
            else await ui.library.removeTrack(id);
            removed++;
          }
        } catch (error) {
          errors.push(error.message);
        } finally {
          ui.pendingTrackRemoval.delete(id);
        }
      }
      refresh();
      if (errors.length) ui.showToast(`Не удалось удалить ${errors.length} треков. ${errors[0]}`, 'error');
      else if (removed) ui.showToast(`Удалено недоступных треков: ${removed}`, 'success');
    }
  });
  return true;
}
