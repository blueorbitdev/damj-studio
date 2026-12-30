/**
 * Damj Studio — PWA Registration & One-Tap Install Flow (Zero Code / Zero Login)
 */

export function initPWA() {
  const btnInstall = document.getElementById('btn-install-pwa');
  const installModal = document.getElementById('install-modal');
  const btnCloseInstall = document.getElementById('btn-close-install');
  const btnOkInstall = document.getElementById('btn-ok-install');

  let deferredPrompt = null;

  // Detect if already running as installed standalone PWA or native Android APK
  const isNativeAndroid = Boolean(window.AndroidExporter || window.__DAMJ_BUNDLED__);
  const isStandalone =
    isNativeAndroid ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true;

  if (isStandalone && btnInstall) {
    btnInstall.hidden = true;
  }

  // Register Service Worker only on hosted web (not inside native Android APK)
  if (!isNativeAndroid && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Silent fallback if opened via file:// or restricted origin
      });
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (btnInstall) {
      btnInstall.hidden = false;
      btnInstall.classList.add('is-active');
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    if (btnInstall) btnInstall.hidden = true;
  });

  if (btnInstall) {
    btnInstall.addEventListener('click', async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          deferredPrompt = null;
        }
      } else if (installModal) {
        installModal.hidden = false;
      }
    });
  }

  const closeModal = () => {
    if (installModal) installModal.hidden = true;
  };
  if (btnCloseInstall) btnCloseInstall.addEventListener('click', closeModal);
  if (btnOkInstall) btnOkInstall.addEventListener('click', closeModal);
  if (installModal) {
    installModal.addEventListener('click', (e) => {
      if (e.target === installModal) closeModal();
    });
  }
}
