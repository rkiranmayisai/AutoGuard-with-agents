import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export function mountHero3D(container, fallbackEl) {
  if (!container) return () => {};

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let isSoftwareGl = false;
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) {
      if (fallbackEl) fallbackEl.hidden = false;
      return () => {};
    }
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    if (fallbackEl) fallbackEl.hidden = false;
    return () => {};
  }

  const width = Math.max(container.clientWidth || 540, 300);
  const height = Math.max(container.clientHeight || 440, 320);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 100);
  camera.position.set(0, 0.12, 8.9);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    if (fallbackEl) fallbackEl.hidden = false;
    return () => {};
  }

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = !isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const envRT = pmremGenerator.fromScene(roomEnv, 0.04);
  scene.environment = envRT.texture;
  roomEnv.dispose();
  pmremGenerator.dispose();

  // Studio 3-point lighting tuned to keep card faces crisp without glare washout
  const hemiLight = new THREE.HemisphereLight(0xd8c8ff, 0x100e24, 0.75);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfff4ea, 1.75);
  keyLight.position.set(4, 5.5, 6);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x8b5cf6, 1.55);
  rimLight.position.set(-5, -2.5, -4);
  scene.add(rimLight);

  const fillLight = new THREE.PointLight(0xec4899, 1.2, 16);
  fillLight.position.set(3.5, -2.5, 4);
  scene.add(fillLight);

  const rootGroup = new THREE.Group();
  scene.add(rootGroup);

  const disposables = [];
  const trackGeo = (g) => {
    disposables.push(g);
    return g;
  };
  const trackMat = (m) => {
    disposables.push(m);
    return m;
  };
  const trackTex = (t) => {
    disposables.push(t);
    return t;
  };

  function createRoundedRectShape(w, h, r) {
    const s = new THREE.Shape();
    const x = -w / 2;
    const y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    return s;
  }

  function drawAppEmblem(ctx, glyph, cx, cy, color) {
    // Rounded icon container
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(cx - 46, cy - 46, 92, 92, 24);
    ctx.fill();

    // Subtle top highlight inside icon box
    const shine = ctx.createLinearGradient(cx, cy - 46, cx, cy + 46);
    shine.addColorStop(0, 'rgba(255,255,255,0.28)');
    shine.addColorStop(1, 'rgba(0,0,0,0.16)');
    ctx.fillStyle = shine;
    ctx.beginPath();
    ctx.roundRect(cx - 46, cy - 46, 92, 92, 24);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (glyph === 'play') {
      ctx.beginPath();
      ctx.moveTo(cx - 14, cy - 20);
      ctx.lineTo(cx + 22, cy);
      ctx.lineTo(cx - 14, cy + 20);
      ctx.closePath();
      ctx.fill();
    } else if (glyph === 'spark') {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        const rad = i % 2 === 0 ? 26 : 10;
        const px = cx + Math.cos(ang) * rad;
        const py = cy + Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    } else if (glyph === 'cloud') {
      ctx.beginPath();
      ctx.arc(cx - 12, cy + 6, 15, 0, Math.PI * 2);
      ctx.arc(cx + 12, cy + 6, 13, 0, Math.PI * 2);
      ctx.arc(cx, cy - 6, 18, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.font = '800 46px "Plus Jakarta Sans", Arial, sans-serif';
      ctx.fillText(glyph, cx, cy + 2);
    }
    ctx.restore();
  }

  function createAppBoxTexture(app) {
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 384;
    const ctx = canvas.getContext('2d');

    // Deep glass card surface
    const grad = ctx.createLinearGradient(0, 0, 384, 384);
    grad.addColorStop(0, '#231c42');
    grad.addColorStop(1, '#121024');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 384, 384);

    // Subtle colored radial aura behind emblem
    const aura = ctx.createRadialGradient(192, 138, 12, 192, 138, 145);
    aura.addColorStop(0, app.glow);
    aura.addColorStop(1, 'rgba(18, 16, 36, 0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, 384, 384);

    // Crisp inner hairline frame
    ctx.strokeStyle = 'rgba(196, 165, 253, 0.28)';
    ctx.lineWidth = 4;
    ctx.strokeRect(14, 14, 356, 356);

    // Top accent bar
    ctx.fillStyle = app.color;
    ctx.beginPath();
    ctx.roundRect(142, 30, 100, 7, 4);
    ctx.fill();

    // Brand emblem box
    drawAppEmblem(ctx, app.glyph, 192, 142, app.color);

    // App Name (no price / no currency)
    ctx.fillStyle = '#f7f5ff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 38px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText(app.name, 192, 254);

    // Category label (no money)
    ctx.fillStyle = '#bfb7dc';
    ctx.font = '600 22px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText(app.category, 192, 304);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return trackTex(tex);
  }

  // 1. Central AutoGuard Shield Core
  const shieldGroup = new THREE.Group();
  const shieldShape = new THREE.Shape();
  shieldShape.moveTo(0, 1.02);
  shieldShape.lineTo(0.78, 0.64);
  shieldShape.quadraticCurveTo(0.82, -0.32, 0, -1.04);
  shieldShape.quadraticCurveTo(-0.82, -0.32, -0.78, 0.64);
  shieldShape.closePath();

  const shieldBodyGeo = trackGeo(
    new THREE.ExtrudeGeometry(shieldShape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelThickness: 0.055,
      bevelSize: 0.045,
      bevelSegments: 4,
    })
  );
  shieldBodyGeo.center();

  const shieldMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x3a2868,
      metalness: 0.55,
      roughness: 0.2,
      clearcoat: 1.0,
      clearcoatRoughness: 0.12,
    })
  );
  const shieldMesh = new THREE.Mesh(shieldBodyGeo, shieldMat);
  shieldMesh.castShadow = !isSoftwareGl;
  shieldGroup.add(shieldMesh);

  const innerRingGeo = trackGeo(new THREE.TorusGeometry(0.36, 0.04, 20, 48));
  const goldTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf97316,
      metalness: 0.9,
      roughness: 0.18,
    })
  );
  const innerRing = new THREE.Mesh(innerRingGeo, goldTrimMat);
  innerRing.position.z = 0.14;
  shieldGroup.add(innerRing);

  const coreGemGeo = trackGeo(new THREE.OctahedronGeometry(0.19, 0));
  const coreGemMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xec4899,
      metalness: 0.2,
      roughness: 0.12,
      clearcoat: 1.0,
    })
  );
  const coreGem = new THREE.Mesh(coreGemGeo, coreGemMat);
  coreGem.position.z = 0.17;
  shieldGroup.add(coreGem);

  shieldGroup.position.z = 0.2;
  rootGroup.add(shieldGroup);

  // 2. Concentric Orbital Rings
  const orbitRing1Geo = trackGeo(new THREE.TorusGeometry(2.25, 0.024, 16, 100));
  const orbitRing1Mat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x8b5cf6,
      metalness: 0.85,
      roughness: 0.22,
    })
  );
  const orbitRing1 = new THREE.Mesh(orbitRing1Geo, orbitRing1Mat);
  orbitRing1.rotation.set(Math.PI * 0.38, 0.18, 0);
  rootGroup.add(orbitRing1);

  const orbitRing2Geo = trackGeo(new THREE.TorusGeometry(3.15, 0.018, 16, 120));
  const orbitRing2Mat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc4a5fd,
      metalness: 0.72,
      roughness: 0.3,
    })
  );
  const orbitRing2 = new THREE.Mesh(orbitRing2Geo, orbitRing2Mat);
  orbitRing2.rotation.set(-Math.PI * 0.34, -0.25, 0.2);
  rootGroup.add(orbitRing2);

  // 3. Ten Composite 3D App Boxes (Zero money mentioned)
  const appSpecs = [
    // Inner orbital ring (4 apps)
    {
      name: 'Netflix',
      category: 'Streaming',
      glyph: 'N',
      color: '#E50914',
      glow: 'rgba(229, 9, 20, 0.32)',
      pos: new THREE.Vector3(-1.85, 0.08, 0.55),
      rot: new THREE.Euler(0.05, 0.22, -0.04),
      phase: 0.0,
    },
    {
      name: 'Spotify',
      category: 'Music',
      glyph: '♫',
      color: '#1DB954',
      glow: 'rgba(29, 185, 84, 0.30)',
      pos: new THREE.Vector3(1.85, 0.08, 0.55),
      rot: new THREE.Euler(0.05, -0.22, 0.04),
      phase: 1.3,
    },
    {
      name: 'ChatGPT',
      category: 'AI Assistant',
      glyph: 'spark',
      color: '#10A37F',
      glow: 'rgba(16, 163, 127, 0.32)',
      pos: new THREE.Vector3(0, 1.66, 0.38),
      rot: new THREE.Euler(0.14, 0, 0),
      phase: 2.5,
    },
    {
      name: 'YouTube',
      category: 'Video',
      glyph: 'play',
      color: '#FF0033',
      glow: 'rgba(255, 0, 51, 0.30)',
      pos: new THREE.Vector3(0, -1.66, 0.38),
      rot: new THREE.Euler(-0.14, 0, 0),
      phase: 3.7,
    },
    // Outer constellation (6 apps)
    {
      name: 'Canva',
      category: 'Design',
      glyph: 'C',
      color: '#00C4CC',
      glow: 'rgba(0, 196, 204, 0.30)',
      pos: new THREE.Vector3(-1.72, 1.42, -0.28),
      rot: new THREE.Euler(0.1, 0.24, -0.05),
      phase: 0.8,
    },
    {
      name: 'Google One',
      category: 'Cloud',
      glyph: 'cloud',
      color: '#4285F4',
      glow: 'rgba(66, 133, 244, 0.32)',
      pos: new THREE.Vector3(1.72, 1.42, -0.28),
      rot: new THREE.Euler(0.1, -0.24, 0.05),
      phase: 2.0,
    },
    {
      name: 'Prime',
      category: 'Membership',
      glyph: 'a',
      color: '#00A8E1',
      glow: 'rgba(0, 168, 225, 0.30)',
      pos: new THREE.Vector3(-1.72, -1.42, -0.28),
      rot: new THREE.Euler(-0.1, 0.24, 0.05),
      phase: 3.1,
    },
    {
      name: 'Figma',
      category: 'UI Design',
      glyph: 'F',
      color: '#F24E1E',
      glow: 'rgba(242, 78, 30, 0.30)',
      pos: new THREE.Vector3(1.72, -1.42, -0.28),
      rot: new THREE.Euler(-0.1, -0.24, -0.05),
      phase: 4.4,
    },
    {
      name: 'Notion',
      category: 'Workspace',
      glyph: 'N',
      color: '#8B5CF6',
      glow: 'rgba(139, 92, 246, 0.32)',
      pos: new THREE.Vector3(-3.18, 0.1, -0.55),
      rot: new THREE.Euler(0.04, 0.34, -0.03),
      phase: 1.7,
    },
    {
      name: 'Disney+',
      category: 'Cinema',
      glyph: 'D+',
      color: '#2563EB',
      glow: 'rgba(37, 99, 235, 0.32)',
      pos: new THREE.Vector3(3.18, 0.1, -0.55),
      rot: new THREE.Euler(0.04, -0.34, 0.03),
      phase: 5.0,
    },
  ];

  const boxShape = createRoundedRectShape(0.96, 0.96, 0.14);
  const boxBodyGeo = trackGeo(
    new THREE.ExtrudeGeometry(boxShape, {
      depth: 0.08,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.02,
      bevelSegments: 3,
    })
  );
  boxBodyGeo.center();

  const boxEdgeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b2f66,
      metalness: 0.85,
      roughness: 0.22,
    })
  );
  const faceGeo = trackGeo(new THREE.PlaneGeometry(0.88, 0.88));

  const floatingBoxes = appSpecs.map((spec) => {
    const boxGroup = new THREE.Group();
    const chassis = new THREE.Mesh(boxBodyGeo, boxEdgeMat);
    chassis.castShadow = !isSoftwareGl;
    boxGroup.add(chassis);

    const tex = createAppBoxTexture(spec);
    const faceMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.58,
        metalness: 0.06,
      })
    );
    const front = new THREE.Mesh(faceGeo, faceMat);
    front.position.z = 0.062;
    boxGroup.add(front);

    const back = new THREE.Mesh(faceGeo, boxEdgeMat);
    back.position.z = -0.062;
    back.rotation.y = Math.PI;
    boxGroup.add(back);

    boxGroup.position.copy(spec.pos);
    boxGroup.rotation.copy(spec.rot);
    rootGroup.add(boxGroup);
    return {
      group: boxGroup,
      basePos: spec.pos.clone(),
      baseRot: spec.rot.clone(),
      phase: spec.phase,
    };
  });

  // 4. Instanced Orbital Spark Nodes
  const nodeCount = 34;
  const nodeGeo = trackGeo(new THREE.SphereGeometry(0.04, 12, 12));
  const nodeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc4a5fd,
      metalness: 0.65,
      roughness: 0.22,
    })
  );
  const nodes = new THREE.InstancedMesh(nodeGeo, nodeMat, nodeCount);
  const dummy = new THREE.Object3D();
  const nodePalette = [
    new THREE.Color(0xc4a5fd),
    new THREE.Color(0xf97316),
    new THREE.Color(0xec4899),
    new THREE.Color(0x38bdf8),
  ];
  for (let i = 0; i < nodeCount; i++) {
    const a = (i / nodeCount) * Math.PI * 2;
    const r = 2.4 + (i % 4) * 0.45;
    const y = Math.sin(i * 1.4) * 1.45;
    dummy.position.set(Math.cos(a) * r, y, Math.sin(a) * r * 0.55 - 0.35);
    dummy.scale.setScalar(0.65 + (i % 3) * 0.24);
    dummy.updateMatrix();
    nodes.setMatrixAt(i, dummy.matrix);
    nodes.setColorAt(i, nodePalette[i % nodePalette.length]);
  }
  nodes.instanceMatrix.needsUpdate = true;
  if (nodes.instanceColor) nodes.instanceColor.needsUpdate = true;
  nodes.computeBoundingSphere();
  rootGroup.add(nodes);

  // Mouse parallax tracking
  let targetMouseX = 0;
  let targetMouseY = 0;
  let smoothMouseX = 0;
  let smoothMouseY = 0;

  const onPointerMove = (e) => {
    const rect = container.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    targetMouseX = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    targetMouseY = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
  };
  container.addEventListener('pointermove', onPointerMove);

  const onResize = () => {
    const w = Math.max(container.clientWidth || 540, 300);
    const h = Math.max(container.clientHeight || 440, 320);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener('resize', onResize);

  const clock = new THREE.Clock();
  let frameId = 0;
  let disposed = false;

  function afterDraw(cb) {
    const gl = renderer.getContext();
    if (!gl || !gl.fenceSync) {
      frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  }

  function renderFrame() {
    if (disposed) return;
    const delta = Math.min(clock.getDelta(), 0.05);
    const elapsed = clock.getElapsedTime();

    if (!reducedMotion) {
      smoothMouseX = THREE.MathUtils.damp(smoothMouseX, targetMouseX, 4.5, delta);
      smoothMouseY = THREE.MathUtils.damp(smoothMouseY, targetMouseY, 4.5, delta);

      rootGroup.rotation.y = smoothMouseX * 0.22 + Math.sin(elapsed * 0.35) * 0.06;
      rootGroup.rotation.x = -smoothMouseY * 0.12;

      shieldGroup.position.y = Math.sin(elapsed * 1.1) * 0.07;
      coreGem.rotation.y = elapsed * 0.75;
      coreGem.rotation.x = elapsed * 0.45;

      orbitRing1.rotation.z = elapsed * 0.16;
      orbitRing2.rotation.z = -elapsed * 0.12;
      nodes.rotation.y = elapsed * 0.07;

      for (const b of floatingBoxes) {
        b.group.position.y = b.basePos.y + Math.sin(elapsed * 1.15 + b.phase) * 0.085;
        b.group.rotation.z = b.baseRot.z + Math.cos(elapsed * 0.85 + b.phase) * 0.025;
      }
    }

    renderer.render(scene, camera);

    if (reducedMotion) return;
    if (isSoftwareGl) {
      afterDraw(renderFrame);
    } else {
      frameId = requestAnimationFrame(renderFrame);
    }
  }

  renderFrame();

  return () => {
    disposed = true;
    cancelAnimationFrame(frameId);
    clearTimeout(frameId);
    container.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('resize', onResize);
    for (const d of disposables) {
      d.dispose();
    }
    envRT.dispose();
    renderer.dispose();
    container.innerHTML = '';
  };
}
