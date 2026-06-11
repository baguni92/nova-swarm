// ============================================================================
// Engine.js — 렌더링 코어.
//
// UnrealBloomPass(네온 발광) → 색수차+비네트+플래시 최종 패스. 화면 흔들림은
// 카메라 오프셋, 히트스톱은 timeScale 곱으로 처리한다. 아레나(그리드 바닥,
// 경계 프레임, 별 배경)도 여기서 만든다 — 전부 수학으로.
// ============================================================================

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ARENA_HALF } from './BulletManager.js';

const FinalShader = {
  uniforms: {
    tDiffuse: { value: null },
    uCA: { value: 0 }, // 색수차 강도 (대시/폭발 시 스파이크)
    uFlash: { value: 0 }, // 피격 적색 플래시
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uCA;
    uniform float uFlash;
    uniform float uTime;
    varying vec2 vUv;
    void main(){
      vec2 d = (vUv - 0.5);
      float r2 = dot(d, d);
      vec2 off = d * (uCA * (0.5 + r2 * 2.0));
      float cr = texture2D(tDiffuse, vUv + off).r;
      vec2 gb = vec2(texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
      vec3 col = vec3(cr, gb.x, gb.y);
      // 비네트
      col *= 1.0 - r2 * 0.55;
      // 피격 플래시
      col = mix(col, vec3(1.0, 0.08, 0.12), uFlash * 0.5);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export class Engine {
  constructor(container) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x020208);

    const W = () => Math.max(innerWidth, 2);
    const H = () => Math.max(innerHeight, 2);
    this._W = W; this._H = H;

    this.camera = new THREE.PerspectiveCamera(55, W() / H(), 0.1, 200);
    this.camera.position.set(0, 30, 12);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.setSize(W(), H());
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(W(), H()), 1.15, 0.55, 0.22);
    this.composer.addPass(this.bloom);
    this.finalPass = new ShaderPass(FinalShader);
    this.composer.addPass(this.finalPass);
    this.composer.addPass(new OutputPass());

    // --- 연출 상태 ---
    this.timeScale = 1; // 슬로모(업그레이드 선택 등)
    this._hitStopT = 0; // 히트스톱 잔여 (실시간 초)
    this._shake = 0;
    this._ca = 0;
    this._flash = 0;
    this._camTarget = new THREE.Vector3();
    this._camPos = new THREE.Vector3(0, 0, 0);

    this._buildArena();

    addEventListener('resize', () => this.resize());
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.resize()).observe(container);
  }

  _buildArena() {
    const B = ARENA_HALF;
    // 네온 그리드 바닥 — 셰이더 한 장.
    const gridMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vP;
        void main(){
          vec2 g = abs(fract(vP * 0.25) - 0.5);
          float line = smoothstep(0.49, 0.5, max(g.x, g.y));
          float d = length(vP) / ${(B * 1.9).toFixed(1)};
          float fade = 1.0 - smoothstep(0.5, 1.0, d);
          float pulse = 0.75 + 0.25 * sin(uTime * 2.2 - d * 6.0);
          vec3 col = vec3(0.05, 0.22, 0.38) * line * fade * pulse;
          col += vec3(0.01, 0.02, 0.05) * fade;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const grid = new THREE.Mesh(new THREE.PlaneGeometry(B * 4, B * 4), gridMat);
    grid.rotation.x = -Math.PI / 2;
    grid.position.y = -0.02;
    this.scene.add(grid);
    this._gridMat = gridMat;

    // 경계 프레임 — 발광 라인.
    const edges = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-B, 0.3, -B), new THREE.Vector3(B, 0.3, -B),
      new THREE.Vector3(B, 0.3, -B), new THREE.Vector3(B, 0.3, B),
      new THREE.Vector3(B, 0.3, B), new THREE.Vector3(-B, 0.3, B),
      new THREE.Vector3(-B, 0.3, B), new THREE.Vector3(-B, 0.3, -B),
    ]);
    const frame = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: new THREE.Color(0.1, 0.9, 1.4), toneMapped: false })
    );
    this.scene.add(frame);

    // 별 배경 — 정적 Points.
    const starCount = 700;
    const pos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 240;
      pos[i * 3 + 1] = -20 - Math.random() * 40;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 240;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0x334455, size: 0.4, sizeAttenuation: true })));
  }

  // --- 연출 트리거 -----------------------------------------------------------
  hitStop(seconds = 0.05) {
    this._hitStopT = Math.max(this._hitStopT, seconds);
  }
  shake(amount) {
    this._shake = Math.min(1.6, this._shake + amount);
  }
  aberrate(amount) {
    this._ca = Math.min(0.03, this._ca + amount);
  }
  flash(amount = 0.6) {
    this._flash = Math.max(this._flash, amount);
  }

  // 실제 게임 dt 계산: 히트스톱이 실시간을 갉아먹는다.
  consumeDt(realDt) {
    if (this._hitStopT > 0) {
      this._hitStopT -= realDt;
      return 0;
    }
    return realDt * this.timeScale;
  }

  // 카메라가 (목표점)을 부드럽게 추적 + 흔들림.
  follow(tx, tz, aimX, aimZ, realDt) {
    this._camTarget.set(tx + (aimX - tx) * 0.16, 0, tz + (aimZ - tz) * 0.16);
    const k = 1 - Math.exp(-6 * realDt);
    this._camPos.lerp(this._camTarget, k);
    const sh = this._shake;
    const ox = (Math.random() - 0.5) * sh, oz = (Math.random() - 0.5) * sh;
    this.camera.position.set(this._camPos.x + ox, 30, this._camPos.z + 12 + oz);
    this.camera.lookAt(this._camPos.x + ox * 0.5, 0, this._camPos.z + oz * 0.5);
  }

  resize() {
    const w = this._W(), h = this._H();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  }

  render(t, realDt) {
    // 연출 감쇠 (실시간 기준 — 히트스톱 중에도 줄어든다)
    this._shake = Math.max(0, this._shake - realDt * 4.5);
    this._ca = Math.max(0, this._ca - realDt * 0.05);
    this._flash = Math.max(0, this._flash - realDt * 2.5);
    this.finalPass.uniforms.uCA.value = this._ca;
    this.finalPass.uniforms.uFlash.value = this._flash;
    this.finalPass.uniforms.uTime.value = t;
    this._gridMat.uniforms.uTime.value = t;
    this.composer.render();
  }
}
