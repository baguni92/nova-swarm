// ============================================================================
// Player.js — 트윈스틱 플레이어.
//
// WASD 관성 이동(가속/마찰), 마우스 조준 자동 사격, i-프레임 대시,
// 그리고 탄막 게임의 심장인 "마이크로 히트박스" — 기체는 크지만 진짜
// 피격 판정은 중앙의 빛나는 점 하나다. 근접 회피(그레이즈)는 오버드라이브
// 게이지를 채운다.
// ============================================================================

import * as THREE from 'three';
import { ARENA_HALF } from './BulletManager.js';

export class Player {
  constructor(scene) {
    this.x = 0;
    this.z = 6;
    this.vx = 0;
    this.vz = 0;
    this.aimX = 0;
    this.aimZ = 0;

    // 빌드(업그레이드가 여길 변형한다)
    this.build = {
      damage: 1,
      fireRate: 6, // 초당 발사
      bulletSpeed: 30,
      streams: 1, // 다중 사격 줄기 수
      spreadDeg: 5,
      homing: 0,
      bounces: 0,
      pierce: 0,
      split: 0,
      moveSpeed: 14,
      dashCooldown: 1.1,
      grazeR: 1.15,
      maxHp: 3,
    };

    this.hp = this.build.maxHp;
    this.hurtR = 0.13; // 마이크로 히트박스 반경
    this.iframeT = 0;
    this.dashT = 0; // 대시 잔여 시간
    this.dashCdT = 0;
    this.fireT = 0;
    this.ult = 0; // 0..100 오버드라이브
    this.alive = true;

    this.keys = new Set();
    this._buildMesh(scene);
  }

  _buildMesh(scene) {
    this.group = new THREE.Group();

    // 기체: 납작한 청록 와이어프레임 다이아몬드
    const hull = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.72, 0),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 1.6, 2.2), wireframe: true, toneMapped: false })
    );
    hull.scale.set(1, 0.45, 1.4);
    this.group.add(hull);
    this.hull = hull;

    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.34, 0),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.02, 0.35, 0.5), toneMapped: false })
    );
    core.scale.copy(hull.scale);
    this.group.add(core);

    // 마이크로 히트박스 — 항상 보이는 흰 점
    this.hitboxMesh = new THREE.Mesh(
      new THREE.SphereGeometry(this.hurtR, 10, 8),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 3, 3), toneMapped: false })
    );
    this.group.add(this.hitboxMesh);

    this.group.position.set(this.x, 0.6, this.z);
    scene.add(this.group);
  }

  get invulnerable() {
    return this.iframeT > 0 || this.dashT > 0;
  }

  tryDash(audio, engine) {
    if (this.dashCdT > 0 || !this.alive) return false;
    this.dashCdT = this.build.dashCooldown;
    this.dashT = 0.22;
    // 입력 방향 우선, 없으면 조준 반대(후퇴)
    let dx = 0, dz = 0;
    if (this.keys.has('KeyW')) dz -= 1;
    if (this.keys.has('KeyS')) dz += 1;
    if (this.keys.has('KeyA')) dx -= 1;
    if (this.keys.has('KeyD')) dx += 1;
    if (dx === 0 && dz === 0) {
      const ax = this.aimX - this.x, az = this.aimZ - this.z;
      const l = Math.hypot(ax, az) || 1;
      dx = -ax / l; dz = -az / l;
    } else {
      const l = Math.hypot(dx, dz);
      dx /= l; dz /= l;
    }
    this.vx = dx * 46;
    this.vz = dz * 46;
    engine.aberrate(0.016);
    audio.sfx('dash');
    return true;
  }

  update(dt, fireCb) {
    if (!this.alive) return;
    this.iframeT = Math.max(0, this.iframeT - dt);
    this.dashT = Math.max(0, this.dashT - dt);
    this.dashCdT = Math.max(0, this.dashCdT - dt);

    // --- 이동: 가속 + 지수 마찰 (관성은 있되 묵직하지 않게) ---
    let ix = 0, iz = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) iz -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) iz += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) ix -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) ix += 1;
    const il = Math.hypot(ix, iz);
    if (il > 0) { ix /= il; iz /= il; }

    const dashing = this.dashT > 0;
    if (!dashing) {
      const accel = 110;
      this.vx += ix * accel * dt;
      this.vz += iz * accel * dt;
      const damp = Math.exp(-8.5 * dt);
      this.vx *= damp;
      this.vz *= damp;
      const sp = Math.hypot(this.vx, this.vz);
      const max = this.build.moveSpeed;
      if (sp > max) { this.vx = (this.vx / sp) * max; this.vz = (this.vz / sp) * max; }
    } else {
      const damp = Math.exp(-4 * dt);
      this.vx *= damp;
      this.vz *= damp;
    }

    this.x += this.vx * dt;
    this.z += this.vz * dt;
    const B = ARENA_HALF - 0.6;
    if (this.x < -B) { this.x = -B; this.vx = 0; }
    if (this.x > B) { this.x = B; this.vx = 0; }
    if (this.z < -B) { this.z = -B; this.vz = 0; }
    if (this.z > B) { this.z = B; this.vz = 0; }

    // --- 자동 사격 ---
    this.fireT -= dt;
    while (this.fireT <= 0) {
      this.fireT += 1 / this.build.fireRate;
      fireCb(this);
    }

    // --- 비주얼 ---
    const aimA = Math.atan2(this.aimZ - this.z, this.aimX - this.x);
    this.group.position.set(this.x, 0.6, this.z);
    this.group.rotation.y = -aimA + Math.PI / 2;
    this.hull.rotation.y += dt * 1.2;
    // i-프레임 점멸 + 히트박스 맥동
    const blink = this.invulnerable && Math.floor(performance.now() / 60) % 2 === 0;
    this.hull.material.opacity = 1;
    this.group.visible = !blink || this.dashT > 0;
    const pulse = 1 + Math.sin(performance.now() * 0.012) * 0.18;
    this.hitboxMesh.scale.setScalar(pulse);
  }

  // 발사 한 틱: 빌드를 탄 descriptor 배열로 해석 (할당 없는 콜백 방식)
  fire(bullets, audio) {
    const b = this.build;
    const baseA = Math.atan2(this.aimZ - this.z, this.aimX - this.x);
    const spread = (b.spreadDeg * Math.PI) / 180;
    for (let s = 0; s < b.streams; s++) {
      const off = b.streams > 1 ? (s - (b.streams - 1) / 2) * spread : (Math.random() - 0.5) * spread * 0.5;
      const a = baseA + off;
      bullets.player.spawn(
        this.x + Math.cos(a) * 0.9,
        this.z + Math.sin(a) * 0.9,
        Math.cos(a) * b.bulletSpeed,
        Math.sin(a) * b.bulletSpeed,
        {
          life: 1.8,
          radius: 0.3,
          damage: b.damage,
          homing: b.homing,
          bounces: b.bounces,
          pierce: b.pierce,
          split: b.split,
          splitDepth: b.split > 0 ? 1 : 0,
          r: 0.3, g: 1.8, b: 2.4, // 청록 네온
        }
      );
    }
    audio.sfx('shoot');
  }

  hurt(engine, audio) {
    this.hp--;
    this.iframeT = 1.4;
    engine.hitStop(0.05);
    engine.shake(0.9);
    engine.flash(0.45);
    engine.aberrate(0.018);
    audio.sfx('hurt');
    if (this.hp <= 0) this.alive = false;
  }

  addGraze() {
    this.ult = Math.min(100, this.ult + 2.2);
  }

  reset() {
    this.x = 0; this.z = 6; this.vx = 0; this.vz = 0;
    this.hp = this.build.maxHp;
    this.iframeT = 0; this.dashT = 0; this.dashCdT = 0;
    this.ult = 0;
    this.alive = true;
    this.group.visible = true;
  }
}
