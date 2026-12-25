'use strict';
// Fetches videos from Koofr for the page's <video>, which can't send a sign-in by itself.
const API = 'https://app.koofr.net';
const STREAM = new URL('stream', self.registration.scope).pathname;
const TYPES = { webm: 'video/webm', mkv: 'video/x-matroska' };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname === STREAM) event.respondWith(stream(event, url.searchParams));
});

/** The open page keeps the sign-in; this only borrows it for each request. */
function ask(page) {
  return new Promise(done => {
    const channel = new MessageChannel();
    channel.port1.onmessage = event => done(event.data);
    page.postMessage('session', [channel.port2]);
    setTimeout(done, 5000, null);
  });
}

async function stream(event, params) {
  const page = await self.clients.get(event.clientId);
  const session = page && await ask(page);
  if (!session) return new Response(null, { status: 401 });

  const path = params.get('path'), size = Number(params.get('size'));
  const range = /^bytes=(\d+)-(\d*)$/.exec(event.request.headers.get('Range') || '');
  const start = range ? Number(range[1]) : 0;
  const end = range && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });

  const reply = await fetch(`${API}/content/api/v2/mounts/${session.mount}/files/get?${new URLSearchParams({ path })}`, {
    headers: { Authorization: session.auth, ...(range && { Range: `bytes=${start}-${end}` }) },
    signal: event.request.signal,
  });
  if (!reply.ok) return new Response(null, { status: reply.status });
  if (reply.status !== 206 && (start > 0 || end < size - 1)) return new Response(null, { status: 502 });
  return new Response(reply.body, {
    status: range ? 206 : 200,
    headers: {
      'Content-Type': TYPES[path.split('.').pop().toLowerCase()] || 'video/mp4',
      'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), 'Cache-Control': 'no-store',
      ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
    },
  });
}
