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

  // Expose cleanly for debugging/inspection if needed
  window.__damjStudio = { engine };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
