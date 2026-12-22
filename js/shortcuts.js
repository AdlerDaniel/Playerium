/**
 * Spotify Local Player - Keyboard Shortcuts Manager
 */

export class ShortcutsManager {
  constructor(player, uiController) {
    this.player = player;
    this.ui = uiController;
    this.setupListeners();
  }

  setupListeners() {
    window.addEventListener("keydown", (e) => {
      // Ignore shortcut if user is typing in an input or textarea
      const target = e.target;
      const isInput =
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable;

      // Escape always closes modals/context menus
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        if(this.ui.dismissTrackMenu){this.ui.dismissTrackMenu();return;}
        if(this.ui.dismissSurface){this.ui.dismissSurface();return;}
        if(this.ui.isRightPanelOpen){this.ui.closeRightPanel();return;}
        const sheet = document.querySelector('.mobile-bottom-sheet');
        if (sheet) { sheet.remove(); return; }
        const fullscreen = document.getElementById('mobileFullscreenPlayer');
        if (fullscreen?.classList.contains('active')) { fullscreen.classList.remove('active'); return; }
        if(this.ui.listTrackSelection?.close())return;
        this.ui.closeModals();
        this.ui.closeContextMenu();
        return;
      }

      if (this.ui.settingsOverlay?.isConnected) return;
      if (isInput || e.defaultPrevented || (target.tagName === "BUTTON" && ["Space", "Enter"].includes(e.code))) return;

      switch (e.code) {
        case "Space":
          e.preventDefault();
          this.player.togglePlay();
          break;

        case "ArrowRight":
          if (e.ctrlKey) {
            e.preventDefault();
            this.player.next();
          } else {
            // Seek +5 seconds
            e.preventDefault();
            this.player.seekToTime(this.player.getCurrentTime() + 5);
          }
          break;

        case "ArrowLeft":
          if (e.ctrlKey) {
            e.preventDefault();
            this.player.prev();
          } else {
            // Seek -5 seconds
            e.preventDefault();
            this.player.seekToTime(this.player.getCurrentTime() - 5);
          }
          break;

        case "ArrowUp":
          if (e.ctrlKey) {
            e.preventDefault();
            this.player.setVolume(Math.min(1, this.player.volume + 0.05));
          }
          break;

        case "ArrowDown":
          if (e.ctrlKey) {
            e.preventDefault();
            this.player.setVolume(Math.max(0, this.player.volume - 0.05));
          }
          break;

        case "KeyM":
          this.player.toggleMute();
          break;

        case "KeyL":
          if (e.ctrlKey) {
            e.preventDefault();
            this.ui.focusSearch();
          }
          break;

        case "KeyQ":
          this.ui.toggleRightPanel("queue");
          break;

        default:
          break;
      }
    });
  }
}
