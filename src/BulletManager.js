// ============================================================================
// BulletManager.js — 탄막의 심장.
//
// 모든 탄환은 사전 할당된 Float32Array(SoA)에 산다. 게임 루프 중 객체 생성
// 0회, GC 트리거 0회. 렌더링은 InstancedMesh 1드로콜, 행렬은 버퍼에 직접
// 기록한다. 제거는 스왑-제거 압축이라 활성 구간 [0, n)이 항상 연속이고
// mesh.count = n 으로 끝난다.
//
// 충돌은 단순 거리 제곱 비교(플레이어 대상) + 균일 격자(적 대상)로,
// 10,000발 기준 서브밀리초를 유지한다.
// ============================================================================

import * as THREE from 'three';

export const ARENA_HALF = 28; // 경기장 반폭 (x, z 공통)

// 균일 격자 — 적 위치를 매 프레임 카운팅 정렬로 버킷팅한다.
export class SpatialGrid {
  constructor(cellSize = 4, half = ARENA_HALF + 4) {
    this.cellSize = cellSize;
    this.half = half;
    this.dim = Math.ceil((half * 2) / cellSize);
    this.cells = this.dim * this.dim;
    this.count = new Int32Array(this.cells);
    this.start = new Int32Array(this.cells);
    this.items = new Int32Array(4096);
    this.cellOf = new Int32Array(4096); // 빌드 중 임시
  }

  cellIndex(x, z) {
    let cx = ((x + this.half) / this.cellSize) | 0;
    let cz = ((z + this.half) / this.cellSize) | 0;
    if (cx < 0) cx = 0; else if (cx >= this.dim) cx = this.dim - 1;
    if (cz < 0) cz = 0; else if (cz >= this.dim) cz = this.dim - 1;
    return cz * this.dim + cx;
  }

  // n개 항목의 (px, pz)를 버킷팅. 호출 후 query()로 탐색.
  build(px, pz, n) {
    this.count.fill(0);
    for (let i = 0; i < n; i++) {
      const c = this.cellIndex(px[i], pz[i]);
      this.cellOf[i] = c;
      this.count[c]++;
    }
    let acc = 0;
    for (let c = 0; c < this.cells; c++) {
      this.start[c] = acc;
      acc += this.count[c];
      this.count[c] = 0; // 삽입 커서로 재사용
    }
    for (let i = 0; i < n; i++) {
      const c = this.cellOf[i];
      this.items[this.start[c] + this.count[c]++] = i;
    }
    this.n = n;
  }

  // (x,z) 주변 3x3 셀의 항목 인덱스를 out에 채우고 개수를 반환.
  query(x, z, out) {
    let m = 0;
    const cx = ((x + this.half) / this.cellSize) | 0;
    const cz = ((z + this.half) / this.cellSize) | 0;
    for (let dz = -1; dz <= 1; dz++) {
      const zz = cz + dz;
      if (zz < 0 || zz >= this.dim) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = cx + dx;
        if (xx < 0 || xx >= this.dim) continue;
        const c = zz * this.dim + xx;
        const s = this.start[c], e = s + this.count[c];
        for (let k = s; k < e; k++) out[m++] = this.items[k];
      }
    }
    return m;
  }
}

const BULLET_Y = 0.6; // 탄환이 떠 있는 높이

export class BulletPool {
  constructor(scene, capacity, geometry, { elongated = false, baseScale = 0.16 } = {}) {
    this.cap = capacity;
    this.n = 0;
    this.elongated = elongated;
    this.baseScale = baseScale;

    // --- SoA 상태 (전부 사전 할당) ---
    this.px = new Float32Array(capacity);
    this.pz = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vz = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.scale = new Float32Array(capacity);
    this.damage = new Float32Array(capacity);
    this.homing = new Float32Array(capacity); // 선회 속도 rad/s (0 = 비유도)
    this.bounces = new Int8Array(capacity);
    this.pierce = new Int8Array(capacity);
    this.split = new Int8Array(capacity); // 명중 시 분열 수
    this.splitDepth = new Int8Array(capacity);
    this.grazed = new Uint8Array(capacity);
    this.lastHit = new Int32Array(capacity); // 관통 중복 타격 방지

    const mat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.mesh = new THREE.InstancedMesh(geometry, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    // instanceColor 버퍼 강제 생성
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.colors = this.mesh.instanceColor.array;
    this.matrices = this.mesh.instanceMatrix.array;
    // 모든 슬롯의 동차좌표 w=1 선기록 (이후 절대 변하지 않는 원소)
    for (let i = 0; i < capacity; i++) this.matrices[i * 16 + 15] = 1;
    scene.add(this.mesh);
  }

  spawn(x, z, vx, vz, { life = 6, radius = 0.22, scale = 1, damage = 1, homing = 0, bounces = 0, pierce = 0, split = 0, splitDepth = 0, r = 1, g = 1, b = 1 } = {}) {
    if (this.n >= this.cap) return -1;
    const i = this.n++;
    this.px[i] = x; this.pz[i] = z;
    this.vx[i] = vx; this.vz[i] = vz;
    this.life[i] = life;
    this.radius[i] = radius;
    this.scale[i] = scale * this.baseScale;
    this.damage[i] = damage;
    this.homing[i] = homing;
    this.bounces[i] = bounces;
    this.pierce[i] = pierce;
    this.split[i] = split;
    this.splitDepth[i] = splitDepth;
    this.grazed[i] = 0;
    this.lastHit[i] = -1;
    const ci = i * 3;
    this.colors[ci] = r; this.colors[ci + 1] = g; this.colors[ci + 2] = b;
    return i;
  }

  // 스왑-제거: 마지막 활성 탄을 i로 복사. 호출자는 같은 인덱스를 재검사해야 한다.
  kill(i) {
    const last = --this.n;
    if (i !== last) {
      this.px[i] = this.px[last]; this.pz[i] = this.pz[last];
      this.vx[i] = this.vx[last]; this.vz[i] = this.vz[last];
      this.life[i] = this.life[last];
      this.radius[i] = this.radius[last];
      this.scale[i] = this.scale[last];
      this.damage[i] = this.damage[last];
      this.homing[i] = this.homing[last];
      this.bounces[i] = this.bounces[last];
      this.pierce[i] = this.pierce[last];
      this.split[i] = this.split[last];
      this.splitDepth[i] = this.splitDepth[last];
      this.grazed[i] = this.grazed[last];
      this.lastHit[i] = this.lastHit[last];
      const a = i * 3, b = last * 3;
      this.colors[a] = this.colors[b];
      this.colors[a + 1] = this.colors[b + 1];
      this.colors[a + 2] = this.colors[b + 2];
    }
  }

  clear() {
    this.n = 0;
  }

  // 위치/수명 적분 + 경계 처리. perBullet(i) → true면 그 자리에서 kill됨.
  integrate(dt) {
    const { px, pz, vx, vz, life, bounces } = this;
    const B = ARENA_HALF;
    for (let i = 0; i < this.n; i++) {
      px[i] += vx[i] * dt;
      pz[i] += vz[i] * dt;
      life[i] -= dt;
      let dead = life[i] <= 0;
      if (!dead && (px[i] < -B || px[i] > B || pz[i] < -B || pz[i] > B)) {
        if (bounces[i] > 0) {
          bounces[i]--;
          if (px[i] < -B) { px[i] = -B; vx[i] = -vx[i]; }
          else if (px[i] > B) { px[i] = B; vx[i] = -vx[i]; }
          if (pz[i] < -B) { pz[i] = -B; vz[i] = -vz[i]; }
          else if (pz[i] > B) { pz[i] = B; vz[i] = -vz[i]; }
        } else dead = true;
      }
      if (dead) {
        this.kill(i);
        i--; // 스왑된 탄 재검사
      }
    }
  }

  // 행렬 버퍼 직기록 — 회전 없는 균일 스케일(구형 탄) 또는 속도 정렬(기다란 탄).
  writeMatrices() {
    const m = this.matrices;
    const { px, pz, scale, n } = this;
    if (!this.elongated) {
      for (let i = 0; i < n; i++) {
        const o = i * 16, s = scale[i];
        m[o] = s; m[o + 1] = 0; m[o + 2] = 0;
        m[o + 4] = 0; m[o + 5] = s; m[o + 6] = 0;
        m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = s;
        m[o + 12] = px[i]; m[o + 13] = BULLET_Y; m[o + 14] = pz[i];
      }
    } else {
      const { vx, vz } = this;
      for (let i = 0; i < n; i++) {
        const o = i * 16, s = scale[i];
        const sp = Math.sqrt(vx[i] * vx[i] + vz[i] * vz[i]) || 1;
        const c = vx[i] / sp, sn = vz[i] / sp;
        const L = s * 3.2, w = s; // 진행 방향으로 길쭉하게
        m[o] = c * L; m[o + 1] = 0; m[o + 2] = sn * L;
        m[o + 4] = 0; m[o + 5] = w; m[o + 6] = 0;
        m[o + 8] = -sn * w; m[o + 9] = 0; m[o + 10] = c * w;
        m[o + 12] = px[i]; m[o + 13] = BULLET_Y; m[o + 14] = pz[i];
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

// ============================================================================
// BulletManager — 적탄/아군탄 풀과 충돌 파이프라인을 묶는다.
// ============================================================================
export class BulletManager {
  constructor(scene) {
    // 적탄: 저폴리 정이십면체 (20tri × 16k = 여유)
    this.enemy = new BulletPool(scene, 16384, new THREE.IcosahedronGeometry(1, 0), {
      baseScale: 0.17,
    });
    // 아군탄: 진행 방향으로 길쭉한 사면체
    this.player = new BulletPool(scene, 4096, new THREE.TetrahedronGeometry(1, 0), {
      elongated: true,
      baseScale: 0.14,
    });
    this.grid = new SpatialGrid();
    this._query = new Int32Array(512);
    this.stats = { collisionMs: 0 };
  }

  clearAll() {
    this.enemy.clear();
    this.player.clear();
  }

  // ---- 적탄 갱신: 적분 + 플레이어 피격/그레이즈 ------------------------------
  updateEnemyBullets(dt, playerCtx) {
    const p = this.enemy;
    p.integrate(dt);

    const t0 = performance.now();
    const { px, pz, radius, grazed } = p;
    const { x, z, hurtR, grazeR, invulnerable, onHit, onGraze } = playerCtx;
    let hit = false;
    for (let i = 0; i < p.n; i++) {
      const dx = px[i] - x, dz = pz[i] - z;
      const d2 = dx * dx + dz * dz;
      const hr = hurtR + radius[i];
      if (d2 < hr * hr) {
        if (!invulnerable && !hit) {
          hit = true;
          onHit();
        }
        p.kill(i); i--;
        continue;
      }
      if (!grazed[i]) {
        const gr = grazeR + radius[i];
        if (d2 < gr * gr) {
          grazed[i] = 1;
          onGraze(px[i], pz[i]);
        }
      }
    }
    this.stats.collisionMs = performance.now() - t0;
  }

  // ---- 아군탄 갱신: 유도 + 적 충돌(격자) + 분열 ------------------------------
  updatePlayerBullets(dt, enemies, onKillEffect) {
    const p = this.player;
    const grid = this.grid;
    grid.build(enemies.px, enemies.pz, enemies.n);

    // 유도: 가장 가까운 적을 향해 속도 벡터를 회전
    const { px, pz, vx, vz, homing } = p;
    for (let i = 0; i < p.n; i++) {
      const h = homing[i];
      if (h === 0) continue;
      const m = grid.query(px[i], pz[i], this._query);
      let best = -1, bestD2 = 144; // 12u 이내만 유도
      for (let k = 0; k < m; k++) {
        const e = this._query[k];
        if (enemies.hp[e] <= 0) continue;
        const dx = enemies.px[e] - px[i], dz = enemies.pz[e] - pz[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; best = e; }
      }
      if (best >= 0) {
        const dx = enemies.px[best] - px[i], dz = enemies.pz[best] - pz[i];
        const want = Math.atan2(dz, dx);
        const cur = Math.atan2(vz[i], vx[i]);
        let diff = want - cur;
        if (diff > Math.PI) diff -= Math.PI * 2;
        else if (diff < -Math.PI) diff += Math.PI * 2;
        const turn = Math.max(-h * dt, Math.min(h * dt, diff));
        const na = cur + turn;
        const sp = Math.sqrt(vx[i] * vx[i] + vz[i] * vz[i]);
        vx[i] = Math.cos(na) * sp;
        vz[i] = Math.sin(na) * sp;
      }
    }

    p.integrate(dt);

    // 적 충돌
    for (let i = 0; i < p.n; i++) {
      const m = grid.query(p.px[i], p.pz[i], this._query);
      let killed = false;
      for (let k = 0; k < m; k++) {
        const e = this._query[k];
        if (enemies.hp[e] <= 0 || e === p.lastHit[i]) continue;
        const dx = enemies.px[e] - p.px[i], dz = enemies.pz[e] - p.pz[i];
        const rr = enemies.radius[e] + p.radius[i];
        if (dx * dx + dz * dz >= rr * rr) continue;

        enemies.damage(e, p.damage[i]);
        onKillEffect(p.px[i], p.pz[i], e);

        if (p.pierce[i] > 0) {
          p.pierce[i]--;
          p.lastHit[i] = e;
          continue; // 관통: 계속 비행
        }
        // 분열: 자식 탄 생성 (깊이 제한, 풀에서)
        if (p.split[i] > 0 && p.splitDepth[i] > 0) {
          this._splitBullet(i, e);
        }
        p.kill(i); i--;
        killed = true;
        break;
      }
      if (killed) continue;
    }
  }

  _splitBullet(i, hitEnemy) {
    const p = this.player;
    const count = p.split[i];
    const sp = Math.sqrt(p.vx[i] * p.vx[i] + p.vz[i] * p.vz[i]) * 0.85;
    const base = Math.atan2(p.vz[i], p.vx[i]);
    const ci = i * 3;
    for (let k = 0; k < count; k++) {
      const a = base + (k - (count - 1) / 2) * 1.25; // 넓은 부채꼴로 비산
      const ni = p.spawn(p.px[i], p.pz[i], Math.cos(a) * sp, Math.sin(a) * sp, {
        life: 1.6,
        radius: p.radius[i] * 0.8,
        scale: 0.75,
        damage: p.damage[i] * 0.5,
        homing: Math.max(p.homing[i], 3.5), // 분열탄은 약한 유도 기본 탑재
        bounces: p.bounces[i],
        pierce: 0,
        split: 0,
        splitDepth: p.splitDepth[i] - 1,
        r: p.colors[ci], g: p.colors[ci + 1], b: p.colors[ci + 2],
      });
      // 부모가 맞춘 적에게 태어나자마자 흡수되는 것을 방지
      if (ni >= 0) p.lastHit[ni] = hitEnemy;
    }
  }

  render() {
    this.enemy.writeMatrices();
    this.player.writeMatrices();
  }
}
