'use strict';
const API = 'https://app.koofr.net';
const FOLDER = '/Homereel'; // the folder the TV app streams from
const VIDEO_TYPES = ['mp4', 'm4v', 'mov', 'mkv', 'webm'];

const $ = id => document.getElementById(id);
let session = null; // { auth, mount }
let playing = null; // path of the open episode

class Problem extends Error {}

// ---------------------------------------------------------------- Koofr

async function koofr(method, path, params = {}, body) {
  let reply;
  try {
    reply = await fetch(`${API}/api/v2/${path}?${new URLSearchParams(params)}`, {
      method, headers: { Authorization: session.auth, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
  } catch { throw new Problem("Can't reach Koofr. Check your internet connection."); }
  if (reply.status === 401) throw new Problem("Koofr didn't accept that sign-in. Use an app password, not your normal password.");
  if (!reply.ok) throw Object.assign(new Problem(problemFor(reply.status)), { status: reply.status });
  return method === 'GET' ? reply.json() : null;
}

function problemFor(status) {
  if (status === 429) return 'Koofr is asking us to slow down. Wait a few minutes and try again.';
  if (status === 413 || status === 507) return 'Your Koofr is full. Remove something first.';
  return `Koofr answered with error ${status}. Try again in a few minutes.`;
}

async function listVideos(folder = FOLDER, folders = []) {
  let entries;
  try {
    entries = (await koofr('GET', `mounts/${session.mount}/files/list`, { path: folder })).files;
  } catch (error) {
    if (error.status !== 404 || folders.length) throw error;
    await koofr('POST', `mounts/${session.mount}/files/folder`, { path: '/' }, { name: FOLDER.slice(1) });
    return [];
  }
  const found = await Promise.all(entries.filter(entry => !entry.name.startsWith('.')).map(entry => {
    const path = `${folder}/${entry.name}`;
    if (entry.type === 'dir') return folders.length < 4 ? listVideos(path, [...folders, entry.name]) : [];
    return VIDEO_TYPES.includes(entry.name.split('.').pop().toLowerCase())
      ? [{ path, size: entry.size, ...named(entry.name, folders) }] : [];
  }));
  return found.flat();
}

// ---------------------------------------------------------------- names, read the same way as the TV app

function named(fileName, folders) {
  const stem = fileName.replace(/\.[A-Za-z0-9]{2,4}$/, '');
  const found = /^(.*?)[\s._-]*S(\d{1,2})[\s._-]*EP?(\d{1,3})(?!\d)[\s._-]*(.*)$/i.exec(stem);
  if (!found) return { show: '', season: 0, episode: 0, title: tidy(stem) || 'Clip' };
  const quality = /\b(HD|FHD|UHD|4K|\d{3,4}p|[xh][. ]?26[45]|HEVC|AV1|Blu-?Ray|BDRip|BRRip|WEB-?DL|WEBRip|DVDRip)\b/gi;
  const folder = folders.filter(name => !/^(season|s)\s*\d+$/i.test(name)).pop() || '';
  return {
    show: showName(found[1].trim() ? found[1] : folder) || 'Unsorted',
    season: Number(found[2]), episode: Number(found[3]),
    title: tidy(found[4].replace(quality, ' ')) || `Episode ${Number(found[3])}`,
  };
}
const tidy = text => text.replace(/[._\s]+/g, ' ').replace(/^[\s-]+|[\s-]+$/g, '');
function showName(text) {
  const words = tidy(text.trim().includes(' ') ? text : text.replaceAll('-', ' '));
  return words !== words.toLowerCase() ? words : words.replace(/(^| )(\S)/g, (_, gap, first) => gap + first.toUpperCase());
}

// ---------------------------------------------------------------- page

function make(tag, text, props = {}) {
  return Object.assign(document.createElement(tag), { textContent: text ?? '' }, props);
}

let noteTimer;
function note(text, bad = false) {
  $('note').textContent = text; $('note').className = bad ? 'bad' : ''; $('note').hidden = false;
  clearTimeout(noteTimer); noteTimer = setTimeout(() => { $('note').hidden = true; }, bad ? 9000 : 4000);
}

async function attempt(button, work) {
  button.disabled = true;
  try { await work(); }
  catch (error) { note(error instanceof Problem ? error.message : 'Something went wrong. Reload the page and try again.', true); if (!(error instanceof Problem)) console.error(error); }
  finally { button.disabled = false; }
}

const size = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

async function refresh() {
  const videos = await listVideos();
  const shows = new Map();
  for (const video of videos) shows.set(video.show, [...(shows.get(video.show) || []), video]);
  const sections = [...shows].sort(([a], [b]) => !a - !b || a.localeCompare(b)).map(([show, clips]) => {
    const section = make('section');
    section.append(make('h2', show || 'Clips'));
    clips.sort((a, b) => a.season - b.season || a.episode - b.episode || a.title.localeCompare(b.title));
    section.append(...clips.map(row));
    return section;
  });
  $('library').replaceChildren(...sections);
  if (!videos.length) $('library').append(make('p', 'No episodes yet. Upload one above and it will show up here and on your TV.', { className: 'quiet' }));
}

function row(clip) {
  const item = make('div', '', { className: 'item' }), text = make('div'), buttons = make('div', '', { className: 'row' });
  text.append(make('div', clip.title, { className: 'name' }),
    make('div', [clip.show && `Season ${clip.season}, episode ${clip.episode}`, size(clip.size)].filter(Boolean).join(' · '), { className: 'quiet' }));
  const play = make('button', 'Play', { type: 'button' }), remove = make('button', 'Remove', { type: 'button' });
  play.onclick = () => attempt(play, () => open(clip));
  remove.onclick = () => {
    if (!confirm(`Remove "${clip.title}"? This deletes the file from your Koofr, so it leaves the TV too.`)) return;
    attempt(remove, async () => {
      if (playing === clip.path) close();
      await koofr('DELETE', `mounts/${session.mount}/files/remove`, { path: clip.path });
      await refresh(); note('Removed.');
    });
  };
  buttons.append(play, remove);
  item.append(text, buttons);
  return item;
}

// ---------------------------------------------------------------- playing

// A <video> can't send a sign-in, so sw.js fetches the video for it and asks this page for the sign-in.
const worker = navigator.serviceWorker?.register('sw.js').then(() => navigator.serviceWorker.ready);
worker?.catch(() => {});
navigator.serviceWorker?.addEventListener('message', event => event.ports[0]?.postMessage(session));
navigator.serviceWorker?.startMessages();

async function open(clip) {
  await (worker || Promise.reject()).catch(() => { throw new Problem("This browser can't play from Koofr. Try the latest Chrome, Edge or Safari."); });
  if (!navigator.serviceWorker.controller) {
    await Promise.race([new Promise(done => navigator.serviceWorker.addEventListener('controllerchange', done, { once: true })), new Promise(done => setTimeout(done, 3000))]);
    if (!navigator.serviceWorker.controller) throw new Problem('Reload the page, then press Play again.');
  }
  playing = clip.path;
  $('nowplaying').textContent = [clip.show && `${clip.show} S${clip.season} E${clip.episode}`, clip.title].filter(Boolean).join(' · ');
  $('player').hidden = false;
  const video = $('video');
  video.src = `stream?${new URLSearchParams({ path: clip.path, size: clip.size })}`;
  video.play().catch(() => {}); // the browser may want another press; the controls are there
  $('player').scrollIntoView({ block: 'start' });
}
function close() {
  playing = null;
  $('video').removeAttribute('src'); $('video').load(); $('player').hidden = true;
}
$('stop').onclick = close;
$('video').onloadedmetadata = event => {
  const saved = Number(localStorage.getItem(`position:${playing}`));
  if (saved > 10 && saved < event.target.duration - 30) event.target.currentTime = saved;
};
$('video').ontimeupdate = event => {
  if (playing && event.target.currentTime > 0) localStorage.setItem(`position:${playing}`, Math.floor(event.target.currentTime));
};
$('video').onerror = () => {
  if (playing) note("This device couldn't play that episode. It may not support the video's format, or the connection dropped.", true);
};

// ---------------------------------------------------------------- uploading

let queue = Promise.resolve(), waiting = 0;
function upload(files) {
  for (const file of files) {
    const line = make('div', '', { className: 'upload' }), label = make('div', `${file.name}: waiting`), bar = make('progress', '', { max: 1, value: 0 });
    line.append(label, bar); $('uploads').append(line);
    waiting++;
    queue = queue.then(async () => {
      const lock = await navigator.wakeLock?.request('screen').catch(() => null); // phones stop uploads when they sleep
      try {
        if (!VIDEO_TYPES.includes(file.name.split('.').pop().toLowerCase())) throw new Problem("that isn't a video the TV can play");
        await send(file, part => { bar.value = part; label.textContent = `${file.name}: ${Math.floor(part * 100)}% of ${size(file.size)}`; });
        line.remove(); note(`${file.name} is in your Koofr.`);
        await refresh();
      } catch (error) {
        bar.remove(); label.classList.add('bad');
        label.textContent = `${file.name}: ${error instanceof Problem ? error.message : 'something went wrong'}`;
      } finally { waiting--; lock?.release(); }
    });
  }
}
function send(file, progress) {
  if (!session) throw new Problem('sign in and choose it again');
  return new Promise((done, fail) => {
    const request = new XMLHttpRequest(), form = new FormData();
    form.append('file', file, file.name);
    request.open('POST', `${API}/content/api/v2/mounts/${session.mount}/files/put?${new URLSearchParams({ path: FOLDER, filename: file.name, info: 'true' })}`);
    request.setRequestHeader('Authorization', session.auth);
    request.upload.onprogress = event => progress(event.loaded / event.total);
    request.onload = () => request.status < 300 ? done() : fail(new Problem(problemFor(request.status)));
    request.onerror = () => fail(new Problem('the connection dropped. Choose it again to retry.'));
    request.send(form);
  });
}
$('pick').onclick = () => $('files').click();
$('files').onchange = event => { upload([...event.target.files]); event.target.value = ''; };
$('drop').ondragover = event => { event.preventDefault(); $('drop').classList.add('over'); };
$('drop').ondragleave = () => $('drop').classList.remove('over');
$('drop').ondrop = event => { event.preventDefault(); $('drop').classList.remove('over'); upload([...event.dataTransfer.files]); };
window.addEventListener('beforeunload', event => { if (waiting) event.preventDefault(); });

// ---------------------------------------------------------------- signing in

function show(signedIn) { $('gate').hidden = signedIn; $('home').hidden = $('signout').hidden = !signedIn; }

async function start() {
  const { mounts } = await koofr('GET', 'mounts');
  session.mount = (mounts.find(mount => mount.isPrimary) || mounts[0]).id;
  await refresh();
  show(true);
}
$('signin').onsubmit = event => {
  event.preventDefault();
  const form = event.target, { user, password, keep } = form.elements;
  attempt(event.submitter, async () => {
    const bytes = new TextEncoder().encode(`${user.value.trim()}:${password.value.trim()}`);
    session = { auth: `Basic ${btoa(String.fromCharCode(...bytes))}` };
    try { await start(); } catch (error) { session = null; throw error; }
    (keep.checked ? localStorage : sessionStorage).setItem('auth', session.auth);
    form.reset();
  });
};
$('signout').onclick = () => {
  if (waiting && !confirm('Uploads are still running. Sign out anyway?')) return;
  localStorage.removeItem('auth'); sessionStorage.removeItem('auth');
  waiting = 0; location.reload();
};

(async () => {
  const auth = sessionStorage.getItem('auth') || localStorage.getItem('auth');
  if (!auth) return show(false);
  session = { auth };
  try { await start(); } catch (error) {
    session = null; show(false);
    note(error instanceof Problem ? error.message : 'Something went wrong. Reload the page.', true);
  }
})();
