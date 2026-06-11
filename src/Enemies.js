// ============================================================================
// Enemies.js — 적 관리자 + 보스 + 파티클.
//
// 적은 하나의 SoA 배열 집합(스왑-제거 압축)에 살고, 렌더링만 타입별
// InstancedMesh로 분배된다. 탄막 패턴은 전부 수식 — 조준탄, 링, 회전 나선,
// 그리고 보스의 페르마 나선 개화(r = c√n, θ = n·137.5°).
// ============================================================================

import * as THREE from 'three';
import { ARENA_HALF } from './BulletManager.js';

export const ETYPE = { CHASER: 0, WEAVER: 1, TURRET: 2, SPLITTER: 3 };
const GOLDEN_ANGLE = (137.5 * Math.PI) / 180;

const TYPE_DEF = [
  { hp: 3, radius: 0.55, speed: 7.5, score: 10, color: [2.2, 0.5, 0.9], scale: 0.55 }, // CHASER 사면체
  { hp: 5, radius: 0.6, speed: 5.0, score: 18, color: [2.2, 1.4, 0.25], scale: 0.6 }, // WEAVER 팔면체
  { hp: 10, radius: 0.85, speed: 1.6, score: 30, color: [1.2, 0.4, 2.4], scale: 0.85 }, // TURRET 이십면체
  { hp: 14, radius: 1.0, speed: 2.6, score: 40, color: [0.4, 2.0, 0.8], scale: 1.0 }, // SPLITTER 십이면체
];

const CAP = 600;

// ----------------------------------------------------------------- particles
export class ParticlePool {
  constructor(scene, cap = 4096) {
    this.cap = cap;
    this.n = 0;
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.pz = new Float32Array(cap);
    this.vx = new Float32Array(cap);
    this.vy = new Float32Array(cap);
    this.vz = new Float32Array(cap);
    this.life = new Float32Array(cap);
    this.maxLife = new Float32Array(cap);
    this.size = new Float32Array(cap);

    this.mesh = new THREE.InstancedMesh(
      new THREE.TetrahedronGeometry(1, 0),
      new THREE.MeshBasicMaterial({ toneMapped: false, blending: THREE.AdditiveBlending, depthWrite: false }),
      cap
    );
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.colors = this.mesh.instanceColor.array;
    this.matrices = this.mesh.instanceMatrix.array;
    for (let i = 0; i < cap; i++) this.matrices[i * 16 + 15] = 1;
    scene.add(this.mesh);
  }

  burst(x, z, count, r, g, b, speed = 9, life = 0.55) {
    for (let k = 0; k < count; k++) {
      if (this.n >= this.cap) return;
      const i = this.n++;
      const a = Math.random() * Math.PI * 2;
      const sp = speed * (0.3 + Math.random() * 0.7);
      this.px[i] = x; this.py[i] = 0.6; this.pz[i] = z;
      this.vx[i] = Math.cos(a) * sp;
      this.vy[i] = (Math.random() - 0.2) * sp * 0.5;
      this.vz[i] = Math.sin(a) * sp;
      this.life[i] = this.maxLife[i] = life * (0.6 + Math.random() * 0.8);
      this.size[i] = 0.1 + Math.random() * 0.16;
      const ci = i * 3;
      this.colors[ci] = r; this.colors[ci + 1] = g; this.colors[ci + 2] = b;
    }
  }

  update(dt) {
    for (let i = 0; i < this.n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const last = --this.n;
        if (i !== last) {
          this.px[i] = this.px[last]; this.py[i] = this.py[last]; this.pz[i] = this.pz[last];
          this.vx[i] = this.vx[last]; this.vy[i] = this.vy[last]; this.vz[i] = this.vz[last];
          this.life[i] = this.life[last]; this.maxLife[i] = this.maxLife[last];
          this.size[i] = this.size[last];
          const a = i * 3, bb = last * 3;
          this.colors[a] = this.colors[bb]; this.colors[a + 1] = this.colors[bb + 1]; this.colors[a + 2] = this.colors[bb + 2];
        }
        i--;
        continue;
      }
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      this.vy[i] -= 14 * dt;
    }
    const m = this.matrices;
    for (let i = 0; i < this.n; i++) {
      const o = i * 16;
      const s = this.size[i] * (this.life[i] / this.maxLife[i]);
      m[o] = s; m[o + 5] = s; m[o + 10] = s;
      m[o + 1] = 0; m[o + 2] = 0; m[o + 4] = 0; m[o + 6] = 0; m[o + 8] = 0; m[o + 9] = 0;
      m[o + 12] = this.px[i]; m[o + 13] = this.py[i]; m[o + 14] = this.pz[i];
    }
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
  }

  clear() { this.n = 0; }
}

// ------------------------------------------------------------------- enemies
export class Enemies {
  constructor(scene, bullets) {
    this.bullets = bullets;
    this.n = 0;
    this.px = new Float32Array(CAP);
    this.pz = new Float32Array(CAP);
    this.vx = new Float32Array(CAP);
    this.vz = new Float32Array(CAP);
    this.hp = new Float32Array(CAP);
    this.maxHp = new Float32Array(CAP);
    this.radius = new Float32Array(CAP);
    this.type = new Int8Array(CAP);
    this.phase = new Float32Array(CAP); // 타입별 위상(사인 횡이동, 회전 등)
    this.fireT = new Float32Array(CAP);
    this.flashT = new Float32Array(CAP);

    // 지연 스폰 큐 (반복 중 변형 방지 — splitter 사망 등)
    this._queue = [];
    for (let i = 0; i < 64; i++) this._queue.push({ type: 0, x: 0, z: 0, hpMul: 1, used: false });
    this._queueN = 0;

    // 타입별 InstancedMesh
    const geos = [
      new THREE.TetrahedronGeometry(1, 0),
      new THREE.OctahedronGeometry(1, 0),
      new THREE.IcosahedronGeometry(1, 0),
      new THREE.DodecahedronGeometry(1, 0),
    ];
    this.meshes = geos.map((g) => {
      const mesh = new THREE.InstancedMesh(
        g,
        new THREE.MeshBasicMaterial({ toneMapped: false, wireframe: true }),
        CAP
      );
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < CAP; i++) mesh.instanceMatrix.array[i * 16 + 15] = 1;
      scene.add(mesh);
      return mesh;
    });

    this.onDeath = null; // (x, z, type, score) => void

    // ----- 보스 -----
    this.boss = {
      active: false, hp: 0, maxHp: 0, x: 0, z: -16, vx: 0, vz: 0,
      pattern: 0, patternT: 0, fireT: 0, spiralN: 0, armA: 0, radius: 2.3, flashT: 0,
    };
    this.bossGroup = new THREE.Group();
    const bossCore = new THREE.Mesh(
      new THREE.IcosahedronGeometry(2.2, 0),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 0.25, 0.5), toneMapped: false, wireframe: true })
    );
    const bossInner = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.3, 0),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.9, 0.05, 0.18), toneMapped: false })
    );
    this.bossGroup.add(bossCore, bossInner);
    this.bossGroup.visible = false;
    scene.add(this.bossGroup);
    this._bossCore = bossCore;
  }

  spawn(type, x, z, hpMul = 1) {
    if (this.n >= CAP) return -1;
    const i = this.n++;
    const def = TYPE_DEF[type];
    this.px[i] = x; this.pz[i] = z;
    this.vx[i] = 0; this.vz[i] = 0;
    this.hp[i] = this.maxHp[i] = def.hp * hpMul;
    this.radius[i] = def.radius;
    this.type[i] = type;
    this.phase[i] = Math.random() * Math.PI * 2;
    this.fireT[i] = 1 + Math.random() * 2;
    this.flashT[i] = 0;
    return i;
  }

  damage(i, amount) {
    this.hp[i] -= amount;
    this.flashT[i] = 0.09;
  }

  kill(i) {
    const last = --this.n;
    if (i !== last) {
      this.px[i] = this.px[last]; this.pz[i] = this.pz[last];
      this.vx[i] = this.vx[last]; this.vz[i] = this.vz[last];
      this.hp[i] = this.hp[last]; this.maxHp[i] = this.maxHp[last];
      this.radius[i] = this.radius[last];
      this.type[i] = this.type[last];
      this.phase[i] = this.phase[last];
      this.fireT[i] = this.fireT[last];
      this.flashT[i] = this.flashT[last];
    }
  }

  clear() {
    this.n = 0;
    this.boss.active = false;
    this.bossGroup.visible = false;
  }

  _enqueue(type, x, z, hpMul) {
    if (this._queueN >= this._queue.length) return;
    const q = this._queue[this._queueN++];
    q.type = type; q.x = x; q.z = z; q.hpMul = hpMul;
  }

  // ---- 적탄 패턴 프리미티브 (전부 수식) --------------------------------------
  _aimed(x, z, tx, tz, speed, opts) {
    const a = Math.atan2(tz - z, tx - x);
    this.bullets.enemy.spawn(x, z, Math.cos(a) * speed, Math.sin(a) * speed, opts);
  }

  _ring(x, z, count, speed, a0, opts) {
    for (let k = 0; k < count; k++) {
      const a = a0 + (k / count) * Math.PI * 2;
      this.bullets.enemy.spawn(x, z, Math.cos(a) * speed, Math.sin(a) * speed, opts);
    }
  }

  // ---- 프레임 갱신 ------------------------------------------------------------
  update(dt, player, density) {
    const B = ARENA_HALF - 1;
    for (let i = 0; i < this.n; i++) {
      if (this.hp[i] <= 0) {
        const def = TYPE_DEF[this.type[i]];
        if (this.type[i] === ETYPE.SPLITTER) {
          for (let k = 0; k < 3; k++) {
            this._enqueue(ETYPE.CHASER, this.px[i] + (Math.random() - 0.5) * 2, this.pz[i] + (Math.random() - 0.5) * 2, this.maxHp[i] / TYPE_DEF[ETYPE.SPLITTER].hp * 0.6);
          }
        }
        if (this.onDeath) this.onDeath(this.px[i], this.pz[i], this.type[i], def.score);
        this.kill(i); i--;
        continue;
      }
      this.flashT[i] = Math.max(0, this.flashT[i] - dt);
      const t = this.type[i];
      const def = TYPE_DEF[t];
      const dx = player.x - this.px[i], dz = player.z - this.pz[i];
      const dist = Math.hypot(dx, dz) || 1;

      if (t === ETYPE.CHASER) {
        this.vx[i] += (dx / dist) * 26 * dt;
        this.vz[i] += (dz / dist) * 26 * dt;
        const damp = Math.exp(-2.2 * dt);
        this.vx[i] *= damp; this.vz[i] *= damp;
      } else if (t === ETYPE.WEAVER) {
        this.phase[i] += dt * 3.2;
        const sideX = -dz / dist, sideZ = dx / dist;
        const sway = Math.sin(this.phase[i]) * 6;
        const want = dist > 9 ? def.speed : 0;
        this.vx[i] = (dx / dist) * want + sideX * sway;
        this.vz[i] = (dz / dist) * want + sideZ * sway;
        this.fireT[i] -= dt;
        if (this.fireT[i] <= 0) {
          this.fireT[i] = 2.4 / density;
          this._aimed(this.px[i], this.pz[i], player.x, player.z, 11, EB_AIMED);
        }
      } else if (t === ETYPE.TURRET) {
        this.phase[i] += dt;
        this.vx[i] = Math.cos(this.phase[i] * 0.4) * def.speed;
        this.vz[i] = Math.sin(this.phase[i] * 0.31) * def.speed;
        this.fireT[i] -= dt;
        if (this.fireT[i] <= 0) {
          this.fireT[i] = 3.4 / density;
          this._ring(this.px[i], this.pz[i], 10 + ((density * 4) | 0), 6.5, this.phase[i], EB_RING);
        }
      } else {
        // SPLITTER: 느린 직진 + 벽 반사
        if (this.vx[i] === 0 && this.vz[i] === 0) {
          const a = Math.atan2(dz, dx);
          this.vx[i] = Math.cos(a) * def.speed;
          this.vz[i] = Math.sin(a) * def.speed;
        }
        if (this.px[i] < -B || this.px[i] > B) this.vx[i] = -this.vx[i];
        if (this.pz[i] < -B || this.pz[i] > B) this.vz[i] = -this.vz[i];
      }

      this.px[i] += this.vx[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      this.px[i] = Math.max(-B, Math.min(B, this.px[i]));
      this.pz[i] = Math.max(-B, Math.min(B, this.pz[i]));

      // 접촉 데미지
      const rr = this.radius[i] + 0.4;
      if (dist < rr && !player.invulnerable && player.alive) {
        player.pendingHit = true;
      }
    }

    // 지연 스폰 반영
    for (let q = 0; q < this._queueN; q++) {
      const s = this._queue[q];
      this.spawn(s.type, s.x, s.z, s.hpMul);
    }
    this._queueN = 0;

    if (this.boss.active) this._updateBoss(dt, player, density);
  }

  // ---- 보스 -------------------------------------------------------------------
  spawnBoss(waveMul) {
    const b = this.boss;
    b.active = true;
    b.hp = b.maxHp = 260 * waveMul;
    b.x = 0; b.z = -16;
    b.pattern = 0; b.patternT = 8; b.fireT = 0; b.spiralN = 0; b.armA = 0;
    this.bossGroup.visible = true;
  }

  damageBoss(amount) {
    this.boss.hp -= amount;
    this.boss.flashT = 0.08;
  }

  _updateBoss(dt, player, density) {
    const b = this.boss;
    // 천천히 플레이어 주위를 배회
    const dx = player.x - b.x, dz = player.z - b.z;
    const dist = Math.hypot(dx, dz) || 1;
    const want = dist > 14 ? 2.2 : -1.2;
    b.vx += ((dx / dist) * want - b.vx) * dt * 2;
    b.vz += ((dz / dist) * want - b.vz) * dt * 2;
    b.x += b.vx * dt;
    b.z += b.vz * dt;

    b.patternT -= dt;
    if (b.patternT <= 0) {
      b.pattern = (b.pattern + 1) % 3;
      b.patternT = 8;
      b.fireT = 0.8; // 패턴 전환 숨고르기
    }

    b.fireT -= dt;
    if (b.fireT <= 0) {
      if (b.pattern === 0) {
        // 페르마 나선 개화: r = c·√n, θ = n·황금각 — 속도를 r에 비례시키면
        // 시간이 흐르며 해바라기 씨앗 배치 그대로 "피어난다".
        b.fireT = 0.028;
        for (let burst = 0; burst < 2; burst++) {
          const nn = b.spiralN++;
          const theta = nn * GOLDEN_ANGLE;
          const speed = 4.2 + Math.sqrt(nn % 240) * 0.55 * density;
          this.bullets.enemy.spawn(b.x, b.z, Math.cos(theta) * speed, Math.sin(theta) * speed, EB_BLOOM);
        }
      } else if (b.pattern === 1) {
        // 회전 다중 나선팔
        b.fireT = 0.05;
        b.armA += 0.13;
        const arms = 5 + ((density * 2) | 0);
        for (let k = 0; k < arms; k++) {
          const a = b.armA + (k / arms) * Math.PI * 2;
          this.bullets.enemy.spawn(b.x, b.z, Math.cos(a) * 9, Math.sin(a) * 9, EB_ARM);
        }
      } else {
        // 조준 벽 + 링
        b.fireT = 0.9 / density;
        const aim = Math.atan2(player.z - b.z, player.x - b.x);
        for (let k = -3; k <= 3; k++) {
          const a = aim + k * 0.085;
          this.bullets.enemy.spawn(b.x, b.z, Math.cos(a) * 13, Math.sin(a) * 13, EB_WALL);
        }
        this._ring(b.x, b.z, 16, 5.5, Math.random() * Math.PI, EB_RING);
      }
    }

    b.flashT = Math.max(0, (b.flashT || 0) - dt);
    this.bossGroup.position.set(b.x, 1.2, b.z);
    this.bossGroup.rotation.y += dt * 0.7;
    this.bossGroup.rotation.x += dt * 0.23;
    const fl = b.flashT > 0 ? 2 : 1;
    this._bossCore.material.color.setRGB(2.6 * fl, 0.25 * fl, 0.5 * fl);
    const breathe = 1 + Math.sin(performance.now() * 0.002) * 0.06;
    this.bossGroup.scale.setScalar(breathe);
  }

  // ---- 렌더링: 타입별 인스턴스 행렬 기록 ------------------------------------------
  render(t) {
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < this.n; i++) {
      const ty = this.type[i];
      const mesh = this.meshes[ty];
      const slot = counts[ty]++;
      const m = mesh.instanceMatrix.array;
      const o = slot * 16;
      const def = TYPE_DEF[ty];
      const s = def.scale;
      const a = t * 1.4 + this.phase[i];
      const c = Math.cos(a), sn = Math.sin(a);
      m[o] = c * s; m[o + 1] = 0; m[o + 2] = sn * s;
      m[o + 4] = 0; m[o + 5] = s; m[o + 6] = 0;
      m[o + 8] = -sn * s; m[o + 9] = 0; m[o + 10] = c * s;
      m[o + 12] = this.px[i]; m[o + 13] = 0.7; m[o + 14] = this.pz[i];
      const col = mesh.instanceColor.array;
      const ci = slot * 3;
      const fl = this.flashT[i] > 0 ? 3.5 : 1;
      col[ci] = def.color[0] * fl;
      col[ci + 1] = def.color[1] * fl;
      col[ci + 2] = def.color[2] * fl;
    }
    for (let ty = 0; ty < 4; ty++) {
      this.meshes[ty].count = counts[ty];
      this.meshes[ty].instanceMatrix.needsUpdate = true;
      this.meshes[ty].instanceColor.needsUpdate = true;
    }
  }
}

// 적탄 프리셋 (스폰 옵션 객체 재사용 — 루프 중 객체 리터럴 할당 방지)
const EB_AIMED = { life: 8, radius: 0.22, scale: 1, r: 2.4, g: 1.3, b: 0.2 };
const EB_RING = { life: 9, radius: 0.22, scale: 1.05, r: 1.6, g: 0.35, b: 2.4 };
const EB_BLOOM = { life: 11, radius: 0.2, scale: 1, r: 2.6, g: 0.3, b: 0.9 };
const EB_ARM = { life: 9, radius: 0.2, scale: 0.95, r: 2.4, g: 0.6, b: 0.25 };
const EB_WALL = { life: 7, radius: 0.24, scale: 1.1, r: 2.6, g: 0.15, b: 0.4 };
