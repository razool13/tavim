// Benchmark on REAL recordings of public-domain songs.
// The recordings are not in the repository (licences / size). Put them in
// .claude/tmp/dl/ (see FILES below; sources are Wikimedia Commons, public
// domain or CC BY) and run inside the app page, served over http:
//   const b = await import('/tests/real-bench.js?' + Date.now()); await b.runAll(console.log);
//
// The reference melodies below are the public-domain tunes, written from the
// traditional scores. Recordings are in unknown keys, may repeat the tune and
// add intros, so the comparison is:
//   * pitch classes only (octave ignored), best of all 12 transpositions,
//   * longest common subsequence (notes in the right order, extras skipped),
//   * reference repeated 1..4 times, best F-measure,
//   * normalised against chance: the same detected notes shuffled.
// score = (F - F_chance) / (1 - F_chance): 0 % = no better than random, 100 % = perfect.

export const SONGS = [
  {id: 'jingle', file: 'jingle_macleod.mp3', meter: '4/4', title: 'Jingle Bells (Kevin MacLeod, CC BY)',
    // verse + chorus, in F
    ref: 'C A G F C C A G F D D Bb A G E C C Bb G A C A G F C C A G F D D Bb A G C C C C D C Bb G F ' +
         'A A A A A A A C F G A Bb Bb Bb Bb Bb A A A A A G G A G C A A A A A A A C F G A Bb Bb Bb Bb Bb A A A C C Bb G F'},
  {id: 'amazing', file: 'amazing_grace.mp3', meter: '3/4', title: 'Amazing Grace (USAF Reserve, singer + guitar, PD)',
    ref: 'D G B G B A G E D D G B G B A D B D D B G B A G E D D G B G B A G'},
  {id: 'silent', file: 'silent_night.mp3', meter: '6/8', title: 'Silent Night (Kevin MacLeod, CC BY)',
    ref: 'G A G E G A G E D D B C C G A A C B A G A G E A A C B A G A G E D D F D B C E C G E G F D C'},
  {id: 'saints', file: 'saints.mp3', meter: '4/4', title: 'When the Saints Go Marching In (USAF brass, PD)',
    ref: 'C E F G C E F G C E F G E C E D E E D C C E G G F E F G E C D C'},
  {id: 'auld', file: 'auld_lang_syne.mp3', meter: '4/4', title: 'Auld Lang Syne (US Army Band, PD)',
    ref: 'C F E F A G F G A F F A C D D C A A F G F G A F D D C F D C A A F G F G D C A A C D D C A A F G F G A F D D C F'},
  {id: 'antioch', file: 'antioch.mp3', meter: '4/4', title: 'Joy to the World / Antioch (PD)',
    ref: 'D C# B A G F# E D A B B C# C# D D D C# B A A G F# D D C# B A A G F# F# F# F# F# F# G A G F# E E E E F# G F# E D D B A G F# G F# E D'},
  {id: 'merry', file: 'merry_christmas.mp3', meter: '3/4', title: 'We Wish You a Merry Christmas (Kevin MacLeod, CC BY)',
    ref: 'D G G A G F# E E E A A B A G F# D D B B C B A G E D D E A F# G'},
  {id: 'ode', file: 'ode_to_joy.mp3', meter: '4/4', title: 'Ode to Joy (USAF Band of the Rockies, PD)',
    ref: 'E E F G G F E D C C D E E D D E E F G G F E D C C D E D C C D D E C D E F E C D E F E D C D G E E F G G F E D C C D E D C C'},
  {id: 'yankee', file: 'yankee_doodle.mp3', meter: '2/4', title: 'Yankee Doodle (USAF Heritage of America Band, PD)',
    ref: 'C C D E C E D G C C D E C B C C D E F E D C B G A B C C A B A G A B C G A G F E G A B A G A B C A G C B D C C'},
];

const PC = {C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11};
const parse = s => s.trim().split(/\s+/).map(n => PC[n]);

function lcs(a, b) {
  let prev = new Int32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Int32Array(b.length + 1), ai = a[i - 1];
    for (let j = 1; j <= b.length; j++) cur[j] = ai === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length];
}
const fm = (L, nDet, nRef) => L ? 2 * L / (nDet + nRef) : 0;

// detected pitch classes vs reference: best transposition and repetition count
export function score(det, ref, shuffles = 4) {
  let best = {f: -1};
  for (let t = 0; t < 12; t++) {
    const r1 = ref.map(p => (p + t) % 12);
    for (let K = 1; K <= 4; K++) {
      const r = [].concat(...Array(K).fill(r1));
      const L = lcs(det, r), f = fm(L, det.length, r.length);
      if (f > best.f) best = {f, L, t, K, r};
    }
  }
  let fc = 0;
  for (let k = 0; k < shuffles; k++) {
    const sh = det.slice();
    for (let i = sh.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [sh[i], sh[j]] = [sh[j], sh[i]]; }
    fc += fm(lcs(sh, best.r), sh.length, best.r.length);
  }
  fc /= shuffles;
  return {f: best.f, chance: fc, norm: Math.max(0, (best.f - fc) / (1 - fc)), matched: best.L, refLen: best.r.length, det: det.length, reps: best.K};
}

// Fast mode: the network runs once per song (GPU) and its output is kept in page
// memory; later runs of the same song reuse it, so algorithm experiments only
// re-run the (fast) tracking / segmentation / notation steps.
// Optionally also on disk through a local helper server (127.0.0.1:8766, PUT/GET).
const nnCache = {}, polyCache = {};
let realNN = null;
const DISK = 'http://127.0.0.1:8766/';
function pack(r) {
  const n = [r.contours.length, r.frames.length, r.onsets.length];
  const out = new Float32Array(3 + n[0] * 264 + (n[1] + n[2]) * 88);
  out.set(n, 0); let o = 3;
  for (const row of r.contours) { out.set(row, o); o += 264; }
  for (const row of r.frames) { out.set(row, o); o += 88; }
  for (const row of r.onsets) { out.set(row, o); o += 88; }
  return out;
}
function unpack(f) {
  const [nc, nf, no] = [f[0], f[1], f[2]]; let o = 3;
  const take = (n, w) => { const rows = []; for (let i = 0; i < n; i++, o += w) rows.push(f.subarray(o, o + w)); return rows; };
  return {contours: take(nc, 264), frames: take(nf, 88), onsets: take(no, 88)};
}
export async function nnFor(song, x) {
  if (nnCache[song.id]) return nnCache[song.id];
  try { const r = await fetch(DISK + song.id + '.nn'); if (r.ok) return (nnCache[song.id] = unpack(new Float32Array(await r.arrayBuffer()))); } catch (e) {}
  if (!realNN) { if (!window.NNPitch || window.NNPitch.cacheShim) await loadScript('lib/nn/nn-bundle.js'); realNN = window.NNPitch; }
  const res = await realNN.analyze(x, 'lib/nn/model.json', () => {});
  try { await fetch(DISK + song.id + '.nn', {method: 'PUT', body: pack(res)}); } catch (e) {}
  return (nnCache[song.id] = res);
}

// Band arrangements often CHANGE KEY between passes of the tune (seen in the
// Ode to Joy recording: E-flat, then E, then G). One global transposition would
// call a correct transcription of a modulated pass "wrong", so this score cuts
// the detected notes into windows about one pass long, lets every window find
// its own key, and averages the best non-overlapping windows (one per pass the
// recording holds, up to 4). Each window is normalised against chance.
export function scoreSegments(det, ref, shuffles = 3) {
  const m = ref.length, W = Math.round(m * 1.3), hop = Math.max(4, Math.round(m / 4));
  const shuffle = a => { const s = a.slice(); for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; } return s; };
  const chunks = [];
  for (let a = 0; a === 0 || a + W <= det.length + hop; a += hop) {
    const c = det.slice(a, a + W);
    if (!c.length) break;
    let best = -1, bt = 0;
    for (let t = 0; t < 12; t++) { const L = lcs(c, ref.map(p => (p + t) % 12)); if (L > best) { best = L; bt = t; } }
    const r = ref.map(p => (p + bt) % 12);
    let ch = 0; for (let k = 0; k < shuffles; k++) ch += lcs(shuffle(c), r); ch /= shuffles;
    chunks.push({a, b: a + c.length, L: best, ch, norm: Math.max(0, (best - ch) / (m - ch))});
    if (a + W >= det.length) break;
  }
  const K = Math.max(1, Math.min(4, Math.round(det.length / W)));
  const picked = [];
  for (const c of chunks.slice().sort((x, y) => y.norm - x.norm)) {
    if (picked.length >= K) break;
    if (picked.every(p => c.b <= p.a || c.a >= p.b)) picked.push(c);
  }
  const mean = picked.reduce((s, c) => s + c.norm, 0) / picked.length;
  return {segNorm: mean, segRecall: picked.reduce((s, c) => s + c.L, 0) / (picked.length * m), passes: picked.length};
}

export async function runOne(song, opts = {}) {
  const $ = id => document.getElementById(id);
  if (opts.cached) {
    if (!realNN) {                                   // the bundle is still needed for note decoding (pure JS, no GPU)
      const shim = window.NNPitch && window.NNPitch.cacheShim ? window.NNPitch : null;
      if (!window.NNPitch || shim) { window.NNPitch = undefined; await loadScript('lib/nn/nn-bundle.js?' + Date.now()); }
      realNN = window.NNPitch;
    }
    window.NNPitch = {
      cacheShim: true,
      async analyze(x) { return nnFor(song, x); },
      async contours(x) { return (await nnFor(song, x)).contours; },
      // memoised per song + thresholds (decoding is slow and the outputs never change)
      toNotes(fr, on, ...args) {
        const k = song.id + '|' + args.join(',');
        return polyCache[k] || (polyCache[k] = realNN.toNotes(fr, on, ...args));
      },
      backend: () => 'cache', memory: () => ({numTensors: 0}),
    };
  }
  const blob = await (await fetch('/.claude/tmp/dl/' + song.file)).blob();
  $('preset').value = opts.preset || 'song';
  $('meter').value = song.meter;
  $('silence').value = opts.silence || '-32';
  $('quant').value = '1'; $('key').value = 'auto'; $('transpose').value = '0';
  if ($('layers')) $('layers').value = 'all';
  window.lastScore = null;
  const t0 = performance.now();
  // run the app's pipeline directly and wait for it (no timer polling: timers are
  // throttled when the page is in the background)
  $('title').value = song.id; bpmManual = false; $('key').value = 'auto';
  await runAnalysis(blob);
  const secs = (performance.now() - t0) / 1000;
  const det = notes.map(n => ((n.midi % 12) + 12) % 12);
  const sc = score(det, parse(song.ref));
  const seg = scoreSegments(det, parse(song.ref));
  return {id: song.id, title: song.title, secs: Math.round(secs), bpm: +$('bpm').value, ...sc, ...seg};
}

export async function runAll(log = () => {}, opts = {}) {
  const out = [];
  for (const s of SONGS) {
    const r = await runOne(s, opts);
    out.push(r);
    log(`${r.id.padEnd(8)} score ${(100 * r.norm).toFixed(0).padStart(3)}%  F ${(100 * r.f).toFixed(0)}% (chance ${(100 * r.chance).toFixed(0)}%)  ${r.matched}/${r.refLen} ref notes, ${r.det} detected, x${r.reps}  ${r.secs}s`);
  }
  const mean = out.reduce((s, r) => s + r.norm, 0) / out.length;
  log(`MEAN score ${(100 * mean).toFixed(1)}%`);
  return {results: out, mean};
}
