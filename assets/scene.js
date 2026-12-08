/* CardJi — miniature campus scene (Phase 1 · v2) */
(function () {
  'use strict';

  var stage = document.getElementById('stage');
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isSmall = window.innerWidth < 820;
  var Q = location.search;

  /* ---------------------------------------------------------------- palette */
  var C = {
    board: 0xE4D9C2,
    ground: 0xD6C9AE,
    lawn: 0x9CB183,
    path: 0xC9B89A,
    wall: 0xEDE2CA,
    wall2: 0xDFD0B2,
    roof: 0xB5714F,
    slate: 0x5F6B66,
    stone: 0xC0B49A,
    glass: 0x43413A,
    wood: 0x96714C,
    water: 0x7E9B99,
    metal: 0x7B7565,
    leafA: 0x6E8758,
    leafB: 0x5E7A52,
    gold: 0xB98F3E
  };

  /* Physically based surfaces: soft clay/plaster finish close to CardJi's
     doll render, instead of flat architectural-model colours. */
  function phys(color, rough, metal, opt) {
    opt = opt || {};
    return new THREE.MeshPhysicalMaterial({
      color: color,
      roughness: rough === undefined ? 0.9 : rough,
      metalness: metal || 0,
      clearcoat: opt.clearcoat || 0,
      clearcoatRoughness: opt.ccRough === undefined ? 0.4 : opt.ccRough,
      sheen: opt.sheen || 0,
      sheenColor: new THREE.Color(opt.sheenColor || 0xffffff),
      envMapIntensity: opt.env === undefined ? 1 : opt.env
    });
  }
  var std = phys;

  var M = {
    board: phys(C.board, 0.92, 0, { clearcoat: 0.04 }),
    ground: phys(C.ground, 0.94),
    lawn: phys(C.lawn, 0.96),
    path: phys(C.path, 0.91),
    wall: phys(C.wall, 0.86, 0, { clearcoat: 0.06, ccRough: 0.55, env: 0.72 }),
    wall2: phys(C.wall2, 0.88, 0, { clearcoat: 0.06, ccRough: 0.55, env: 0.74 }),
    roof: phys(C.roof, 0.78, 0, { clearcoat: 0.12, ccRough: 0.45, env: 0.7 }),
    slate: phys(C.slate, 0.8, 0, { clearcoat: 0.1, ccRough: 0.48, env: 0.78 }),
    stone: phys(C.stone, 0.87, 0, { clearcoat: 0.05, env: 0.82 }),
    glass: phys(C.glass, 0.15, 0.28, { clearcoat: 0.6, ccRough: 0.12, env: 1.5 }),
    wood: phys(C.wood, 0.74, 0, { clearcoat: 0.08, ccRough: 0.5 }),
    metal: phys(C.metal, 0.28, 0.82, { clearcoat: 0.25, ccRough: 0.25, env: 1.35 }),
    gold: phys(C.gold, 0.22, 0.78, { clearcoat: 0.35, ccRough: 0.22, env: 1.4 }),
    bank: phys(0xB2A68B, 0.9)
  };

  /* Neutral detail maps; material colours still carry the palette. */
  (function () {
    function make(w, h, draw, rx, ry) {
      var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      var c = cv.getContext('2d'); draw(c, w, h);
      var t = new THREE.CanvasTexture(cv);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(rx || 2, ry || 2);
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    }
    function dots(c, w, h, n, light, dark) {
      for (var i = 0; i < n; i++) {
        c.fillStyle = Math.random() > 0.5 ? light : dark;
        var s = 0.7 + Math.random() * 2.1;
        c.fillRect(Math.random() * w, Math.random() * h, s, s);
      }
    }

    var plaster = make(256, 256, function (c, w, h) {
      c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, w, h);
      dots(c, w, h, 5200, 'rgba(255,252,244,.40)', 'rgba(126,110,88,.17)');
      for (var y = 0; y < h; y += 8) {
        c.strokeStyle = 'rgba(255,255,255,' + (0.02 + Math.random() * 0.03).toFixed(3) + ')';
        c.lineWidth = 0.7; c.beginPath(); c.moveTo(0, y); c.lineTo(w, y + Math.random() * 1.6); c.stroke();
      }
    }, 3, 3);

    var roofTex = make(256, 256, function (c, w, h) {
      c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, w, h);
      dots(c, w, h, 1700, 'rgba(255,255,255,.26)', 'rgba(92,70,55,.18)');
      for (var y = 0; y < h; y += 10) {
        c.fillStyle = 'rgba(80,55,40,.22)'; c.fillRect(0, y, w, 1.2);
        c.fillStyle = 'rgba(255,255,255,.55)'; c.fillRect(0, y + 1.2, w, 1);
      }
      for (var x = 0; x < w; x += 24) { c.fillStyle = 'rgba(80,55,40,.12)'; c.fillRect(x, 0, 1, h); }
    }, 2, 2);

    var slateTex = make(256, 256, function (c, w, h) {
      c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, w, h);
      dots(c, w, h, 1500, 'rgba(255,255,255,.22)', 'rgba(48,62,58,.18)');
      for (var y = 0; y < h; y += 11) {
        c.fillStyle = 'rgba(40,56,52,.20)'; c.fillRect(0, y, w, 1.4);
        c.fillStyle = 'rgba(255,255,255,.45)'; c.fillRect(0, y + 1.4, w, 1);
      }
    }, 2, 2);

    var woodTex = make(256, 256, function (c, w, h) {
      c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, w, h);
      for (var i = 0; i < 90; i++) {
        var y = Math.random() * h;
        c.strokeStyle = 'rgba(90,64,42,' + (0.08 + Math.random() * 0.16).toFixed(3) + ')';
        c.lineWidth = 0.5 + Math.random() * 2;
        c.beginPath(); c.moveTo(0, y);
        c.bezierCurveTo(w * 0.3, y + (Math.random() - 0.5) * 6, w * 0.7, y + (Math.random() - 0.5) * 6, w, y);
        c.stroke();
      }
    }, 2, 2);

    var noise = make(256, 256, function (c, w, h) {
      var img = c.createImageData(w, h);
      for (var i = 0; i < img.data.length; i += 4) {
        var v = 208 + Math.random() * 42;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      c.putImageData(img, 0, 0);
    }, 2, 2);
    noise.colorSpace = THREE.NoColorSpace;

    ['wall', 'wall2', 'stone', 'board', 'ground', 'path', 'lawn', 'bank'].forEach(function (k) {
      if (!M[k]) return;
      M[k].map = plaster;
      M[k].roughnessMap = noise;
      M[k].bumpMap = noise;
      M[k].bumpScale = k === 'stone' || k === 'bank' ? 0.032 : 0.024;
    });
    M.roof.map = roofTex; M.roof.roughnessMap = noise; M.roof.bumpMap = roofTex; M.roof.bumpScale = 0.05;
    M.slate.map = slateTex; M.slate.roughnessMap = noise; M.slate.bumpMap = slateTex; M.slate.bumpScale = 0.045;
    M.wood.map = woodTex; M.wood.roughnessMap = noise; M.wood.bumpMap = woodTex; M.wood.bumpScale = 0.03;
    Object.keys(M).forEach(function (k) { M[k].needsUpdate = true; });
  })();

  /* ---------------------------------------------------------------- helpers */
  /* Spread the built campus outward so CardJi has breathing room on the water.
     The canal, bridge and her anchor stay put. */
  var SPREAD = 1.20;

  var buckets = {};
  function push(key, geo) { (buckets[key] || (buckets[key] = [])).push(geo); }
  function place(geo, x, y, z, ry) {
    if (ry) geo.rotateY(ry);
    geo.translate((x || 0) * SPREAD, y || 0, (z || 0) * SPREAD);
    return geo;
  }
  function box(key, w, h, d, x, y, z, ry) {
    push(key, place(new THREE.BoxGeometry(w, h, d), x, y, z, ry || 0));
  }
  function cyl(key, rt, rb, h, x, y, z, seg) {
    push(key, place(new THREE.CylinderGeometry(rt, rb, h, seg || 14), x, y, z));
  }
  /* Soft-edged massing: rounded, bevelled volumes instead of hard boxes. */
  function roundedRect(w, h, r) {
    var s = new THREE.Shape();
    var x = -w / 2, y = -h / 2;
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
  function softBox(key, w, h, d, x, y, z, ry, bevel) {
    var b = bevel === undefined ? 0.07 : bevel;
    var dep = Math.max(0.1, d - b * 2);
    var g = new THREE.ExtrudeGeometry(roundedRect(w - b * 2, h - b * 2, Math.min(0.2, b * 2.2)), {
      depth: dep, bevelEnabled: true, bevelThickness: b,
      bevelSize: b, bevelSegments: 2, curveSegments: 3
    });
    g.translate(0, 0, -dep / 2);
    push(key, place(g, x, y, z, ry || 0));
  }
  function triGeo(tris) {
    var pos = [];
    for (var i = 0; i < tris.length; i++) {
      for (var j = 0; j < 3; j++) pos.push(tris[i][j][0], tris[i][j][1], tris[i][j][2]);
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(pos.length / 3 * 2).fill(0), 2));
    g.computeVertexNormals();
    return g;
  }
  function ridgeRoof(key, w, d, h, x, y, z, ry) {
    ry = ry || 0;
    var hw = w / 2, hd = d / 2;
    var g = triGeo([
      [[-hw, 0, hd], [hw, 0, hd], [hw, h, 0]], [[-hw, 0, hd], [hw, h, 0], [-hw, h, 0]],
      [[hw, 0, -hd], [-hw, 0, -hd], [-hw, h, 0]], [[hw, 0, -hd], [-hw, h, 0], [hw, h, 0]],
      [[-hw, 0, -hd], [-hw, 0, hd], [-hw, h, 0]],
      [[hw, 0, hd], [hw, 0, -hd], [hw, h, 0]]
    ]);
    /* triGeo has no useful UVs; map slope coordinates so the tile grain shows. */
    var ruv = [], rp = g.attributes.position;
    for (var vi = 0; vi < rp.count; vi++) {
      ruv.push((rp.getX(vi) + hw) / w, (rp.getZ(vi) + hd) / d);
    }
    g.setAttribute('uv', new THREE.Float32BufferAttribute(ruv, 2));
    push(key, place(g, x, y, z, ry));
    /* ridge cap and eave trim: the small highlight that reads as a built edge */
    push('wall2', place(new THREE.BoxGeometry(w + 0.14, 0.075, 0.15), x, y + h + 0.02, z, ry));
    [-1, 1].forEach(function (side) {
      var off = new THREE.Vector3(0, y + 0.035, side * hd).applyAxisAngle(new THREE.Vector3(0, 1, 0), ry);
      push('wall2', place(new THREE.BoxGeometry(w + 0.12, 0.075, 0.13), x + off.x, off.y, z + off.z, ry));
    });
  }

  /* ---------------------------------------------------------------- renderer */
  var OPAQUE = /opaque/.test(Q);
  var renderer = new THREE.WebGLRenderer({
    antialias: true, alpha: !OPAQUE,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSmall ? 1.5 : 1.85));
  renderer.setClearColor(OPAQUE ? 0xF1EBDD : 0x000000, OPAQUE ? 1 : 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.96;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  stage.appendChild(renderer.domElement);

  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(32, 1, 1, 220);

  /* ------------------------------------------- studio environment reflections
     A wide cool softbox and a narrow warm return, painted into an equirect
     canvas and prefiltered once. Gives glass, brass and metal a shape to
     reflect instead of relying on flat directional light alone. */
  (function () {
    var cv = document.createElement('canvas');
    cv.width = 512; cv.height = 256;
    var c = cv.getContext('2d');
    var base = c.createLinearGradient(0, 0, 0, 256);
    base.addColorStop(0, '#DCE7EF');
    base.addColorStop(0.44, '#FFF8EA');
    base.addColorStop(0.62, '#EADCC2');
    base.addColorStop(1, '#A58E70');
    c.fillStyle = base; c.fillRect(0, 0, 512, 256);

    function softbox(cx, w, y0, y1, rgb, a) {
      var g = c.createLinearGradient(cx - w, 0, cx + w, 0);
      g.addColorStop(0, 'rgba(' + rgb + ',0)');
      g.addColorStop(0.5, 'rgba(' + rgb + ',' + a + ')');
      g.addColorStop(1, 'rgba(' + rgb + ',0)');
      c.fillStyle = g;
      c.fillRect(cx - w, y0, w * 2, y1 - y0);
    }
    softbox(126, 92, 18, 172, '238,246,255', 0.95);
    softbox(352, 42, 40, 140, '255,232,194', 0.8);
    softbox(470, 58, 20, 120, '255,248,232', 0.5);

    var tex = new THREE.CanvasTexture(cv);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    var pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    scene.environment = pmrem.fromEquirectangular(tex).texture;
    tex.dispose();
    pmrem.dispose();
  })();

  /* ---------------------------------------------------------------- lights */
  scene.add(new THREE.HemisphereLight(0xFFF9EF, 0xB3A487, 0.44));
  scene.add(new THREE.AmbientLight(0xFFF4E4, 0.1));

  var key = new THREE.DirectionalLight(0xFFF0DC, 1.9);
  key.position.set(-20, 27, 15);
  key.castShadow = true;
  key.shadow.mapSize.set(isSmall ? 1024 : 2048, isSmall ? 1024 : 2048);
  key.shadow.camera.left = -22;
  key.shadow.camera.right = 22;
  key.shadow.camera.top = 22;
  key.shadow.camera.bottom = -22;
  key.shadow.camera.near = 2;
  key.shadow.camera.far = 96;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 2.5;
  scene.add(key);

  var fill = new THREE.DirectionalLight(0xD6E3EE, 0.28);
  fill.position.set(18, 9, -18);
  scene.add(fill);
  var rim = new THREE.DirectionalLight(0xFFE8C6, 0.18);
  rim.position.set(4, 6, 26);
  scene.add(rim);

  /* ---------------------------------------------------------------- board */
  (function () {
    var w = 34, d = 26, r = 1.5;
    var s = new THREE.Shape();
    s.moveTo(-w / 2 + r, -d / 2);
    s.lineTo(w / 2 - r, -d / 2);
    s.quadraticCurveTo(w / 2, -d / 2, w / 2, -d / 2 + r);
    s.lineTo(w / 2, d / 2 - r);
    s.quadraticCurveTo(w / 2, d / 2, w / 2 - r, d / 2);
    s.lineTo(-w / 2 + r, d / 2);
    s.quadraticCurveTo(-w / 2, d / 2, -w / 2, d / 2 - r);
    s.lineTo(-w / 2, -d / 2 + r);
    s.quadraticCurveTo(-w / 2, -d / 2, -w / 2 + r, -d / 2);
    var g = new THREE.ExtrudeGeometry(s, {
      depth: 1.3, bevelEnabled: true, bevelThickness: 0.09,
      bevelSize: 0.09, bevelSegments: 3, curveSegments: 12
    });
    g.rotateX(-Math.PI / 2);
    g.scale(SPREAD, 1, SPREAD);
    g.translate(0, -(1.3 + 0.09), 0);
    push('board', g);
    box('board2', 30.6 * SPREAD, 0.05, 22.6 * SPREAD, 0, -0.12, 0);
  })();

  /* ---------------------------------------------------------------- table shadow */
  (function () {
    var cv = document.createElement('canvas');
    cv.width = 256; cv.height = 256;
    var c2 = cv.getContext('2d');
    var g2 = c2.createRadialGradient(128, 128, 18, 128, 128, 128);
    g2.addColorStop(0, 'rgba(74,56,34,.34)');
    g2.addColorStop(.55, 'rgba(74,56,34,.20)');
    g2.addColorStop(1, 'rgba(74,56,34,0)');
    c2.fillStyle = g2;
    c2.fillRect(0, 0, 256, 256);
    var tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    var geo = new THREE.PlaneGeometry(46, 38);
    geo.rotateX(-Math.PI / 2);
    geo.scale(SPREAD, 1, SPREAD);
    var m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      map: tex, transparent: true, opacity: .9, depthWrite: false
    }));
    m.position.set(0, -1.62, 0.5);
    scene.add(m);
  })();

  /* ---------------------------------------------------------------- ground */
  function plate(key, w, d, x, z, y, ry) {
    var g = new THREE.PlaneGeometry(w, d);
    g.rotateX(-Math.PI / 2);
    if (ry) g.rotateY(ry);
    g.translate(x || 0, y || 0.035, z || 0);
    push(key, g);
    return g;
  }

  plate('lawn', 21.0, 7.6, -3.4, -3.4, 0.03);
  plate('lawn', 6.6, 6.0, 11.8, 8.8, 0.03);
  plate('lawn', 7.2, 5.2, -12.8, 8.0, 0.03);
  plate('lawn', 3.0, 5.4, 6.4, -0.2, 0.03);
  plate('lawn', 4.2, 3.4, -4.6, 7.4, 0.03);

  /* ---------------------------------------------------------------- canal */
  var CANAL_ROT = -0.15;
  var canalTex = null, canalBump = null;
  (function () {
    var rotM = new THREE.Matrix4().makeRotationY(CANAL_ROT);

    // Deep teal water with fine broken highlights, matching the reference crop.
    var cw = 1024, ch = 320;
    var cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    var g2 = cv.getContext('2d');
    var grad = g2.createLinearGradient(0, 0, 0, ch);
    grad.addColorStop(0, '#1A5554');
    grad.addColorStop(0.5, '#206766');
    grad.addColorStop(1, '#164A4A');
    g2.fillStyle = grad; g2.fillRect(0, 0, cw, ch);
    for (var d = 0; d < 90; d++) {
      g2.fillStyle = 'rgba(8,42,43,' + (0.04 + Math.random() * 0.09).toFixed(3) + ')';
      g2.beginPath();
      g2.ellipse(Math.random() * cw, Math.random() * ch, 20 + Math.random() * 90, 4 + Math.random() * 15, (Math.random() - 0.5) * 0.5, 0, Math.PI * 2);
      g2.fill();
    }
    for (var i = 0; i < 760; i++) {
      var yy = Math.random() * ch, xx = Math.random() * cw;
      g2.fillStyle = 'rgba(138,186,181,' + (0.035 + Math.random() * 0.13).toFixed(3) + ')';
      g2.beginPath();
      g2.ellipse(xx, yy, 3 + Math.random() * 24, 0.7 + Math.random() * 2.4, (Math.random() - 0.5) * 0.55, 0, Math.PI * 2);
      g2.fill();
    }
    for (var k = 0; k < 260; k++) {
      g2.fillStyle = 'rgba(226,240,234,' + (0.05 + Math.random() * 0.20).toFixed(3) + ')';
      g2.beginPath();
      g2.ellipse(Math.random() * cw, Math.random() * ch, 2 + Math.random() * 12, 0.5 + Math.random() * 1.3, (Math.random() - 0.5) * 0.4, 0, Math.PI * 2);
      g2.fill();
    }
    canalTex = new THREE.CanvasTexture(cv);
    canalTex.wrapS = canalTex.wrapT = THREE.RepeatWrapping;
    canalTex.repeat.set(2, 1);
    canalTex.colorSpace = THREE.SRGBColorSpace;

    // matching bump texture so the ripples catch the studio light
    var bv = document.createElement('canvas');
    bv.width = 512; bv.height = 160;
    var b2 = bv.getContext('2d');
    b2.fillStyle = '#808080'; b2.fillRect(0, 0, 512, 160);
    for (var j = 0; j < 420; j++) {
      b2.strokeStyle = 'rgba(' + (Math.random() > 0.5 ? '235,235,235' : '35,35,35') + ',' + (0.18 + Math.random() * 0.35).toFixed(3) + ')';
      b2.lineWidth = 0.6 + Math.random() * 1.8;
      b2.beginPath();
      var bx = Math.random() * 512, by = Math.random() * 160, bl = 6 + Math.random() * 40;
      b2.moveTo(bx, by); b2.quadraticCurveTo(bx + bl / 2, by - 1.4, bx + bl, by);
      b2.stroke();
    }
    canalBump = new THREE.CanvasTexture(bv);
    canalBump.wrapS = canalBump.wrapT = THREE.RepeatWrapping;
    canalBump.repeat.set(2, 1);

    var waterGeo = new THREE.PlaneGeometry(36, 6.4);
    waterGeo.rotateX(-Math.PI / 2);
    waterGeo.translate(0, 0.022, 3.6);
    waterGeo.applyMatrix4(rotM);
    var water = new THREE.Mesh(waterGeo, new THREE.MeshStandardMaterial({
      map: canalTex, bumpMap: canalBump, bumpScale: 0.052,
      roughness: 0.34, metalness: 0.10
    }));
    water.receiveShadow = true;
    scene.add(water);

    function bank(w, h, d, y, z) {
      var g = new THREE.BoxGeometry(w, h, d);
      g.translate(0, y, z);
      g.applyMatrix4(rotM);
      push('bank', g);
    }
    bank(36, 0.56, 0.7, 0.28, 0.28);
    bank(36, 0.56, 0.7, 0.28, 6.92);
    bank(36, 0.12, 1.0, 0.6, 0.26);
    bank(36, 0.12, 1.0, 0.6, 6.94);
  })();

  /* ---------------------------------------------------------------- bridge */
  (function () {
    var span = 7.6, h = 1.05, wide = 2.9, r = 2.6, BX = -0.6;
    var s = new THREE.Shape();
    s.moveTo(-span / 2, 0);
    s.lineTo(span / 2, 0);
    s.lineTo(span / 2, h);
    s.lineTo(-span / 2, h);
    s.closePath();
    var hole = new THREE.Path();
    hole.moveTo(-r, -0.16);
    hole.absarc(0, -0.16, r, Math.PI, 0, true);
    hole.closePath();
    s.holes.push(hole);

    var PM = new THREE.Matrix4().makeRotationY(Math.PI / 2 + CANAL_ROT);
    PM.setPosition(BX, 0, 3.6);

    var g = new THREE.ExtrudeGeometry(s, { depth: wide, bevelEnabled: false, curveSegments: 22 });
    g.translate(0, 0.02, -wide / 2);
    g.applyMatrix4(PM);
    push('stone', g);

    [-1, 1].forEach(function (side) {
      var p = new THREE.BoxGeometry(span * 0.98, 0.44, 0.26);
      p.translate(0, h + 0.22, side * (wide / 2 - 0.13));
      p.applyMatrix4(PM);
      push('stone', p);
    });
    [-1, 1].forEach(function (sx) {
      [-1, 1].forEach(function (sz) {
        var q = new THREE.BoxGeometry(0.38, 0.56, 0.38);
        q.translate(sx * span * 0.47, h + 0.28, sz * (wide / 2 - 0.12));
        q.applyMatrix4(PM);
        push('stone', q);
      });
    });
    /* balusters between deck and coping */
    [-1, 1].forEach(function (side) {
      for (var t = -2.5; t <= 2.5; t += 0.85) {
        var b = new THREE.BoxGeometry(0.1, 0.34, 0.1);
        b.translate(t, h + 0.24, side * (wide / 2 - 0.13));
        b.applyMatrix4(PM);
        push('stone', b);
      }
    });
  })();

  /* ---------------------------------------------------------------- facades */
  function facadeGlass(cx, cz, w, d, y0, floorH, floors, k) {
    k = k === undefined ? 0.86 : k;
    for (var f = 0; f < floors; f++) {
      var y = y0 + f * floorH + floorH * 0.55;
      var hh = floorH * 0.30;
      var gw = w * k, gd = d * 0.8;
      push('glass', place(new THREE.BoxGeometry(gw, hh, 0.07), cx, y, cz + d / 2 + 0.02));
      push('glass', place(new THREE.BoxGeometry(gw, hh, 0.07), cx, y, cz - d / 2 - 0.02));
      push('glass', place(new THREE.BoxGeometry(0.07, hh, gd), cx + w / 2 + 0.02, y, cz));
      push('glass', place(new THREE.BoxGeometry(0.07, hh, gd), cx - w / 2 - 0.02, y, cz));

      /* mullions and sills — the joint reads long before the glass does */
      var nx = Math.max(2, Math.round(gw / 1.15));
      for (var i = 1; i < nx; i++) {
        var ox = -gw / 2 + i * gw / nx;
        box('wall2', 0.055, hh + 0.04, 0.1, cx + ox, y, cz + d / 2 + 0.075);
        box('wall2', 0.055, hh + 0.04, 0.1, cx + ox, y, cz - d / 2 - 0.075);
      }
      box('wall2', gw + 0.1, 0.055, 0.1, cx, y - hh / 2, cz + d / 2 + 0.075);
      box('wall2', gw + 0.1, 0.055, 0.1, cx, y - hh / 2, cz - d / 2 - 0.075);
      var nz = Math.max(2, Math.round(gd / 1.15));
      for (var j = 1; j < nz; j++) {
        var oz = -gd / 2 + j * gd / nz;
        box('wall2', 0.1, hh + 0.04, 0.055, cx + w / 2 + 0.075, y, cz + oz);
        box('wall2', 0.1, hh + 0.04, 0.055, cx - w / 2 - 0.075, y, cz + oz);
      }
    }
  }

  /* — Great Hall — */
  (function () {
    var x = -7.0, z = -7.8, w = 10.0, d = 6.8, h = 4.8;
    box('stone', w + 0.6, 0.42, d + 0.6, x, 0.21, z);
    softBox('wall', w, h, d, x, h / 2, z, 0, 0.07);
    box('wall2', w + 0.44, 0.24, d + 0.44, x, h + 0.12, z);
    ridgeRoof('roof', w + 1.4, d + 1.4, 2.2, x, h + 0.24, z, 0);
    for (var i = -3; i <= 3; i++) {
      cyl('wall', 0.19, 0.21, 4.3, x + i * 1.38, 2.35, z + d / 2 + 0.62, 12);
    }
    box('wall2', 9.6, 0.3, 0.56, x, 4.5, z + d / 2 + 0.62);
    box('stone', 9.0, 0.24, 2.6, x, 0.12, z + d / 2 + 1.25);
    box('stone', 7.8, 0.24, 0.8, x, 0.36, z + d / 2 + 1.9);
    push('glass', place(new THREE.BoxGeometry(2.4, 3.0, 0.12), x, 1.7, z + d / 2 + 0.05));
    facadeGlass(x, z, w, d, 1.3, 3.2, 1, 0.72);
    box('wall2', 2.2, 2.4, 2.2, x, h + 2.8, z);
    ridgeRoof('slate', 2.7, 2.7, 1.35, x, h + 4.0, z, 0);
    cyl('metal', 0.035, 0.035, 1.3, x, h + 5.15, z, 6);
    cyl('glass', 0.4, 0.4, 0.09, x, h + 3.4, z + 1.12, 16);
  })();

  /* — Library tower — */
  (function () {
    var x = 6.4, z = -8.2, w = 6.2, d = 6.2;
    box('stone', w + 0.6, 0.42, d + 0.6, x, 0.21, z);
    softBox('wall', w, 4.2, d, x, 2.1, z, 0, 0.08);
    box('wall2', w + 0.34, 0.26, d + 0.34, x, 4.33, z);
    softBox('wall', w - 0.7, 4.1, d - 0.7, x, 6.4, z, 0, 0.07);
    box('wall2', w + 0.08, 0.26, d + 0.08, x, 8.53, z);
    softBox('wall', w - 1.7, 2.4, d - 1.7, x, 9.9, z, 0, 0.06);
    box('wall2', 3.3, 0.24, 3.3, x, 11.2, z);
    for (var i = -3; i <= 3; i++) {
      box('wall2', 0.16, 3.7, 0.24, x + i * 0.82, 6.4, z + d / 2 + 0.08);
      box('wall2', 0.24, 3.7, 0.16, x + w / 2 + 0.08, 6.4, z + i * 0.82);
    }
    facadeGlass(x, z, w, d, 1.2, 4.0, 1, 0.76);
    push('glass', place(new THREE.BoxGeometry(2.1, 2.9, 0.13), x, 1.45, z + d / 2 + 0.04));
    box('stone', 2.9, 0.14, 1.1, x, 0.09, z + d / 2 + 0.55);
    box('metal', 1.1, 0.6, 1.1, x + 1.0, 11.6, z - 0.9);
  })();

  /* — West studio row — */
  (function () {
    var x = -13.8, z = -2.8, w = 4.8, d = 9.2, h = 3.6;
    box('stone', w + 0.5, 0.32, d + 0.5, x, 0.16, z);
    softBox('wall2', w, h, d, x, h / 2, z, 0, 0.07);
    ridgeRoof('slate', w + 1.0, d + 1.1, 1.35, x, h, z, 0);
    facadeGlass(x, z, w, d, 0.8, 1.5, 2, 0.74);
    box('wall', 1.0, 1.3, 1.0, x + 1.1, h + 0.65, z - 2.5);
  })();

  /* — East teaching block — */
  (function () {
    var x = 13.6, z = -2.4, w = 6.0, d = 8.0, h = 5.2;
    box('stone', w + 0.5, 0.32, d + 0.5, x, 0.16, z);
    softBox('wall', w, h, d, x, h / 2, z, 0, 0.07);
    box('wall2', w + 0.28, 0.36, 0.28, x, h + 0.16, z + d / 2);
    box('wall2', w + 0.28, 0.36, 0.28, x, h + 0.16, z - d / 2);
    box('wall2', 0.28, 0.36, d, x + w / 2, h + 0.16, z);
    box('wall2', 0.28, 0.36, d, x - w / 2, h + 0.16, z);
    facadeGlass(x, z, w, d, 0.85, 1.5, 3, 0.82);
    box('wall2', 1.8, 1.4, 1.8, x - 1.3, h + 0.7, z - 1.1);
    box('metal', 0.85, 0.45, 0.85, x + 1.5, h + 0.5, z + 2.1);
    box('wall2', 0.1, 0.22, 2.8, x - w / 2 - 0.8, 3.0, z + 1.0);
  })();

  /* — Domed pavilion — */
  (function () {
    var x = 12.0, z = 7.0, r = 2.0;
    cyl('stone', r + 0.42, r + 0.52, 0.42, x, 0.21, z, 32);
    cyl('wall', r, r + 0.04, 3.1, x, 1.97, z, 32);
    for (var i = 0; i < 8; i++) {
      var a = i / 8 * Math.PI * 2 + 0.19;
      box('wall2', 0.16, 3.1, 0.32, x + Math.cos(a) * (r + 0.05), 1.97, z + Math.sin(a) * (r + 0.05), -a);
    }
    cyl('wall2', r + 0.3, r + 0.3, 0.3, x, 3.66, z, 32);
    var dome = new THREE.SphereGeometry(r + 0.12, 30, 14, 0, Math.PI * 2, 0, Math.PI / 2);
    push('slate', place(dome, x, 3.8, z));
    cyl('metal', 0.045, 0.045, 0.9, x, 5.9, z, 8);
    cyl('gold', 0.24, 0.05, 0.3, x, 5.72, z, 12);
    /* turned finial: tiny radii at each shoulder give the highlight a path */
    var prof = [[0, 0], [0.13, 0], [0.15, 0.05], [0.08, 0.13], [0.045, 0.34], [0, 0.44]];
    var lathe = new THREE.LatheGeometry(prof.map(function (p) { return new THREE.Vector2(p[0], p[1]); }), 12);
    push('gold', place(lathe, x, 6.26, z));
    /* dentils under the drum cornice */
    for (var d = 0; d < 24; d++) {
      var a = d / 24 * Math.PI * 2;
      box('wall2', 0.1, 0.1, 0.14, x + Math.cos(a) * (r + 0.22), 3.52, z + Math.sin(a) * (r + 0.22), -a);
    }
    push('glass', place(new THREE.BoxGeometry(1.3, 2.6, 0.1), x, 1.3, z + r + 0.01));
  })();

  /* — Gate (paifang) — */
  (function () {
    var x = -1.0, z = 11.0;
    var cols = [-3.2, -1.15, 1.15, 3.2];
    for (var i = 0; i < cols.length; i++) {
      var hgt = Math.abs(cols[i]) > 2 ? 3.0 : 3.6;
      box('stone', 0.9, 0.24, 0.9, x + cols[i], 0.12, z);
      box('wall2', 0.56, hgt, 0.56, x + cols[i], hgt / 2, z);
    }
    /* low wing walls between the piers */
    box('wall2', 2.0, 1.0, 0.34, x - 2.15, 0.5, z);
    box('wall2', 2.0, 1.0, 0.34, x + 2.15, 0.5, z);
    /* centre bay: lintel + sloped roof */
    box('wall2', 2.7, 0.34, 0.5, x, 3.05, z);
    ridgeRoof('roof', 3.2, 1.1, 0.62, x, 3.22, z, 0);
    /* upper lintel over the centre bay only */
    box('wall2', 4.2, 0.3, 0.5, x, 3.66, z);
    /* stepped roofs: centre highest */
    ridgeRoof('roof', 4.2, 1.15, 1.0, x, 3.80, z, 0);
    ridgeRoof('roof', 2.5, 1.05, 0.62, x - 2.28, 3.20, z, 0);
    ridgeRoof('roof', 2.5, 1.05, 0.62, x + 2.28, 3.20, z, 0);
    /* brackets under the eaves */
    for (var b = -1; b <= 1; b++) {
      box('wall2', 0.14, 0.16, 0.62, x + b * 1.25, 3.44, z);
    }
    /* capitals, plaque and ridge finials: small parts that catch the light */
    for (var i = 0; i < cols.length; i++) {
      var ch = Math.abs(cols[i]) > 2 ? 3.0 : 3.6;
      box('wall2', 0.78, 0.13, 0.78, x + cols[i], ch - 0.06, z);
      box('stone', 0.68, 0.1, 0.68, x + cols[i], 0.27, z);
    }
    box('wall2', 2.34, 0.62, 0.07, x, 3.07, z + 0.31);
    box('metal', 2.02, 0.42, 0.08, x, 3.07, z + 0.36);
    [[0, 4.86], [-2.28, 3.86], [2.28, 3.86]].forEach(function (p) {
      push('gold', place(new THREE.SphereGeometry(0.1, 10, 8), x + p[0], p[1], z));
    });
    [-2.28, 2.28].forEach(function (o) {
      box('wall2', 0.12, 0.14, 0.5, x + o, 3.02, z);
    });
  })();

  /* — paths — */
  (function () {
    plate('path', 2.7, 3.4, -0.6, 9.5, 0.04);
    plate('path', 32, 1.9, 0, 0.35, 0.042);
    plate('path', 1.7, 5.0, 6.6, -2.2, 0.04);
    plate('path', 1.7, 4.4, -6.4, -2.4, 0.04);
    plate('path', 1.5, 5.6, 13.4, 3.4, 0.04, 0.42);
    plate('path', 2.4, 2.4, 9.1, 6.0, 0.04, 0.5);
    plate('path', 2.6, 1.4, -0.6, 7.45, 0.04);
  })();

  /* — fountain on the approach plaza — */
  (function () {
    var x = -1.0, z = 7.9;
    cyl('stone', 1.45, 1.55, 0.34, x, 0.17, z, 30);
    cyl('stone', 1.2, 1.2, 0.1, x, 0.36, z, 30);
    push('glass', place(new THREE.CylinderGeometry(1.16, 1.16, 0.06, 30), x, 0.39, z));
    cyl('wall2', 0.16, 0.22, 0.9, x, 0.9, z, 10);
    cyl('stone', 0.5, 0.6, 0.12, x, 1.3, z, 18);
  })();

  /* — low annex east of the canal — */
  (function () {
    var x = 17.4, z = 1.6, w = 3.6, d = 7.0, h = 3.0;
    box('stone', w + 0.4, 0.26, d + 0.4, x, 0.13, z);
    softBox('wall2', w, h, d, x, h / 2, z, 0, 0.07);
    ridgeRoof('slate', w + 0.9, d + 1.0, 1.1, x, h, z, 0);
    facadeGlass(x, z, w, d, 0.7, 1.3, 2, 0.7);
  })();

  /* — benches along the promenade — */
  (function () {
    for (var x = -12.5; x <= 12.5; x += 4.2) {
      box('wood', 1.5, 0.12, 0.44, x, 0.46, -1.95);
      box('wood', 0.12, 0.4, 0.44, x - 0.7, 0.28, -1.95);
      box('wood', 0.12, 0.4, 0.44, x + 0.7, 0.28, -1.95);
    }
  })();

  /* — lamps: one turned profile reused along the promenade — */
  (function () {
    var profile = [[0, 0], [0.075, 0], [0.09, 0.05], [0.055, 0.13],
      [0.043, 1.48], [0.075, 1.56], [0.09, 1.7]];
    var postGeo = new THREE.LatheGeometry(
      profile.map(function (p) { return new THREE.Vector2(p[0], p[1]); }), 8);
    for (var x = -14; x <= 14; x += 3.4) {
      push('metal', place(postGeo.clone(), x, 0, 1.32));
      cyl('gold', 0.15, 0.12, 0.16, x, 1.75, 1.32, 8);
      push('glass', place(new THREE.SphereGeometry(0.085, 8, 6), x, 1.66, 1.32));
    }
  })();

  /* ---------------------------------------------------------------- merge */
  function merge(list) {
    if (!list.length) return null;
    var nonIdx = [], total = 0, i;
    for (i = 0; i < list.length; i++) {
      var g = list[i].index ? list[i].toNonIndexed() : list[i];
      nonIdx.push(g);
      total += g.attributes.position.count;
    }
    var pos = new Float32Array(total * 3);
    var nor = new Float32Array(total * 3);
    var uv = new Float32Array(total * 2);
    var o = 0;
    for (i = 0; i < nonIdx.length; i++) {
      var gg = nonIdx[i];
      pos.set(gg.attributes.position.array, o * 3);
      nor.set(gg.attributes.normal.array, o * 3);
      if (gg.attributes.uv) uv.set(gg.attributes.uv.array, o * 2);
      o += gg.attributes.position.count;
      gg.dispose();
    }
    var out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    out.computeBoundingSphere();
    return out;
  }

  Object.keys(buckets).forEach(function (k) {
    var geo = merge(buckets[k]);
    if (!geo) return;
    var mesh = new THREE.Mesh(geo, M[k] || M.wall);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  });

  /* ---------------------------------------------------------------- trees */
  (function () {
    var spots = [];
    var blocks = [
      [-12.4, -11.6, -1.6, -2.4],
      [2.9, -11.8, 9.9, -4.8],
      [-16.6, -8.4, -11.0, 2.2],
      [10.2, -6.8, 17.0, 2.2],
      [7.0, 5.4, 12.2, 10.6],
      [-5.0, 9.2, 3.4, 12.4]
    ];
    function cluster(cx, cz, rad, n) {
      for (var i = 0; i < n; i++) {
        var a = Math.random() * Math.PI * 2, rr = Math.sqrt(Math.random()) * rad;
        var x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
        if (Math.abs(z - 3.6) < 4.2 && Math.abs(x + 0.6) < 3.6) continue;
        var bad = false;
        for (var j = 0; j < blocks.length; j++) {
          var b = blocks[j];
          if (x > b[0] && x < b[2] && z > b[1] && z < b[3]) { bad = true; break; }
        }
        if (!bad) spots.push([x, z]);
      }
    }
    cluster(-13.6, 9.2, 2.8, 12);
    cluster(15.2, 1.6, 2.4, 12);
    cluster(-16.2, -10.4, 2.8, 12);
    cluster(13.2, 10.0, 3.2, 14);
    cluster(4.4, -1.4, 2.2, 11);
    cluster(-3.2, -5.0, 2.0, 9);
    cluster(-10.4, 8.2, 1.6, 6);
    for (var x = -15; x <= 15; x += 2.6) spots.push([x, -1.5 + Math.random() * 0.3]);

    var canopyGeo = new THREE.IcosahedronGeometry(1, 1);
    canopyGeo.scale(1, 0.78, 1);
    var canopy = new THREE.InstancedMesh(canopyGeo, std(0xffffff, 0.92), spots.length);
    canopy.castShadow = true;
    canopy.receiveShadow = true;

    var trunkGeo = new THREE.CylinderGeometry(0.06, 0.09, 1, 5);
    trunkGeo.translate(0, 0.5, 0);
    var trunk = new THREE.InstancedMesh(trunkGeo, std(0x7E6647, 0.95), spots.length);
    trunk.castShadow = true;

    var m = new THREE.Matrix4(), q = new THREE.Quaternion(), col = new THREE.Color();
    for (var i = 0; i < spots.length; i++) {
      var s = 0.5 + Math.random() * 0.45;
      var th = 0.44 + s * 0.5;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI);
      m.compose(
        new THREE.Vector3(spots[i][0] * SPREAD, th + s * 0.52, spots[i][1] * SPREAD),
        q, new THREE.Vector3(s * (0.9 + Math.random() * 0.3), s, s * (0.9 + Math.random() * 0.3))
      );
      canopy.setMatrixAt(i, m);
      var golden = Math.random() < 0.26;
      col.setHex(golden ? C.gold : (Math.random() < 0.5 ? C.leafA : C.leafB));
      col.offsetHSL(0, 0, (Math.random() - 0.5) * 0.045);
      canopy.setColorAt(i, col);

      m.compose(new THREE.Vector3(spots[i][0] * SPREAD, 0, spots[i][1] * SPREAD),
        new THREE.Quaternion(), new THREE.Vector3(s, th + s * 0.6, s));
      trunk.setMatrixAt(i, m);
    }
    canopy.instanceMatrix.needsUpdate = true;
    if (canopy.instanceColor) canopy.instanceColor.needsUpdate = true;
    scene.add(canopy);
    scene.add(trunk);
  })();


  /* ---------------------------------------------------------------- ambient motes */
  var motes = (function () {
    var N = isSmall ? 170 : 520;
    var pos = new Float32Array(N * 3);
    var phase = new Float32Array(N);
    var spd = new Float32Array(N);
    var amp = new Float32Array(N);
    for (var i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 46;
      pos[i * 3 + 1] = Math.random() * 20;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 34;
      phase[i] = Math.random() * Math.PI * 2;
      spd[i] = 0.24 + Math.random() * 0.62;
      amp[i] = 0.3 + Math.random() * 0.8;
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));

    var cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    var c2 = cv.getContext('2d');
    var rg = c2.createRadialGradient(32, 32, 0, 32, 32, 32);
    rg.addColorStop(0, 'rgba(255,255,255,1)');
    rg.addColorStop(0.45, 'rgba(255,255,255,.55)');
    rg.addColorStop(1, 'rgba(255,255,255,0)');
    c2.fillStyle = rg;
    c2.fillRect(0, 0, 64, 64);
    var sprite = new THREE.CanvasTexture(cv);
    sprite.colorSpace = THREE.SRGBColorSpace;

    var mat = new THREE.PointsMaterial({
      size: 0.26, map: sprite, color: 0xB29266,
      transparent: true, opacity: 0.55, depthWrite: false,
      sizeAttenuation: true, alphaTest: 0.01
    });
    var pts = new THREE.Points(g, mat);
    pts.frustumCulled = false;
    scene.add(pts);

    return {
      geo: g, mat: mat, pos: pos, phase: phase, spd: spd, amp: amp, n: N,
      update: function (t, dt) {
        for (var i = 0; i < N; i++) {
          var o = i * 3;
          pos[o + 1] += spd[i] * dt;
          pos[o] += Math.sin(t * 0.28 + phase[i]) * amp[i] * dt * 0.9;
          pos[o + 2] += Math.cos(t * 0.21 + phase[i] * 1.7) * amp[i] * dt * 0.7;
          if (pos[o + 1] > 21) { pos[o + 1] = -0.5; }
          if (pos[o] > 23) pos[o] = -23;
          if (pos[o] < -23) pos[o] = 23;
          if (pos[o + 2] > 17) pos[o + 2] = -17;
          if (pos[o + 2] < -17) pos[o + 2] = 17;
        }
        g.attributes.position.needsUpdate = true;
      }
    };
  })();

  /* ---------------------------------------------------------------- camera */
  var P = new URLSearchParams(Q);
  function qnum(k, def) { var v = parseFloat(P.get(k)); return isNaN(v) ? def : v; }

  var camDir = new THREE.Vector3(qnum('dx', 0.58), qnum('dy', 0.64), qnum('dz', 0.95)).normalize();
  var DIST = 54 * qnum('d', 0.86);
  var camLook = new THREE.Vector3(qnum('lx', -5), qnum('ly', 6.2), qnum('lz', 1.2));
  var camBase = new THREE.Vector3();
  var pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  var fit = 1;

  function resize() {
    var w = stage.clientWidth || window.innerWidth;
    var h = stage.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();

    var portrait = camera.aspect < 0.95;
    if (portrait) fit = 0.50 / camera.aspect;
    else if (camera.aspect < 1.5) fit = 1.5 / camera.aspect;
    else fit = 1;

    var lx = portrait ? qnum('plx', 3.0) : qnum('lx', -5);
    var ly = portrait ? qnum('ply', 1.0) : qnum('ly', 6.2);
    camLook.set(lx, ly, qnum('lz', 1.2));

    camBase.copy(camLook).add(camDir.clone().multiplyScalar(DIST * fit));
    camera.position.copy(camBase);
    camera.lookAt(camLook);
  }
  window.addEventListener('resize', resize);
  resize();

  window.addEventListener('pointermove', function (e) {
    pointer.tx = -(e.clientX / window.innerWidth - 0.5) * 2;
    pointer.ty = (e.clientY / window.innerHeight - 0.5) * 2;
  });

  var visible = true;
  document.addEventListener('visibilitychange', function () { visible = !document.hidden; });

  if (/probe/.test(Q)) {
    var pm = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
    pm.position.set(0, 7, 0);
    scene.add(pm);
  }

  var clock = new THREE.Clock();
  var lookAt = new THREE.Vector3();
  var camPos = new THREE.Vector3();
  var introT = reduce ? 1 : 0;
  var STILL = /still/.test(Q);
  var nFrames = 0;
  var camTmp = new THREE.Vector3();
  var t = 0;

  /* Screen projection is published before the render loop starts so the
     mascot can stay glued to the canal while the camera drifts. */
  window.__proj = function (x, y, z) {
    var v = new THREE.Vector3(x, y, z).project(camera);
    return [Math.round((v.x + 1) / 2 * window.innerWidth), Math.round((1 - v.y) / 2 * window.innerHeight)];
  };
  window.__sceneInfo = function () {
    return 'calls=' + renderer.info.render.calls + ' tri=' + renderer.info.render.triangles +
      ' dir=' + camDir.toArray().map(function (v) { return v.toFixed(2); }).join(',') +
      ' cam=' + camera.position.toArray().map(function (v) { return v.toFixed(1); }).join(',') +
      ' fov=' + camera.fov;
  };
  window.__boatWorld = null;
  window.__boatScreen = null;

  function frame() {
    requestAnimationFrame(frame);
    if (STILL && ++nFrames > 10) return;
    if (!visible) return;

    var dt = Math.min(clock.getDelta(), 1 / 20);
    t += dt;

    pointer.x += (pointer.tx - pointer.x) * 0.045;
    pointer.y += (pointer.ty - pointer.y) * 0.045;

    if (introT < 1) introT = Math.min(1, introT + dt / 3.4);
    var zoom = (1 + 0.28 * Math.pow(1 - introT, 3)) * (reduce ? 1 : 1 + 0.004 * Math.sin(t * 0.29));

    var drift = reduce ? 0 : Math.sin(t * 0.13) * 1.15;
    var driftY = reduce ? 0 : Math.sin(t * 0.19 + 1.1) * 0.26;
    camTmp.copy(camDir).multiplyScalar(DIST * fit * zoom);
    camPos.copy(camLook).add(camTmp);
    camera.position.set(
      camPos.x + pointer.x * 1.5 + drift,
      camPos.y - pointer.y * 1.0 + driftY,
      camPos.z + pointer.x * 0.45
    );
    lookAt.set(camLook.x + pointer.x * 0.5 + drift * 0.22, camLook.y + pointer.y * 0.28, camLook.z);
    camera.lookAt(lookAt);

    if (!reduce) {
      key.position.x = -20 + pointer.x * 2.2;
      key.position.z = 15 + pointer.y * 1.6;
    }
    if (canalTex && !reduce) { canalTex.offset.x = (t * 0.0045) % 1; canalBump.offset.x = (t * 0.0045) % 1; }
    motes.update(t, dt);
    renderer.render(scene, camera);

    if (window.__boatWorld) {
      window.__boatScreen = window.__proj(
        window.__boatWorld[0], window.__boatWorld[1], window.__boatWorld[2]);
    }
  }
  frame();

  window.__sceneReady = true;
})();
