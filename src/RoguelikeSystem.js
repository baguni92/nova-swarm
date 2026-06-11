// ============================================================================
// RoguelikeSystem.js — 로그라이크 루프.
//
// 60초 웨이브 → 업그레이드 3택 → (5웨이브마다) 보스 → 반복.
// 업그레이드는 절차 생성(희귀도 × 수치 롤)이고 전부 수치로 스택되므로,
// 분열 + 유도 + 도탄이 자연스럽게 "벽에 튕기며 유도하는 분열탄"으로 합성된다.
// ============================================================================

import * as THREE from 'three';
import { ARENA_HALF } from './BulletManager.js';
import { ETYPE } from './Enemies.js';

const WAVE_SECONDS = 60;

// ---- 업그레이드 정의: roll()이 수치를 뽑고 apply()가 빌드에 스택 ----------------
const UPGRADES = [
  {
    id: 'split', name: '분열탄', max: 3,
    roll: (r) => 2 + (r() < 0.25 ? 1 : 0),
    text: (v) => `명중 시 ${v}갈래로 분열 (유도 파편)`,
    apply: (b, v) => { b.split += v; },
  },
  {
    id: 'homing', name: '유도 코어', max: 4,
    roll: (r) => 2.2 + r() * 1.6,
    text: (v) => `탄이 적을 향해 선회 (+${v.toFixed(1)} rad/s)`,
    apply: (b, v) => { b.homing += v; },
  },
  {
    id: 'bounce', name: '도탄 코팅', max: 3,
    roll: (r) => 1 + (r() < 0.3 ? 1 : 0),
    text: (v) => `경기장 벽에 ${v}회 반사`,
    apply: (b, v) => { b.bounces += v; },
  },
  {
    id: 'pierce', name: '관통 첨두', max: 4,
    roll: (r) => 1 + (r() < 0.35 ? 1 : 0),
    text: (v) => `적 ${v}체를 꿰뚫고 계속 비행`,
    apply: (b, v) => { b.pierce += v; },
  },
  {
    id: 'damage', name: '과충전 탄두', max: 99,
    roll: (r) => 0.35 + r() * 0.25,
    text: (v) => `피해량 +${Math.round(v * 100)}%`,
    apply: (b, v) => { b.damage *= 1 + v; },
  },
  {
    id: 'firerate', name: '속사 기구', max: 99,
    roll: (r) => 0.3 + r() * 0.25,
    text: (v) => `연사 속도 +${Math.round(v * 100)}%`,
    apply: (b, v) => { b.fireRate *= 1 + v; },
  },
  {
    id: 'streams', name: '다중 포열', max: 5,
    roll: () => 1,
    text: () => `발사 줄기 +1`,
    apply: (b, v) => { b.streams += v; b.spreadDeg = Math.min(40, b.spreadDeg + 5); },
  },
  {
    id: 'speed', name: '가속 코일', max: 99,
    roll: (r) => 0.25 + r() * 0.2,
    text: (v) => `탄속 +${Math.round(v * 100)}%`,
    apply: (b, v) => { b.bulletSpeed *= 1 + v; },
  },
  {
    id: 'thruster', name: '추진기 개량', max: 4,
    roll: (r) => 0.14 + r() * 0.1,
    text: (v) => `이동 속도 +${Math.round(v * 100)}%`,
    apply: (b, v) => { b.moveSpeed *= 1 + v; },
  },
  {
    id: 'dashcd', name: '재도약 모듈', max: 3,
    roll: (r) => 0.2 + r() * 0.15,
    text: (v) => `대시 쿨다운 -${Math.round(v * 100)}%`,
    apply: (b, v) => { b.dashCooldown *= 1 - v; },
  },
  {
    id: 'graze', name: '위상 자기장', max: 3,
    roll: (r) => 0.3 + r() * 0.25,
    text: (v) => `그레이즈 범위 +${Math.round(v * 100)}%`,
    apply: (b, v) => { b.grazeR *= 1 + v; },
  },
  {
    id: 'armor', name: '결정 장갑', max: 3,
    roll: () => 1,
    text: () => `최대 HP +1, 즉시 회복 +1`,
    apply: (b, v, player) => { b.maxHp += v; player.hp = Math.min(b.maxHp, player.hp + 1); },
  },
];

export class RoguelikeSystem {
  constructor({ engine, player, enemies, bullets, audio, hud }) {
    this.engine = engine;
    this.player = player;
    this.enemies = enemies;
    this.bullets = bullets;
    this.audio = audio;
    this.hud = hud;

    this.wave = 1;
    this.phase = 'combat'; // combat | boss | choice | gameover
    this.waveT = WAVE_SECONDS;
    this.spawnT = 0;
    this.score = 0;
    this.kills = 0;
    this.grazes = 0;
    this.combo = 0;
    this.comboT = 0;
    this.taken = {}; // id -> count (max 제한용)

    this.choices = null;
    this._crystals = this._buildCrystals(engine.scene);
  }

  _buildCrystals(scene) {
    const group = new THREE.Group();
    const crystals = [];
    for (let i = 0; i < 3; i++) {
      const c = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.9, 0),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 1.8, 2.2), wireframe: true, toneMapped: false })
      );
      group.add(c);
      crystals.push(c);
    }
    group.visible = false;
    scene.add(group);
    this._crystalGroup = group;
    return crystals;
  }

  // 난이도 곡선
  get hpMul() { return Math.pow(1.16, this.wave - 1); }
  get density() { return Math.min(2.5, 0.8 + this.wave * 0.12); } // 탄막 밀도
  get spawnBudget() { return 0.9 + this.wave * 0.45; } // 초당 스폰 포인트

  // ---- 프레임 ------------------------------------------------------------------
  update(dt, t) {
    this.comboT -= dt;
    if (this.comboT <= 0) this.combo = 0;

    if (this.phase === 'combat') {
      this.waveT -= dt;
      this._spawnDirector(dt);
      if (this.waveT <= 0) this._endWave();
    } else if (this.phase === 'boss') {
      if (this.enemies.boss.active && this.enemies.boss.hp <= 0) this._bossDown();
      else this._spawnDirector(dt * 0.35); // 보스전 중엔 잡몹 소량
    } else if (this.phase === 'choice') {
      // 결정 회전 연출
      const g = this._crystalGroup;
      g.rotation.y += dt * 0.5;
      g.children.forEach((c, i) => {
        c.rotation.y += dt * (1.2 + i * 0.3);
        c.position.y = 1.2 + Math.sin(t * 2 + i * 2.1) * 0.25;
      });
    }
  }

  _spawnDirector(dt) {
    this.spawnT -= dt;
    if (this.spawnT > 0) return;
    this.spawnT = 1 / this.spawnBudget;
    if (this.enemies.n > 140) return; // 동시 출현 상한

    // 웨이브가 깊어질수록 위험한 타입의 비중 상승
    const w = this.wave;
    const roll = Math.random();
    let type = ETYPE.CHASER;
    if (roll > 0.9 && w >= 3) type = ETYPE.SPLITTER;
    else if (roll > 0.72 && w >= 2) type = ETYPE.TURRET;
    else if (roll > 0.45) type = ETYPE.WEAVER;

    // 경기장 가장자리에서 등장
    const edge = Math.floor(Math.random() * 4);
    const u = (Math.random() * 2 - 1) * (ARENA_HALF - 2);
    const B = ARENA_HALF - 1;
    const x = edge === 0 ? -B : edge === 1 ? B : u;
    const z = edge === 2 ? -B : edge === 3 ? B : u;
    this.enemies.spawn(type, x, z, this.hpMul);

    // 가끔 무리 스폰
    if (Math.random() < 0.12 + w * 0.01) {
      for (let k = 0; k < 4; k++) {
        this.enemies.spawn(ETYPE.CHASER, x + (Math.random() - 0.5) * 4, z + (Math.random() - 0.5) * 4, this.hpMul * 0.7);
      }
    }
  }

  _endWave() {
    // 남은 적·적탄은 점수 파편으로 청산
    this._sweepField();
    if (this.wave % 5 === 0) {
      this._startBoss();
    } else {
      this._openChoice();
    }
  }

  _startBoss() {
    this.phase = 'boss';
    this.enemies.spawnBoss(this.hpMul);
    this.engine.shake(1.2);
    this.engine.aberrate(0.02);
    this.audio.sfx('bosswarn');
    this.audio.setBoss(true);
    this.hud.showBossBar(true);
    this.hud.banner(`⚠ 제 ${this.wave / 5} 수호자 접근 ⚠`);
  }

  _bossDown() {
    this.enemies.boss.active = false;
    this.enemies.bossGroup.visible = false;
    this.audio.setBoss(false);
    this.audio.sfx('ult');
    this.engine.hitStop(0.09);
    this.engine.shake(1.4);
    this.hud.showBossBar(false);
    this.score += 1000 * this.wave;
    this._sweepField();
    this._openChoice();
  }

  _sweepField() {
    // 적탄 → 그레이즈 점수, 적 → 처치 점수 없이 정리
    this.score += this.bullets.enemy.n * 2;
    this.bullets.enemy.clear();
    for (let i = this.enemies.n - 1; i >= 0; i--) this.enemies.kill(i);
  }

  // ---- 업그레이드 선택 ------------------------------------------------------------
  _openChoice() {
    this.phase = 'choice';
    this.engine.timeScale = 0.04;
    this.choices = this._rollChoices();

    // 결정 3개를 플레이어 앞에 배치 (다이제틱 앵커)
    const g = this._crystalGroup;
    g.visible = true;
    g.position.set(this.player.x, 0, this.player.z);
    this._crystals.forEach((c, i) => {
      const a = -Math.PI / 2 + (i - 1) * 0.7;
      c.position.set(Math.cos(a) * 4.5, 1.2, Math.sin(a) * 4.5);
    });
    this.hud.showChoices(this.choices, this._crystals, (idx) => this.pick(idx));
    this.audio.sfx('choice');
  }

  _rollChoices() {
    const pool = UPGRADES.filter((u) => (this.taken[u.id] || 0) < u.max);
    const picks = [];
    while (picks.length < 3 && pool.length > 0) {
      const i = Math.floor(Math.random() * pool.length);
      picks.push(pool.splice(i, 1)[0]);
    }
    return picks.map((u) => {
      const v = u.roll(Math.random.bind(Math));
      return { def: u, value: v, name: u.name, text: u.text(v) };
    });
  }

  pick(idx) {
    if (this.phase !== 'choice' || !this.choices) return false;
    const c = this.choices[idx];
    if (!c) return false;
    c.def.apply(this.player.build, c.value, this.player);
    this.taken[c.def.id] = (this.taken[c.def.id] || 0) + 1;
    this.choices = null;
    this._crystalGroup.visible = false;
    this.hud.hideChoices();
    this.hud.addBuildTag(c.name);
    this.audio.sfx('pick');
    this.engine.timeScale = 1;
    this.wave++;
    this.waveT = WAVE_SECONDS;
    this.phase = 'combat';
    this.hud.banner(`웨이브 ${this.wave}`);
    return true;
  }

  // ---- 이벤트 훅 -------------------------------------------------------------------
  onKill(score) {
    this.kills++;
    this.combo++;
    this.comboT = 2.2;
    this.score += score * (1 + Math.min(3, this.combo * 0.05));
  }

  onGraze() {
    this.grazes++;
    this.score += 5;
  }

  gameOver() {
    this.phase = 'gameover';
    this.audio.setBoss(false);
  }

  reset() {
    this.wave = 1;
    this.phase = 'combat';
    this.waveT = WAVE_SECONDS;
    this.score = 0;
    this.kills = 0;
    this.grazes = 0;
    this.combo = 0;
    this.taken = {};
    this.choices = null;
    this._crystalGroup.visible = false;
    this.engine.timeScale = 1;
  }
}

export { WAVE_SECONDS, UPGRADES };
