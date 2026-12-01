// mountain-three.js: three.js prototype of MountainGL (branch threejs-proto, not live).
// Loaded only with team.html?renderer=three. Geometry is NOT rebuilt here: every vertex comes
// from MountainGLRaw.exportCPU(), the same seeded builders the raw-GL renderer uses, so seeds
// and states give identical mountains. This file owns only lighting, shadows, materials, sky,
// camera and the per-frame loop. Same public API as MountainGL.
// URL switches: shadow=0 (off), shade=0..0.9 (shadow strength), px=<megapixels> (pixel budget).
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';

function factory(raw) {
  const q = new URLSearchParams(location.search);
  const QUALITY = {
    shadows: q.get('shadow') !== '0',
    shadowStrength: q.has('shade') ? Math.max(0, Math.min(0.9, Number(q.get('shade')) || 0)) : 0.44,
    pixelBudget: q.has('px') ? Number(q.get('px')) * 1e6 : 2.6e6,
  };
  const ART = { grain: 0.06, band: 0.25, ink: 0.22 };
  let canvas = null, renderer = null, scene = null, camera = null, sun = null, hemi = null;
  let state = null, yaw = 0.3, lastFrame = null, propsKey = null, tweenActive = false;
  let data = null, hits = [], nameText = null, nameTex = null;
  const groups = { terrain: null, trees: null, props: null, chairs: null, fx: null };
  let skyTex = null, skyKey = null, snowPts = null, partPts = null;
  const fps = { value: 0, frames: 0, t0: performance.now() };
  let counts = {};

  // sRGB vertex colour (what the raw shader treats as display colour) -> linear for three
  function linCol(src) {
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) { const c = Math.min(1, Math.max(0, src[i])); out[i] = c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4); }
    return out;
  }

  // shader patch helper (pattern from Sunspark's shader-patches.js): refuse unless the anchor
  // appears exactly once, so a three upgrade fails loudly instead of silently dropping the look
  function patch(src, anchor, add, after = true) {
    const n = src.split(anchor).length - 1;
    if (n !== 1) { console.warn('mountain-three: patch anchor found ' + n + 'x: ' + anchor); return src; }
    return src.replace(anchor, after ? anchor + '\n' + add : add + '\n' + anchor);
  }
  // Paper-grain diorama look on a Lambert base: soft toon band on the sun term, world-space
  // paper grain, cavity darkening near the base, cool shade tint, and (terrain only) the
  // corduroy/sky-occlusion channel that terrainEffects() bakes per vertex.
  function paperMaterial(opt = {}) {
    // raw GL never enables face culling and the builders mix windings, so every surface is two-sided
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, shadowSide: THREE.FrontSide });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uGrain = { value: ART.grain };
      sh.uniforms.uBand = { value: ART.band };
      sh.vertexShader = patch(sh.vertexShader, '#include <common>', 'varying vec3 vWPos;' + (opt.fx ? 'attribute vec3 fx; varying vec3 vFx;' : ''));
      sh.vertexShader = patch(sh.vertexShader, '#include <worldpos_vertex>',
        'vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;' + (opt.fx ? 'vFx = fx;' : ''));
      sh.fragmentShader = patch(sh.fragmentShader, '#include <common>',
        'varying vec3 vWPos; uniform float uGrain; uniform float uBand;' + (opt.fx ? 'varying vec3 vFx;' : '') +
        'float pg(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}');
      sh.fragmentShader = patch(sh.fragmentShader, '#include <color_fragment>',
        'float grn = pg(floor(vWPos.xz*90.0)+floor(vWPos.y*90.0));' +
        'diffuseColor.rgb *= 1.0 - uGrain*0.5 + grn*uGrain;' +
        'diffuseColor.rgb *= 1.0 - clamp((1.0 - smoothstep(0.02,0.72,vWPos.y))*0.10, 0.0, 0.3);' +
        (opt.fx ? 'float rk = 1.0 - smoothstep(0.10, 0.45, min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b))); diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.35, 1.22, 1.08) + vec3(0.035, 0.022, 0.010), rk * 0.8);' + 'float cord = sin(vFx.y*155.0); diffuseColor.rgb *= (1.0 - 0.30*vFx.z) * (1.0 + cord*0.04*vFx.x);' : ''));
      // raw GL lights both faces with the stored normal (no back-face flip); match it
      sh.fragmentShader = patch(sh.fragmentShader, '#include <normal_fragment_begin>', 'normal = normalize(vNormal);');
      // toon band: quantise the direct (sun) irradiance halfway toward 4 steps
      sh.fragmentShader = patch(sh.fragmentShader, '#include <lights_fragment_end>',
        'vec3 dI = reflectedLight.directDiffuse; float dl = max(max(dI.r,dI.g),dI.b);' +
        'if (dl > 1e-4) { float bl = floor(dl*4.0/' + (1.2).toFixed(2) + '+0.5)*' + (1.2).toFixed(2) + '/4.0; reflectedLight.directDiffuse = dI * mix(1.0, bl/dl, uBand); }' +
        'reflectedLight.indirectDiffuse *= mix(vec3(0.90,0.93,1.0), vec3(1.0), clamp(dl,0.0,1.0));');
    };
    m.customProgramCacheKey = () => 'paper' + (opt.fx ? 'fx' : '');
    return m;
  }
  const MAT = {};
  function mats() {
    if (MAT.paper) return MAT;
    MAT.paper = paperMaterial();
    MAT.terrain = paperMaterial({ fx: true });
    MAT.unlit = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    MAT.glow = new THREE.MeshBasicMaterial({ vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, side: THREE.DoubleSide });
    MAT.ribbon = paperMaterial(); MAT.ribbon.polygonOffset = true; MAT.ribbon.polygonOffsetFactor = -1; MAT.ribbon.polygonOffsetUnits = -1;
    return MAT;
  }

  function geomFromBuf(buf, unlit) {
    if (!buf || !buf.count) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(buf.pos, 3));
    if (!unlit && buf.nrm && buf.nrm.length === buf.pos.length) g.setAttribute('normal', new THREE.BufferAttribute(buf.nrm, 3));
    g.setAttribute('color', new THREE.BufferAttribute(linCol(buf.col), 3));
    return g;
  }
  function meshFrom(buf, mat, cast = true, recv = true, unlit = false) {
    const g = geomFromBuf(buf, unlit); if (!g) return null;
    const m = new THREE.Mesh(g, mat); m.castShadow = cast; m.receiveShadow = recv; m.frustumCulled = false;
    return m;
  }
  function disposeGroup(gr) {
    if (!gr) return;
    gr.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    scene.remove(gr);
  }

  function buildTerrain() {
    disposeGroup(groups.terrain);
    const tg = data.tg, g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(tg.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(tg.nrm, 3));
    g.setAttribute('color', new THREE.BufferAttribute(linCol(data.terrCol), 3));
    g.setAttribute('fx', new THREE.BufferAttribute(data.terrFx, 3));
    g.setIndex(new THREE.BufferAttribute(tg.idx, 1));
    const m = new THREE.Mesh(g, mats().terrain); m.receiveShadow = true; m.castShadow = true; m.frustumCulled = false;
    groups.terrain = new THREE.Group(); groups.terrain.add(m); scene.add(groups.terrain);
  }
  function buildTrees() {
    disposeGroup(groups.trees);
    groups.trees = new THREE.Group();
    ['small', 'med', 'big'].forEach(k => { const m = meshFrom(data.trees[k], mats().paper); if (m) groups.trees.add(m); });
    scene.add(groups.trees);
  }
  function buildProps() {
    disposeGroup(groups.props);
    const p = data.props, M = mats(), gr = new THREE.Group();
    const add = (m) => { if (m) gr.add(m); };
    add(meshFrom(p.skirt, M.paper, false, false));
    ['landmarks', 'towers', 'cable', 'gondolas', 'lodge', 'village', 'crew', 'guns', 'flags', 'gate', 'stage', 'markers', 'barriers']
      .forEach(k => add(meshFrom(p[k], M.paper)));
    add(meshFrom(p.ribbons, M.ribbon, false, true));
    const dusk = isDusk();
    const w = meshFrom(p.windows, M.unlit, false, false, true);
    if (w) { if (dusk) w.material = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(1.4, 1.4, 1.4), side: THREE.DoubleSide }); add(w); }
    if (dusk && p.glowDiscs && p.glowDiscs.count) add(meshFrom(p.glowDiscs, M.glow, false, false, true));
    if (p.signs && p.signs.count && state.name) {
      if (nameText !== state.name) {
        if (nameTex) nameTex.dispose();
        nameTex = new THREE.CanvasTexture(raw.makeNameCanvas(state.name)); nameTex.colorSpace = THREE.SRGBColorSpace; nameText = state.name;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p.signs.pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(p.signs.uv, 2));
      const s = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: nameTex, side: THREE.DoubleSide })); s.frustumCulled = false; add(s);
    }
    groups.props = gr; scene.add(gr);
  }
  function buildChairs() {
    disposeGroup(groups.chairs);
    const gr = new THREE.Group(), M = mats();
    [data.chairs.chairs, data.chairs.skiers].forEach(b => { const m = meshFrom(b, M.paper); if (m) gr.add(m); });
    groups.chairs = gr; scene.add(gr);
  }
  function isDusk() { return ((state.season || 0) >= 4 && (state.built.lodging || 0) >= 18); }

  function weather() {
    const P = data.PAL, c3 = a => [a[0] / 255, a[1] / 255, a[2] / 255];
    const skyTop = state.snow === 'powder' ? [0.64, 0.65, 0.68] : c3(P.skyTop);
    const skyHor = state.snow === 'drought' ? [0.86, 0.74, 0.56] : (state.snow === 'powder' ? [0.84, 0.84, 0.84] : c3(P.skyHor));
    const fogStart = state.snow === 'drought' ? 4.0 : (state.snow === 'powder' ? 6.0 : 11.0);
    const fogRange = state.snow === 'drought' ? 14.0 : (state.snow === 'powder' ? 28.0 : 30.0);
    return { skyTop, skyHor, fogStart, fogRange };
  }
  // sky: painted once per weather into a canvas (gradient, side cumulus, paper grain)
  function paintSky(w) {
    const key = w.skyTop.join() + w.skyHor.join() + canvas.width + 'x' + canvas.height;
    if (key === skyKey) return; skyKey = key;
    const W = 512, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d'), rgb = a => 'rgb(' + a.map(v => Math.round(v * 255)).join(',') + ')';
    const deep = w.skyHor.map((v, i) => v + (w.skyTop[i] - v) * 0.7);
    const gr = x.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, rgb(w.skyTop)); gr.addColorStop(0.42, rgb(w.skyHor.map((v,i)=>Math.min(1,v+[0.04,0.025,0][i])))); gr.addColorStop(1, rgb(deep));
    x.fillStyle = gr; x.fillRect(0, 0, W, H);
    // soft sun glow upper-right of centre
    const sg = x.createRadialGradient(W * 0.62, H * 0.18, 0, W * 0.62, H * 0.18, W * 0.45);
    sg.addColorStop(0, 'rgba(255,235,200,0.35)'); sg.addColorStop(1, 'rgba(255,235,200,0)');
    x.fillStyle = sg; x.fillRect(0, 0, W, H);
    if (state.snow !== 'powder') { // cream cumulus low at the sides, centre column clear
      const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
      for (let side of [0.12, 0.88]) for (let i = 0; i < 9; i++) {
        const cx = W * (side + (rnd() - 0.5) * 0.22), cy = H * (0.58 + rnd() * 0.16), r = W * (0.04 + rnd() * 0.05);
        const cg = x.createRadialGradient(cx, cy - r * 0.3, 0, cx, cy, r);
        cg.addColorStop(0, 'rgba(244,236,216,0.85)'); cg.addColorStop(0.7, 'rgba(225,222,210,0.55)'); cg.addColorStop(1, 'rgba(225,222,210,0)');
        x.fillStyle = cg; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill();
      }
    }
    const id = x.getImageData(0, 0, W, H), d = id.data; // paper grain
    for (let i = 0; i < d.length; i += 4) { const g = (Math.random() - 0.5) * 255 * 0.05; d[i] += g; d[i + 1] += g; d[i + 2] += g; }
    x.putImageData(id, 0, 0);
    if (skyTex) skyTex.dispose();
    skyTex = new THREE.CanvasTexture(c); skyTex.colorSpace = THREE.SRGBColorSpace;
    scene.background = skyTex;
  }

  function onStateChanged(now) {
    data = raw.exportCPU(state, now, true);
    hits = data.hits;
    if (!groups.terrain || data.newTerrain) buildTerrain();
    else {
      const g = groups.terrain.children[0].geometry;
      g.setAttribute('color', new THREE.BufferAttribute(linCol(data.terrCol), 3));
      g.setAttribute('fx', new THREE.BufferAttribute(data.terrFx, 3));
    }
    if (!groups.trees || data.newTrees || data.newTerrain) buildTrees();
    buildProps();
    tweenActive = data.tweenActive;
    if (renderer) renderer.shadowMap.needsUpdate = true;
  }
  function sig(s) { return JSON.stringify([s.seed, s.seat, s.snow, s.cap, s.staff, s._util, s._reachHi, s.lodgeBuilt, s.built, s.bets, s.pendingHire || 0, s.dayPrice, s.name || '', s.season || 0]); }

  function init(c) {
    canvas = c;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    } catch (e) { console.error('mountain-three: WebGL unavailable', e); renderer = null; return; }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = QUALITY.shadows;
    renderer.shadowMap.type = THREE.PCFShadowMap; // PCF honours shadow.radius; PCFSoft ignores it
    renderer.shadowMap.autoUpdate = false; // the world is static under a turning camera: redraw the map on change only
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(0.85 * 180 / Math.PI, 1, 0.1, 50);
    hemi = new THREE.HemisphereLight(new THREE.Color(0.64, 0.75, 0.80), new THREE.Color(0.62, 0.56, 0.48), 1.5);
    scene.add(hemi);
    sun = new THREE.DirectionalLight(new THREE.Color(1.0, 0.95, 0.86), 2.4);
    sun.castShadow = QUALITY.shadows;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.02; sun.shadow.radius = 7; sun.shadow.blurSamples = 16;
    sun.shadow.intensity = QUALITY.shadowStrength;
    const sc = sun.shadow.camera; sc.left = -6.5; sc.right = 6.5; sc.top = 6.5; sc.bottom = -6.5; sc.near = 1; sc.far = 40;
    scene.add(sun); scene.add(sun.target);
  }
  function setState(s) {
    const changed = !state || sig(s) !== sig(state);
    state = s;
    if (changed && scene) { propsKey = null; }
  }
  function setYaw(y) { yaw = y; }
  function getYaw() { return yaw; }
  function setReveal(d) { raw.setRevealCPU(d); }
  function setArt(o) { o = o || {}; for (const k in o) if (k in ART) ART[k] = o[k]; propsKey = null; }

  function draw(now, dtOverride) {
    const dt = dtOverride !== undefined ? dtOverride : (lastFrame == null ? 0.016 : Math.min(0.05, (now - lastFrame) / 1000));
    lastFrame = now;
    if (!renderer || !state) return;
    const s = sig(state);
    if (s !== propsKey || tweenActive) { propsKey = s; onStateChanged(now); }
    else data = Object.assign(data, { chairs: raw.exportCPU(state, now, false).chairs });
    buildChairs();
    const w = weather();
    paintSky(w);
    const aspF = Math.min(canvas.clientWidth, window.innerWidth) / Math.max(1, Math.min(canvas.clientHeight, window.innerHeight));
    const fogPush = aspF < 0.9 ? (Math.min(1.4, Math.pow(0.9 / aspF, 0.5)) - 1) * 11 : 0; // the portrait camera sits further out
    scene.fog = new THREE.Fog(new THREE.Color().setRGB(...w.skyHor, THREE.SRGBColorSpace), w.fogStart + fogPush, w.fogStart + fogPush + w.fogRange / 0.72);
    const dusk = isDusk();
    sun.color.setRGB(...(dusk ? [0.90, 0.80, 0.70] : [1.0, 0.95, 0.86]));
    hemi.color.setRGB(...(state.snow === 'drought' ? [0.80, 0.76, 0.70] : [0.64, 0.75, 0.80]));
    const SD = data.SUN_DIR;
    sun.position.set(SD[0] * 15, SD[1] * 15, SD[2] * 15); sun.target.position.set(0, 0, 0);
    // portrait phones: back the camera off so the island spans the width instead of cropping
    const asp = Math.min(canvas.clientWidth, window.innerWidth) / Math.max(1, Math.min(canvas.clientHeight, window.innerHeight)), port = asp < 0.9 ? Math.min(1.4, Math.pow(0.9 / asp, 0.5)) : 1;
    const eyeDist = 11.0 * port, eyeH = 3.5 * port, tgtY = 1.75 - (port > 1 ? 0.25 : 0);
    camera.position.set(Math.cos(yaw) * eyeDist, eyeH, Math.sin(yaw) * eyeDist);
    camera.lookAt(0, tgtY, 0);
    camera.aspect = canvas.width / canvas.height; camera.updateProjectionMatrix();
    stepFx(dt, w);
    renderer.render(scene, camera);
    renderer.shadowMap.needsUpdate = false;
    const mc = (typeof mtnCounts === 'function') ? mtnCounts(state) : {};
    const R = data.R, vpY = (p) => { const v = new THREE.Vector3(...p).project(camera); return Math.round((1 - v.y) / 2 * 1000) / 1000; };
    counts = { runsDrawn: mc.runs, towersDrawn: mc.towers, crewDrawn: mc.crew, closedRuns: mc.closed, villageDrawn: mc.village,
      billboardsDrawn: mc.billboards, ghostsDrawn: mc.ghosts, summitLodge: !!mc.summitLodge, nightLights: !!mc.nightLights,
      treesDrawn: data.trees.placed, drawCalls: renderer.info.render.calls,
      summitFrac: vpY(data.tg.summit), rimFrac: vpY([Math.cos(yaw) * R, 0, Math.sin(yaw) * R]) };
    yaw += 0.15 * dt;
  }
  // chimney smoke / steam / gun plumes (raw.stepParticles) and powder-day snowfall
  function stepFx(dt, w) {
    if (groups.fx) disposeGroup(groups.fx);
    groups.fx = new THREE.Group();
    const pb = raw.stepParticles(dt, w.skyHor);
    if (pb) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pb.pos.slice(), 3));
      g.setAttribute('color', new THREE.BufferAttribute(linCol(pb.col), 3));
      groups.fx.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 3.0 * (window.devicePixelRatio || 1), sizeAttenuation: false, vertexColors: true })));
    }
    if (state.snow === 'powder') {
      if (!snowPts) { const n = 260, a = new Float32Array(n * 3), R = data.R;
        for (let i = 0; i < n; i++) { a[i * 3] = (Math.random() - 0.5) * R * 2; a[i * 3 + 1] = Math.random() * 3.5; a[i * 3 + 2] = (Math.random() - 0.5) * R * 2; }
        snowPts = a; }
      for (let i = 0; i < snowPts.length / 3; i++) { snowPts[i * 3 + 1] -= dt * 0.6; if (snowPts[i * 3 + 1] < 0) snowPts[i * 3 + 1] = 3.5; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(snowPts.slice(), 3));
      groups.fx.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 2.5, sizeAttenuation: false, color: 0xf2f7ff, transparent: true, opacity: 0.85 })));
    }
    scene.add(groups.fx);
  }

  function render(nowMs) {
    if (!canvas || !renderer) return;
    const dpr0 = window.devicePixelRatio || 1, cw = canvas.clientWidth, ch = canvas.clientHeight;
    const dpr = Math.min(dpr0, Math.sqrt(QUALITY.pixelBudget / Math.max(1, cw * ch))); // pixel budget cap
    const W = Math.round(cw * dpr), H = Math.round(ch * dpr);
    if (canvas.width !== W || canvas.height !== H) renderer.setSize(W, H, false);
    draw(nowMs);
    fps.frames++;
    if (nowMs - fps.t0 > 1000) { fps.value = Math.round(fps.frames * 1000 / (nowMs - fps.t0)); fps.frames = 0; fps.t0 = nowMs; }
  }
  function selfTest() {
    if (state) draw(performance.now(), 0.016);
    const c = counts;
    return { runsDrawn: c.runsDrawn || 0, towersDrawn: c.towersDrawn || 0, crewDrawn: c.crewDrawn || 0, closedRuns: c.closedRuns || 0,
      villageDrawn: c.villageDrawn || 0, billboardsDrawn: c.billboardsDrawn || 0, ghostsDrawn: c.ghostsDrawn || 0,
      treesDrawn: Math.round(c.treesDrawn || 0), summitLodge: !!c.summitLodge, nightLights: !!c.nightLights,
      drawCalls: c.drawCalls || 0, fps: fps.value, summitFrac: c.summitFrac || 0, rimFrac: c.rimFrac || 0,
      shadows: QUALITY.shadows, depthTex: true, shadowRendered: QUALITY.shadows, glError: renderer ? renderer.getContext().getError() : -1,
      renderer: 'three r' + THREE.REVISION };
  }
  function quality() { return QUALITY; }
  function hitTest(px, py) {
    if (!camera || !canvas) return null;
    const cw = canvas.clientWidth, ch = canvas.clientHeight; let best = null, bestD = 1e9;
    const v = new THREE.Vector3();
    for (const h of hits) {
      v.set(h.x, h.y, h.z).applyMatrix4(camera.matrixWorldInverse);
      const depth = -v.z; if (depth <= 0) continue;
      v.set(h.x, h.y, h.z).project(camera);
      const sx = (v.x * 0.5 + 0.5) * cw, sy = (1 - (v.y * 0.5 + 0.5)) * ch, rad = h.r / depth * cw * 0.6;
      const d = Math.hypot(sx - px, sy - py) - rad;
      if (d < bestD && d < 14) { bestD = d; best = { label: h.label, x: sx, y: sy }; }
    }
    return best;
  }
  window.fpsCounter = fps; window.__mtnThree = { groups, get scene(){ return scene; } };
  return { init, setState, setYaw, getYaw, render, selfTest, quality, hitTest, setReveal, setArt };
}
window.__mtnThreeReady(factory);
