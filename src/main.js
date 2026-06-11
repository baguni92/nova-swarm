// ============================================================================
// main.js — 부트스트랩 & 게임 루프.
//
// Engine / BulletManager / Player / Enemies / RoguelikeSystem / AudioSynth를
// 배선하고, HUD·입력·오버드라이브·게임오버 흐름과 헤드리스 검증 훅(__TEST)을
// 소유한다. 로직 틱은 렌더와 분리되어 있어 시뮬레이션 검증이 가능하다.
// ============================================================================

import * as THREE from 'three';
import { Engine } from './Engine.js';
import { BulletManager } from './BulletManager.js';
import { Player } from './Player.js';
import { Enemies, ParticlePool, ETYPE } from './Enemies.js';
import { RoguelikeSystem, UPGRADES } from './RoguelikeSystem.js';
import { AudioSynth } from './AudioSynth.js';

const engine = new Engine(document.getElementById('app'));
const bullets = new BulletManager(engine.scene);
const player = new Player(engine.scene);
const particles = new ParticlePool(engine.scene);
const enemies = new Enemies(engine.scene, bullets);
const audio = new AudioSynth();

const DEFAULT_BUILD = JSON.stringify(player.build);

// ---------------------------------------------------------------------- HUD
const $ = (id) => document.getElementById(id);
const hud = {
  banner(text) {
    const el = $('banner');
    el.textContent = text;
    el.classList.remove('show');
    void el.offsetWidth; // 애니메이션 재시작
    el.classList.add('show');
  },
  showBossBar(on) {
    $('bossbar-wrap').style.display = on ? 'block' : 'none';
  },
  showChoices(choices, crystals, pick) {
    this._choiceCrystals = crystals;
    const wrap = $('choices');
    wrap.style.display = 'flex';
    wrap.innerHTML = '';
    choices.forEach((c, i) => {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `<div class="card-key">${i + 1}</div><div class="card-name">${c.name}</div><div class="card-desc">${c.text}</div>`;
      card.onclick = () => pick(i);
      wrap.appendChild(card);
    });
  },
  hideChoices() {
    $('choices').style.display = 'none';
    this._choiceCrystals = null;
  },
  addBuildTag(name) {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = name;
    $('build-tags').appendChild(tag);
  },
  clearBuildTags() {
    $('build-tags').innerHTML = '';
  },
};

const roguelike = new RoguelikeSystem({ engine, player, enemies, bullets, audio, hud });

// ------------------------------------------------------------------- 입력
let mouseNdcX = 0, mouseNdcY = 0;
const _aimRay = new THREE.Vector3();

addEventListener('mousemove', (e) => {
  mouseNdcX = (e.clientX / innerWidth) * 2 - 1;
  mouseNdcY = -(e.clientY / innerHeight) * 2 + 1;
  const ch = $('cursor');
  ch.style.left = e.clientX + 'px';
  ch.style.top = e.clientY + 'px';
});

function updateAim() {
  _aimRay.set(mouseNdcX, mouseNdcY, 0.5).unproject(engine.camera).sub(engine.camera.position);
  const t = -engine.camera.position.y / _aimRay.y;
  player.aimX = engine.camera.position.x + _aimRay.x * t;
  player.aimZ = engine.camera.position.z + _aimRay.z * t;
}

addEventListener('keydown', (e) => {
  player.keys.add(e.code);
  if (e.code === 'Space') {
    e.preventDefault();
    if (running && roguelike.phase !== 'gameover') player.tryDash(audio, engine);
  }
  if (running && roguelike.phase === 'choice') {
    if (e.code === 'Digit1') roguelike.pick(0);
    if (e.code === 'Digit2') roguelike.pick(1);
    if (e.code === 'Digit3') roguelike.pick(2);
  }
  if (e.code === 'KeyE') tryUltimate();
});
addEventListener('keyup', (e) => player.keys.delete(e.code));
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('mousedown', (e) => {
  if (e.button === 2) tryUltimate();
});

// ------------------------------------------------------------- 오버드라이브
function tryUltimate() {
  if (!running || player.ult < 100 || !player.alive) return;
  player.ult = 0;
  // 모든 적탄을 점수 파편으로 환원 + 전체 피해
  const eb = bullets.enemy;
  for (let i = 0; i < eb.n; i += 3) {
    particles.burst(eb.px[i], eb.pz[i], 1, 0.4, 1.8, 2.4, 7, 0.4);
  }
  roguelike.score += eb.n * 3;
  eb.clear();
  for (let i = 0; i < enemies.n; i++) enemies.damage(i, 60);
  if (enemies.boss.active) enemies.damageBoss(120);
  engine.hitStop(0.07);
  engine.shake(1.5);
  engine.aberrate(0.026);
  engine.flash(0.35);
  audio.sfx('ult');
}

// ------------------------------------------------------------- 이벤트 배선
enemies.onDeath = (x, z, type, score) => {
  particles.burst(x, z, 14, 2.2, 0.6, 1.2, 11, 0.5);
  roguelike.onKill(score);
  audio.sfx('die');
};

// 적탄 → 플레이어 컨텍스트 (매 프레임 재사용, 할당 없음)
const playerCtx = {
  x: 0, z: 0, hurtR: 0, grazeR: 0, invulnerable: false,
  onHit: () => {
    player.hurt(engine, audio);
    // 피격 시 주변 탄 정리 (재기 기회)
    const eb = bullets.enemy;
    for (let i = 0; i < eb.n; i++) {
      const dx = eb.px[i] - player.x, dz = eb.pz[i] - player.z;
      if (dx * dx + dz * dz < 36) {
        particles.burst(eb.px[i], eb.pz[i], 1, 1, 1, 1, 6, 0.3);
        eb.kill(i); i--;
      }
    }
    roguelike.combo = 0;
    if (!player.alive) onPlayerDeath();
  },
  onGraze: (x, z) => {
    player.addGraze();
    roguelike.onGraze();
    particles.burst(x, z, 1, 0.5, 2.2, 2.6, 4, 0.25);
    audio.sfx('graze');
  },
};

// 아군탄 명중 이펙트
const onHitEffect = (x, z, e) => {
  particles.burst(x, z, 2, 0.3, 1.6, 2.2, 6, 0.22);
};

function onPlayerDeath() {
  particles.burst(player.x, player.z, 90, 0.2, 1.8, 2.4, 16, 1.1);
  engine.shake(1.6);
  engine.hitStop(0.12);
  roguelike.gameOver();
  setTimeout(() => {
    $('go-stats').textContent =
      `도달 웨이브 ${roguelike.wave}\n처치 ${roguelike.kills} · 그레이즈 ${roguelike.grazes}\n최종 점수 ${Math.floor(roguelike.score).toLocaleString()}`;
    $('gameover').style.display = 'flex';
  }, 900);
}

function restart() {
  bullets.clearAll();
  enemies.clear();
  particles.clear();
  Object.assign(player.build, JSON.parse(DEFAULT_BUILD));
  player.reset();
  roguelike.reset();
  hud.clearBuildTags();
  $('gameover').style.display = 'none';
  hud.banner('웨이브 1');
}
$('go-retry').addEventListener('click', restart);

// ------------------------------------------------------------------ 보스 피격
// (보스는 SoA 격자 밖의 단일 개체라 별도 패스)
function collidePlayerBulletsWithBoss() {
  if (!enemies.boss.active) return;
  const p = bullets.player;
  const b = enemies.boss;
  for (let i = 0; i < p.n; i++) {
    const dx = p.px[i] - b.x, dz = p.pz[i] - b.z;
    const rr = b.radius + p.radius[i];
    if (dx * dx + dz * dz < rr * rr) {
      enemies.damageBoss(p.damage[i]);
      particles.burst(p.px[i], p.pz[i], 2, 2.4, 0.4, 0.6, 6, 0.2);
      if (p.pierce[i] > 0) { p.pierce[i]--; continue; }
      p.kill(i); i--;
    }
  }
}

// ------------------------------------------------------------------ 로직 틱
const fireCb = () => player.fire(bullets, audio);

function tick(dt, t) {
  updateAim();
  player.pendingHit = false;
  player.update(dt, fireCb);

  roguelike.update(dt, t);
  enemies.update(dt, player, roguelike.density);
  if (player.pendingHit && !player.invulnerable && player.alive) {
    playerCtx.onHit();
  }

  playerCtx.x = player.x;
  playerCtx.z = player.z;
  playerCtx.hurtR = player.hurtR;
  playerCtx.grazeR = player.build.grazeR;
  playerCtx.invulnerable = player.invulnerable || !player.alive;
  bullets.updateEnemyBullets(dt, playerCtx);
  bullets.updatePlayerBullets(dt, enemies, onHitEffect);
  collidePlayerBulletsWithBoss();
  particles.update(dt);

  audio.setIntensity(Math.min(1, 0.25 + roguelike.wave * 0.06 + bullets.enemy.n / 4000));
}

// ------------------------------------------------------------------ HUD 갱신
function updateHud() {
  // HP 핍
  let pips = '';
  for (let i = 0; i < player.build.maxHp; i++) pips += i < player.hp ? '◆' : '◇';
  $('hp').textContent = pips;
  $('wave-label').textContent = roguelike.phase === 'boss' ? `웨이브 ${roguelike.wave} — 수호자` : `웨이브 ${roguelike.wave}`;
  $('timer-fill').style.width =
    roguelike.phase === 'combat' ? `${(roguelike.waveT / 60) * 100}%` : roguelike.phase === 'boss' ? '100%' : '0%';
  $('score').textContent = Math.floor(roguelike.score).toLocaleString();
  $('combo').textContent = roguelike.combo > 1 ? `×${roguelike.combo}` : '';
  $('ult-fill').style.width = `${player.ult}%`;
  $('ult-wrap').classList.toggle('full', player.ult >= 100);
  $('dash-fill').style.width = `${(1 - player.dashCdT / player.build.dashCooldown) * 100}%`;
  if (enemies.boss.active) {
    $('bossbar-fill').style.width = `${Math.max(0, (enemies.boss.hp / enemies.boss.maxHp) * 100)}%`;
  }
  // 선택 카드 → 결정 위치 투영
  if (hud._choiceCrystals) {
    const cards = $('choices').children;
    hud._choiceCrystals.forEach((c, i) => {
      if (!cards[i]) return;
      _proj.setFromMatrixPosition(c.matrixWorld).project(engine.camera);
      cards[i].style.left = `${(_proj.x * 0.5 + 0.5) * innerWidth}px`;
      cards[i].style.top = `${(-_proj.y * 0.5 + 0.5) * innerHeight - 110}px`;
    });
  }
}
const _proj = new THREE.Vector3();

// ------------------------------------------------------------------ 메인 루프
let running = false;
const clock = new THREE.Clock();
let elapsed = 0;

engine.renderer.setAnimationLoop(() => {
  const realDt = Math.min(clock.getDelta(), 0.05);
  const dt = engine.consumeDt(realDt);
  if (running && dt > 0 && roguelike.phase !== 'gameover') {
    elapsed += dt;
    tick(dt, elapsed);
  }
  engine.follow(player.x, player.z, player.aimX, player.aimZ, realDt);
  bullets.render();
  enemies.render(elapsed);
  if (running) updateHud();
  engine.render(elapsed, realDt);
});

// ------------------------------------------------------------------ 시작 흐름
$('start').addEventListener('click', async () => {
  if (running) return;
  await audio.init();
  $('start').classList.add('hidden');
  running = true;
  hud.banner('웨이브 1');
});

// ------------------------------------------------------------------ 검증 훅
window.__TEST = {
  forceStart: async () => {
    try { await audio.init(); } catch {}
    $('start').classList.add('hidden');
    running = true;
    return true;
  },
  // n발의 적탄을 무작위 산포
  floodBullets: (n) => {
    const eb = bullets.enemy;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 3 + Math.random() * 8;
      eb.spawn((Math.random() - 0.5) * 50, (Math.random() - 0.5) * 50, Math.cos(a) * sp, Math.sin(a) * sp, {
        life: 9999, bounces: 99, r: 2, g: 0.4, b: 1,
      });
    }
    return eb.n;
  },
  // 로직 틱 N프레임의 평균/충돌 시간 측정 (렌더 제외)
  perf: (frames = 120) => {
    let total = 0, collision = 0;
    for (let f = 0; f < frames; f++) {
      const t0 = performance.now();
      tick(1 / 60, elapsed + f / 60);
      total += performance.now() - t0;
      collision += bullets.stats.collisionMs;
    }
    return {
      bullets: bullets.enemy.n + bullets.player.n,
      avgTickMs: +(total / frames).toFixed(3),
      avgCollisionMs: +(collision / frames).toFixed(4),
    };
  },
  // 풀 누수 검사: 스폰/소멸 사이클 후 카운트와 버퍼 길이 불변 확인
  leakTest: (cycles = 50) => {
    const capB = bullets.enemy.px.length, capP = bullets.player.px.length;
    for (let c = 0; c < cycles; c++) {
      window.__TEST.floodBullets(3000);
      bullets.enemy.clear();
      for (let i = 0; i < 200; i++) bullets.player.spawn(0, 0, 10, 0, {});
      bullets.player.clear();
    }
    return {
      ok: bullets.enemy.n === 0 && bullets.player.n === 0 &&
        bullets.enemy.px.length === capB && bullets.player.px.length === capP,
      enemyN: bullets.enemy.n, playerN: bullets.player.n,
    };
  },
  applyUpgrade: (id, times = 1) => {
    const def = UPGRADES.find((u) => u.id === id);
    if (!def) return false;
    for (let k = 0; k < times; k++) def.apply(player.build, def.roll(() => 0.5), player);
    return { ...player.build };
  },
  // 시너지 검증: 관통+유도+분열 탄이 명중 시 자식 탄을 만드는지
  synergyTest: () => {
    bullets.clearAll();
    enemies.clear();
    window.__TEST.applyUpgrade('split');
    window.__TEST.applyUpgrade('homing');
    window.__TEST.applyUpgrade('bounce');
    const e = enemies.spawn(ETYPE.TURRET, 5, 0, 50); // 단단한 표적
    player.x = 0; player.z = 0; player.aimX = 10; player.aimZ = 0;
    player.fire(bullets, audio);
    const before = bullets.player.n;
    const flags = {
      homing: bullets.player.homing[0],
      bounces: bullets.player.bounces[0],
      split: bullets.player.split[0],
      splitDepth: bullets.player.splitDepth[0],
    };
    // 명중할 때까지 시뮬레이트
    for (let f = 0; f < 90; f++) {
      bullets.updatePlayerBullets(1 / 60, enemies, () => {});
    }
    return { before, after: bullets.player.n, flags, enemyHp: enemies.hp[e] };
  },
  spawnEnemies: (n, type = 0) => {
    for (let i = 0; i < n; i++) {
      enemies.spawn(type, (Math.random() - 0.5) * 40, (Math.random() - 0.5) * 40, 1);
    }
    return enemies.n;
  },
  spawnBoss: () => { enemies.spawnBoss(1); return enemies.boss.active; },
  state: () => ({
    wave: roguelike.wave, phase: roguelike.phase, score: Math.floor(roguelike.score),
    hp: player.hp, ult: +player.ult.toFixed(1),
    enemyBullets: bullets.enemy.n, playerBullets: bullets.player.n,
    enemies: enemies.n, particles: particles.n,
  }),
  pick: (i) => roguelike.pick(i),
  endWave: () => { roguelike.waveT = 0.01; },
  tick: (dt, steps = 1) => { for (let i = 0; i < steps; i++) { elapsed += dt; tick(dt, elapsed); } },
  restart,
  engine, player, bullets, enemies, roguelike,
};
