(() => {
  'use strict';
  const LS_KEY = 'auragram_endpoint_v1';
  let ep = null;
  try { ep = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch {}
  window.__AURAGRAM_ENDPOINT__ = ep;

  async function refreshEndpoint() {
    try {
      const r = await fetch('./endpoint.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return;
      const data = await r.json();
      if (data && data.ws) {
        ep = data;
        window.__AURAGRAM_ENDPOINT__ = data;
        try { localStorage.setItem(LS_KEY, JSON.stringify(data)); } catch {}
      }
    } catch {}
  }
  refreshEndpoint();

  const NativeWS = window.WebSocket;
  window.WebSocket = function AuraGramWebSocket(url, protocols) {
    let target = String(url || '');
    try {
      const u = new URL(target, location.href);
      if (u.pathname.includes('/apiws') && ep && ep.ws) {
        target = ep.ws + (u.search || '');
      }
    } catch {}
    return protocols !== undefined ? new NativeWS(target, protocols) : new NativeWS(target);
  };
  window.WebSocket.prototype = NativeWS.prototype;
  Object.assign(window.WebSocket, {
    CONNECTING: NativeWS.CONNECTING,
    OPEN: NativeWS.OPEN,
    CLOSING: NativeWS.CLOSING,
    CLOSED: NativeWS.CLOSED,
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
    });
  }
})();
