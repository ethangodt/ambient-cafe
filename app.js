// Ambient Café — two endlessly looping decks (music + chatter) with a crossfader.
//
// Each deck plays its track through a small pool of <audio> elements routed
// into Web Audio. Shortly before a track ends, a second element starts the same
// file from the top and the two are crossfaded with equal-power curves, so the
// loop point is never heard. Switching tracks uses the same mechanism.

const LOOP_XF = 12;     // seconds of crossfade at each loop point
const SWITCH_XF = 5;    // seconds of crossfade when you pick another track
const PREP_AHEAD = 25;  // seconds before the loop point to preload the next voice
const POOL = 4;         // audio elements per deck
const TICK_MS = 200;

const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem('ac:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ac:' + k, JSON.stringify(v)); } catch {} },
};

function curve(fadeIn, from = 1) {
  const n = 256, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    c[i] = fadeIn ? Math.sin(t * Math.PI / 2) : from * Math.cos(t * Math.PI / 2);
  }
  return c;
}

class Voice {
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.el = new Audio();
    this.el.preload = 'auto';
    this.el.setAttribute('playsinline', '');
    const src = ctx.createMediaElementSource(this.el);
    // Two gain stages: one only ever fades in, the other only ever fades out.
    // That way no automation is ever cancelled mid-curve.
    this.inG = ctx.createGain();
    this.outG = ctx.createGain();
    src.connect(this.inG).connect(this.outG).connect(dest);
    this.reset();
  }
  reset() {
    const now = this.ctx.currentTime;
    for (const g of [this.inG, this.outG]) { g.gain.cancelScheduledValues(0); g.gain.setValueAtTime(0, now); }
    this.state = 'idle'; // idle | prepared | playing | fading
    this.track = null;
    this.fadeEnd = 0;
    this.handedOff = false;
  }
  load(track, offset) {
    const url = new URL(track.file, location.href).href;
    if (this.el.src !== url) this.el.src = url;
    this.track = track;
    this.offset = offset;
    this.state = 'prepared';
    this.seek(offset);
  }
  seek(t) {
    const go = () => { try { this.el.currentTime = t; } catch {} };
    if (this.el.readyState >= 1) go(); else this.el.addEventListener('loadedmetadata', go, { once: true });
  }
  async play(fade) {
    this.state = 'playing';
    this.handedOff = false;
    this.outG.gain.cancelScheduledValues(0);
    this.outG.gain.setValueAtTime(1, this.ctx.currentTime);
    this.inG.gain.cancelScheduledValues(0);
    this.inG.gain.setValueAtTime(0, this.ctx.currentTime);
    await this.el.play();
    const t = this.ctx.currentTime + 0.02;
    this.inG.gain.setValueCurveAtTime(curve(true), t, fade);
  }
  fadeOut(fade) {
    if (this.state !== 'playing') return;
    this.state = 'fading';
    const t = this.ctx.currentTime + 0.02;
    this.outG.gain.setValueCurveAtTime(curve(false), t, fade);
    this.fadeEnd = t + fade;
  }
  get duration() {
    const d = this.el.duration;
    const m = this.track ? this.track.duration : Infinity;
    return Number.isFinite(d) && d > 0 ? Math.min(d, m) : m;
  }
  get remaining() { return this.duration - this.el.currentTime; }
}

class Deck {
  constructor(ctx, out, tracks, name) {
    this.ctx = ctx;
    this.tracks = tracks;
    this.name = name;
    this.bus = ctx.createGain();
    this.bus.connect(out);
    this.voices = Array.from({ length: POOL }, () => new Voice(ctx, this.bus));
    this.primary = null;
    this.next = null;
    this.index = 0;
    this.busy = false;
  }
  get track() { return this.tracks[this.index]; }

  // iOS only lets an <audio> element start from a timer after it has been
  // played once inside a user gesture, so poke every element on first tap.
  unlock() {
    for (const v of this.voices) {
      if (v.state !== 'idle' || v.unlocked) continue;
      v.el.src = new URL(this.track.file, location.href).href;
      v.el.muted = true;
      const p = v.el.play();
      if (p) p.then(() => { if (v.state === 'idle') v.el.pause(); v.el.muted = false; v.unlocked = true; })
              .catch(() => { v.el.muted = false; });
    }
  }

  freeVoice() {
    let v = this.voices.find((x) => x.state === 'idle');
    if (!v) v = this.voices.find((x) => x.state === 'prepared' && x !== this.next);
    if (!v) {
      // Pool exhausted (very fast switching): steal the quietest fading voice.
      v = this.voices.filter((x) => x.state === 'fading').sort((a, b) => a.fadeEnd - b.fadeEnd)[0];
      if (v) { v.el.pause(); v.reset(); }
    }
    if (v === this.next) this.next = null;
    return v;
  }

  async start(index, { fade = SWITCH_XF, randomOffset = true } = {}) {
    this.index = index;
    const t = this.track;
    const v = this.freeVoice();
    if (!v) return;
    const offset = randomOffset ? Math.random() * Math.max(0, t.duration - LOOP_XF - 60) * 0.7 : 0;
    v.load(t, offset);
    const old = this.primary;
    this.primary = v;
    if (this.next && this.next.state === 'prepared') { this.next.reset(); }
    this.next = null;
    try { await v.play(fade); } catch (e) { console.warn(this.name, 'play failed', e); v.reset(); return; }
    if (old && old !== v) old.fadeOut(fade);
  }

  async handoff() {
    const cur = this.primary;
    cur.handedOff = true;
    let v = this.next && this.next.state === 'prepared' && this.next.track === cur.track ? this.next : null;
    if (!v) { v = this.freeVoice(); if (!v) return; v.load(cur.track, 0); }
    this.next = null;
    this.primary = v;
    try { await v.play(Math.max(0.5, Math.min(LOOP_XF, cur.remaining - 0.3))); }
    catch (e) { console.warn(this.name, 'loop play failed', e); this.primary = cur; cur.handedOff = false; v.reset(); return; }
    cur.fadeOut(Math.max(0.3, Math.min(LOOP_XF, cur.remaining - 0.3)));
  }

  tick(playing) {
    for (const v of this.voices) {
      if (v.state === 'fading' && this.ctx.currentTime > v.fadeEnd + 0.25) { v.el.pause(); v.reset(); }
    }
    if (!playing || !this.primary || this.primary.state !== 'playing') return;
    const p = this.primary;
    const rem = p.remaining;
    if (!p.handedOff && rem < PREP_AHEAD && !this.next) {
      const v = this.freeVoice();
      if (v) { v.load(p.track, 0); this.next = v; }
    }
    // Start the handoff a little early so the fade fits even if play() is slow.
    if (!p.handedOff && (rem <= LOOP_XF + 1.5 || p.el.ended)) this.handoff();
  }

  setGain(g) { this.bus.gain.setTargetAtTime(g, this.ctx.currentTime, 0.06); }

  pauseAll() { for (const v of this.voices) if (v.state === 'playing' || v.state === 'fading') v.el.pause(); }
  resumeAll() {
    for (const v of this.voices) if (v.state === 'playing' || v.state === 'fading') v.el.play().catch(() => {});
  }
}

// ---------------------------------------------------------------------------

const ui = {
  play: $('#play'),
  mix: $('#mix'),
  vol: $('#vol'),
  lists: { music: $('#music-list'), chatter: $('#chatter-list') },
  now: { music: $('#music-now'), chatter: $('#chatter-now') },
};

let manifest, ctx, master, decks, playing = false, started = false, timer;
const sel = { music: store.get('music', 0), chatter: store.get('chatter', 0) };

function mixGains(v) {
  // Equal-power crossfade: both sides at ~0.71 in the middle.
  return { music: Math.cos(v * Math.PI / 2), chatter: Math.sin(v * Math.PI / 2) };
}
function applyMix() {
  const v = ui.mix.value / 100;
  ui.mix.style.setProperty('--pos', `${ui.mix.value}%`);
  store.set('mix', +ui.mix.value);
  if (!decks) return;
  const g = mixGains(v);
  decks.music.setGain(g.music);
  decks.chatter.setGain(g.chatter);
}
function applyVol() {
  store.set('vol', +ui.vol.value);
  if (master) master.gain.setTargetAtTime(Math.pow(ui.vol.value / 100, 2), ctx.currentTime, 0.06);
}

function renderLists() {
  for (const side of ['music', 'chatter']) {
    const ol = ui.lists[side];
    ol.innerHTML = '';
    manifest[side].forEach((t, i) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'track' + (i === sel[side] ? ' on' : '');
      b.innerHTML = `<span class="n">${String(i + 1).padStart(2, '0')}</span><span class="t"></span><span class="d"></span>`;
      b.querySelector('.t').textContent = t.title;
      b.querySelector('.d').textContent = t.blurb || '';
      b.addEventListener('click', () => choose(side, i));
      li.appendChild(b);
      ol.appendChild(li);
    });
    ui.now[side].textContent = manifest[side][sel[side]].title;
  }
}

function choose(side, i) {
  if (i === sel[side] && started) return;
  sel[side] = i;
  store.set(side, i);
  renderLists();
  updateMediaSession();
  if (decks && playing) decks[side].start(i);
  else if (decks) decks[side].index = i;
}

function setupAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  ctx = new AC({ latencyHint: 'playback' });
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  master = ctx.createGain();
  master.connect(ctx.destination);
  decks = {
    music: new Deck(ctx, master, manifest.music, 'music'),
    chatter: new Deck(ctx, master, manifest.chatter, 'chatter'),
  };
  decks.music.index = sel.music;
  decks.chatter.index = sel.chatter;
  applyMix();
  applyVol();
  timer = setInterval(() => { decks.music.tick(playing); decks.chatter.tick(playing); }, TICK_MS);
}

async function togglePlay() {
  if (!ctx) setupAudio();
  if (!playing) {
    playing = true;
    document.body.classList.add('playing');
    ui.play.setAttribute('aria-label', 'Pause');
    if (ctx.state !== 'running') await ctx.resume().catch(() => {});
    if (!started) {
      started = true;
      decks.music.unlock();
      decks.chatter.unlock();
      decks.music.start(sel.music, { fade: 3 });
      decks.chatter.start(sel.chatter, { fade: 3 });
    } else {
      decks.music.resumeAll();
      decks.chatter.resumeAll();
      master.gain.setTargetAtTime(Math.pow(ui.vol.value / 100, 2), ctx.currentTime + 0.05, 0.15);
    }
  } else {
    playing = false;
    document.body.classList.remove('playing');
    ui.play.setAttribute('aria-label', 'Play');
    master.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
    setTimeout(() => { if (!playing) { decks.music.pauseAll(); decks.chatter.pauseAll(); } }, 450);
  }
  updateMediaSession();
}

function updateMediaSession() {
  if (!('mediaSession' in navigator) || !manifest) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `${manifest.music[sel.music].title} + ${manifest.chatter[sel.chatter].title}`,
      artist: 'Ambient Café',
    });
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    navigator.mediaSession.setActionHandler('play', () => { if (!playing) togglePlay(); });
    navigator.mediaSession.setActionHandler('pause', () => { if (playing) togglePlay(); });
  } catch {}
}

// iOS can interrupt the audio context (calls, Siri); pick back up when we can.
document.addEventListener('visibilitychange', () => {
  if (ctx && playing && ctx.state !== 'running') ctx.resume().catch(() => {});
});

ui.play.addEventListener('click', togglePlay);
document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement) return;
  e.preventDefault();
  togglePlay();
});
ui.mix.value = store.get('mix', 50);
ui.vol.value = store.get('vol', 80);
ui.mix.addEventListener('input', applyMix);
ui.vol.addEventListener('input', applyVol);
ui.mix.style.setProperty('--pos', `${ui.mix.value}%`);

fetch('tracks.json').then((r) => r.json()).then((m) => {
  manifest = m;
  for (const side of ['music', 'chatter']) if (!(sel[side] < m[side].length)) sel[side] = 0;
  renderLists();
  renderCredits();
  ui.play.disabled = false;
});

function renderCredits() {
  const ul = $('#credits-list');
  for (const side of ['music', 'chatter']) {
    for (const t of manifest[side]) {
      const li = document.createElement('li');
      if (t.credit.url) {
        const a = document.createElement('a');
        a.href = t.credit.url; a.textContent = t.credit.title; a.target = '_blank'; a.rel = 'noopener';
        li.append(`${t.title}: `, a, ` by ${t.credit.author} (${t.credit.license})`);
      } else {
        li.textContent = `${t.title}: ${t.credit.note}`;
      }
      ul.appendChild(li);
    }
  }
}
