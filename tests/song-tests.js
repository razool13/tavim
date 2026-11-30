// Full-song mode tests. Run inside the app page (served over http):
//   const t = await import('/tests/song-tests.js?' + Date.now()); await t.runAll();
// Synthesises a small band (drums, bass, chord pad, lead melody) with a known
// score and measures how well each "rubric" is recovered.

const C = [0, 4, 7], Cm = [0, 3, 7];
// chord per bar: [root pc, minor]
export const SONGS = [
  {name: 'pop 4/4 C-Am-F-G', bpm: 100, meter: '4/4', introBars: 1,
    chords: [[0, 0], [9, 1], [5, 0], [7, 0], [0, 0], [9, 1], [5, 0], [7, 0], [0, 0]],
    // [midi | null, 16ths] starting on the first bar after the intro
    melody: [[76, 4], [79, 4], [84, 6], [83, 2], [81, 8], [76, 8], [77, 4], [81, 4], [79, 8], [74, 4], [76, 2], [77, 2], [79, 8],
             [76, 4], [79, 4], [84, 4], [83, 4], [81, 8], [76, 4], [72, 4], [77, 4], [76, 4], [74, 8], [79, 4], [77, 4], [74, 4], [71, 4], [72, 16]]},
  {name: 'ballad 3/4 Dm-Bb-C-F', bpm: 84, meter: '3/4', introBars: 2,
    chords: [[2, 1], [10, 0], [0, 0], [5, 0], [2, 1], [10, 0], [0, 0], [5, 0], [2, 1]],
    melody: [[74, 8], [77, 4], [74, 4], [70, 8], [72, 4], [76, 4], [79, 4], [77, 12],
             [81, 8], [77, 4], [74, 4], [77, 4], [74, 4], [72, 6], [74, 2], [76, 4], [74, 12]]},
];

export function synth(song, sr, human = false) {
  const beat = 60 / song.bpm, u = beat / 4;
  const M = {'4/4': 16, '3/4': 12}[song.meter], beatsPerBar = M / 4;
  const bars = song.chords.length;
  const total = bars * M * u + 2;
  const x = new Float32Array(Math.ceil(total * sr));
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  const t0 = 0.5;
  const tone = (t, dur, midi, vol, harm, attack = 0.02, decay = 0) => {
    const f = 440 * 2 ** ((midi - 69) / 12);
    const n0 = Math.floor(t * sr), n1 = Math.min(x.length, Math.floor((t + dur) * sr));
    let ph = 0;
    for (let i = n0; i < n1; i++) {
      const tt = (i - n0) / sr;
      let env = Math.min(1, tt / attack) * Math.min(1, (n1 - i) / sr / 0.03);
      if (decay) env *= Math.exp(-tt / decay);
      ph += 2 * Math.PI * f / sr;
      let v = 0; for (let h = 0; h < harm.length; h++) v += harm[h] * Math.sin((h + 1) * ph);
      x[i] += vol * env * v;
    }
  };
  // drums
  for (let b = 0; b < bars * beatsPerBar; b++) {
    const t = t0 + b * beat, inBar = b % beatsPerBar;
    if (inBar === 0 || (beatsPerBar === 4 && inBar === 2)) {      // kick
      const n0 = Math.floor(t * sr); let ph = 0;
      for (let i = 0; i < 0.18 * sr; i++) { const tt = i / sr; ph += 2 * Math.PI * (50 + 70 * Math.exp(-tt / 0.03)) / sr; x[n0 + i] += 0.55 * Math.exp(-tt / 0.06) * Math.sin(ph); }
    } else {                                                        // snare
      const n0 = Math.floor(t * sr);
      for (let i = 0; i < 0.12 * sr; i++) x[n0 + i] += 0.22 * Math.exp(-i / sr / 0.04) * rnd() * 2;
    }
    for (const half of [0, 0.5]) {                                  // hi-hat
      const n0 = Math.floor((t + half * beat) * sr); let p = 0;
      for (let i = 0; i < 0.04 * sr; i++) { const r = rnd(); x[n0 + i] += 0.05 * Math.exp(-i / sr / 0.012) * (r - p); p = r; }
    }
  }
  // bass (root, quarter notes) + pad (sustained triad)
  song.chords.forEach(([root, minor], bar) => {
    const tb = t0 + bar * beatsPerBar * beat;
    const bassMidi = 36 + ((root - 4 + 12) % 12) + 4;            // E2..D#3
    for (let k = 0; k < beatsPerBar; k++) tone(tb + k * beat, beat * 0.9, bassMidi, 0.28, [1, 0.6, 0.35, 0.2, 0.1], 0.01, 0.5);
    for (const iv of (minor ? Cm : C)) tone(tb, beatsPerBar * beat * 0.98, 60 + ((root + iv) % 12), 0.06, [1, 0.3, 0.1], 0.08);
  });
  // lead melody (flute-like, louder, with vibrato)
  let t = t0 + song.introBars * beatsPerBar * beat;
  for (const [m, len] of song.melody) {
    const d = len * u;
    if (m != null) {
      const jit = human ? rnd() * 0.04 : 0;
      const f = 440 * 2 ** ((m - 69) / 12);
      const n0 = Math.floor((t + jit) * sr), n1 = Math.floor((t + jit + d * 0.9) * sr);
      let ph = 0;
      for (let i = n0; i < n1 && i < x.length; i++) {
        const tt = (i - n0) / sr;
        const env = Math.min(1, tt / 0.03) * Math.min(1, (n1 - i) / sr / 0.04);
        ph += 2 * Math.PI * f * (1 + 0.005 * Math.sin(2 * Math.PI * 5.5 * tt) * Math.min(1, tt / 0.3)) / sr;
        x[i] += 0.3 * env * (Math.sin(ph) + 0.35 * Math.sin(2 * ph) + 0.12 * Math.sin(3 * ph));
      }
    }
    t += d;
  }
  let pk = 0; for (const v of x) pk = Math.max(pk, Math.abs(v));
  for (let i = 0; i < x.length; i++) x[i] *= 0.9 / pk;
  return x;
}

// longest-common-subsequence alignment of two [midi, len] sequences
function lcs(a, b, eq) {
  const n = a.length, m = b.length, D = Array.from({length: n + 1}, () => new Int32Array(m + 1));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = eq(a[i - 1], b[j - 1]) ? D[i - 1][j - 1] + 1 : Math.max(D[i - 1][j], D[i][j - 1]);
  return D[n][m];
}

export async function runOne(song, human = false) {
  const $ = id => document.getElementById(id);
  $('preset').value = 'song';
  $('meter').value = song.meter;
  $('quant').value = '1'; $('key').value = 'auto'; $('transpose').value = '0'; $('layers').value = 'all';
  const sr = 44100;
  window.lastScore = null;
  handleFile(encodeWav(synth(song, sr, human), sr), song.name);
  for (let i = 0; i < 300 && (!window.lastScore || window.lastScore.title !== song.name || $('status').textContent); i++) await new Promise(r => setTimeout(r, 100));
  const sc = window.lastScore, M = sc.M;
  const res = {name: song.name + (human ? ' (human)' : ''), tempo: +$('bpm').value};
  res.tempoOk = Math.abs(res.tempo / song.bpm - 1) < 0.03;

  // melody: pitch+length sequence and position of the first note in its bar
  const gotMel = sc.events.filter(e => !e.rest).map(e => [e.midi, e.e - e.s, e.s]);
  const expMel = song.melody.filter(n => n[0] != null);
  res.melodyPitch = lcs(expMel, gotMel, (a, b) => a[0] === b[0]) / expMel.length;
  res.melodyRhythm = lcs(expMel, gotMel, (a, b) => a[0] === b[0] && a[1] === b[1]) / expMel.length;
  res.melodyOnDownbeat = gotMel.length > 0 && gotMel[0][2] % M === 0;

  // chords: label active in the middle of each bar, aligned on the first chord
  // (the song starts with the intro bar; the melody comes in after it)
  const songBar = sc.chords.length ? Math.floor(sc.chords[0].pos / M) : 0;
  const firstMelBar = songBar + song.introBars;
  res.melodyEntersOnTime = gotMel.length > 0 && Math.floor(gotMel[0][2] / M) === firstMelBar;
  const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const norm = l => { const m = l.match(/^([A-G])([#b]?)(m?)$/); if (!m) return l; const pc = ({C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11})[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0); return NAMES[(pc + 12) % 12] + m[3]; };
  let ok = 0, n = 0, onBar = 0;
  for (let bar = 0; bar < song.chords.length; bar++) {
    const absBar = firstMelBar - song.introBars + bar;
    const pos = absBar * M + M / 2;                 // middle of the bar
    let lab = null; for (const c of sc.chords) if (c.pos <= pos) lab = c.label;
    const [root, minor] = song.chords[bar];
    n++; if (lab && norm(lab) === NAMES[root] + (minor ? 'm' : '')) ok++;
  }
  for (const c of sc.chords) if (c.pos % M === 0) onBar++;
  res.chords = ok / n;
  res.chordChangesOnBarlines = sc.chords.length ? onBar / sc.chords.length : 0;

  // bass: pitch class on every beat
  let bOk = 0, bN = 0;
  for (let bar = 0; bar < song.chords.length; bar++) for (let k = 0; k < M / 4; k++) {
    const pos = (firstMelBar - song.introBars + bar) * M + k * 4 + 1;
    const note = sc.bass.find(b => b.s <= pos && b.e > pos);
    bN++; if (note && ((note.midi % 12) + 12) % 12 === song.chords[bar][0]) bOk++;
  }
  res.bass = bOk / bN;
  res.abc = sc.abc;
  return res;
}

export async function runAll(human = false) {
  const out = [];
  for (const s of SONGS) out.push(await runOne(s, human));
  return out;
}
