// song.js: analysis of a FULL song recording (lead melody over accompaniment).
// Produces the "rubrics" of the song:
//   melody  (predominant pitch line: harmonic-sum salience + Viterbi tracking)
//   rhythm  (beat tracking: onset envelope + dynamic programming)
//   harmony (one chord per beat: chroma + triad templates + smoothing)
//   bass    (lowest predominant pitch per beat)
// Input: mono Float32Array at 22050 Hz. Everything runs locally in the browser.
(function () {
  'use strict';
  const SR = 22050, N = 4096, HOP = 512, HOP_SEC = HOP / SR;
  const MEL_F0 = 110, MEL_BINS = 216;              // 20-cent bins, 110 Hz (A2) .. ~1316 Hz (E6)
  const BASS_LO = 28, BASS_HI = 57;                // midi E1 .. A3

  function makeFFT(n) {
    const levels = Math.log2(n) | 0;
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b); rev[i] = r; }
    return (re, im) => {
      for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const l = j + half;
            const tre = re[l] * cos[k] + im[l] * sin[k];
            const tim = -re[l] * sin[k] + im[l] * cos[k];
            re[l] = re[j] - tre; im[l] = im[j] - tim; re[j] += tre; im[j] += tim;
          }
        }
      }
    };
  }

  // Yield to the browser between chunks of work. MessageChannel is used instead of
  // setTimeout because browsers throttle timers in background tabs (down to once a
  // minute), which made an analysis crawl when the user switched tabs.
  const tick = (() => {
    const ch = new MessageChannel(), q = [];
    ch.port1.onmessage = () => { const r = q.shift(); if (r) r(); };
    return () => new Promise(r => { q.push(r); ch.port2.postMessage(0); });
  })();

  // Fast note decoding from the network's note map (88 keys, hop 256): for every
  // key, a note lasts while its probability stays above frameThr and a new note
  // starts at an onset peak above onsetThr. Linear in the length of the song.
  function decodeNotes(fr, on, frameThr, onsetThr, minLen) {
    const T = fr.length, sec = 256 / SR, out = [];
    for (let k = 0; k < 88; k++) {
      let start = -1, amp = 0;
      const close = t => { if (t - start >= minLen) out.push({startTimeSeconds: start * sec, durationSeconds: (t - start) * sec, pitchMidi: k + 21, amplitude: amp}); };
      for (let t = 0; t <= T; t++) {
        const v = t < T ? fr[t][k] : 0;
        if (v > frameThr) {
          if (start < 0) { start = t; amp = v; continue; }
          const o = on[t] ? on[t][k] : 0;
          if (o > onsetThr && o >= (on[t - 1] ? on[t - 1][k] : 0) && o >= (on[t + 1] ? on[t + 1][k] : 0) && t - start >= minLen) {
            close(t); start = t; amp = v;
          } else if (v > amp) amp = v;
        } else if (start >= 0) { close(t); start = -1; }
      }
    }
    return out.sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);
  }

  async function analyze(x, onProgress) {
    const opt = Object.assign({lambda: window.NNPitch ? 0.08 : 0.04, gamma: 1, nn: true, nnLowW: true, lowHz: 350, nnSrc: 'contours'}, window.__songOpts || {});   // tuning hooks for experiments
    // neural pitch map (Spotify Basic Pitch): 264 bins per frame, 3 per semitone from A0, hop 256 samples
    let contours = null, nnOnsets = null, nnFrames = null;
    if (opt.nn && window.NNPitch) {
      try {
        const url = opt.modelUrl || 'lib/nn/model.json', pr = p => onProgress(0.5 * p, 'רשת נוירונים מזהה צלילים…');
        if (window.NNPitch.analyze) { const r = await window.NNPitch.analyze(x, url, pr); contours = r.contours; nnOnsets = r.onsets; nnFrames = r.frames; }
        else contours = await window.NNPitch.contours(x, url, pr);
      } catch (e) { console.warn('neural pitch model failed, using classic salience', e); contours = null; nnOnsets = null; }
    }
    const P0 = contours ? 0.5 : 0, PS = contours ? 0.5 : 1;   // progress range left for the rest
    const prog = (p, m) => onProgress(P0 + PS * p, m);
    const fft = makeFFT(N);
    const win = new Float64Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    // onsets use a short window (46 ms): the long one "hears" a hit ~60 ms early
    const NS = 1024, fftS = makeFFT(NS), winS = new Float64Array(NS);
    for (let i = 0; i < NS; i++) winS[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NS);
    const reS = new Float64Array(NS), imS = new Float64Array(NS);
    const kMaxS = Math.floor(5000 / (SR / NS));
    const nFrames = Math.max(1, Math.floor(x.length / HOP));
    const re = new Float64Array(N), im = new Float64Array(N);
    const kMax = Math.min(N / 2 - 2, Math.floor(5000 / (SR / N)));
    let prevLog = new Float32Array(kMaxS + 1), curLog = new Float32Array(kMaxS + 1);
    const peaksF = [], peaksM = [], flux = new Float32Array(nFrames), energy = new Float32Array(nFrames);
    const mag = new Float32Array(kMax + 2);

    // ---- 1. spectrum, peaks, onset envelope ----
    for (let i = 0; i < nFrames; i++) {
      const off = i * HOP - N / 2;
      for (let j = 0; j < N; j++) { const s = off + j; re[j] = (s >= 0 && s < x.length ? x[s] : 0) * win[j]; im[j] = 0; }
      fft(re, im);
      let fmax = 0, e = 0, fl = 0;
      for (let k = 1; k <= kMax + 1; k++) { const m = Math.hypot(re[k], im[k]); mag[k] = m; if (m > fmax) fmax = m; e += m * m; }
      const offS = i * HOP - NS / 2;
      for (let j = 0; j < NS; j++) { const s = offS + j; reS[j] = (s >= 0 && s < x.length ? x[s] : 0) * winS[j]; imS[j] = 0; }
      fftS(reS, imS);
      for (let k = 1; k <= kMaxS; k++) { const l = Math.log(1 + 100 * Math.hypot(reS[k], imS[k])); curLog[k] = l; const d = l - prevLog[k]; if (d > 0) fl += d; }
      [prevLog, curLog] = [curLog, prevLog];
      flux[i] = fl; energy[i] = e;
      const pf = [], pm = [];
      const floor = fmax * 0.01;
      for (let k = 2; k < kMax; k++) {
        const m = mag[k];
        if (m > floor && m > mag[k - 1] && m >= mag[k + 1]) {
          const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m + 1e-12), c = Math.log(mag[k + 1] + 1e-12);
          const den = a - 2 * b + c, p = den ? 0.5 * (a - c) / den : 0;
          pf.push((k + p) * SR / N); pm.push(Math.exp(b - 0.25 * (a - c) * p));
        }
      }
      if (pf.length > 40) {   // keep the 40 strongest
        const idx = pm.map((m, j) => j).sort((a, b) => pm[b] - pm[a]).slice(0, 40).sort((a, b) => a - b);
        peaksF.push(Float32Array.from(idx.map(j => pf[j]))); peaksM.push(Float32Array.from(idx.map(j => pm[j])));
      } else { peaksF.push(Float32Array.from(pf)); peaksM.push(Float32Array.from(pm)); }
      if (i % 150 === 0) { prog(0.6 * i / nFrames, 'מנתח את הספקטרום…'); await tick(); }
    }

    // ---- 2. tuning (deviation of all partials from equal temperament) ----
    let sx = 0, sy = 0;
    for (let i = 0; i < nFrames; i++) for (let j = 0; j < peaksF[i].length; j++) {
      const f = peaksF[i][j]; if (f < 100 || f > 2000) continue;
      const m = 69 + 12 * Math.log2(f / 440), a = 2 * Math.PI * (m - Math.round(m)), w = peaksM[i][j];
      sx += w * Math.cos(a); sy += w * Math.sin(a);
    }
    const tuning = (sx || sy) ? Math.atan2(sy, sx) / (2 * Math.PI) : 0;

    // ---- 3. melody: harmonic-sum salience + Viterbi path ----
    prog(0.62, 'מאתר את המנגינה…'); await tick();
    const sal = new Float32Array(MEL_BINS);
    const path = new Int16Array(nFrames), back = new Array(nFrames);
    const pathSal = new Float32Array(nFrames), dominance = new Float32Array(nFrames);
    const salStore = new Array(nFrames);
    let S = new Float64Array(MEL_BINS), gv = new Float64Array(MEL_BINS), gi = new Int16Array(MEL_BINS);
    const LAMBDA = opt.lambda;                         // cost per 20-cent bin of pitch jump
    const tuneBins = tuning * 5;
    // the melody is normally the upper voice: low candidates (where bass lines
    // and their strong harmonics live) get less weight, full weight from ~350 Hz
    const lowW = new Float32Array(MEL_BINS);
    for (let b = 0; b < MEL_BINS; b++) lowW[b] = Math.min(1, 0.3 + 0.7 * (b * 20 / 1200) / Math.log2(Math.max(opt.lowHz, MEL_F0 * 1.01) / MEL_F0));
    const h1 = new Float32Array(MEL_BINS);           // contribution of the fundamental alone
    for (let i = 0; i < nFrames; i++) {
      sal.fill(0); h1.fill(0);
      const F = peaksF[i], Mg = peaksM[i];
      if (contours) {
        // learned pitch salience: sample the network's contour map at each 20-cent bin
        const c0 = contours[Math.min(contours.length - 1, 2 * i)], c1 = contours[Math.min(contours.length - 1, 2 * i + 1)];
        if (c0) for (let b = 0; b < MEL_BINS; b++) {
          // contour bin k is centred on midi 21 + (k - 1)/3 (measured with pure tones)
          const k = (45 + b / 5 + tuning - 21) * 3 + 1, k0 = Math.floor(k), fr = k - k0;
          let v = Math.max(c0[k0] * (1 - fr) + (c0[k0 + 1] || 0) * fr, c1 ? c1[k0] * (1 - fr) + (c1[k0 + 1] || 0) * fr : 0);
          if (opt.nnSrc !== 'contours' && nnFrames) {
            // the network's note map (88 keys): cleaner per note, spread over +-50 cents
            const midi = 45 + b / 5 + tuning, key = Math.round(midi), d = midi - key, w = Math.cos(Math.PI * d) ** 2;
            const f0 = nnFrames[2 * i], f1 = nnFrames[2 * i + 1], kk = key - 21;
            const nv = kk >= 0 && kk < 88 ? Math.max(f0 ? f0[kk] : 0, f1 ? f1[kk] : 0) * w : 0;
            v = opt.nnSrc === 'frames' ? nv : 0.5 * (v + nv);
          }
          sal[b] = v * (opt.nnLowW ? lowW[b] : 1);
        }
      }
      if (!contours) for (let j = 0; j < F.length; j++) {
        const f = F[j]; if (f < MEL_F0 * 0.97 || f > 5000) continue;
        let w = Mg[j];
        for (let h = 1; h <= 8; h++, w *= 0.8) {
          const f0 = f / h; if (f0 < MEL_F0 * 0.97) break;
          const c = 1200 * Math.log2(f0 / MEL_F0) / 20 - tuneBins;
          if (c > MEL_BINS + 2) continue;
          for (let b = Math.ceil(c - 2.5); b <= Math.floor(c + 2.5); b++) {
            if (b < 0 || b >= MEL_BINS) continue;
            const d = (b - c) / 2.5, cw = Math.cos(Math.PI / 2 * d);
            sal[b] += w * cw * cw;
            if (h === 1) h1[b] += w * cw * cw;
          }
        }
      }
      // a candidate whose own fundamental is weak is usually an octave-below
      // ghost of a higher note (or of an accompaniment chord): down-weight it
      if (!contours) for (let b = 0; b < MEL_BINS; b++) sal[b] *= lowW[b] * (sal[b] > 0 ? Math.min(1, 0.25 + 2.5 * h1[b] / sal[b]) : 0);
      let smax = 0; for (let b = 0; b < MEL_BINS; b++) if (sal[b] > smax) smax = sal[b];
      salStore[i] = Float32Array.from(sal);
      // distance transform: gv[b] = max_b' S[b'] - LAMBDA*|b-b'|
      let v = -Infinity, vi = 0;
      for (let b = 0; b < MEL_BINS; b++) { const c = v - LAMBDA; if (S[b] >= c) { v = S[b]; vi = b; } else v = c; gv[b] = v; gi[b] = vi; }
      v = -Infinity; vi = MEL_BINS - 1;
      for (let b = MEL_BINS - 1; b >= 0; b--) { const c = v - LAMBDA; if (S[b] >= c) { v = S[b]; vi = b; } else v = c; if (v > gv[b]) { gv[b] = v; gi[b] = vi; } }
      const bp = new Int16Array(MEL_BINS);
      let top = -Infinity;
      for (let b = 0; b < MEL_BINS; b++) { const e = smax > 0 ? Math.pow(sal[b] / smax, opt.gamma) : 0; S[b] = e + (i ? gv[b] : 0); bp[b] = gi[b]; if (S[b] > top) top = S[b]; }
      for (let b = 0; b < MEL_BINS; b++) S[b] -= top;
      back[i] = bp;
      if (i % 300 === 0) { prog(0.62 + 0.15 * i / nFrames, 'מאתר את המנגינה…'); await tick(); }
    }
    let best = 0; for (let b = 1; b < MEL_BINS; b++) if (S[b] > S[best]) best = b;
    for (let i = nFrames - 1; i >= 0; i--) { path[i] = best; best = back[i][best]; }
    // voicing evidence: how much the melody line stands out from everything else
    for (let i = 0; i < nFrames; i++) {
      const s = salStore[i], p = path[i];
      pathSal[i] = s[p];
      let other = 0;
      for (let b = 0; b < MEL_BINS; b++) {
        if (Math.abs(b - p) <= 4 || Math.abs(b - p - 60) <= 2 || Math.abs(b - p + 60) <= 2) continue;   // skip own note and its octaves
        if (b > 0 && b < MEL_BINS - 1 && s[b] >= s[b - 1] && s[b] >= s[b + 1] && s[b] > other) other = s[b];
      }
      dominance[i] = s[p] > 0 ? 1 - other / s[p] : 0;
    }

    // frames in the same format as the solo-instrument detector
    const frames = new Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      const midi = 45 + path[i] / 5 + tuning;
      const db = 20 * Math.log10(pathSal[i] + 1e-9);
      // the network rates every sounding note, so how much the melody "stands out" is
      // weaker evidence there: its own probability (db) carries the decision
      const conf = contours ? 0.65 + 0.35 * dominance[i] : 0.45 + dominance[i];
      frames[i] = {t: i * HOP_SEC, f: 440 * Math.pow(2, (midi - 69) / 12), conf, db, midi};
    }
    const dbs = frames.map(f => f.db).sort((a, b) => a - b);
    const refDb = dbs[Math.floor(dbs.length * 0.95)] || 0;

    // ---- 4. beats: onset envelope + dynamic programming (Ellis 2007) ----
    prog(0.8, 'מזהה את הקצב…'); await tick();
    const o = new Float32Array(nFrames);
    { const W = 8; let sum = 0; const q = [];
      for (let i = 0; i < nFrames; i++) {
        sum += flux[i]; q.push(flux[i]); if (q.length > 2 * W + 1) sum -= q.shift();
        const c = i - W; if (c >= 0) o[c] = Math.max(0, flux[c] - sum / q.length);
      }
      let m = 0, v = 0; for (let i = 0; i < nFrames; i++) { m += o[i]; } m /= nFrames;
      for (let i = 0; i < nFrames; i++) v += (o[i] - m) ** 2; const sd = Math.sqrt(v / nFrames) || 1;
      for (let i = 0; i < nFrames; i++) o[i] /= sd;
    }
    const lagMin = Math.floor(60 / 200 / HOP_SEC), lagMax = Math.ceil(60 / 50 / HOP_SEC);
    let bestLag = Math.round(60 / 110 / HOP_SEC), bestV = -Infinity;
    const ac = new Float64Array(lagMax + 2);
    for (let l = lagMin; l <= lagMax + 1; l++) { let s = 0; for (let i = l; i < nFrames; i++) s += o[i] * o[i - l]; ac[l] = s / (nFrames - l); }
    for (let l = lagMin; l <= lagMax; l++) {
      const bpm = 60 / (l * HOP_SEC);
      const w = Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.7) ** 2);
      // a true beat period also explains its double (bars) and half (eighths)
      const v = w * (ac[l] + 0.5 * (ac[2 * l] || 0) + 0.25 * (l % 2 ? 0.5 * (ac[(l - 1) / 2] + ac[(l + 1) / 2]) : ac[l / 2]));
      if (v > bestV) { bestV = v; bestLag = l; }
    }
    let P = bestLag;
    if (bestLag > lagMin && bestLag < lagMax) { const a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1], den = a - 2 * b + c; if (den < 0) P = bestLag + 0.5 * (a - c) / den; }
    const C = new Float64Array(nFrames), link = new Int32Array(nFrames).fill(-1), ALPHA = 400;
    for (let t = 0; t < nFrames; t++) {
      let bv = 0, bl = -1;
      for (let tau = Math.max(0, Math.round(t - 2 * P)); tau <= t - Math.round(P / 2); tau++) {
        const r = Math.log((t - tau) / P), v = C[tau] - ALPHA * r * r;
        if (bl < 0 || v > bv) { bv = v; bl = tau; }
      }
      C[t] = o[t] + (bl >= 0 ? Math.max(0, bv) : 0); link[t] = bl >= 0 && bv > 0 ? bl : -1;
    }
    let endT = nFrames - 1, endV = -Infinity;
    for (let t = Math.max(0, nFrames - Math.round(P)); t < nFrames; t++) if (C[t] > endV) { endV = C[t]; endT = t; }
    const beatFrames = [];
    for (let t = endT; t >= 0; t = link[t]) { beatFrames.push(t); if (link[t] < 0) break; }
    beatFrames.reverse();
    // extend the grid to cover the whole file at the local spacing
    while (beatFrames.length && beatFrames[0] - P > 0) beatFrames.unshift(beatFrames[0] - P);
    while (beatFrames.length && beatFrames[beatFrames.length - 1] + P < nFrames) beatFrames.push(beatFrames[beatFrames.length - 1] + P);
    const beats = beatFrames.map(f => f * HOP_SEC);
    const ibis = []; for (let k = 1; k < beats.length; k++) ibis.push(beats[k] - beats[k - 1]);
    ibis.sort((a, b) => a - b);
    const bpm = ibis.length ? 60 / ibis[Math.floor(ibis.length / 2)] : 100;

    // ---- 5. per-beat chroma -> chords, low salience -> bass ----
    prog(0.9, 'מזהה אקורדים ובס…'); await tick();
    const nb = Math.max(0, beats.length - 1);
    const chroma = [], bassSal = [], beatEnergy = new Float32Array(nb);
    for (let k = 0; k < nb; k++) {
      const ch = new Float64Array(12), bs = new Float64Array(BASS_HI - BASS_LO + 1);
      const i0 = Math.max(0, Math.round(beats[k] / HOP_SEC)), i1 = Math.min(nFrames, Math.round(beats[k + 1] / HOP_SEC));
      for (let i = i0; i < i1; i++) {
        beatEnergy[k] += energy[i];
        const F = peaksF[i], Mg = peaksM[i];
        // where the melody is clearly present, leave its partials out of the harmony
        const melF0 = frames[i].db > refDb - 4 ? frames[i].f : 0;
        for (let j = 0; j < F.length; j++) {
          const f = F[j], m = Mg[j];
          const midi = 69 + 12 * Math.log2(f / 440) - tuning;
          let isMel = false;
          if (melF0) { const r = f / melF0, h = Math.round(r); isMel = h >= 1 && h <= 8 && Math.abs(r - h) < 0.03 * h; }
          if (f >= 55 && f <= 2000 && !isMel) ch[((Math.round(midi) % 12) + 12) % 12] += Math.pow(m, 0.6);
          if (f >= 30 && f <= 450) {
            let w = m;
            for (let h = 1; h <= 4; h++, w *= 0.7) {
              const m0 = midi - 12 * Math.log2(h), r = Math.round(m0);
              if (r < BASS_LO || r > BASS_HI) continue;
              if (Math.abs(m0 - r) < 0.35) bs[r - BASS_LO] += w;
            }
          }
        }
      }
      chroma.push(ch); bassSal.push(bs);
    }
    // chords: 24 triads, Viterbi with a change penalty
    const TEMPL = [];
    for (let r = 0; r < 12; r++) for (const minor of [false, true]) {
      const t = new Float64Array(12); t[r] = 1; t[(r + (minor ? 3 : 4)) % 12] = 1; t[(r + 7) % 12] = 1;
      TEMPL.push({root: r, minor, t});
    }
    const eMed = Array.from(beatEnergy).sort((a, b) => a - b)[Math.floor(nb / 2)] || 1;
    const NC = TEMPL.length;                 // index of "no chord"
    const scores = chroma.map((ch, k) => {
      const n = Math.hypot(...ch) || 1;
      const s = TEMPL.map(T => { let d = 0; for (let i = 0; i < 12; i++) d += ch[i] * T.t[i]; return d / n / Math.sqrt(3); });
      s.push(beatEnergy[k] < 0.03 * eMed ? 2 : 0.25);
      return s;
    });
    const PEN = 0.18;
    const chordIdx = new Int16Array(nb);
    if (nb) {
      let D = scores[0].slice(); const bk = [];
      for (let k = 1; k < nb; k++) {
        let mi = 0; for (let c = 1; c <= NC; c++) if (D[c] > D[mi]) mi = c;
        const nD = new Array(NC + 1), b = new Int16Array(NC + 1);
        for (let c = 0; c <= NC; c++) {
          const stay = D[c], move = D[mi] - PEN;
          if (stay >= move) { nD[c] = stay + scores[k][c]; b[c] = c; } else { nD[c] = move + scores[k][c]; b[c] = mi; }
        }
        D = nD; bk.push(b);
      }
      let c = 0; for (let j = 1; j <= NC; j++) if (D[j] > D[c]) c = j;
      for (let k = nb - 1; k >= 0; k--) { chordIdx[k] = c; if (k) c = bk[k - 1][c]; }
    }
    const chords = Array.from(chordIdx, i => i === NC ? null : {root: TEMPL[i].root, minor: TEMPL[i].minor});
    const bMax = bassSal.map(b => Math.max(...b));
    const bMed = bMax.slice().sort((a, b) => a - b)[Math.floor(nb / 2)] || 1;
    const bass = bassSal.map((b, k) => {
      if (bMax[k] < 0.15 * bMed) return null;
      let bi = 0; for (let i = 1; i < b.length; i++) if (b[i] > b[bi]) bi = i;
      return BASS_LO + bi;
    });

    prog(1, ''); await tick();
    // onset probability of a given midi note at analysis frame i (network hop is half ours)
    const onsetAt = nnOnsets ? (i, midi) => {
      const k = Math.round(midi) - 21; if (k < 0 || k > 87) return 0;
      const a = nnOnsets[2 * i], b = nnOnsets[2 * i + 1];
      return Math.max(a ? a[k] : 0, b ? b[k] : 0);
    } : null;
    // Basic Pitch's own polyphonic notes (all instruments), for the "highest voice"
    // melody; decoded on first use only (it is the slowest step)
    let polyCache;
    const getPolyNotes = () => {
      if (polyCache !== undefined) return polyCache;
      polyCache = null;
      if (nnFrames && nnOnsets) polyCache = decodeNotes(nnFrames, nnOnsets, opt.frameThresh ?? 0.3, opt.onsetThresh ?? 0.5, opt.minNoteLen ?? 11);
      return polyCache;
    };
    return {frames, tuning, refDb, hopSec: HOP_SEC, neural: !!contours, onsetAt, getPolyNotes, song: {beats, bpm, chords, bass}};
  }

  window.SongAnalysis = {analyze};
})();
