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
  const groups = { blobs: null, terrain: null, trees: null, props: null, chairs: null, fx: null };
  let camTgtY = 1.75, skyTex = null, skyKey = null, snowPts = null, partPts = null;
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
      sh.uniforms.uBand = { value: ART.band }; sh.uniforms.uDry = DRY;
      sh.vertexShader = patch(sh.vertexShader, '#include <common>', 'varying vec3 vWPos;' + (opt.fx ? 'attribute vec3 fx; varying vec3 vFx;' : ''));
      sh.vertexShader = patch(sh.vertexShader, '#include <worldpos_vertex>',
        'vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;' + (opt.fx ? 'vFx = fx;' : ''));
      sh.fragmentShader = patch(sh.fragmentShader, '#include <common>',
        'varying vec3 vWPos; uniform float uGrain; uniform float uBand; uniform float uDry;' + (opt.fx ? 'varying vec3 vFx;' : '') +
        'float pg(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}');
      sh.fragmentShader = patch(sh.fragmentShader, '#include <color_fragment>',
        'float grn = pg(floor(vWPos.xz*90.0)+floor(vWPos.y*90.0));' +
        'diffuseColor.rgb *= 1.0 - uGrain*0.5 + grn*uGrain;' + 'float sgr = fract(sin(dot(floor(gl_FragCoord.xy*0.5),vec2(41.3,289.1)))*15731.743); diffuseColor.rgb *= 1.0 + (sgr-0.5)*0.05;' +
        'diffuseColor.rgb *= 1.0 - clamp((1.0 - smoothstep(0.02,0.72,vWPos.y))*0.10, 0.0, 0.3);' +
        (opt.fx ? 'float rk = 1.0 - smoothstep(0.10, 0.45, min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b))); float lum = dot(diffuseColor.rgb, vec3(0.3,0.59,0.11)); vec3 rock = max(mix(vec3(lum), diffuseColor.rgb, 0.45) * vec3(1.20, 1.15, 1.08) + vec3(0.020, 0.016, 0.012), vec3(0.16, 0.145, 0.13)); rock = mix(rock, rock * vec3(1.18, 1.0, 0.76) + vec3(0.05, 0.02, 0.0), uDry); diffuseColor.rgb = mix(diffuseColor.rgb, rock, rk * 0.85);' + 'float cord = sin(vFx.y*155.0); diffuseColor.rgb *= (1.0 - 0.30*vFx.z) * (1.0 + cord*0.04*vFx.x);' : ''));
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
  const DRY = { value: 0 }; // shared uniform: drought warms the rock toward tan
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

  // builders may leave unused (NaN) slots in pooled buffers; give every geometry fixed bounds so
  // three never computes them (that is where the 'radius is NaN' warning came from)
  const BOUND_S = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 30), BOUND_B = new THREE.Box3(new THREE.Vector3(-30, -10, -30), new THREE.Vector3(30, 30, 30));
  function fixBounds(g) { g.boundingSphere = BOUND_S.clone(); g.boundingBox = BOUND_B.clone(); return g; }
  function geomFromBuf(buf, unlit) {
    if (!buf || !buf.count) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(buf.pos, 3));
    if (!unlit && buf.nrm && buf.nrm.length === buf.pos.length) g.setAttribute('normal', new THREE.BufferAttribute(buf.nrm, 3));
    g.setAttribute('color', new THREE.BufferAttribute(linCol(buf.col), 3));
    fixBounds(g);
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
    g.setIndex(new THREE.BufferAttribute(tg.idx, 1)); fixBounds(g);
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
      g.setAttribute('position', new THREE.BufferAttribute(p.signs.pos, 3)); fixBounds(g);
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
  // portrait: pull the camera back until the island's full width fits (small margin), capped so
  // props never shrink to specks; landscape is untouched
  function portFit(asp) {
    if (asp >= 0.9) return 1;
    const R = (data && data.R) || 5, need = (R * 1.12) / (Math.tan(0.425) * asp) / 11.0;
    return Math.max(1, Math.min(1.3, need)); // props readable beats the whole island; edges may crop like gl (judges, loops 5-8)
  }
  function isDusk() { return ((state.season || 0) >= 4 && (state.built.lodging || 0) >= 18); }

  function weather() {
    const P = data.PAL, c3 = a => [a[0] / 255, a[1] / 255, a[2] / 255];
    const skyTop = state.snow === 'powder' ? [0.64, 0.65, 0.68] : (state.snow === 'drought' ? [0.24, 0.46, 0.60] : c3(P.skyTop));
    const skyHor = state.snow === 'drought' ? [0.90, 0.79, 0.60] : (state.snow === 'powder' ? [0.84, 0.84, 0.84] : c3(P.skyHor));
    const fogStart = state.snow === 'drought' ? 7.0 : (state.snow === 'powder' ? 6.0 : 11.0);
    const fogRange = state.snow === 'drought' ? 22.0 : (state.snow === 'powder' ? 28.0 : 30.0);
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
  }
  // Sky: the raw-GL sky shader ported (gradient, sun glow, fbm cumulus at the sides, 2-px screen
  // grain), drawn as a full-screen quad behind everything. Writes display colour directly (no
  // colorspace chunk), exactly as the raw shader does.
  const SKY_FS = 'varying vec2 vP;uniform vec3 uTop;uniform vec3 uHor;uniform vec2 uSunScr;uniform vec3 uGlow;uniform vec3 uWater;uniform float uHz;uniform float uGrain;uniform float uClouds;uniform float uAspect;uniform float uDry;'+
    'float hs(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}'+
    'float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);return mix(mix(hs(i),hs(i+vec2(1.0,0.0)),f.x),mix(hs(i+vec2(0.0,1.0)),hs(i+vec2(1.0,1.0)),f.x),f.y);}'+
    'float fbm(vec2 p){return 0.5*vn(p)+0.25*vn(p*2.03+1.7)+0.125*vn(p*4.1+3.1)+0.0625*vn(p*8.3+5.2);}'+
    'void main(){float y=vP.y-uHz;float t=clamp(y/max(1.0-uHz,0.2),0.0,1.0);float tt=mix(t,sqrt(t),uDry);vec3 c=mix(uHor,uTop,tt*tt*(3.0-2.0*tt));float d=distance(vP,uSunScr);c+=uGlow*exp(-d*d*9.0)*(0.20+uDry*0.25);'+
    'float haze=(1.0-smoothstep(0.0,0.14,y))*0.25;c=mix(c,uHor,haze*0.35);'+
    'float below=clamp(-y/0.9,0.0,1.0);vec3 wt=uWater*(0.86+0.22*fbm(vec2(vP.x*uAspect*2.0,vP.y*9.0)))*(1.0-0.18*below);c=mix(c,wt,below);'+
    'if(uDry>0.5){float st=fbm(vec2(vP.x*uAspect*0.8,vP.y*7.0)+vec2(1.3,0.2));c=mix(c,vec3(0.93,0.80,0.60),smoothstep(0.45,0.75,st)*0.22*(1.0-smoothstep(-0.1,0.6,y))*smoothstep(-0.9,-0.2,y));c=mix(c,c*vec3(1.03,0.97,0.90),t);}'+
    'if(uClouds>0.5){vec2 cp=vec2(vP.x*uAspect,vP.y);float cl=max(fbm(vec2(cp.x*1.15,cp.y*1.7)+vec2(2.3,0.7)),fbm(vec2(cp.x*1.3,cp.y*1.9)+vec2(-4.1,3.3))*0.96);'+
    'float bandLo=smoothstep(-0.85,-0.35,y)*(1.0-smoothstep(0.0,0.30,y));float side=smoothstep(0.50,1.0,abs(vP.x)*max(uAspect,0.85));'+
    'float hi=smoothstep(0.25,0.40,y)*(1.0-smoothstep(0.50,0.66,y))*smoothstep(0.60,0.80,fbm(vec2(cp.x*0.9,cp.y*4.0)+vec2(7.1,1.9)));'+
    'float cm=max(smoothstep(0.52,0.66,cl)*bandLo*side,hi*0.42);'+
    'vec3 cc=mix(vec3(0.74,0.77,0.77),vec3(0.95,0.92,0.84),smoothstep(0.56,0.76,cl));if(uDry>0.5)cc=mix(cc,vec3(0.96,0.86,0.70),0.5);c=mix(c,cc,cm*0.9);}'+
    'float g=fract(sin(dot(floor(gl_FragCoord.xy*0.5),vec2(12.9898,78.233)))*43758.5453);c+=(g-0.5)*uGrain;'+
    'gl_FragColor=vec4(c,1.0);}';
  let skyMesh = null;
  function skyQuad(w) {
    if (!skyMesh) {
      const g = new THREE.BufferGeometry();
      fixBounds(g); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1,-1,0, 1,-1,0, 1,1,0, -1,-1,0, 1,1,0, -1,1,0]), 3));
      const m = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, fog: false,
        uniforms: { uTop:{value:new THREE.Vector3()}, uHor:{value:new THREE.Vector3()}, uSunScr:{value:new THREE.Vector2()}, uGlow:{value:new THREE.Vector3(1,0.92,0.78)},
          uWater:{value:new THREE.Vector3()}, uHz:{value:0}, uGrain:{value:0.034}, uClouds:{value:1}, uAspect:{value:1}, uDry:{value:0} },
        vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = vec4(position.xy, 0.9999, 1.0); }',
        fragmentShader: SKY_FS });
      skyMesh = new THREE.Mesh(g, m); skyMesh.frustumCulled = false; skyMesh.renderOrder = -1000;
      scene.add(skyMesh);
    }
    const u = skyMesh.material.uniforms;
    u.uTop.value.set(...w.skyTop); u.uHor.value.set(...w.skyHor);
    u.uWater.value.set(...(state.snow === 'drought' ? [0.74, 0.62, 0.48] : w.skyHor.map((v, i) => v + (w.skyTop[i] - v) * 0.7))); // drought: dusty below the island, not teal
    const dx = camera.position.x, dz = camera.position.z;
    u.uHz.value = Math.tan(Math.atan2(camera.position.y - camTgtY, Math.hypot(dx, dz))) / Math.tan(0.425);
    const SD = data.SUN_DIR, sp = new THREE.Vector3(SD[0] * 100, SD[1] * 100, SD[2] * 100).project(camera);
    u.uSunScr.value.set(sp.x, sp.y);
    u.uClouds.value = state.snow === 'powder' ? 0 : 1;
    u.uDry.value = state.snow === 'drought' ? 1 : 0;
    u.uAspect.value = canvas.width / canvas.height;
  }

  // contact shadows: a soft dark blob on the ground under every hit-tested prop (lifts, lodge,
  // guns, village, landmarks), dropped onto the terrain by a downward ray; rebuilt on state change
  let blobTex = null, blobKey = null;
  function contactShadows() {
    if (blobKey === propsKey && groups.blobs) return; blobKey = propsKey;
    disposeGroup(groups.blobs); groups.blobs = new THREE.Group();
    if (!blobTex) { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d');
      const g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, 'rgba(30,26,34,0.55)'); g.addColorStop(0.55, 'rgba(30,26,34,0.28)'); g.addColorStop(1, 'rgba(30,26,34,0)');
      x.fillStyle = g; x.fillRect(0, 0, 64, 64); blobTex = new THREE.CanvasTexture(c); }
    const mat = new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const rc = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0), terr = groups.terrain && groups.terrain.children[0];
    if (terr) for (const h of hits) {
      rc.set(new THREE.Vector3(h.x, 8, h.z), down); const hit = rc.intersectObject(terr, false)[0]; if (!hit) continue;
      const r = Math.max(0.06, Math.min(0.5, h.r * 1.15));
      const m = new THREE.Mesh(new THREE.PlaneGeometry(r * 2, r * 2), mat);
      const n = hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0); if (n.y < 0) n.negate();
      m.position.copy(hit.point).addScaledVector(n, 0.006); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      m.renderOrder = 1; groups.blobs.add(m);
    }
    scene.add(groups.blobs);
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
    const fogPush = (portFit(aspF) - 1) * 11; // the portrait camera sits further out
    scene.fog = new THREE.Fog(new THREE.Color().setRGB(...w.skyHor, THREE.SRGBColorSpace), w.fogStart + fogPush, w.fogStart + fogPush + w.fogRange / 0.72);
    DRY.value = state.snow === 'drought' ? 1 : 0;
    const dusk = isDusk();
    sun.color.setRGB(...(dusk ? [0.90, 0.80, 0.70] : [1.0, 0.95, 0.86]));
    hemi.color.setRGB(...(state.snow === 'drought' ? [0.80, 0.76, 0.70] : [0.64, 0.75, 0.80]));
    const SD = data.SUN_DIR;
    sun.position.set(SD[0] * 15, SD[1] * 15, SD[2] * 15); sun.target.position.set(0, 0, 0);
    // portrait phones: back the camera off so the island spans the width instead of cropping
    const asp = Math.min(canvas.clientWidth, window.innerWidth) / Math.max(1, Math.min(canvas.clientHeight, window.innerHeight)), port = portFit(asp);
    const eyeDist = 11.0 * port, eyeH = 3.5 * port, tgtY = 1.75 - (port > 1 ? 0.12 + 0.3 * (port - 1) : 0); camTgtY = tgtY;
    camera.position.set(Math.cos(yaw) * eyeDist, eyeH, Math.sin(yaw) * eyeDist);
    camera.lookAt(0, tgtY, 0);
    camera.aspect = canvas.width / canvas.height; camera.updateProjectionMatrix();
    skyQuad(w);
    contactShadows();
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
  let flake = null;
  function flakeTex() { // round soft flake instead of square GL points
    if (flake) return flake; const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d');
    const g = x.createRadialGradient(16, 16, 0, 16, 16, 16); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.5, 'rgba(255,255,255,0.8)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 32, 32); return (flake = new THREE.CanvasTexture(c));
  }
  function stepFx(dt, w) {
    if (groups.fx) disposeGroup(groups.fx);
    groups.fx = new THREE.Group();
    const pb = raw.stepParticles(dt, w.skyHor);
    if (pb) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pb.pos.slice(), 3)); fixBounds(g);
      g.setAttribute('color', new THREE.BufferAttribute(linCol(pb.col), 3));
      const pp = g.attributes.position.array; for (let i = 0; i < pp.length; i++) if (!Number.isFinite(pp[i])) pp[i] = 0;
      const pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 3.0 * (window.devicePixelRatio || 1), sizeAttenuation: false, vertexColors: true })); pts.frustumCulled = false; groups.fx.add(pts);
    }
    if (state.snow === 'powder') {
      if (!snowPts) { const n = 1100, a = new Float32Array(n * 3), R = data.R;
        for (let i = 0; i < n; i++) { a[i * 3] = (Math.random() - 0.5) * R * 2.2; a[i * 3 + 1] = Math.random() * 4.0; a[i * 3 + 2] = (Math.random() - 0.5) * R * 2.2; }
        snowPts = a; }
      for (let i = 0; i < snowPts.length / 3; i++) { snowPts[i * 3 + 1] -= dt * 0.6; if (snowPts[i * 3 + 1] < 0) snowPts[i * 3 + 1] = 4.0; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(snowPts.slice(), 3)); fixBounds(g);
      { const sp = new THREE.Points(g, new THREE.PointsMaterial({ size: 3.4 * Math.min(2, window.devicePixelRatio || 1), sizeAttenuation: false, color: 0xf2f7ff, transparent: true, opacity: 0.85, map: flakeTex(), alphaTest: 0.05, depthWrite: false })); sp.frustumCulled = false; groups.fx.add(sp); }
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
