// Where a plugin's code runs: a dedicated Worker created inside a sandboxed iframe.
//
//   iframe  sandbox="allow-scripts" only: an opaque origin, so no access to this page's storage,
//           caches, service worker or DOM; no forms, popups, top navigation, modals or downloads.
//           Its document is the bootstrap below and nothing else (trusted, written here), under a
//           Content-Security-Policy that allows the bootstrap's one inline script (by nonce), Workers
//           from blob: URLs, and no network at all.
//   worker  created by the bootstrap from the script workerSource() builds; it inherits the frame's
//           CSP (no fetch, XHR, WebSocket, EventSource, importScripts or import() of anything, no eval)
//           and its opaque origin (no IndexedDB, no Cache Storage). Plugin code runs only here: a
//           worker cannot navigate, so it cannot carry data away in an address the way a document can.
//
// The host talks to the worker over a MessageChannel whose far end the bootstrap hands to the worker;
// the frame itself only reports that it loaded and that the worker failed. Removing the frame ends the
// worker. Pure apart from the document and window handed in.

export const START_TIMEOUT = 8000

export function frameCsp (nonce) {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    'worker-src blob:',
    "connect-src 'none'",
    "img-src 'none'",
    "style-src 'none'",
    "font-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'"
  ].join('; ')
}

// The bootstrap: accepts exactly one boot message from the parent window, starts the worker, hands it
// the port. Written as source text, so it uses nothing from outside itself.
// The worker's blob: address is revoked when the worker says that it runs (its first message, sent after the lockdown: runtimeSource), not right after `new Worker`: Android's WebView reads it only later, and one revoked by then
// starts no plugin.
export const BOOTSTRAP = `(function () {
  'use strict';
  var started = false;
  addEventListener('message', function (ev) {
    var d = ev.data;
    if (started || ev.source !== parent || !d || d.t !== 'boot' || typeof d.src !== 'string' || !ev.ports || !ev.ports[0]) return;
    started = true;
    var url = URL.createObjectURL(new Blob([d.src], { type: 'text/javascript' }));
    var w;
    try { w = new Worker(url); } catch (e) { parent.postMessage({ t: 'error', m: 'the worker did not start: ' + String(e && e.message) }, '*'); return; }
    var read = function () { if (url) URL.revokeObjectURL(url); url = null; };
    w.onmessage = function () { w.onmessage = null; read(); };
    w.onerror = function (e) { e.preventDefault(); read(); parent.postMessage({ t: 'error', m: String(e.message || 'error').slice(0, 300) }, '*'); };
    w.postMessage({ t: 'port' }, [ev.ports[0]]);
  });
  parent.postMessage({ t: 'loaded' }, '*');
})();`

export function frameHtml (nonce) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${frameCsp(nonce)}"></head><body><script nonce="${nonce}">${BOOTSTRAP}</script></body></html>`
}

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

/**
 * Start one plugin. env: { document, window, MessageChannel, crypto, parent: element to hold the frame }.
 * hooks: { onError(message) } for a worker error or a frame that never loads.
 * -> { port: the host's end of the channel, destroy() }
 */
export function createSandbox (source, hooks, env) {
  const nonce = hex(env.crypto.getRandomValues(new Uint8Array(16)))
  const ch = new env.MessageChannel()
  const frame = env.document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('tabindex', '-1')
  frame.setAttribute('title', 'plugin sandbox')
  frame.hidden = true
  frame.srcdoc = frameHtml(nonce)
  let booted = false
  let gone = false
  const onMessage = ev => {
    if (gone || !frame.contentWindow || ev.source !== frame.contentWindow) return
    const d = ev.data
    if (d?.t === 'loaded' && !booted) {
      booted = true
      clearTimeout(timer)
      frame.contentWindow.postMessage({ t: 'boot', src: source }, '*', [ch.port2])
    } else if (d?.t === 'error') hooks.onError?.(String(d.m || 'error').slice(0, 300))
  }
  env.window.addEventListener('message', onMessage)
  const timer = setTimeout(() => { if (!booted && !gone) hooks.onError?.('the sandbox did not start') }, START_TIMEOUT)
  env.parent.append(frame)
  return {
    port: ch.port1,
    frame,
    destroy () {
      if (gone) return
      gone = true
      clearTimeout(timer)
      env.window.removeEventListener('message', onMessage)
      try { ch.port1.close() } catch { /* closed */ }
      frame.remove() // ends the worker with the document that owns it
    }
  }
}
