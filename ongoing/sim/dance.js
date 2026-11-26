/* =========================================================
   Universal Groove Studio → 5-DOF Arm Studio 이식본 (개선판)
   - 세밀한 구간 분할 (1~2마디 프레이즈 단위 Novelty + 인접 차분)
   - PRE-CHORUS / BRIDGE 라벨 분류 추가
   - 주사율 독립적 버퍼 및 dt 클램핑 안정화
   - 대역별(Bass/Bright) 관절 매핑 및 8마디 Fill-in 안무 반영
========================================================= */

const CLAMP_TO_LIMITS = true; // 로봇에 넣을 때만 관절 한계로 자름

/* =========================================================
1. REAL-TIME MUSIC ANALYZER
========================================================= */

class MusicAnalyzer {
  constructor() {
    this.ctx = null;
    this.mode = "file";
    this.ready = false;
    this.el = null;
    this.mediaSrc = null;
    this.mic = null;
    this.micSrc = null;
    this.reset();
  }

  reset() {
    this.bpm = 120;
    this.conf = 0;
    this.locked = false;
    this.beatPos = 0;
    this.lastBi = 0;
    this.slot = [0, 0, 0, 0];
    this.env = [];
    this.prev = null;
    this.fps = 60;
    this.tempoT = 0;
    this.candBpm = 0;
    this.candCnt = 0;
    this.lastKick = 0;
    this.lastHit = 0;
    this.lastOn = 0;
    this.st = {
      low: [0, 0],
      hit: [0, 0],
      all: [0, 0],
    };
    this.fast = 0;
    this.maxE = 0.05;
    this.inten = 0;
    this.bright = 0.3;
    this.act = 0;
    this.prevTot = 0;
  }

  init() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.an = this.ctx.createAnalyser();
      this.an.fftSize = 2048;
      this.an.smoothingTimeConstant = 0;
      this.an.minDecibels = -95;
      this.an.maxDecibels = -25;

      this.out = this.ctx.createGain();
      this.an.connect(this.out);
      this.out.connect(this.ctx.destination);

      this.buf = new Uint8Array(this.an.frequencyBinCount);
    }

    if (this.ctx.state === "suspended") {
      this.ctx.resume();
    }
  }

  stopMic() {
    if (this.mic) {
      this.mic.getTracks().forEach((t) => t.stop());
      this.mic = null;
    }
    if (this.micSrc) {
      try {
        this.micSrc.disconnect();
      } catch (e) {}
      this.micSrc = null;
    }
  }

  useFile(el) {
    this.init();
    this.stopMic();

    this.el = el;
    if (!this.mediaSrc) {
      this.mediaSrc = this.ctx.createMediaElementSource(el);
    }

    try {
      this.mediaSrc.disconnect();
    } catch (e) {}
    this.mediaSrc.connect(this.an);

    this.out.gain.value = 1;
    this.mode = "file";
    this.ready = true;
    this.reset();
  }

  async useMic() {
    this.init();
    try {
      this.stopMic();
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      if (this.mediaSrc) {
        try {
          this.mediaSrc.disconnect();
        } catch (e) {}
      }

      this.micSrc = this.ctx.createStreamSource(this.mic);
      this.micSrc.connect(this.an);

      this.out.gain.value = 0;
      this.mode = "mic";
      this.ready = true;
      this.reset();
      return true;
    } catch (e) {
      alert("마이크를 사용할 수 없습니다: " + e.message);
      return false;
    }
  }

  _on(k, x) {
    const s = this.st[k];
    const thr = s[0] + 2.0 * s[1] + 0.003;

    s[0] += (x - s[0]) * 0.03;
    s[1] += (Math.abs(x - s[0]) - s[1]) * 0.03;

    return x > thr ? Math.min(1, 0.35 + (x - thr) * 12) : 0;
  }

  update(dt) {
    const off = {
      active: false,
      bpm: this.bpm,
      conf: this.conf,
      inten: this.inten,
      beatPos: this.beatPos,
      barT: 0,
      barNum: 0,
      downConf: 0,
      kick: 0,
      hit: 0,
      bright: this.bright,
      bassR: 0.5,
      dens: 0.5,
      fill: false,
      act: 0,
    };

    this.inten *= 0.97;
    this.act *= 0.9;
    off.inten = this.inten;

    if (!this.ready || (this.mode === "file" && (!this.el || this.el.paused))) {
      return off;
    }

    const b = this.buf;
    const an = this.an;
    an.getByteFrequencyData(b);

    let tot = 0;
    for (let i = 2; i < 372; i++) tot += b[i];
    tot /= 370 * 255;

    this.fast += (tot - this.fast) * 0.12;
    this.act += ((this.fast > 0.06 ? 1 : 0) - this.act) * 0.06;

    if (this.act < 0.03) {
      this.prev = null;
      return off;
    }

    const hz = this.ctx.sampleRate / an.fftSize;
    const ix = (f) => Math.max(1, Math.round(f / hz));

    const bands = [
      [ix(30), ix(150)],
      [ix(150), ix(2000)],
      [ix(2000), ix(9000)],
    ];

    const prev = this.prev || new Uint8Array(b);
    const F = [],
      M = [];

    for (const [a, z] of bands) {
      let f = 0,
        m = 0;
      for (let i = a; i < z; i++) {
        const d = b[i] - prev[i];
        if (d > 0) f += d;
        m += b[i];
      }
      F.push(f / (z - a) / 255);
      M.push(m / (z - a) / 255);
    }

    this.prev = new Uint8Array(b);

    const k = 0.25 / (0.05 + this.fast);
    const rise = Math.max(0, tot - this.prevTot) * 1.5;
    this.prevTot = tot;

    const lowF = F[0] * k;
    const hitF = (F[1] * 0.7 + F[2] * 0.6) * k;
    const envV = lowF + hitF * 0.8 + rise;

    const now = performance.now();

    let kick = this._on("low", lowF);
    if (kick && now - this.lastKick < 110) kick = 0;
    if (kick) this.lastKick = now;

    let hit = this._on("hit", hitF);
    if (hit && now - this.lastHit < 70) hit = 0;
    if (hit) this.lastHit = now;

    const any = this._on("all", envV);

    let cs = 0,
      cw = 0;
    for (let i = 2; i < 372; i++) {
      cs += i * b[i];
      cw += b[i];
    }

    this.maxE = Math.max(this.fast, this.maxE * 0.9997, 0.05);
    const tgt = Math.min(1, Math.max(0, (this.fast / this.maxE - 0.45) * 1.9));
    this.inten += (tgt - this.inten) * 0.03;

    if (cw > 0) {
      this.bright += (cs / cw / 150 - this.bright) * 0.05;
    }

    // 주사율(60Hz/120Hz/144Hz)에 무관하게 약 5초 분량의 오디오 포락선 버퍼 유지
    this.fps += (1 / Math.max(dt, 0.004) - this.fps) * 0.03;
    const maxEnvLen = Math.max(300, Math.round(this.fps * 5));
    this.env.push(envV);
    while (this.env.length > maxEnvLen) this.env.shift();

    if (now - this.tempoT > 400 && this.env.length > this.fps * 3) {
      this._tempo(now);
    }

    this.tempoT = this.tempoT || now;
    this.beatPos += dt * (this.bpm / 60);

    const w = kick ? 1 : hit || any ? 0.45 : 0;

    if (w && this.locked) {
      const f = this.beatPos - Math.round(this.beatPos);
      if (Math.abs(f) < 0.3) {
        this.beatPos -= f * 0.05 * w;
      }
    }

    if (!this.locked && kick) {
      this.beatPos = Math.round(this.beatPos);
    }

    const bi = Math.floor(this.beatPos);

    if (bi > this.lastBi) {
      for (let i = 0; i < 4; i++) this.slot[i] *= 0.96;
      this.lastBi = bi;
    } else if (bi < this.lastBi) {
      this.lastBi = bi;
    }

    this.slot[((Math.round(this.beatPos) % 4) + 4) % 4] += lowF + F[1] * 0.3;

    const mx = Math.max(...this.slot);
    const sum = this.slot.reduce((a, c) => a + c, 0) || 1;
    const down = this.slot.indexOf(mx);
    const rel = this.beatPos - down;
    const barNum = Math.floor(rel / 4);
    const bassR = M[0] / (M[0] + M[1] + M[2] + 1e-6);

    return {
      active: true,
      bpm: this.bpm,
      conf: this.conf,
      inten: this.inten,
      beatPos: this.beatPos,
      barT: ((rel % 4) + 4) % 4,
      barNum,
      downConf:
        Math.min(1, Math.max(0, (mx / sum - 0.25) * 2.4)) *
        Math.min(1, this.conf * 2),
      kick,
      hit,
      bright: Math.min(1, this.bright),
      bassR,
      dens: Math.min(1, (kick + hit) * 0.6),
      fill: ((barNum % 8) + 8) % 8 === 7,
      act: this.act,
    };
  }

  _tempo(now) {
    this.tempoT = now;

    const x = this.env;
    const n = x.length;

    const mean = x.reduce((a, c) => a + c, 0) / n;
    const v = x.map((e) => e - mean);

    const ac = (L) => {
      let s = 0;
      for (let i = L; i < n; i++) s += v[i] * v[i - L];
      return s / (n - L);
    };

    const a0 = ac(0) || 1e-9;
    const Lmin = Math.floor((this.fps * 60) / 185);
    const Lmax = Math.ceil((this.fps * 60) / 68);

    const sc = [];
    for (let L = Lmin - 1; L <= Lmax + 1; L++) {
      const bpm = (60 * this.fps) / L;
      let s =
        ac(L) + 0.5 * ac(2 * L) + 0.25 * (4 * L < n - 10 ? ac(4 * L) : 0);
      sc[L] = s * Math.exp(-0.5 * Math.pow(Math.log2(bpm / 118) / 0.75, 2));
    }

    let best = Lmin,
      bv = -1e9;
    for (let L = Lmin; L <= Lmax; L++) {
      if (sc[L] > bv) {
        bv = sc[L];
        best = L;
      }
    }

    const A = sc[best - 1];
    const B = sc[best];
    const C = sc[best + 1];

    const den = A - 2 * B + C;
    const d = den ? (0.5 * (A - C)) / den : 0;
    const nb = (60 * this.fps) / (best + Math.max(-1, Math.min(1, d)));

    const c = Math.max(0, Math.min(1, bv / (a0 * 1.2)));
    this.conf += (c - this.conf) * 0.25;

    if (c < 0.06) return;

    if (!this.locked) {
      this.bpm = nb;
      this.locked = true;
      return;
    }

    if (Math.abs(nb / this.bpm - 1) < 0.06) {
      this.bpm += (nb - this.bpm) * 0.1;
      this.candCnt = 0;
    } else {
      if (this.candBpm && Math.abs(nb / this.candBpm - 1) < 0.04) {
        this.candCnt++;
      } else {
        this.candBpm = nb;
        this.candCnt = 1;
      }

      if (this.candCnt >= 3) {
        this.bpm = nb;
        this.candCnt = 0;
      }
    }
  }
}

/* =========================================================
4. MUSIC PLANNER (세밀한 구간 분할 강화판)
========================================================= */

class Planner {
  static fft(re, im) {
    const n = re.length;

    for (let i = 1, j = 0; i < n; i++) {
      let b = n >> 1;
      for (; j & b; b >>= 1) j ^= b;
      j ^= b;

      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }

    for (let len = 2; len <= n; len <<= 1) {
      const a = (-2 * Math.PI) / len;
      const wr = Math.cos(a);
      const wi = Math.sin(a);

      for (let i = 0; i < n; i += len) {
        let cr = 1,
          ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const u = i + k;
          const v = u + len / 2;

          const tr = re[v] * cr - im[v] * ci;
          const ti = re[v] * ci + im[v] * cr;

          re[v] = re[u] - tr;
          im[v] = im[u] - ti;

          re[u] += tr;
          im[u] += ti;

          const nr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = nr;
        }
      }
    }
  }

  static analyze(buf) {
    const c0 = buf.getChannelData(0);
    const c1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;

    const D = Math.max(1, Math.round(buf.sampleRate / 11025));
    const sr = buf.sampleRate / D;
    const m = Math.floor(c0.length / D);

    const x = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      let s = 0;
      for (let k = 0; k < D; k++) {
        s += c0[i * D + k] + (c1 ? c1[i * D + k] : 0);
      }
      x[i] = s / (D * (c1 ? 2 : 1));
    }

    const N = 512,
      H = 128;
    const n = Math.floor((m - N) / H);
    const fps = sr / H,
      hz = sr / N;

    const win = new Float32Array(N);
    const re = new Float32Array(N);
    const im = new Float32Array(N);

    const cur = new Float32Array(N / 2);
    const prev = new Float32Array(N / 2);

    if (n < fps * 15) return null;

    for (let i = 0; i < N; i++) {
      win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    }

    const bd = [
      [2, Math.round(150 / hz)],
      [Math.round(150 / hz), Math.round(2000 / hz)],
      [Math.round(2000 / hz), Math.min(255, Math.round(5000 / hz))],
    ];

    const FL = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    const E = new Float32Array(n);
    const Cn = new Float32Array(n);

    for (let f = 0; f < n; f++) {
      let e = 0;
      for (let i = 0; i < N; i++) {
        const v = x[f * H + i];
        e += v * v;
        re[i] = v * win[i];
        im[i] = 0;
      }
      E[f] = Math.sqrt(e / N);

      Planner.fft(re, im);

      let cs = 0,
        cw = 0;
      for (let k = 1; k < N / 2; k++) {
        const mg = Math.hypot(re[k], im[k]);
        cur[k] = Math.log1p(mg * 0.2);
        cs += k * mg;
        cw += mg;
      }

      for (let b = 0; b < 3; b++) {
        let s = 0;
        for (let k = bd[b][0]; k < bd[b][1]; k++) {
          const d = cur[k] - prev[k];
          if (d > 0) s += d;
        }
        FL[b][f] = s / (bd[b][1] - bd[b][0]);
      }

      prev.set(cur);
      Cn[f] = cw ? ((cs / cw) * hz) / 1600 : 0;
    }

    const nz = (a) => {
      let m = 0,
        s = 0;
      for (const v of a) m += v;
      m /= a.length;
      for (const v of a) s += (v - m) * (v - m);
      s = Math.sqrt(s / a.length) || 1;
      return a.map((v) => v / s);
    };

    const nF0 = nz(FL[0]);
    const nH = nz(FL[1].map((v, i) => v * 0.7 + FL[2][i] * 0.6));
    const env = nz(FL[0].map((v, i) => v + 0.7 * FL[1][i] + 0.5 * FL[2][i]));

    let mu = 0;
    for (const v of env) mu += v;
    mu /= n;

    const v = env.map((q) => q - mu);
    const ac = (L) => {
      let s = 0;
      for (let i = L; i < n; i++) s += v[i] * v[i - L];
      return s / (n - L);
    };

    const Lmin = Math.floor((fps * 60) / 185);
    const Lmax = Math.ceil((fps * 60) / 68);
    const sc = [];

    for (let L = Lmin - 1; L <= Lmax + 1; L++) {
      const bpm = (60 * fps) / L;
      sc[L] =
        (ac(L) + 0.5 * ac(2 * L) + 0.25 * ac(4 * L)) *
        Math.exp(-0.5 * Math.pow(Math.log2(bpm / 118) / 0.75, 2));
    }

    let bl = Lmin,
      bv = -1e9;
    for (let L = Lmin; L <= Lmax; L++) {
      if (sc[L] > bv) {
        bv = sc[L];
        bl = L;
      }
    }

    const A = sc[bl - 1],
      B = sc[bl],
      C2 = sc[bl + 1];
    const den = A - 2 * B + C2;
    const P =
      bl + (den ? Math.max(-1, Math.min(1, (0.5 * (A - C2)) / den)) : 0);

    const C = new Float32Array(n);
    const pv = new Int32Array(n).fill(-1);

    const w0 = Math.round(P * 0.5);
    const w1 = Math.round(P * 2);

    for (let t = 0; t < n; t++) {
      let best = -1e9,
        bi = -1;
      for (let d = w0; d <= w1; d++) {
        const j = t - d;
        if (j < 0) break;
        const l = Math.log(d / P);
        const s = C[j] - 100 * l * l;
        if (s > best) {
          best = s;
          bi = j;
        }
      }
      if (bi >= 0 && best > 0) {
        C[t] = env[t] + best;
        pv[t] = bi;
      } else {
        C[t] = env[t];
      }
    }

    let e0 = Math.max(0, n - Math.round(2 * P));
    for (let t = e0; t < n; t++) {
      if (C[t] > C[e0]) e0 = t;
    }

    const bf = [];
    for (let t = e0; t >= 0; t = pv[t]) {
      bf.push(t);
      if (pv[t] < 0) break;
    }
    bf.reverse();

    if (bf.length < 12) return null;

    const beats = Float32Array.from(bf, (f) => (f * H + N / 2) / sr);
    const slot = [0, 0, 0, 0];

    bf.forEach((f, i) => {
      for (let q = Math.max(0, f - 2); q <= Math.min(n - 1, f + 2); q++) {
        slot[i % 4] += FL[0][q];
      }
    });

    const mx = Math.max(...slot);
    const sum = slot.reduce((a, c) => a + c, 0) || 1;
    const down = slot.indexOf(mx);
    const downConf = Math.min(1, Math.max(0, (mx / sum - 0.25) * 3));

    const sm = (a, w) => {
      const o = new Float32Array(n);
      const c = new Float64Array(n + 1);
      for (let i = 0; i < n; i++) c[i + 1] = c[i] + a[i];
      for (let i = 0; i < n; i++) {
        const l = Math.max(0, i - w);
        const r = Math.min(n, i + w + 1);
        o[i] = (c[r] - c[l]) / (r - l);
      }
      return o;
    };

    // 세밀한 에너지 변화를 포착하기 위해 스무딩 창을 0.75s -> 0.45s로 축소
    const Es = sm(E, Math.round(fps * 0.45));
    const sd = Float32Array.from(Es).sort();
    const p10 = sd[Math.floor(n * 0.1)];
    const p90 = sd[Math.floor(n * 0.9)];

    const inten = Es.map((q) =>
      Math.min(1, Math.max(0, (q - p10) / (p90 - p10 + 1e-6)))
    );
    const act = E.map((q) => (q > 0.004 ? 1 : 0));
    const bright = sm(Cn, Math.round(fps * 0.4)).map((q) => Math.min(1, q));

    const pk = (a, gap) => {
      const o = new Float32Array(n);
      let m = 0,
        d = 0,
        last = -99;
      for (let i = 1; i < n - 1; i++) {
        const q = a[i];
        const thr = m + 2 * d + 0.3;
        m += (q - m) * 0.02;
        d += (Math.abs(q - m) - d) * 0.02;

        if (q > thr && q >= a[i - 1] && q > a[i + 1] && i - last >= gap) {
          o[i] = Math.min(1, 0.4 + (q - thr) * 0.3);
          last = i;
        }
      }
      return o;
    };

    const t0 = N / 2 / sr;
    const dur = buf.duration;

    const avg = (a, s, e) => {
      let i = Math.max(0, Math.floor((s - t0) * fps));
      let j = Math.min(n, Math.max(i + 1, Math.floor((e - t0) * fps)));
      let z = 0;
      for (let k = i; k < j; k++) z += a[k];
      return z / (j - i);
    };

    const kickA = pk(nF0, 9);
    const hitA = pk(nH, 6);
    const nBars = Math.floor((beats.length - 1 - down) / 4);

    if (nBars < 2) return null;

    const bars = [];
    for (let k = 0; k < nBars; k++) {
      const s = beats[down + 4 * k];
      const e = beats[down + 4 * k + 4];

      const f0 = Math.max(0, Math.floor((s - t0) * fps));
      const f1 = Math.min(n, Math.max(f0 + 1, Math.floor((e - t0) * fps)));

      let on = 0;
      for (let q = f0; q < f1; q++) {
        on += (kickA[q] > 0) + (hitA[q] > 0);
      }

      const lo = avg(FL[0], s, e);
      const mi = avg(FL[1], s, e);
      const hi = avg(FL[2], s, e);

      bars.push({
        s,
        e,
        L: avg(inten, s, e),
        B: avg(bright, s, e),
        bass: lo / (lo + mi + hi + 1e-9),
        dens: Math.min(1, on / 16),
        lo,
        hi,
      });
    }

    const cols = ["L", "B", "bass", "dens", "lo", "hi"].map((c) =>
      nz(Float32Array.from(bars, (b) => b[c]))
    );
    const W = [1.5, 1.0, 1.1, 1.1, 1.0, 0.9];
    const vec = bars.map((_, k) => cols.map((c) => c[k]));

    const dist = (a, b) =>
      Math.sqrt(a.reduce((s, v, i) => s + W[i] * (v - b[i]) * (v - b[i]), 0));
    // 감도 향상을 위해 유사도 스케일 분모를 12 -> 8로 축소
    const sim = (i, j) => Math.exp(-Math.pow(dist(vec[i], vec[j]), 2) / 8);

    /* ---------- 세밀한 구간 분할 (1~2마디 프레이즈 해상도) ---------- */
    let cut = [0];

    if (nBars >= 3) {
      const K = 1; // 커널 반경을 1마디로 설정하여 짧은 편곡/브릿지 변화 포착
      const nov = new Float32Array(nBars);

      for (let i = K; i <= nBars - K; i++) {
        let s = 0;
        for (let a = -K; a < K; a++) {
          for (let b = -K; b < K; b++) {
            s += ((a < 0) === (b < 0) ? 1 : -1) * sim(i + a, i + b);
          }
        }
        // 직전 마디 대비 급격한 특징 변화량(1차 차분) 가산
        const stepDiff = dist(vec[i - 1], vec[i]) * 0.35;
        // 4마디/2마디 프레이즈 경계에 약한 음악적 가중치 부여
        const phraseBonus = i % 4 === 0 ? 1.15 : i % 2 === 0 ? 1.05 : 0.95;
        nov[i] = (s + stepDiff) * phraseBonus;
      }

      let m = 0,
        sdv = 0;
      for (const q of nov) m += q;
      m /= nBars;

      for (const q of nov) sdv += (q - m) * (q - m);
      sdv = Math.sqrt(sdv / nBars);

      // 임계값을 낮춰 세밀한 프레이즈 경계까지 후보로 채택
      const thr = Math.max(m - 0.1 * sdv, 0.12 * Math.max(...nov));
      const cand = [];

      for (let i = 1; i <= nBars - 1; i++) {
        if (nov[i] > thr && nov[i] >= nov[i - 1] && nov[i] >= nov[i + 1]) {
          cand.push(i);
        }
      }

      cand.sort((a, b) => nov[b] - nov[a]);
      const pick = [];

      // 최소 구간 길이를 1마디로 완화 (2마디 단위를 원할 경우 2로 변경)
      const MIN_BARS = 1;
      for (const i of cand) {
        if (pick.every((j) => Math.abs(j - i) >= MIN_BARS)) {
          pick.push(i);
        }
      }

      cut = cut.concat(pick.sort((a, b) => a - b));
    }

    cut.push(nBars);
    const secs = [];

    for (let c = 0; c < cut.length - 1; c++) {
      const a = cut[c];
      const z = cut[c + 1];
      const Bs = bars.slice(a, z);

      const mean = (f) => Bs.reduce((s, b) => s + f(b), 0) / Bs.length;
      const t = Math.max(1, Math.floor(Bs.length / 3));

      const first = Bs.slice(0, t).reduce((s, b) => s + b.L, 0) / t;
      const lastL = Bs.slice(-t).reduce((s, b) => s + b.L, 0) / t;

      secs.push({
        bar0: a,
        bar1: z,
        t0: Bs[0].s,
        t1: Bs[Bs.length - 1].e,
        L: mean((b) => b.L),
        B: mean((b) => b.B),
        bass: mean((b) => b.bass),
        dens: mean((b) => b.dens),
        slope: Bs.length >= 2 ? lastL - first : 0,
        w: Bs.length,
        vec: vec[a].map(
          (_, i) => vec.slice(a, z).reduce((s, q) => s + q[i], 0) / (z - a)
        ),
      });
    }

    const groups = [];

    secs.forEach((s) => {
      // 세밀한 구간 구분을 위해 클러스터링 임계 거리를 1.4 -> 1.0으로 축소
      let g = groups.findIndex((q) => dist(q, s.vec) < 1.0);
      if (g < 0) {
        groups.push(s.vec);
        g = groups.length - 1;
      }
      s.grp = g;
      s.style = g % 3;
    });

    const med = (k) =>
      secs.map((s) => s[k]).sort((a, b) => a - b)[Math.floor(secs.length / 2)];
    const medB = med("B");
    const medD = med("dens");
    const medBass = med("bass");

    const usedHistory = [];
    const MAX_HISTORY = 4;

    const pickDiverse = (candidates) => {
      const filtered = candidates.filter((c) => !usedHistory.includes(c));
      const pool = filtered.length > 0 ? filtered : candidates;
      const chosen = pool[Math.floor(Math.random() * pool.length)];

      usedHistory.push(chosen);
      if (usedHistory.length > MAX_HISTORY) {
        usedHistory.shift();
      }
      return chosen;
    };

    secs.forEach((s, i) => {
      const nx = secs[i + 1];
      const pvSec = secs[i - 1];
      let lb, emo;

      if (i === 0 && s.L < 0.45) {
        lb = "INTRO";
        emo = pickDiverse(["calm", "dreamy", "shoulder_bounce"]);
      } else if (i === secs.length - 1 && s.L < 0.5) {
        lb = "OUTRO";
        emo = pickDiverse(["shoulder_bounce", "calm", "sad"]);
      } else if (s.L >= 0.75) {
        lb = "DROP";
        emo = pickDiverse([
          "headbang",
          "hyped",
          "spooky",
          "shoulder_bounce",
          "joy",
        ]);
      } else if (s.L >= 0.6) {
        lb = "CHORUS";
        emo = pickDiverse(["hyped", "joy", "groovy", "shoulder_bounce"]);
      } else if (
        s.slope > 0.16 ||
        (nx && nx.label === "DROP" && s.L > 0.35) ||
        (nx && nx.L - s.L > 0.22 && s.L > 0.35)
      ) {
        lb = "BUILD-UP";
        emo = pickDiverse(["anger", "hyped", "spooky"]);
      } else if (
        s.L >= 0.45 &&
        s.L < 0.6 &&
        (s.slope > 0.06 || (nx && nx.L >= 0.6))
      ) {
        lb = "PRE-CHORUS";
        emo = pickDiverse(["groovy", "spooky", "hyped"]);
      } else if (s.L < 0.3) {
        lb = "BREAK";
        emo = pickDiverse(["hip_twerk", "sad", "dreamy"]);
      } else if (
        i > secs.length * 0.45 &&
        s.dens < medD * 0.75 &&
        s.bass < medBass * 0.85
      ) {
        lb = "BRIDGE";
        emo = pickDiverse(["dreamy", "sad", "calm"]);
      } else if (s.dens < medD * 0.6) {
        lb = "INTERLUDE";
        emo = pickDiverse(["dreamy", "calm", "spooky"]);
      } else if (s.B > medB * 1.25) {
        lb = "SOLO";
        emo = pickDiverse(["spooky", "hip_twerk", "groovy", "joy"]);
      } else if (
        s.slope < -0.15 ||
        (pvSec && (pvSec.label === "DROP" || pvSec.label === "CHORUS"))
      ) {
        lb = "POST-CHORUS";
        emo = pickDiverse(["shoulder_bounce", "calm", "groovy"]);
      } else {
        lb = "VERSE";
        emo = pickDiverse(["groovy", "calm", "joy", "hip_twerk", "spooky"]);
      }

      s.label = lb;
      s.emo = emo;
    });

    secs[0].t0 = 0;
    secs[secs.length - 1].t1 = dur;

    return {
      beats,
      P: P / fps,
      down,
      downConf,
      fps,
      t0,
      n,
      dur,
      kick: kickA,
      hit: hitA,
      inten,
      act,
      bright,
      secs,
      bars,
    };
  }
}

/* =========================================================
5. 12 EMOTION SYSTEM
========================================================= */

const EMO = {
  neutral: {
    label: "🤖 기본",
    desc: "중립적인 자세로 가볍게 리듬을 탐.",
    post: [0, 0, 0, 0, 0],
  },
  joy: {
    label: "😄 기쁨",
    desc: "가볍게 튀어 오르는 듯한 밝고 경쾌한 움직임.",
    post: [0, -12, 10, -5, 0],
  },
  calm: {
    label: "😌 평온",
    desc: "작고 느린 좌우 스웨이와 부드러운 호흡.",
    post: [0, -3, 3, 0, 0],
  },
  sad: {
    label: "😢 슬픔",
    desc: "고개를 숙이고 무겁게 처지는 움직임.",
    post: [0, 20, -10, 15, 0],
  },
  anger: {
    label: "😠 분노",
    desc: "몸을 앞으로 기울이고 강하게 밀어붙이는 동작.",
    post: [0, 14, -15, 5, 0],
  },
  dreamy: {
    label: "🌙 몽환",
    desc: "느릿하게 좌우로 흔들리는 유려한 움직임.",
    post: [0, -3, 3, 5, 12],
  },
  spooky: {
    label: "👻 스푸키",
    desc: "어깨를 튕기며 신나고 유쾌하게 상체를 까닥거림.",
    post: [0, -17, 13, -7, 0],
  },
  groovy: {
    label: "🕺 그루비",
    desc: "상체와 머리를 서로 반대 방향으로 움직이는 리듬.",
    post: [8, -5, 7, -4, -10],
  },
  headbang: {
    label: "🤘 헤드뱅잉",
    desc: "상체 전체를 앞으로 숙였다가 복귀하는 강렬한 리듬.",
    post: [0, 0, 0, 0, 0],
    isHeadbang: true,
  },
  shoulder_bounce: {
    label: "💥 어깨 바운스",
    desc: "어깨와 상체를 수직으로 강하게 바운스하며 기울이는 춤.",
    post: [0, 8, -5, 7, -8],
  },
  hyped: {
    label: "🔥 흥분",
    desc: "크게 몸을 흔들고 강하게 리듬을 타는 에너지 넘치는 움직임.",
    post: [0, -10, 15, -8, 0],
  },
  hip_twerk: {
    label: "🍑 엉덩이 댄스",
    desc: "상체를 숙인(Hip-hinge) 자세에서 골반 좌우 트위스트와 강력한 힙 바운스를 동기화하는 모션.",
    post: [0, 50, 0, 0, 0],
  },
};

/* =========================================================
7. UNIVERSAL GROOVE DANCE ENGINE
========================================================= */

class DanceEngine {
  constructor(q0 = [0, 0, 0, 0, 0]) {
    this.base = [0, 0, 0, 0, 0];
    this.q = [...q0];
    this.v = [0, 0, 0, 0, 0];

    this.t = 0;
    this.emo = "neutral";
    this.autoEmo = "neutral";

    this.offset = 0;
    this.feel = 1;
  }

  dance(s, dt) {
    // 프레임 드랍 시 오일러 적분 발산 방지
    dt = Math.min(Math.max(dt, 0.001), 0.05);
    this.t += dt;

    const key = this.emo === "auto" ? this.autoEmo : this.emo;
    const E = EMO[key] || EMO.neutral;

    const B = this.base;
    const F = this.feel;

    if (!s.active && key !== "neutral" && key !== "auto") {
      s = {
        active: true,
        bpm: 90,
        inten: 0.5,
        beatPos: this.t * 1.5,
        barT: (this.t * 1.5) % 4,
        downConf: 0,
        bassR: 0.5,
        bright: 0.4,
        fill: false,
        act: 0.8,
      };
    }

    const T = B.map((v, i) => v + E.post[i]);
    let flash = 0;
    let ph = 1;
    let acc = 0.75;

    if (s.active) {
      // 1. 박자에 정확히 동기화된 주기 산출
      const t = s.beatPos + (this.offset / 1000) * (s.bpm / 60);
      const beat = 2 * Math.PI * t;

      const pulse = 0.5 - 0.5 * Math.cos(beat);
      const wave = Math.sin(beat);
      const half = Math.sin(beat / 2);
      const side = Math.sin(beat / 2 + Math.PI / 2);

      // 2. 음원 실시간 에너지 및 주파수 대역 기반 동적 진폭 스케일링
      const energy = Math.max(0.1, s.inten);
      const act = s.act;
      const amp = F * (0.3 + energy * 1.2) * act;

      // 저음 비율(bassR)과 음색 밝기(bright)에 따른 상/하부 관절 가중치
      const bassGain = 0.75 + (s.bassR ?? 0.5) * 0.6;
      const brightGain = 0.75 + (s.bright ?? 0.4) * 0.6;

      // 3. 비트 바운스 (Twerk Mode 제외)
      if (key !== "hip_twerk") {
        const bounce = Math.pow(pulse, 1.3) * amp * bassGain;
        T[1] += 2.5 * bounce;
        T[2] -= 1.5 * bounce;
        T[3] += 1.0 * bounce;
      }

      const beatIndex = Math.floor(s.barT + 0.5) % 4;
      const accent = [1, 0.65, 0.85, 0.65][beatIndex];
      acc = 0.75 + (accent - 0.75) * (s.downConf || 0);

      // 4. 관절 모션
      switch (key) {
        case "joy":
          T[0] += wave * 10 * amp;
          T[1] -= pulse * 13 * amp * bassGain;
          T[2] += pulse * 9 * amp * bassGain;
          T[3] -= pulse * 12 * amp * brightGain;
          T[4] += wave * 10 * amp * brightGain;
          break;

        case "calm":
          T[0] += half * 5 * amp;
          T[1] += side * 3 * amp;
          T[2] -= side * 2 * amp;
          T[3] += side * 2 * amp * brightGain;
          T[4] += half * 5 * amp * brightGain;
          break;

        case "sad":
          T[1] += pulse * 5 * amp * bassGain;
          T[2] -= pulse * 4 * amp * bassGain;
          T[3] += pulse * 9 * amp;
          T[4] += half * 3 * amp;
          break;

        case "anger":
          T[0] += wave * 5 * amp;
          T[1] += pulse * 13 * amp * bassGain;
          T[2] -= pulse * 9 * amp * bassGain;
          T[3] += pulse * 5 * amp * brightGain;
          T[4] += wave * 4 * amp * brightGain;
          break;

        case "dreamy":
          T[0] += half * 10 * amp;
          T[1] += side * 5 * amp;
          T[2] -= side * 4 * amp;
          T[3] += half * 7 * amp * brightGain;
          T[4] += half * 14 * amp * brightGain;
          break;

        case "spooky": {
          const spookySide = Math.sin(beat * 0.5);
          const spookyBounce = Math.pow(Math.abs(Math.sin(beat)), 1.2);
          const spookySnap = Math.sin(beat);

          T[0] += spookySide * 35 * amp;
          T[1] -= (8 + spookyBounce * 16) * amp * bassGain;
          T[2] += (5 + spookyBounce * 14) * amp * bassGain;
          T[3] += spookySnap * 12 * amp * brightGain;
          T[4] -= (spookySide * -28 + spookySnap * 10) * amp * brightGain;
          break;
        }

        case "groovy":
          T[0] += wave * 17 * amp;
          T[1] += wave * 5 * amp * bassGain;
          T[2] -= wave * 9 * amp * bassGain;
          T[3] += wave * 7 * amp * brightGain;
          T[4] -= wave * 20 * amp * brightGain;
          break;

        case "shoulder_bounce": {
          const shoulderPhase = Math.sin(beat * 0.5);
          const shoulderSnap = Math.pow(Math.abs(Math.cos(beat)), 0.6);

          T[0] += shoulderPhase * 32 * amp;
          T[1] -= shoulderSnap * 22 * amp * bassGain;
          T[2] += shoulderSnap * 18 * amp * bassGain;
          T[3] += shoulderPhase * 24 * amp * brightGain;
          T[4] -= shoulderPhase * 38 * amp * brightGain;
          break;
        }

        case "hyped":
          T[0] += wave * 20 * amp;
          T[1] -= pulse * 16 * amp * bassGain;
          T[2] += pulse * 15 * amp * bassGain;
          T[3] -= pulse * 14 * amp * brightGain;
          T[4] += wave * 17 * amp * brightGain;
          break;

        case "hip_twerk": {
          const swayYaw = 24 * Math.sin(beat);
          const hipBounce = 28 * Math.sin(2 * beat) * bassGain;
          const kneeBounce = -35 * Math.sin(2 * beat) * bassGain;
          const upperBodyLock = -(hipBounce + kneeBounce);

          T[0] += swayYaw * amp;
          T[1] += hipBounce * amp;
          T[2] += kneeBounce * amp;
          T[3] += upperBodyLock * amp;
          T[4] += -swayYaw * amp * brightGain;
          break;
        }

        case "headbang": {
          T[0] = B[0];
          T[4] = B[4];

          const bend = (pulse * 1.0 + half * 0.25) * bassGain;

          T[1] = B[1] + bend * 42 * amp;
          T[2] = B[2] + bend * 32 * amp;
          T[3] = B[3] + bend * 24 * amp;
          break;
        }
      }

      // 8마디 끝 Fill-in 구간 시 베이스/손목에 전환 액센트 추가
      if (s.fill && key !== "headbang") {
        const fillWave = Math.sin(beat * 2);
        T[0] += fillWave * 12 * amp;
        T[4] -= fillWave * 18 * amp;
      }

      ph = ((t % 1) + 1) % 1;
      flash = Math.exp(-ph * 6) * acc * act;
    }

    // 5. 에너지 기반 임계 감쇠 스프링-댐퍼
    const baseStiffness = E.isHeadbang ? 12 : 9;
    const stiffness = baseStiffness * (0.8 + (s.inten || 0.5) * 0.5);
    const damping = 2 * stiffness;

    for (let i = 0; i < 5; i++) {
      const a = stiffness * stiffness * (T[i] - this.q[i]) - damping * this.v[i];
      this.v[i] += a * dt;
      this.q[i] += this.v[i] * dt;
    }

    return {
      active: s.active,
      flash,
      ph,
      acc,
      inten: s.inten,
    };
  }
}

/* =========================================================
6. STUDIO CONTROLLER  (HTML 패널 + Simulator 연동)
========================================================= */

export class DanceController {
  constructor(sim) {
    this.sim = sim;

    this.m = new MusicAnalyzer();
    this.eng = new DanceEngine(sim.runner.q);

    this.plan = null;
    this.lastF = 0;
    this.curSec = -1;
    this.enabled = false;
    this.objUrl = null;

    this.bindUI();
  }

  /* ---------- 켜기/끄기 ---------- */
  setEnabled(on) {
    if (on === this.enabled) return;
    this.enabled = on;

    const btn = document.getElementById("dance-toggle");
    if (btn) {
      btn.textContent = "🎵 Dance: " + (on ? "ON" : "OFF");
      btn.classList.toggle("active", on);
    }

    if (on) {
      this.sim.runner.stop(); // IK와 충돌 방지
      this.eng.q = [...this.sim.runner.q]; // 현재 자세에서 시작
      this.eng.v = [0, 0, 0, 0, 0];
    } else {
      this.sim.snapTargetToHead();
      this.sim.refresh();
    }
  }

  /* ---------- UI 바인딩 ---------- */
  bindUI() {
    const $ = (id) => document.getElementById(id);

    $("dance-toggle").onclick = () => this.setEnabled(!this.enabled);

    $("sf").oninput = (e) => {
      this.eng.feel = e.target.value / 100;
      $("vf").textContent = e.target.value + "%";
    };

    $("so").oninput = (e) => {
      this.eng.offset = +e.target.value;
      $("vo").textContent = e.target.value + "ms";
    };

    /* Emotion Buttons */
    const em = $("emo");

    em.onclick = (ev) => {
      const k = ev.target.dataset && ev.target.dataset.k;
      if (!k) return;

      this.eng.emo = k;
      [...em.children].forEach((c) => {
        c.classList.toggle("active", c.dataset.k === k);
      });

      $("emo-desc").textContent = (
        EMO[k] || {
          desc: "곡 분석 결과에 따라 감정과 춤이 자동으로 바뀝니다.",
        }
      ).desc;

      this.setEnabled(true);
    };

    /* File Upload */
    const pl = $("player");
    const fb = $("file-box");
    const mf = $("mode-file");
    const mm = $("mode-mic");

    $("fin").onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;

      $("fname").textContent = "📂 " + f.name;
      pl.pause();

      if (this.objUrl) {
        URL.revokeObjectURL(this.objUrl);
      }
      this.objUrl = URL.createObjectURL(f);

      this.plan = null;
      this.curSec = -1;
      $("plan").innerHTML = "";
      $("plan-now").textContent = "";

      pl.src = this.objUrl;
      pl.style.display = "block";

      this.m.useFile(pl);
      this.setEnabled(true);
      $("plan-info").textContent =
        "⏳ 곡 전체를 분석하여 구간별 choreography를 설계하는 중…";

      try {
        const ab = await f.arrayBuffer();
        const buf = await this.m.ctx.decodeAudioData(ab);
        await new Promise((r) => setTimeout(r, 30));

        this.plan = Planner.analyze(buf);

        if (this.plan) {
          this.renderPlan();
          this.eng.emo = "auto";
          const autoBtn = document.querySelector("#emo [data-k=auto]");
          if (autoBtn) {
            autoBtn.click();
          } else {
            [...em.children].forEach((c) => c.classList.remove("active"));
            $("emo-desc").textContent =
              "곡 분석 결과에 따라 감정과 춤이 자동으로 바뀝니다.";
          }
        } else {
          $("plan-info").textContent =
            "박자를 충분히 찾지 못해 실시간 분석으로 춤춥니다.";
        }
      } catch (err) {
        $("plan-info").textContent =
          "분석 실패 → 실시간 분석으로 춤춥니다. (" + err.message + ")";
      }

      pl.play();
    };

    /* File mode */
    mf.onclick = () => {
      mf.className = "dz-btn active";
      mm.className = "dz-btn";
      fb.style.display = "block";

      if (pl.src) {
        pl.style.display = "block";
        this.m.useFile(pl);
      }
    };

    /* Mic mode */
    mm.onclick = async () => {
      pl.pause();
      if (await this.m.useMic()) {
        mm.className = "dz-btn active";
        mf.className = "dz-btn";
        fb.style.display = "none";
        pl.style.display = "none";
        this.setEnabled(true);
      }
    };

    /* Reset: 춤 정지 + 엔진 초기화 + 로봇 초기 자세 */
    $("dz-reset").onclick = () => {
      this.eng.base = [0, 0, 0, 0, 0];
      this.eng.q = [0, 0, 0, 0, 0];
      this.eng.v = [0, 0, 0, 0, 0];
      this.setEnabled(false);
      this.sim.reset();
    };
  }

  /* ---------- 곡 구조 표시 ---------- */
  renderPlan() {
    const p = this.plan;
    const el = document.getElementById("plan");

    const fmt = (t) =>
      Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");

    const col = {
      INTRO: "#35a2ff",
      VERSE: "#7b5cff",
      "PRE-CHORUS": "#b85cff",
      CHORUS: "#ff5ca8",
      "POST-CHORUS": "#ff8b45",
      BRIDGE: "#ffd000",
      SOLO: "#e040fb",
      DROP: "#ff1744",
      "BUILD-UP": "#ff9100",
      BREAK: "#4cd964",
      INTERLUDE: "#00e5ff",
      OUTRO: "#35a2ff",
    };

    document.getElementById("plan-info").textContent =
      `♩ ${(60 / p.P).toFixed(1)} BPM · ${p.bars.length}마디 · ${p.secs.length}개 구간 (클릭 시 이동)`;

    el.innerHTML = `
      <div id="tl" style="position:relative;display:flex;height:34px;border-radius:6px;overflow:hidden;cursor:pointer">
        ${p.secs
          .map(
            (s) => `
          <div title="${s.label} (${fmt(s.t0)}~${fmt(s.t1)})" style="flex:${s.t1 - s.t0};background:${col[s.label] || "#7b5cff"};opacity:.85;font-size:9px;color:#000;font-weight:bold;display:flex;align-items:center;justify-content:center;overflow:hidden;white-space:nowrap;border-right:1px solid rgba(0,0,0,0.2);">
            ${s.label}
          </div>
        `
          )
          .join("")}
        <i id="ph" style="position:absolute;top:0;bottom:0;width:2px;background:#fff;left:0"></i>
      </div>

      <div style="font-size:11px;color:#64748b;margin-top:8px;line-height:1.7;max-height:140px;overflow-y:auto;">
        ${p.secs
          .map(
            (s) => `
          ${fmt(s.t0)} ·
          <strong style="color:${col[s.label] || "#334155"}">${s.label}</strong>
          ${"ABCDEFGHIJKLMNOP"[s.grp] || ""} (${s.w}마디) → ${EMO[s.emo] ? EMO[s.emo].label : s.emo} (밀도 ${Math.round(s.dens * 100)}%)
        `
          )
          .join("<br>")}
      </div>
    `;

    document.getElementById("tl").onclick = (ev) => {
      const r = ev.currentTarget.getBoundingClientRect();
      this.m.el.currentTime = ((ev.clientX - r.left) / r.width) * p.dur;
    };
  }

  /* ---------- 곡 분석 결과 → 현재 상태 ---------- */
  planState(t) {
    const p = this.plan;
    const B = p.beats;

    let lo = 0,
      hi = B.length - 1,
      bp;

    if (t < B[0]) {
      bp = (t - B[0]) / p.P;
    } else if (t >= B[hi]) {
      bp = hi + (t - B[hi]) / p.P;
    } else {
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (B[m] <= t) lo = m;
        else hi = m;
      }
      bp = lo + (t - B[lo]) / (B[lo + 1] - B[lo]);
    }

    const f = Math.max(0, Math.min(p.n - 1, Math.floor((t - p.t0) * p.fps)));

    if (f < this.lastF || f - this.lastF > 200) {
      this.lastF = f - 1;
    }

    let kick = 0,
      hit = 0;
    for (let i = this.lastF + 1; i <= f; i++) {
      kick = Math.max(kick, p.kick[i]);
      hit = Math.max(hit, p.hit[i]);
    }
    this.lastF = f;

    let si = p.secs.findIndex((s) => t >= s.t0 && t < s.t1);
    if (si < 0) si = p.secs.length - 1;

    const sec = p.secs[si];
    const nx = p.secs[si + 1];

    if (si !== this.curSec) {
      this.curSec = si;
      this.eng.autoEmo = sec.emo;

      const n = document.getElementById("plan-now");
      if (n) {
        n.textContent = `현재 구간: ${sec.label} (${EMO[sec.emo] ? EMO[sec.emo].label : sec.emo})`;
      }
    }

    const pre = nx && nx.label === "DROP" && nx.t0 - t < 4 * p.P;
    const rel = bp - p.down;
    const bn = Math.floor(rel / 4);
    const bk = p.bars[Math.max(0, Math.min(p.bars.length - 1, bn))];
    const sp = Math.max(0, Math.min(1, (t - sec.t0) / (sec.t1 - sec.t0)));
    const pb = (((bn - sec.bar0) % 8) + 8) % 8;
    const fill = pb === 7 || (sec.label === "BUILD-UP" && pb >= 6);

    return {
      active: p.act[f] > 0.5,
      bpm: 60 / p.P,
      conf: 0.9,
      inten: p.inten[f],
      beatPos: bp,
      barT: ((rel % 4) + 4) % 4,
      barNum: bn,
      downConf: p.downConf,
      kick,
      hit,
      bright: p.bright[f],
      act: p.act[f] * (pre ? 0.55 : 1),
      dens: bk ? bk.dens : 0.5,
      bassR: bk ? bk.bass : 0.5,
      sp,
      fill,
      slope: sec.slope,
      style: sec.style,
      label: sec.label,
    };
  }

  /* ---------- 계산된 q를 로봇에 적용 ---------- */
  applyQ(q) {
    const sim = this.sim;

    for (let i = 0; i < sim.dof; i++) {
      let v = q[i];

      if (CLAMP_TO_LIMITS) {
        const lim = sim.limits[i];
        if (Array.isArray(lim) && lim.length >= 2) {
          v = Math.min(lim[1], Math.max(lim[0], v));
        }
      }

      sim.jointController.setJoint(i, v);
      sim.ui.syncJoint(i, v);
    }
  }

  /* ---------- Simulator.animate()에서 매 프레임 호출 ---------- */
  update(dt) {
    if (!this.enabled) return false;

    const $ = (id) => document.getElementById(id);

    const usePlan =
      this.plan && this.m.mode === "file" && this.m.el && !this.m.el.paused;

    const s = usePlan
      ? this.planState(this.m.el.currentTime + 0.03)
      : this.m.update(dt);

    this.eng.dance(s, dt);

    if (usePlan) {
      const ph = $("ph");
      if (ph) {
        ph.style.left = (this.m.el.currentTime / this.plan.dur) * 100 + "%";
      }
    }

    $("m-bpm").textContent =
      s.active && (usePlan || this.m.locked) ? s.bpm.toFixed(1) : "-";
    $("m-bar").textContent = s.active
      ? `${(Math.floor(s.barT + 0.5) % 4) + 1} / 4`
      : "-";
    $("m-conf").textContent = Math.round(s.conf * 100) + "%";
    $("b-conf").style.width = s.conf * 100 + "%";
    $("m-int").textContent = Math.round(s.inten * 100) + "%";
    $("b-int").style.width = s.inten * 100 + "%";

    this.applyQ(this.eng.q);

    return true;
  }
}