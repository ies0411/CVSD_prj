// CVSD-Reg interactive registration viewer (three.js).
// Data: ./data/manifest.js + ./data/<pair>.js, base64 copies of manifest.json / <pair>.bin
// (see demo_scripts/export_viewer_data.py and viewer_js_wrap.py).
// Loaded as a classic script and three.js via dynamic import (resolved by the import map in
// index.html), so the viewer also runs when the page is opened from disk (file://).
(async () => {
  const THREE = await import("three");
  const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");


  const DATA = "./data/";
  const BG = 0x0c0e14;
  const TGT = new THREE.Color(0x4fc3f7);
  const TGT_DIM = new THREE.Color(0x4a5260);
  const SRC = new THREE.Color(0xffa040);
  const STOPS = [
    [0.0, [38, 198, 218]],
    [0.35, [102, 220, 140]],
    [0.6, [250, 215, 80]],
    [1.0, [230, 60, 50]],
  ];
  const ERR_MAX_CM = 100; // colour scale saturates at 1 m

  const $ = (id) => document.getElementById(id);
  const stage = $("stage");
  const canvas = $("c");

  // ------------------------------------------------------------------ three setup
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(DPR);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  scene.fog = new THREE.Fog(BG, 80, 190);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 2000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.6;
  controls.maxDistance = 220;
  controls.minDistance = 5;
  canvas.addEventListener("pointerdown", () => (controls.autoRotate = false));
  canvas.addEventListener("wheel", () => (controls.autoRotate = false), { passive: true });

  const tgtMat = new THREE.PointsMaterial({ size: 1.7 * DPR, sizeAttenuation: false, color: TGT });
  const srcMat = new THREE.PointsMaterial({ size: 2.4 * DPR, sizeAttenuation: false, vertexColors: true });
  const tgtPts = new THREE.Points(new THREE.BufferGeometry(), tgtMat);
  const srcPts = new THREE.Points(new THREE.BufferGeometry(), srcMat);
  srcPts.matrixAutoUpdate = false;
  srcPts.renderOrder = 1;
  scene.add(tgtPts, srcPts);

  function resize() {
    const w = stage.clientWidth, h = stage.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(stage);

  // ------------------------------------------------------------------ state
  const state = {
    manifest: null,
    pair: null, // manifest entry
    data: null, // {resid: Uint8Array, nSrc}
    poseIdx: 0,
    mode: "overlay", // or "error"
    curM: new THREE.Matrix4(),
    anim: null,
    cache: new Map(),
    token: 0,
  };

  const mat4 = (arr) => new THREE.Matrix4().set(...arr); // row-major

  function colormap(t) {
    t = Math.min(Math.max(t, 0), 1);
    for (let i = 1; i < STOPS.length; i++) {
      if (t <= STOPS[i][0]) {
        const [p0, c0] = STOPS[i - 1], [p1, c1] = STOPS[i];
        const u = (t - p0) / (p1 - p0);
        return [0, 1, 2].map((k) => (c0[k] + u * (c1[k] - c0[k])) / 255);
      }
    }
    return STOPS[STOPS.length - 1][1].map((v) => v / 255);
  }
  const LUT = new Float32Array(256 * 3);
  for (let i = 0; i < 256; i++) LUT.set(colormap(i / ERR_MAX_CM), i * 3);

  // Data arrive as <script> files (data/*.js) rather than fetch(), because browsers
  // block fetch() from pages opened straight from disk (file://).
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => { s.remove(); resolve(); };
      s.onerror = () => reject(new Error("could not load " + src));
      document.head.appendChild(s);
    });
  }

  function b64ToBuffer(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }

  async function loadPair(entry) {
    if (state.cache.has(entry.id)) return state.cache.get(entry.id);
    await loadScript(DATA + entry.id + ".js");
    const buf = b64ToBuffer(window.CVSD_VIEWER_DATA[entry.id]);
    delete window.CVSD_VIEWER_DATA[entry.id];
    const nt = entry.n_tgt, ns = entry.n_src, np = entry.poses.length;
    const t16 = new Int16Array(buf, 0, nt * 3);
    const s16 = new Int16Array(buf, nt * 6, ns * 3);
    const resid = new Uint8Array(buf, nt * 6 + ns * 6, np * ns);
    const tpos = new Float32Array(nt * 3), spos = new Float32Array(ns * 3);
    for (let i = 0; i < nt * 3; i++) tpos[i] = t16[i] / 100;
    for (let i = 0; i < ns * 3; i++) spos[i] = s16[i] / 100;
    const d = { tpos, spos, resid, nSrc: ns };
    state.cache.set(entry.id, d);
    return d;
  }

  // ------------------------------------------------------------------ colours
  function paintSource(poseIdx) {
    const geo = srcPts.geometry;
    const n = state.data.nSrc;
    let col = geo.getAttribute("color");
    if (!col || col.count !== n) {
      col = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
      geo.setAttribute("color", col);
    }
    const a = col.array;
    if (state.mode === "error" && poseIdx !== null) {
      const r = state.data.resid.subarray(poseIdx * n, (poseIdx + 1) * n);
      for (let i = 0; i < n; i++) {
        const k = Math.min(r[i], 255) * 3;
        a[i * 3] = LUT[k]; a[i * 3 + 1] = LUT[k + 1]; a[i * 3 + 2] = LUT[k + 2];
      }
    } else {
      for (let i = 0; i < n; i++) { a[i * 3] = SRC.r; a[i * 3 + 1] = SRC.g; a[i * 3 + 2] = SRC.b; }
    }
    col.needsUpdate = true;
    tgtMat.color.copy(state.mode === "error" ? TGT_DIM : TGT);
  }

  // ------------------------------------------------------------------ HUD
  function fmtTE(te) { return te < 1 ? `${(te * 100).toFixed(1)} cm` : `${te.toFixed(1)} m`; }

  function updateVerdict() {
    const p = state.pair.poses[state.poseIdx];
    let html;
    if (p.key === "start") html = `Synthetic offset <span class="sub">visualization only; methods end at their actual estimates</span>`;
    else if (p.key === "gt") html = `Ground-truth pose <span class="sub">reference</span>`;
    else {
      const cls = p.ok ? "ok" : "bad";
      html = `<span class="${cls}">${p.ok ? "✓ success" : "✗ failure"}</span>&nbsp; TE ${fmtTE(p.te)} &middot; RE ${p.re.toFixed(2)}&deg;` +
        `<span class="sub">strict 0.5 m / 1&deg;</span>`;
    }
    $("verdict").innerHTML = `<b>${p.label}</b>&nbsp;&nbsp;${html}`;
  }

  function updateLegend() {
    const lg = $("legend");
    if (state.mode === "error") {
      lg.innerHTML = `Distance to nearest map point<div class="bar"></div>` +
        `<div class="ticks"><span>0</span><span>0.5 m</span><span>&ge; 1 m</span></div>`;
    } else {
      lg.innerHTML = `<span class="sw" style="background:#ffa040"></span>Query scan&nbsp;&nbsp;` +
        `<span class="sw" style="background:#4fc3f7"></span>${state.pair.target}`;
    }
    $("btn-mode").textContent = state.mode === "error" ? "Color: overlay" : "Color: alignment error";
    $("btn-mode").classList.toggle("on", state.mode === "error");
  }

  function buildPoseButtons() {
    const box = $("poses");
    box.innerHTML = "";
    state.pair.poses.forEach((p, i) => {
      const b = document.createElement("button");
      const dot = p.key === "start" || p.key === "gt" ? "" : `<span class="dot ${p.ok ? "ok" : "bad"}"></span>`;
      b.innerHTML = dot + p.label;
      if (p.key === "ours") b.classList.add("ours");
      b.onclick = () => goPose(i);
      box.appendChild(b);
    });
  }

  function markActive() {
    [...$("poses").children].forEach((b, i) => b.classList.toggle("active", i === state.poseIdx));
    [...$("scenes").children].forEach((b) => b.classList.toggle("active", b.dataset.id === state.pair.id));
  }

  // ------------------------------------------------------------------ animation
  const pivot = new THREE.Vector3();
  function poseBetween(M0, M1, s) {
    const q0 = new THREE.Quaternion().setFromRotationMatrix(M0);
    const q1 = new THREE.Quaternion().setFromRotationMatrix(M1);
    const q = q0.slerp(q1, s);
    const p0 = pivot.clone().applyMatrix4(M0), p1 = pivot.clone().applyMatrix4(M1);
    const ps = p0.lerp(p1, s);
    const R = new THREE.Matrix4().makeRotationFromQuaternion(q);
    const t = ps.sub(pivot.clone().applyMatrix4(R));
    return R.setPosition(t);
  }
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

  function goPose(i, instant = false) {
    state.poseIdx = i;
    markActive();
    updateVerdict();
    const M1 = mat4(state.pair.poses[i].matrix);
    if (instant) {
      state.curM.copy(M1);
      srcPts.matrix.copy(M1);
      state.anim = null;
      paintSource(i);
      return;
    }
    paintSource(null); // plain colour while moving
    state.anim = { M0: state.curM.clone(), M1, t0: performance.now(), dur: 1100, idx: i };
  }

  function stepAnim(now) {
    const a = state.anim;
    if (!a) return;
    const s = Math.min((now - a.t0) / a.dur, 1);
    state.curM.copy(poseBetween(a.M0, a.M1, ease(s)));
    srcPts.matrix.copy(state.curM);
    if (s >= 1) {
      state.anim = null;
      paintSource(a.idx);
    }
  }

  // ------------------------------------------------------------------ scenes
  function resetCamera() {
    controls.target.set(0, 0, 1.5);
    camera.position.set(-48, -40, 42);
    controls.update();
  }

  async function selectPair(entry, autoplay = false) {
    const token = ++state.token;
    $("loading").classList.remove("hidden");
    const d = await loadPair(entry);
    if (token !== state.token) return;
    state.pair = entry;
    state.data = d;
    tgtPts.geometry.dispose();
    srcPts.geometry.dispose();
    const tg = new THREE.BufferGeometry();
    tg.setAttribute("position", new THREE.BufferAttribute(d.tpos, 3));
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(d.spos, 3));
    tgtPts.geometry = tg;
    srcPts.geometry = sg;
    pivot.fromArray(entry.pivot);
    $("title").innerHTML = `${entry.sensor} &rarr; ${entry.target}<small>${entry.seq} &middot; ${entry.n_src.toLocaleString()} query / ${entry.n_tgt.toLocaleString()} map points (downsampled)</small>`;
    buildPoseButtons();
    updateLegend();
    goPose(0, true);
    $("loading").classList.add("hidden");
    if (autoplay) {
      const ours = entry.poses.findIndex((p) => p.key === "ours");
      setTimeout(() => token === state.token && goPose(ours), 700);
    }
  }

  async function main() {
    resize();
    resetCamera();
    await loadScript(DATA + "manifest.js");
    state.manifest = window.CVSD_VIEWER_MANIFEST;
    const box = $("scenes");
    state.manifest.pairs.forEach((p, i) => {
      const b = document.createElement("button");
      b.textContent = p.short || p.sensor;
      b.dataset.id = p.id;
      b.onclick = () => selectPair(p, true);
      box.appendChild(b);
    });
    $("btn-mode").onclick = () => {
      state.mode = state.mode === "error" ? "overlay" : "error";
      updateLegend();
      if (!state.anim) paintSource(state.poseIdx);
    };
    $("btn-reset").onclick = () => { resetCamera(); controls.autoRotate = true; };
    await selectPair(state.manifest.pairs[0], true);
  }

  renderer.setAnimationLoop((now) => {
    stepAnim(now);
    controls.update();
    renderer.render(scene, camera);
  });

  main().catch((e) => {
    $("loading").textContent = "Could not load the viewer data (" + e.message + ").";
    console.error(e);
  });
})().catch((e) => {
  const el = document.getElementById("loading");
  if (el) el.textContent = "Could not start the 3D viewer (" + e.message + ").";
  console.error(e);
});
