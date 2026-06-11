// ============================================================================
// AudioSynth.js — 절차 합성 오디오.
//
// 음악: 룩어헤드 스케줄러 기반 16스텝 시퀀서 (킥/하이햇/베이스/아르페지오).
// 보스전에서 BPM이 자동 상승. SFX는 사전 렌더링 버퍼 + 종류별 폴리포니
// 상한(토큰 버킷) — 천 발이 동시에 터져도 오디오 컨텍스트가 죽지 않는다.
// ============================================================================

const MINOR = [0, 2, 3, 5, 7, 8, 10];
const note = (root, semitones) => root * Math.pow(2, semitones / 12);

function renderBuffer(ctx, dur, fill) {
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(1, Math.ceil(dur * sr), sr);
  fill(buf.getChannelData(0), sr);
  return buf;
}

const env = (t, a, d) => (t < a ? t / a : Math.exp(-(t - a) * d));

export class AudioSynth {
  constructor() {
    this.ready = false;
    this.buffers = {};
    this._caps = {}; // sfx별 동시 발성 토큰
    this._lastPlay = {};
  }

  async init() {
    if (this.ready) return;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    try { if (this.ctx.state === 'suspended') await this.ctx.resume(); } catch {}

    this.master = this.ctx.createGain();
    this.master.gain.value = 0.8;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    this.master.connect(comp).connect(this.ctx.destination);

    this.sfxBus = this.ctx.createGain();
    this.sfxBus.gain.value = 0.9;
    this.sfxBus.connect(this.master);

    this.musicBus = this.ctx.createGain();
    this.musicBus.gain.value = 0.5;
    this.musicBus.connect(this.master);

    this._renderSfx();
    this._startSequencer();
    this.ready = true;
  }

  // ---- SFX 사전 렌더링 -----------------------------------------------------------
  _renderSfx() {
    const ctx = this.ctx;
    const B = this.buffers;

    // 발사: 아주 짧은 사각파 블립 (매 발 재생하지 않고 캡으로 솎는다)
    B.shoot = renderBuffer(ctx, 0.07, (d, sr) => {
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        const f = 720 - t * 2400;
        d[i] = Math.sign(Math.sin(2 * Math.PI * f * t)) * 0.25 * env(t, 0.002, 55);
      }
    });

    // 적 사망: 비트크러시 노이즈 (샘플홀드 데시메이션 + 양자화)
    B.die = renderBuffer(ctx, 0.22, (d, sr) => {
      let hold = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        if (i % 64 === 0) hold = Math.random() * 2 - 1; // 데시메이트
        const crushed = Math.round(hold * 6) / 6; // 비트 양자화
        d[i] = crushed * 0.8 * env(t, 0.001, 26) + Math.sin(2 * Math.PI * 90 * t) * 0.3 * env(t, 0.001, 30);
      }
    });

    // 그레이즈: 순수 사인 고음 핑
    B.graze = renderBuffer(ctx, 0.09, (d, sr) => {
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        d[i] = Math.sin(2 * Math.PI * 2350 * t) * 0.3 * env(t, 0.002, 70);
      }
    });

    // 대시: 서브베이스 하강 스윕
    B.dash = renderBuffer(ctx, 0.35, (d, sr) => {
      let ph = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        const f = 85 * Math.pow(0.35, t * 3);
        ph += (2 * Math.PI * f) / sr;
        d[i] = Math.sin(ph) * 0.9 * env(t, 0.004, 9);
      }
    });

    // 피격: 노이즈 임팩트 + 저역 펀치
    B.hurt = renderBuffer(ctx, 0.4, (d, sr) => {
      let hold = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        if (i % 24 === 0) hold = Math.random() * 2 - 1;
        d[i] = hold * 0.7 * env(t, 0.001, 18) + Math.sin(2 * Math.PI * (55 - t * 30) * t * 2 * Math.PI) * 0;
        d[i] += Math.sin(2 * Math.PI * 52 * t) * 0.9 * env(t, 0.002, 12);
      }
    });

    // 오버드라이브(궁극기): 깊은 붐 + 상승 잔향
    B.ult = renderBuffer(ctx, 1.1, (d, sr) => {
      let ph = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        const f = 38 + t * 18;
        ph += (2 * Math.PI * f) / sr;
        d[i] = Math.sin(ph) * 0.9 * env(t, 0.01, 3.2);
        d[i] += (Math.random() * 2 - 1) * 0.25 * env(t, 0.01, 7);
      }
    });

    // 보스 경보: 불협 두 음 교차
    B.bosswarn = renderBuffer(ctx, 1.2, (d, sr) => {
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        const gate = Math.sin(2 * Math.PI * 3.5 * t) > 0 ? 1 : 0.15;
        d[i] = (Math.sign(Math.sin(2 * Math.PI * 196 * t)) * 0.2 + Math.sign(Math.sin(2 * Math.PI * 207 * t)) * 0.2) * gate * env(t, 0.01, 1.6);
      }
    });

    // 선택지 등장 / 선택 확정
    B.choice = renderBuffer(ctx, 0.5, (d, sr) => {
      [523.25, 659.25, 784].forEach((f, k) => {
        const t0 = k * 0.07;
        for (let i = Math.floor(t0 * sr); i < d.length; i++) {
          const t = i / sr - t0;
          d[i] += Math.sin(2 * Math.PI * f * t) * 0.22 * env(t, 0.004, 9);
        }
      });
    });
    B.pick = renderBuffer(ctx, 0.45, (d, sr) => {
      [392, 523.25, 659.25, 1046.5].forEach((f, k) => {
        const t0 = k * 0.05;
        for (let i = Math.floor(t0 * sr); i < d.length; i++) {
          const t = i / sr - t0;
          d[i] += Math.sin(2 * Math.PI * f * t) * 0.2 * env(t, 0.003, 8);
        }
      });
    });

    // 폴리포니 상한: [동시 최대, 최소 간격 ms]
    this._capDef = {
      shoot: [2, 45],
      die: [5, 25],
      graze: [4, 40],
      dash: [2, 80],
      hurt: [2, 100],
      ult: [2, 200],
      bosswarn: [1, 500],
      choice: [1, 200],
      pick: [1, 100],
    };
  }

  sfx(name, { volume = 1, rate = 1 } = {}) {
    if (!this.ready || !this.buffers[name]) return;
    const now = performance.now();
    const [maxVoices, minGap] = this._capDef[name] || [4, 30];
    if (now - (this._lastPlay[name] || 0) < minGap) return;
    const live = this._caps[name] || 0;
    if (live >= maxVoices) return;
    this._lastPlay[name] = now;
    this._caps[name] = live + 1;

    const src = this.ctx.createBufferSource();
    src.buffer = this.buffers[name];
    src.playbackRate.value = rate * (0.94 + Math.random() * 0.12);
    const g = this.ctx.createGain();
    g.gain.value = volume;
    src.connect(g).connect(this.sfxBus);
    src.onended = () => {
      this._caps[name]--;
      src.disconnect();
      g.disconnect();
    };
    src.start();
  }

  // ---- 시퀀서 ---------------------------------------------------------------------
  _startSequencer() {
    this.bpm = 122;
    this.targetBpm = 122;
    this.intensity = 0.3; // 0..1 — 웨이브 진행도에 따라 레이어 추가
    this.bossMode = false;
    this._step = 0;
    this._nextStepTime = this.ctx.currentTime + 0.1;
    this._root = 55; // A1
    this._bar = 0;
    // 16스텝 패턴 (시드 없이 고정 골격 + 확률 변주)
    this._bassPat = [0, 0, 7, 0, 3, 0, 5, 0, 0, 0, 7, 0, 3, 5, 7, 10];
    this._arpPat = [0, 3, 7, 10, 12, 10, 7, 3, 0, 3, 7, 10, 14, 10, 7, 3];

    this._timer = setInterval(() => this._schedule(), 25);
  }

  setIntensity(v) {
    this.intensity = Math.max(0, Math.min(1, v));
  }

  setBoss(on) {
    this.bossMode = on;
  }

  _schedule() {
    if (!this.ready) return;
    // BPM 추적: 보스전 +26, 평시 인텐시티 비례
    this.targetBpm = (this.bossMode ? 148 : 122) + this.intensity * 10;
    this.bpm += (this.targetBpm - this.bpm) * 0.02;

    const ahead = 0.12;
    const stepDur = 60 / this.bpm / 4; // 16분음표
    while (this._nextStepTime < this.ctx.currentTime + ahead) {
      this._playStep(this._step, this._nextStepTime, stepDur);
      this._step = (this._step + 1) % 16;
      if (this._step === 0) this._bar++;
      this._nextStepTime += stepDur;
    }
  }

  _playStep(s, t, stepDur) {
    const ctx = this.ctx;
    const prog = [0, 0, -4, -2][this._bar % 4]; // 코드 진행(반음)
    const root = this._root * Math.pow(2, prog / 12);

    // 킥: 4분음표
    if (s % 4 === 0) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.frequency.setValueAtTime(130, t);
      osc.frequency.exponentialRampToValueAtTime(40, t + 0.1);
      g.gain.setValueAtTime(0.85, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(g).connect(this.musicBus);
      osc.start(t); osc.stop(t + 0.18);
    }
    // 하이햇: 오프비트 (인텐시티가 높으면 16분 전체)
    if (s % 4 === 2 || (this.intensity > 0.55 && s % 2 === 1)) {
      const src = ctx.createBufferSource();
      src.buffer = this._hatBuf || (this._hatBuf = renderBuffer(ctx, 0.05, (d, sr) => {
        let y = 0;
        for (let i = 0; i < d.length; i++) {
          const x = Math.random() * 2 - 1;
          y += (x - y) * 0.55;
          d[i] = (x - y) * 0.5 * Math.exp(-(i / sr) * 90);
        }
      }));
      const g = ctx.createGain();
      g.gain.value = 0.35;
      src.connect(g).connect(this.musicBus);
      src.start(t);
    }
    // 베이스: 8분음표, 톱니 + 로우패스 엔벌로프
    if (s % 2 === 0) {
      const semi = this._bassPat[s];
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = note(root, semi);
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(900 + this.intensity * 900, t);
      f.frequency.exponentialRampToValueAtTime(140, t + stepDur * 1.8);
      f.Q.value = 6;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.34, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 1.9);
      osc.connect(f).connect(g).connect(this.musicBus);
      osc.start(t); osc.stop(t + stepDur * 2);
    }
    // 아르페지오: 인텐시티 0.4↑에서 등장, 보스전에선 한 옥타브 위
    if (this.intensity > 0.4 || this.bossMode) {
      const semi = this._arpPat[s] + (this.bossMode ? 24 : 12);
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.value = note(root, semi);
      const g = ctx.createGain();
      const vol = 0.07 + this.intensity * 0.05;
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 0.9);
      osc.connect(g).connect(this.musicBus);
      osc.start(t); osc.stop(t + stepDur);
    }
  }
}
