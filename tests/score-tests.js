// Score regression tests. Run inside the app page (served over http):
//   const t = await import('/tests/score-tests.js?' + Date.now()); await t.runAll();
// Each melody is synthesised as a flute-like tone, sent through the real
// pipeline (handleFile -> pitch detection -> segmentation -> buildAbc) and the
// resulting score is compared with the known correct rhythm and barlines.

// [midi or null(rest), length in 16ths]
export const MELODIES = [
  {name: 'dotted + half + rest', meter: '4/4', bpm: 96, pickup: 0, notes: [
    [72, 6], [74, 2], [76, 4], [77, 4],
    [79, 8], [null, 4], [79, 4],
    [77, 2], [76, 2], [74, 2], [72, 2], [74, 8],
    [72, 16]]},
  {name: 'eighths + syncopation', meter: '4/4', bpm: 100, pickup: 0, notes: [
    [72, 2], [74, 2], [76, 4], [77, 2], [79, 4], [81, 2],
    [79, 4], [77, 4], [76, 8],
    [74, 2], [76, 6], [74, 4], [72, 4],
    [72, 16]]},
  {name: '3/4 with pickup', meter: '3/4', bpm: 110, pickup: 8, notes: [
    [67, 3], [67, 1],
    [69, 4], [67, 4], [72, 4],
    [71, 8], [67, 3], [67, 1],
    [69, 4], [67, 4], [74, 4],
    [72, 12]]},
  {name: '6/8', meter: '6/8', bpm: 80, pickup: 0, notes: [
    [72, 4], [74, 2], [76, 4], [77, 2],
    [79, 6], [79, 6],
    [81, 2], [79, 2], [77, 2], [76, 6],
    [72, 12]]},
  {name: '4/4 pickup + accidentals', meter: '4/4', bpm: 92, pickup: 12, notes: [
    [69, 4],
    [70, 4], [72, 4], [74, 4], [70, 4],
    [71, 4], [72, 2], [71, 2], [69, 8],
    [65, 8], [null, 8]]},
];

export function synth(m, sr, human = false) {
  const beat = 60 / m.bpm, u = beat / 4;
  const total = m.notes.reduce((s, n) => s + n[1], 0) * u + 1.2;
  const x = new Float32Array(Math.ceil(total * sr));
  let t = 0.4, seed = human ? 1 + Math.floor(Math.random() * 1e6) : 1;   // human: new random performance each run
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  for (const [midi, len] of m.notes) {
    const d = len * u;
    if (midi != null) {
      const f = 440 * 2 ** ((midi - 69) / 12);
      const jit = human ? rnd() * 0.05 : 0;                 // +-25 ms timing error
      const art = human ? 0.75 + (rnd() + 0.5) * 0.2 : 0.88; // 75-95 % legato
      const n0 = Math.floor((t + jit) * sr), n1 = Math.floor((t + jit + d * art) * sr);
      let ph = 0;
      for (let i = n0; i < n1 && i < x.length; i++) {
        const tt = (i - n0) / sr;
        const env = Math.min(1, tt / 0.035) * Math.min(1, (n1 - i) / sr / 0.04);
        const vib = 1 + 0.006 * Math.sin(2 * Math.PI * 5 * tt) * Math.min(1, tt / 0.3);
        ph += 2 * Math.PI * f * vib / sr;
        x[i] += env * (0.45 * Math.sin(ph) + 0.18 * Math.sin(2 * ph) + 0.07 * Math.sin(3 * ph) + 0.02 * rnd());
      }
    }
    t += human ? d / (1 + 0.04 * (t / total)) : d;   // human: speeds up 4 % over the piece
  }
  for (let i = 0; i < x.length; i++) x[i] += 0.002 * rnd();
  return x;
}

// expected sequence of [midi|null, len] with merged rests and no trailing rest
function normalise(seq) {
  const out = [];
  for (const [m, l] of seq) {
    const last = out[out.length - 1];
    if (m == null && last && last[0] == null) last[1] += l; else out.push([m, l]);
  }
  while (out.length && out[out.length - 1][0] == null) out.pop();
  return out;
}

export async function runOne(m, human = false) {
  const $ = id => document.getElementById(id);
  $('meter').value = m.meter;
  $('quant').value = '1';
  $('key').value = 'auto';
  $('transpose').value = '0';
  $('preset').value = 'flute';
  const sr = 44100;
  handleFile(encodeWav(synth(m, sr, human), sr), m.name);
  for (let i = 0; i < 100 && (!window.lastScore || window.lastScore.title !== m.name || $('status').textContent); i++) await new Promise(r => setTimeout(r, 100));
  const sc = window.lastScore;
  const got = normalise(sc.events.filter(e => e.s >= sc.firstPos).map(e => [e.rest ? null : e.midi, e.e - e.s]));
  // the final note may legitimately be held to the end of the bar
  const exp = normalise(m.notes);
  const problems = [];
  if (Math.abs(+$('bpm').value / m.bpm - 1) > 0.03) problems.push(`tempo ${$('bpm').value} (expected ${m.bpm})`);
  if (sc.pickup !== m.pickup) problems.push(`pickup ${sc.pickup} (expected ${m.pickup})`);
  const n = Math.max(got.length, exp.length);
  for (let i = 0; i < n; i++) {
    const g = got[i], e = exp[i];
    const last = i === exp.length - 1;
    if (!g || !e || g[0] !== e[0] || (g[1] !== e[1] && !(last && g[1] >= e[1]))) {
      problems.push(`#${i}: got ${g ? g.join('/') : '-'} expected ${e ? e.join('/') : '-'}`);
      if (problems.length > 6) break;
    }
  }
  if (sc.badPieces && sc.badPieces.length) problems.push('badly aligned pieces: ' + sc.badPieces.join(', '));
  return {name: m.name + (human ? ' (human)' : ''), ok: problems.length === 0, problems, abc: sc.abc};
}

export async function runAll(human = false) {
  const res = [];
  for (const m of MELODIES) res.push(await runOne(m, human));
  return res;
}
