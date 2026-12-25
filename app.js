'use strict';
const $ = id => document.getElementById(id);

// ---------------------------------------------------------------- the computer

const LOCAL = 'http://127.0.0.1:8700';
const TUNNEL = /^[a-z0-9-]+\.trycloudflare\.com$/;
const isDirect = location.protocol === 'http:' || TUNNEL.test(location.hostname); // opened from the computer itself, not from GitHub
let isPublic = TUNNEL.test(location.hostname); // opened with the link that anyone can use

// Links from the computer look like #computer=192.168.1.20:8700&key=... The part after # never leaves the browser.
let home = JSON.parse(localStorage.getItem('home') || 'null'); // { base, key }
function connect() {
  const link = new URLSearchParams(location.hash.slice(1)), at = link.get('at');
  // A public link stays in the address bar, so it can be bookmarked and passed on.
  if (at && TUNNEL.test(at)) { isPublic = true; home = { base: `https://${at}`, key: '' }; return; }
  if (!link.get('key')) return;
  const address = link.get('computer');
  if (address && !/^(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))(\.\d{1,3}){2,3}:\d+$/.test(address)) return;
  home = { base: isDirect ? location.origin : address ? `http://${address}` : LOCAL, key: link.get('key') };
  localStorage.setItem('home', JSON.stringify(home));
  history.replaceState(null, '', location.pathname);
}
connect();
if (isDirect) home = { base: location.origin, key: home?.key || '' }; // anyone at home can watch from the computer's own page
window.addEventListener('hashchange', () => { connect(); refresh(); });
// Left over from when this site used Koofr.
localStorage.removeItem('auth');
navigator.serviceWorker?.getRegistrations().then(all => all.forEach(one => one.unregister()), () => {});

class Problem extends Error {
  constructor(text, status) { super(text); this.status = status; }
}
async function ask(path, options = {}) {
  let reply;
  try { reply = await fetch(home.base + path, { ...options, headers: home.key ? { 'X-Key': home.key } : {} }); }
  catch { throw new Problem("Can't reach your computer.", 0); }
  const answer = await reply.json().catch(() => ({}));
  if (!reply.ok) throw new Problem(answer.error || `Your computer answered with error ${reply.status}.`, reply.status);
  return answer;
}

// ---------------------------------------------------------------- grid

let clips = [], shows = {}, shown = '';
const progress = JSON.parse(localStorage.getItem('progress') || '{}'); // id -> { at, watched, when }

function make(tag, name, text) {
  const element = document.createElement(tag);
  if (name) element.className = name;
  if (text !== undefined) element.textContent = text;
  return element;
}
function clock(seconds) {
  const s = Math.floor(seconds), pad = n => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
const inOrder = (a, b) => a.season - b.season || a.episode - b.episode || a.title.localeCompare(b.title);

function card(clip) {
  const { at = 0, watched } = progress[clip.id] || {};
  const button = make('button', 'card'), picture = make('span', 'picture', clip.title.slice(0, 1).toUpperCase());
  button.type = 'button';
  if (clip.picture) {
    const image = make('img');
    image.alt = ''; image.loading = 'lazy'; image.src = home.base + clip.picture;
    image.onerror = () => image.remove();
    picture.append(image);
  }
  if (at && clip.seconds) {
    const bar = make('span', 'done'), part = make('i');
    part.style.width = `${Math.min(100, 100 * at / clip.seconds)}%`;
    bar.append(part); picture.append(bar);
  }
  button.append(picture, make('span', 'name', clip.show ? `${clip.episode}. ${clip.title}` : clip.title),
    make('span', 'about', watched ? 'Watched' : at && clip.seconds ? `${clock(clip.seconds - at)} left` : clip.seconds ? clock(clip.seconds) : ''));
  button.onclick = () => play(clip);
  return button;
}

// Where to carry on: the last video watched, or the one after it if that was finished.
function upNext(all) {
  const when = clip => progress[clip.id]?.when || 0;
  const last = all.reduce((a, b) => when(b) > when(a) ? b : a);
  if (!when(last)) return all.find(clip => progress[clip.id]?.at) || all[0];
  return progress[last.id].watched ? all[all.indexOf(last) + 1] || all[0] : last;
}
function hero(show, all) {
  const { banner, about } = shows[show], box = make('div', 'hero'), words = make('div', 'words'), image = make('img');
  image.alt = ''; image.src = home.base + banner; image.onerror = () => image.remove();
  const clip = upNext(all), { at = 0 } = progress[clip.id] || {}, seasons = new Set(all.map(one => one.season)).size;
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const button = make('button', 'main', `${at ? 'Resume' : 'Play'} S${clip.season} E${clip.episode}`), row = make('div', 'row');
  button.type = 'button'; button.onclick = () => play(clip);
  row.append(button);
  if (at && clip.seconds) row.append(make('span', 'quiet', `${clock(clip.seconds - at)} left`));
  words.append(make('h2', '', show), make('p', 'facts', `${count(seasons, 'season')}  ·  ${count(all.length, 'episode')}`));
  if (about) words.append(make('p', 'story', about));
  words.append(row); box.append(image, words);
  return box;
}

function draw() {
  const names = [...new Set(clips.map(clip => clip.show))].sort((a, b) => !a - !b || a.localeCompare(b));
  $('library').replaceChildren(...names.map(show => {
    const section = make('section'), all = clips.filter(clip => clip.show === show).sort(inOrder);
    if (shows[show]?.banner) { section.className = 'banner'; section.append(hero(show, all)); }
    else section.append(make('h2', '', show || 'Clips'));
    const seasons = [...new Set(all.map(clip => clip.season))];
    for (const season of seasons) {
      if (show && seasons.length > 1) section.append(make('h3', '', `Season ${season}`));
      const grid = make('div', 'grid');
      grid.append(...all.filter(clip => clip.season === season).map(card));
      section.append(grid);
    }
    return section;
  }));
}

function message(title, text, { retry = true, direct = false } = {}) {
  $('messagetitle').textContent = title; $('messagetext').textContent = text;
  $('retry').hidden = !retry; $('direct').hidden = !direct;
  $('message').hidden = false; $('library').hidden = true; $('devices').hidden = true;
}

async function refresh() {
  if (!home && matchMedia('(pointer: coarse)').matches) {
    return message('Open the link from your computer', 'On your computer, open Homereel and choose Watch on phone or TV. Then open the link it shows on this phone.\n\nThe phone has to be on the same Wi-Fi as the computer.', { retry: false });
  }
  if (!home) {
    return message('Start Homereel on your computer', 'Open start-homereel on the computer that has your videos. This page then opens by itself, ready to play.\n\nTo watch on a phone, open this page on the computer first and choose Watch on phone or TV.', { retry: false });
  }
  try {
    const { clips: found, shows: about = {} } = await ask('/api/library');
    $('message').hidden = true; $('library').hidden = false;
    $('devices').hidden = !home.key || new URL(home.base).hostname !== '127.0.0.1';
    if (!found.length) return message('No videos yet', isPublic ? 'Check back later.' : 'Put videos in the Homereel folder on your computer and they show up here.');
    const latest = JSON.stringify([found, about]);
    if (latest !== shown) { shown = latest; clips = found; shows = about; draw(); } // keeps focus and scrolling steady
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    if (error.status === 401) return message('This device needs connecting again', 'On the computer, open start-homereel. For a phone, choose Watch on phone or TV there and scan the code again.', { retry: false });
    shown = '';
    if (isPublic) return message("This isn't on right now", 'The computer that shares these videos is off, or its link has changed. Ask for the new link, or try again later.');
    message(error.message, 'Check that Homereel is running on the computer, that it\'s awake, and that you\'re on the same Wi-Fi.\n\nIf your browser asks to connect to devices on your network, choose Allow. Safari can\'t connect from here, so use Open it another way.', { direct: !isDirect });
  }
}
$('retry').onclick = refresh;
// Safari won't let a secure page talk to a computer at home, but it will open that computer's own copy of this page.
$('direct').onclick = () => { location.href = `${home.base}/#key=${encodeURIComponent(home.key)}`; };
setInterval(() => { if (!document.hidden && !playing && !$('connect').open && home) refresh(); }, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !playing && home) refresh(); });

// ---------------------------------------------------------------- player

const video = $('video');
let playing = null, saved = 0, countdown;

function play(clip, fromList = true) {
  if (fromList) history.pushState({ playing: true }, ''); // so the phone's Back button returns to the grid
  playing = clip; saved = 0;
  stopCountdown();
  $('nowplaying').textContent = clip.show ? `${clip.show}  ·  S${clip.season} E${clip.episode}  ·  ${clip.title}` : clip.title;
  $('player').hidden = false; document.body.style.overflow = 'hidden';
  video.src = home.base + clip.video;
  video.play().catch(() => {}); // the browser may want one more press; its controls are there for that
  video.focus(); wake();
}
function leave() {
  if (!playing) return;
  remember(true);
  playing = null; stopCountdown();
  video.removeAttribute('src'); video.load();
  $('player').hidden = true; document.body.style.overflow = '';
  if (document.fullscreenElement) document.exitFullscreen();
  draw(); refresh();
}
$('back').onclick = () => history.back();
window.addEventListener('popstate', leave);

function remember(now) {
  if (!playing || !video.duration || (!now && Math.abs(video.currentTime - saved) < 5)) return;
  saved = video.currentTime;
  const watched = video.ended || saved > video.duration * .95;
  if (saved < 5 && !watched) return;
  progress[playing.id] = { at: watched ? 0 : Math.floor(saved), watched, when: Date.now() };
  localStorage.setItem('progress', JSON.stringify(progress));
}
video.ontimeupdate = () => remember(false);
video.onpause = () => remember(true);
video.onloadedmetadata = () => {
  const { at = 0 } = progress[playing?.id] || {};
  if (at && at < video.duration) video.currentTime = at;
};
video.onerror = () => {
  if (!playing || !video.getAttribute('src')) return;
  $('nowplaying').textContent = video.error?.code === 4
    ? "This device can't play this video, or your computer stopped sending it." : 'The connection to your computer dropped. Go back and press play again.';
  $('player').classList.remove('idle');
};
video.onended = () => {
  remember(true);
  const list = clips.filter(clip => playing.show && clip.show === playing.show).sort(inOrder);
  const next = list[list.findIndex(clip => clip.id === playing.id) + 1];
  if (!next) return history.back();
  let left = 8;
  const tick = () => {
    if (left === 0) return play(next, false);
    $('nextcount').textContent = `Next episode in ${left--}`;
  };
  $('nexttitle').textContent = `${next.episode}. ${next.title}`; $('next').hidden = false;
  $('nextplay').onclick = () => play(next, false);
  tick(); countdown = setInterval(tick, 1000); $('nextplay').focus();
};
function stopCountdown() { clearInterval(countdown); $('next').hidden = true; }
$('nextstop').onclick = () => { stopCountdown(); history.back(); };

let idle;
function wake() {
  $('player').classList.remove('idle'); clearTimeout(idle);
  idle = setTimeout(() => { if (!video.paused) $('player').classList.add('idle'); }, 3000);
}
for (const name of ['pointermove', 'pointerdown', 'keydown']) $('player').addEventListener(name, wake);
document.addEventListener('keydown', event => {
  if (!playing || event.metaKey || event.ctrlKey || event.altKey || event.target.tagName === 'BUTTON') return;
  const act = {
    ' ': () => video.paused ? video.play() : video.pause(), ArrowRight: () => { video.currentTime += 10; },
    ArrowLeft: () => { video.currentTime -= 10; }, f: () => document.fullscreenElement ? document.exitFullscreen() : $('player').requestFullscreen(),
    Escape: () => history.back(),
  }[event.key];
  if (act) { event.preventDefault(); event.stopPropagation(); act(); }
}, true);

// ---------------------------------------------------------------- phone and TV

$('devices').onclick = async () => {
  $('connect').showModal(); $('tvresult').textContent = '';
  try {
    const { link, qr, tv, share } = await ask('/api/connect');
    showShare(share);
    $('code').hidden = !qr; if (qr) $('code').src = qr;
    $('link').textContent = link || 'Connect this computer to Wi-Fi first.';
    if (tv) $('tvresult').textContent = 'Your TV is connected.';
  } catch (error) { $('code').hidden = true; tell(error.message, true); }
};
$('done').onclick = () => $('connect').close();
function showShare({ ready, on, link }) {
  $('share').hidden = !ready; $('sharebutton').textContent = on ? 'Stop sharing' : 'Start sharing'; $('sharebutton').dataset.on = on ? '1' : '';
  $('sharelink').textContent = link || (on ? 'Getting the link…' : ''); $('copy').hidden = !link;
  if (on && !link) setTimeout(async () => { if ($('connect').open) showShare((await ask('/api/connect')).share); }, 2000);
}
$('sharebutton').onclick = async () => {
  try { showShare(await ask('/api/share', { method: 'POST', body: JSON.stringify({ on: !$('sharebutton').dataset.on }) })); }
  catch (error) { $('sharelink').textContent = error.message; }
};
$('copy').onclick = async () => { await navigator.clipboard.writeText($('sharelink').textContent); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy link'; }, 1500); };
function tell(text, bad) { $('tvresult').textContent = text; $('tvresult').className = bad ? 'bad' : ''; }
$('tv').onsubmit = async event => {
  event.preventDefault();
  const button = event.submitter, fields = Object.fromEntries(new FormData(event.target));
  button.disabled = true; tell('Connecting…');
  try { await ask('/api/tv', { method: 'POST', body: JSON.stringify(fields) }); tell('Your TV is connected. Your videos show up on it now.'); event.target.reset(); }
  catch (error) { tell(error.message, true); }
  finally { button.disabled = false; }
};

refresh();
