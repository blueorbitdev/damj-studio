/**
 * Damj Studio — Main Entrypoint
 */

import { StudioCanvasEngine } from './canvas-engine.js';
import { initUI } from './ui.js';
import { initPWA } from './pwa.js';

function bootstrap() {
  const canvasEl = document.getElementById('studio-canvas');
  const stageEl = document.getElementById('stage-area');

  const engine = new StudioCanvasEngine(canvasEl, stageEl);
  initUI(engine);
  initPWA();

  // Expose cleanly for debugging and Android native back-button handling
  window.__damjStudio = { engine };
  window.__damjHandleAndroidBack = () => {
    const exportModal = document.getElementById('export-modal');
    if (exportModal && !exportModal.hidden) {
      exportModal.hidden = true;
      return true;
    }
    const installModal = document.getElementById('install-modal');
    if (installModal && !installModal.hidden) {
      installModal.hidden = true;
      return true;
    }
    const inspector = document.getElementById('inspector-panel');
    if (inspector && inspector.classList.contains('is-open')) {
      inspector.classList.remove('is-open');
      return true;
    }
    return false;
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
