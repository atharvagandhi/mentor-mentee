import { api } from './api.js';

let heartbeatTimer = null;
let lastActivityAt = Date.now();
let listenersAttached = false;

function markActive() {
  lastActivityAt = Date.now();
}

export function startUsageTracking() {
  if (!listenersAttached) {
    ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(type => {
      window.addEventListener(type, markActive, { passive: true });
    });
    listenersAttached = true;
  }
  if (heartbeatTimer) return;
  lastActivityAt = Date.now();
  heartbeatTimer = window.setInterval(() => {
    const recentlyActive = Date.now() - lastActivityAt < 5 * 60 * 1000;
    if (document.visibilityState === 'visible' && recentlyActive) {
      api.post('/security/usage-heartbeat', {}).catch(() => {});
    }
  }, 60 * 1000);
}

export function stopUsageTracking() {
  if (heartbeatTimer) window.clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}
