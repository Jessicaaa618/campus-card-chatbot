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
    lawn: 0x93A97B,
    path: 0xC9B89A,
    wall: 0xE6D8BC,
    wall2: 0xD5C29F,
    roof: 0xAC6342,
    slate: 0x55625E,
    stone: 0xB4A588,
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

  /* ---------------------------------------------------------------- surfaces
     Procedural PBR maps, drawn once at 512². UVs are re-derived from world
     position after the merge (see worldUV), so one tile size means one
     physical scale on every wall, roof and plinth — a 4 m wall and a 10 m wall
     no longer show the same number of bricks. Colour maps stay near-white:
     the material colour carries the palette, the map carries joints, grain and
     per-stone variation. */
  var TEX = {};
  var SURF = {
    board:  { t: 'wood',    tile: 4.2, bump: 0.012 },
    ground: { t: 'plaster', tile: 7.0, bump: 0.014 },
    lawn:   { t: 'grass',   tile: 3.6, bump: 0 },
    path:   { t: 'paving',  tile: 3.0, bump: 0.020 },
    wall:   { t: 'plaster', tile: 3.0, bump: 0.012 },
    wall2:  { t: 'plaster', tile: 2.2, bump: 0.012 },
    roof:   { t: 'tile',    tile: 1.9, bump: 0.045 },
    slate:  { t: 'slate',   tile: 2.1, bump: 0.040 },
    stone:  { t: 'ashlar',  tile: 2.4, bump: 0.028 },
    wood:   { t: 'wood',    tile: 1.1, bump: 0.018 },
    bank:   { t: 'ashlar',  tile: 2.0, bump: 0.024 }
  };

  function buildSurfaces() {
    var aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    function tex(size, draw, linear) {
      var cv = document.createElement('canvas');
      cv.width = cv.height = size;
      draw(cv.getContext('2d'), size);
      var t = new THREE.CanvasTexture(cv);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
      t.anisotropy = aniso;
      return t;
    }
    function speck(c, s, n, light, dark) {
      for (var i = 0; i < n; i++) {
        c.fillStyle = Math.random() > 0.5 ? light : dark;
        var d = 0.6 + Math.random() * 1.7;
        c.fillRect(Math.random() * s, Math.random() * s, d, d);
      }
    }

    /* — lime plaster: broad trowel mottling under a fine tooth — */
    var plaster = tex(512, function (c, s) {
      c.fillStyle = '#FBF8F2'; c.fillRect(0, 0, s, s);
      for (var i = 0; i < 44; i++) {
        var x = Math.random() * s, y = Math.random() * s, r = 26 + Math.random() * 118;
        var g = c.createRadialGradient(x, y, 0, x, y, r);
        var dark = Math.random() > 0.54;
        g.addColorStop(0, dark ? 'rgba(174,156,128,.10)' : 'rgba(255,255,255,.20)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
      }
      speck(c, s, 6400, 'rgba(255,253,246,.36)', 'rgba(122,106,84,.14)');
    });
    var plasterBump = tex(256, function (c, s) {
      c.fillStyle = '#7E7E7E'; c.fillRect(0, 0, s, s);
      speck(c, s, 5200, 'rgba(255,255,255,.55)', 'rgba(0,0,0,.34)');
    }, true);

    /* — coursed ashlar: four courses, staggered joints, per-block tone — */
    function ashlarDraw(c, s, forBump) {
      var rows = 4, cols = 4, ch = s / rows, cw = s / cols;
      c.fillStyle = forBump ? '#B4B4B4' : '#F4EFE6';
      c.fillRect(0, 0, s, s);
      for (var r = 0; r < rows; r++) {
        var off = (r % 2) * cw * 0.5;
        for (var i = -1; i <= cols; i++) {
          var x = i * cw + off, y = r * ch;
          var tone = forBump ? 176 : 238 + Math.random() * 16;
          c.fillStyle = forBump
            ? 'rgb(' + tone + ',' + tone + ',' + tone + ')'
            : 'rgb(' + Math.round(tone) + ',' + Math.round(tone - 4) + ',' + Math.round(tone - 13) + ')';
          c.fillRect(x + 2, y + 2, cw - 4, ch - 4);
          if (!forBump) {
            c.fillStyle = 'rgba(255,255,255,.50)';
            c.fillRect(x + 3, y + 3, cw - 6, 2);
            c.fillStyle = 'rgba(96,82,64,.14)';
            c.fillRect(x + 3, y + ch - 7, cw - 6, 4);
            speck(c, s, 26, 'rgba(255,255,255,.32)', 'rgba(120,102,78,.12)');
          }
        }
      }
      c.strokeStyle = forBump ? '#5A5A5A' : 'rgba(122,106,84,.44)';
      c.lineWidth = 2.6;
      for (var rr = 0; rr <= rows; rr++) {
        c.beginPath(); c.moveTo(0, rr * ch); c.lineTo(s, rr * ch); c.stroke();
        var o2 = (rr % 2) * cw * 0.5;
        for (var cc = -1; cc < cols; cc++) {
          var bx = cc * cw + o2;
          c.beginPath(); c.moveTo(bx, rr * ch); c.lineTo(bx, (rr + 1) * ch); c.stroke();
        }
      }
    }
    var ashlar = tex(512, function (c, s) { ashlarDraw(c, s, false); });
    var ashlarBump = tex(256, function (c, s) { ashlarDraw(c, s, true); }, true);

    /* — barrel roof tiles: courses run across the slope, joints stagger — */
    function tileDraw(c, s, forBumpVal) {
      var rows = 5, cols = 6, ch = s / rows, cw = s / cols;
      c.fillStyle = forBumpVal ? '#9E9E9E' : '#F6EFE4';
      c.fillRect(0, 0, s, s);
      for (var r = 0; r < rows; r++) {
        var off = (r % 2) * cw * 0.5, y = r * ch;
        for (var i = -1; i <= cols; i++) {
          var x = i * cw + off;
          if (forBumpVal) {
            var g2 = c.createLinearGradient(x, 0, x + cw, 0);
            g2.addColorStop(0, '#8A8A8A'); g2.addColorStop(0.5, '#D0D0D0'); g2.addColorStop(1, '#8A8A8A');
            c.fillStyle = g2;
          } else {
            c.fillStyle = 'rgba(255,255,255,' + (0.05 + Math.random() * 0.16).toFixed(3) + ')';
          }
          c.fillRect(x + 1, y + 1, cw - 2, ch - 2);
          if (!forBumpVal) {
            c.fillStyle = 'rgba(255,252,244,.5)';
            c.fillRect(x + 2, y + 2, cw - 4, 2.2);
          }
        }
        // shadow under each course + joint shading
        c.fillStyle = forBumpVal ? 'rgba(0,0,0,.45)' : 'rgba(88,62,44,.26)';
        c.fillRect(0, y + ch - 3.4, s, 3.4);
        c.fillStyle = forBumpVal ? 'rgba(0,0,0,.28)' : 'rgba(88,62,44,.16)';
        for (var j = 0; j <= cols; j++) {
          var jx = j * cw + off;
          c.fillRect(jx - 0.9, y, 1.8, ch);
        }
      }
    }
    var tileMap = tex(512, function (c, s) { tileDraw(c, s, false); });
    var tileBump = tex(256, function (c, s) { tileDraw(c, s, true); }, true);

    /* — slate: overlapping rectangular shingles, offset per course — */
    function slateDraw(c, s, forBumpVal) {
      var rows = 5, cols = 4, ch = s / rows, cw = s / cols;
      c.fillStyle = forBumpVal ? '#9A9A9A' : '#F2EFE9';
      c.fillRect(0, 0, s, s);
      for (var r = 0; r < rows; r++) {
        var off = (r % 2) * cw * 0.5, y = r * ch;
        for (var i = -1; i <= cols; i++) {
          var x = i * cw + off;
          var tone = forBumpVal ? 168 + Math.random() * 26 : 236 + Math.random() * 18;
          c.fillStyle = 'rgb(' + Math.round(tone) + ',' + Math.round(tone) + ',' + Math.round(tone - 6) + ')';
          c.fillRect(x + 1.5, y + 1.5, cw - 3, ch - 2.5);
          if (!forBumpVal) {
            c.fillStyle = 'rgba(255,255,255,.36)';
            c.fillRect(x + 2.5, y + 2.5, cw - 5, 1.6);
            c.fillStyle = 'rgba(56,62,58,.20)';
            c.fillRect(x + 2.5, y + ch - 5, cw - 5, 3.2);
          }
        }
      }
    }
    var slateMap = tex(512, function (c, s) { slateDraw(c, s, false); });
    var slateBump = tex(256, function (c, s) { slateDraw(c, s, true); }, true);

    /* — paving: large slabs with worn joints — */
    var paving = tex(512, function (c, s) {
      var n = 3, cw = s / n;
      c.fillStyle = '#E9E2D3'; c.fillRect(0, 0, s, s);
      for (var r = 0; r < n; r++) {
        for (var i = 0; i < n; i++) {
          var tone = 236 + Math.random() * 14;
          c.fillStyle = 'rgb(' + Math.round(tone) + ',' + Math.round(tone - 3) + ',' + Math.round(tone - 11) + ')';
          c.fillRect(i * cw + 2, r * cw + 2, cw - 4, cw - 4);
        }
      }
      c.strokeStyle = 'rgba(126,110,86,.34)'; c.lineWidth = 2.4;
      for (var k = 0; k <= n; k++) {
        c.beginPath(); c.moveTo(k * cw, 0); c.lineTo(k * cw, s); c.stroke();
        c.beginPath(); c.moveTo(0, k * cw); c.lineTo(s, k * cw); c.stroke();
      }
      speck(c, s, 4200, 'rgba(255,255,255,.28)', 'rgba(110,94,72,.13)');
    });
    var pavingBump = tex(256, function (c, s) {
      var n = 3, cw = s / n;
      c.fillStyle = '#B0B0B0'; c.fillRect(0, 0, s, s);
      c.strokeStyle = '#4E4E4E'; c.lineWidth = 3;
      for (var k = 0; k <= n; k++) {
        c.beginPath(); c.moveTo(k * cw, 0); c.lineTo(k * cw, s); c.stroke();
        c.beginPath(); c.moveTo(0, k * cw); c.lineTo(s, k * cw); c.stroke();
      }
      speck(c, s, 2600, 'rgba(255,255,255,.4)', 'rgba(0,0,0,.3)');
    }, true);

    /* — grass: clumped blades over patchy ground — */
    var grass = tex(512, function (c, s) {
      c.fillStyle = '#F4F6EC'; c.fillRect(0, 0, s, s);
      for (var p = 0; p < 26; p++) {
        var x = Math.random() * s, y = Math.random() * s, r = 22 + Math.random() * 90;
        var g = c.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, 'rgba(150,168,116,.16)');
        g.addColorStop(1, 'rgba(150,168,116,0)');
        c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
      }
      for (var i = 0; i < 2600; i++) {
        var bx = Math.random() * s, by = Math.random() * s, h = 2 + Math.random() * 6;
        c.strokeStyle = Math.random() > 0.5 ? 'rgba(122,142,86,.30)' : 'rgba(186,198,150,.34)';
        c.lineWidth = 0.8;
        c.beginPath(); c.moveTo(bx, by); c.lineTo(bx + (Math.random() - 0.5) * 2, by - h); c.stroke();
      }
    });

    /* — timber: long grain, occasional knot — */
    var wood = tex(512, function (c, s) {
      c.fillStyle = '#FBF4E9'; c.fillRect(0, 0, s, s);
      for (var i = 0; i < 120; i++) {
        var y = Math.random() * s;
        c.strokeStyle = 'rgba(92,66,44,' + (0.05 + Math.random() * 0.15).toFixed(3) + ')';
        c.lineWidth = 0.5 + Math.random() * 2.2;
        c.beginPath(); c.moveTo(0, y);
        c.bezierCurveTo(s * 0.3, y + (Math.random() - 0.5) * 5, s * 0.7, y + (Math.random() - 0.5) * 5, s, y);
        c.stroke();
      }
      for (var k = 0; k < 4; k++) {
        var kx = Math.random() * s, ky = Math.random() * s;
        for (var r2 = 3; r2 < 11; r2 += 3) {
          c.strokeStyle = 'rgba(84,58,38,.16)'; c.lineWidth = 1.4;
          c.beginPath(); c.ellipse(kx, ky, r2 * 1.9, r2, 0, 0, Math.PI * 2); c.stroke();
        }
      }
    });
    var woodBump = tex(256, function (c, s) {
      c.fillStyle = '#8A8A8A'; c.fillRect(0, 0, s, s);
      for (var i = 0; i < 90; i++) {
        var y = Math.random() * s;
        c.strokeStyle = 'rgba(0,0,0,.22)'; c.lineWidth = 1 + Math.random() * 2;
        c.beginPath(); c.moveTo(0, y); c.bezierCurveTo(s * 0.3, y + 3, s * 0.7, y - 3, s, y); c.stroke();
      }
    }, true);

    TEX.noise = tex(256, function (c, s) {
      var img = c.createImageData(s, s);
      for (var i = 0; i < img.data.length; i += 4) {
        var v = 206 + Math.random() * 46;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      c.putImageData(img, 0, 0);
    }, true);

    var lib = {
      plaster: { map: plaster, bump: plasterBump },
      ashlar: { map: ashlar, bump: ashlarBump },
      tile: { map: tileMap, bump: tileBump },
      slate: { map: slateMap, bump: slateBump },
      paving: { map: paving, bump: pavingBump },
      grass: { map: grass, bump: null },
      wood: { map: wood, bump: woodBump }
    };

    Object.keys(SURF).forEach(function (k) {
      var mat = M[k], s = SURF[k], set = lib[s.t];
      if (!mat || !set) return;
      mat.map = set.map;
      if (set.bump) { mat.bumpMap = set.bump; mat.bumpScale = s.bump; }
      mat.roughnessMap = TEX.noise;
      mat.needsUpdate = true;
    });
  }

  /* World-space UVs: pick the projection plane from the vertex normal, then
     divide by the surface's physical tile size. Keeps texel density identical
     across adjoining modules and stops small boxes from showing a whole field
     of bricks. */
  function worldUV(geo, tile) {
    var p = geo.attributes.position, n = geo.attributes.normal;
    var uv = geo.attributes.uv;
    if (!p || !n || !uv) return;
    var arr = uv.array;
    for (var i = 0; i < p.count; i++) {
      var ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
      var u, v;
      if (ay >= ax && ay >= az) { u = p.getX(i); v = p.getZ(i); }
      else if (ax >= az) { u = p.getZ(i); v = p.getY(i); }
      else { u = p.getX(i); v = p.getY(i); }
      arr[i * 2] = u / tile;
      arr[i * 2 + 1] = v / tile;
    }
    uv.needsUpdate = true;
  }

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
    var TILE = 1.9;
    var ruv = [], rp = g.attributes.position;
    for (var vi = 0; vi < rp.count; vi++) {
      /* u across the roof, v measured along the slope from the eave — so tile
         courses keep their pitch on a shallow and a steep roof alike */
      var rx2 = rp.getX(vi), ry2 = rp.getY(vi), rz2 = rp.getZ(vi);
      var drop = Math.sqrt(Math.pow(hd - Math.abs(rz2), 2) + ry2 * ry2);
      ruv.push((rx2 + hw) / TILE, drop / TILE);
    }
    g.setAttribute('uv', new THREE.Float32BufferAttribute(ruv, 2));
    push(key, place(g, x, y, z, ry));

    /* Everything below is modelled in the roof's own frame, then dropped in
       through place() so a rotated roof still carries its own edges. */
    function local(k, geo, lx, ly, lz) {
      geo.translate(lx, ly, lz);
      push(k, place(geo, x, y, z, ry));
    }

    /* rolled ridge: reads as terracotta rather than a sharp cardboard fold */
    if (h > 0.5) {
      var cap = new THREE.CylinderGeometry(0.085, 0.085, w + 0.16, 10);
      cap.rotateZ(Math.PI / 2);
      local(key, cap, 0, h + 0.015, 0);
      /* ridge ends */
      [-1, 1].forEach(function (s) {
        var e = new THREE.SphereGeometry(0.085, 8, 6);
        local(key, e, s * (hw + 0.08), h + 0.015, 0);
      });
    }

    /* fascia board and drip edge at both eaves */
    [-1, 1].forEach(function (side) {
      local('wall2', new THREE.BoxGeometry(w + 0.10, 0.17, 0.075), 0, -0.03, side * (hd + 0.02));
      local('wall2', new THREE.BoxGeometry(w + 0.12, 0.05, 0.11), 0, -0.13, side * (hd + 0.03));
    });

    /* verge boards up the gable ends — the silhouette detail that separates a
       modelled roof from an extruded prism */
    var slope = Math.sqrt(h * h + hd * hd);
    var ang = Math.atan2(h, hd);
    [-1, 1].forEach(function (sx) {
      [-1, 1].forEach(function (sz) {
        var vb = new THREE.BoxGeometry(0.075, 0.10, slope);
        vb.rotateX(sz * ang);
        local('wall2', vb, sx * (hw + 0.02), h / 2, sz * hd / 2);
      });
    });
  }

  /* ---------------------------------------------------------------- renderer */
  var OPAQUE = /opaque/.test(Q);
  var renderer = new THREE.WebGLRenderer({
    antialias: true, alpha: !OPAQUE,
    powerPreference: 'high-performance',
    /* preserveDrawingBuffer keeps a second copy of every frame alive so that
       toDataURL can read it back. Nothing in the page ever does, but the copy is
       paid on every frame — off by default, on only for the screenshot harness
       (?shot=1). */
    preserveDrawingBuffer: /shot/.test(location.search)
  });
  /* 1.85 DPR on a 1440-wide window means 7.9M pixels per frame of a stylised,
     flat-shaded campus. 1.6 is 30% cheaper and the difference is invisible at
     this contrast; phones get 1.25 because they never boot the scene anyway. */
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSmall ? 1.25 : 1.6));
  renderer.setClearColor(OPAQUE ? 0xF1EBDD : 0x000000, OPAQUE ? 1 : 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.88;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  stage.appendChild(renderer.domElement);
  buildSurfaces();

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
  scene.add(new THREE.HemisphereLight(0xFFF9EF, 0xB3A487, 0.30));
  scene.add(new THREE.AmbientLight(0xFFF4E4, 0.05));

  var key = new THREE.DirectionalLight(0xFFF0DC, 2.05);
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

  var fill = new THREE.DirectionalLight(0xD6E3EE, 0.22);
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
    m.userData.noMask = true;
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

    /* coping course along both banks: regular dressed blocks, not one long
       extrusion — the joints are what make the water edge read as built */
    for (var cbx = -17.6; cbx <= 17.6; cbx += 0.92) {
      [-1, 1].forEach(function (sd) {
        var cg = new THREE.BoxGeometry(0.84, 0.10, 0.94);
        cg.translate(cbx, 0.62, sd === -1 ? 0.30 : 6.90);
        cg.applyMatrix4(rotM);
        push('stone', cg);
      });
    }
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
  /* A bay is modelled in its own frame: local X across the facade, Y up, +Z
     facing out. Change the parent frame and the same bay serves the front, the
     rear and both flanks. Every opening gets a reveal, a projecting sill and a
     glazed pane set back behind the wall face — the shadow line is what reads
     long before the glass does. */
  function windowBay(px, pz, nx, nz, u, y, ow, oh) {
    var alongX = nz !== 0;
    var tx = alongX ? 1 : 0, tz = alongX ? 0 : 1;
    var bx = px + tx * u, bz = pz + tz * u;
    var REV = 0.14;
    var F = 0.07;

    function slab(wd, ht, dep, off, du, dy, key) {
      var X = bx + tx * du + nx * off;
      var Z = bz + tz * du + nz * off;
      if (alongX) box(key, wd, ht, dep, X, y + dy, Z);
      else box(key, dep, ht, wd, X, y + dy, Z);
    }

    slab(ow, oh, 0.05, -REV * 0.78, 0, 0, 'glass');
    slab(F, oh + F, REV, -REV / 2, -ow / 2 - F / 2, 0, 'wall2');
    slab(F, oh + F, REV, -REV / 2, ow / 2 + F / 2, 0, 'wall2');
    slab(ow + F * 2, F, REV, -REV / 2, 0, oh / 2 + F / 2, 'wall2');
    slab(ow + F * 2 + 0.10, 0.085, 0.30, -0.04, 0, -oh / 2 - 0.042, 'stone');
    if (!isSmall) {
      slab(0.05, oh - 0.02, 0.07, -REV * 0.70, 0, 0, 'wall2');
      slab(ow - 0.12, 0.045, 0.07, -REV * 0.70, 0, oh * 0.12, 'wall2');
    }
  }

  /* Bays are spaced from the face width with a fixed end margin, so a wide
     elevation and a narrow one both terminate cleanly at the corner. */
  function facadeGlass(cx, cz, w, d, y0, floorH, floors, k) {
    k = k === undefined ? 0.64 : k;
    var hw = w / 2, hd = d / 2;
    var MARGIN = 0.74, TARGET = 1.8;
    var faces = [
      { len: w, px: cx, pz: cz + hd, nx: 0, nz: 1 },
      { len: w, px: cx, pz: cz - hd, nx: 0, nz: -1 },
      { len: d, px: cx + hw, pz: cz, nx: 1, nz: 0 },
      { len: d, px: cx - hw, pz: cz, nx: -1, nz: 0 }
    ];
    for (var f = 0; f < floors; f++) {
      var y = y0 + f * floorH + floorH * 0.52;
      var oh = Math.min(floorH * 0.56, 2.05);
      for (var fi = 0; fi < faces.length; fi++) {
        var F = faces[fi];
        var count = Math.max(1, Math.round((F.len - MARGIN * 2) / TARGET));
        var span = (F.len - MARGIN * 2) / count;
        var ow = Math.min(span * k, 2.05);
        for (var i = 0; i < count; i++) {
          windowBay(F.px, F.pz, F.nx, F.nz, -F.len / 2 + MARGIN + (i + 0.5) * span, y, ow, oh);
        }
      }
    }
  }

  /* Entrance on a +z wall: threshold, reveal, timber leaves, glazed transom and
     a canopy on two brackets. */
  function doorway(cx, pz, dw, dh) {
    var REV = 0.30, base = 0.30;
    box('stone', dw + 1.5, 0.15, 1.5, cx, 0.075, pz + 0.62);
    box('stone', dw + 1.0, 0.15, 1.1, cx, 0.225, pz + 0.44);
    box('wall2', 0.13, dh, REV, cx - dw / 2 - 0.06, base + dh / 2, pz - REV / 2 + 0.05);
    box('wall2', 0.13, dh, REV, cx + dw / 2 + 0.06, base + dh / 2, pz - REV / 2 + 0.05);
    box('wall2', dw + 0.26, 0.15, REV, cx, base + dh + 0.075, pz - REV / 2 + 0.05);
    push('wood', place(new THREE.BoxGeometry(dw / 2 - 0.05, dh - 0.16, 0.08), cx - dw / 4, base + dh / 2, pz - REV * 0.8));
    push('wood', place(new THREE.BoxGeometry(dw / 2 - 0.05, dh - 0.16, 0.08), cx + dw / 4, base + dh / 2, pz - REV * 0.8));
    box('wall2', 0.05, dh - 0.16, 0.10, cx, base + dh / 2, pz - REV * 0.72);
    box('glass', dw - 0.06, 0.34, 0.05, cx, base + dh - 0.19, pz - REV * 0.8);
    /* canopy */
    box('wall2', dw + 1.5, 0.10, 0.95, cx, base + dh + 0.52, pz + 0.40);
    box('wall2', dw + 1.5, 0.06, 0.14, cx, base + dh + 0.44, pz + 0.86);
    [-1, 1].forEach(function (s) {
      box('metal', 0.07, 0.5, 0.07, cx + s * (dw / 2 + 0.5), base + dh + 0.26, pz + 0.72);
    });
  }

  function parapet(x, z, w, d, y, t) {
    t = t || 0.26;
    var hh = 0.40;
    box('wall2', w, hh, t, x, y + hh / 2, z - d / 2 + t / 2);
    box('wall2', w, hh, t, x, y + hh / 2, z + d / 2 - t / 2);
    box('wall2', t, hh, d - t * 2, x - w / 2 + t / 2, y + hh / 2, z);
    box('wall2', t, hh, d - t * 2, x + w / 2 - t / 2, y + hh / 2, z);
    /* coping: a pale cap that catches the key light along the skyline */
    box('stone', w + 0.08, 0.07, t + 0.12, x, y + hh + 0.035, z - d / 2 + t / 2);
    box('stone', w + 0.08, 0.07, t + 0.12, x, y + hh + 0.035, z + d / 2 - t / 2);
    box('stone', t + 0.12, 0.07, d - t * 2, x - w / 2 + t / 2, y + hh + 0.035, z);
    box('stone', t + 0.12, 0.07, d - t * 2, x + w / 2 - t / 2, y + hh + 0.035, z);
  }

  function waterTank(x, y, z) {
    var r = 0.44, h = 0.72;
    cyl('metal', r, r, h, x, y + h / 2 + 0.34, z, 18);
    cyl('metal', 0.03, r, 0.24, x, y + h + 0.46, z, 18);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
      box('metal', 0.06, 0.34, 0.06, x + s[0] * (r - 0.08), y + 0.17, z + s[1] * (r - 0.08));
    });
  }

  /* — Great Hall: portico facing the canal, hipped tile roof, roof lantern — */
  (function () {
    var x = -7.0, z = -7.8, w = 10.0, d = 6.8, h = 4.7, b = 0.36;
    box('stone', w + 1.15, 0.18, d + 1.15, x, 0.09, z);
    box('stone', w + 0.80, 0.18, d + 0.80, x, 0.27, z);
    softBox('wall', w, h, d, x, b + h / 2, z, 0, 0.06);
    box('wall2', w + 0.42, 0.20, d + 0.42, x, b + h - 0.10, z);
    ridgeRoof('roof', w + 1.5, d + 1.5, 2.30, x, b + h, z, 0);

    /* clerestory band above the portico roof line */
    facadeGlass(x, z, w, d, b + 2.62, 1.85, 1, 0.60);

    /* portico */
    var pz = z + d / 2;
    box('stone', w * 0.88, 0.30, 1.95, x, b + 0.15, pz + 0.95);
    box('stone', w * 0.80, 0.16, 1.55, x, b + 0.38, pz + 0.78);
    for (var i = -3; i <= 3; i++) {
      var cxp = x + i * 1.32;
      cyl('stone', 0.25, 0.28, 0.16, cxp, b + 0.53, pz + 0.85, 18);
      cyl('stone', 0.185, 0.215, 3.30, cxp, b + 2.26, pz + 0.85, 18);
      cyl('stone', 0.265, 0.185, 0.20, cxp, b + 4.01, pz + 0.85, 18);
    }
    box('wall2', w * 0.88, 0.34, 0.68, x, b + 4.28, pz + 0.85);
    box('wall2', w * 0.94, 0.16, 1.10, x, b + 4.53, pz + 0.95);
    doorway(x, pz, 2.7, 3.10);

    /* roof lantern on the ridge */
    var ridge = b + h + 2.30;
    box('wall2', 2.0, 2.2, 2.0, x, ridge + 1.10, z);
    push('glass', place(new THREE.BoxGeometry(1.2, 1.1, 0.08), x, ridge + 1.35, z + 1.02));
    push('glass', place(new THREE.BoxGeometry(0.08, 1.1, 1.2), x + 1.02, ridge + 1.35, z));
    ridgeRoof('slate', 2.6, 2.6, 1.25, x, ridge + 2.20, z, 0);
    cyl('metal', 0.035, 0.035, 1.10, x, ridge + 4.05, z, 8);
    push('gold', place(new THREE.SphereGeometry(0.11, 12, 10), x, ridge + 4.66, z));

    /* rear chimney stack */
    box('stone', 0.85, 1.40, 0.85, x + 3.3, b + h + 1.40, z - 1.7);
    box('stone', 1.00, 0.12, 1.00, x + 3.3, b + h + 2.16, z - 1.7);
  })();

  /* — Library tower: three tiers, corner pilasters, parapet, roof plant — */
  (function () {
    var x = 6.4, z = -8.2, w = 6.2, d = 6.2, b = 0.36;
    box('stone', w + 1.20, 0.18, d + 1.20, x, 0.09, z);
    box('stone', w + 0.85, 0.18, d + 0.85, x, 0.27, z);

    softBox('wall', w, 4.2, d, x, b + 2.1, z, 0, 0.06);
    facadeGlass(x, z, w, d, b + 1.05, 2.70, 1, 0.58);
    box('wall2', w + 0.34, 0.20, d + 0.34, x, b + 4.20, z);
    doorway(x, z + d / 2, 2.4, 3.00);

    var y2 = b + 4.42;
    softBox('wall2', w - 0.40, 4.0, d - 0.40, x, y2 + 2.0, z, 0, 0.05);
    facadeGlass(x, z, w - 0.40, d - 0.40, y2 + 0.72, 2.55, 1, 0.56);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
      box('wall2', 0.52, 4.0, 0.52, x + s[0] * (w / 2 - 0.50), y2 + 2.0, z + s[1] * (d / 2 - 0.50));
    });
    box('wall2', w - 0.08, 0.22, d - 0.08, x, y2 + 4.0, z);

    var y3 = y2 + 4.23;
    softBox('wall', w - 1.30, 2.45, d - 1.30, x, y3 + 1.23, z, 0, 0.05);
    facadeGlass(x, z, w - 1.30, d - 1.30, y3 + 0.66, 1.50, 1, 0.54);
    box('wall2', w - 0.72, 0.24, d - 0.72, x, y3 + 2.50, z);
    parapet(x, z, w - 0.72, d - 0.72, y3 + 2.62);

    box('metal', 1.00, 0.52, 1.00, x + 1.15, y3 + 3.06, z - 1.05);
    cyl('metal', 0.14, 0.14, 0.75, x - 1.40, y3 + 3.24, z - 1.15, 8);
    cyl('metal', 0.14, 0.14, 0.75, x - 0.95, y3 + 3.24, z - 1.45, 8);
  })();

  /* — West studio row: two storeys, slate gable, chimneys — */
  (function () {
    var x = -13.8, z = -2.8, w = 4.8, d = 9.2, h = 3.8, b = 0.30;
    box('stone', w + 0.55, 0.16, d + 0.55, x, 0.08, z);
    box('stone', w + 0.30, 0.14, d + 0.30, x, 0.23, z);
    softBox('wall2', w, h, d, x, b + h / 2, z, 0, 0.06);
    facadeGlass(x, z, w, d, b + 0.72, 1.55, 2, 0.62);
    box('wall2', w + 0.30, 0.18, d + 0.30, x, b + h, z);
    ridgeRoof('slate', w + 1.05, d + 1.15, 1.42, x, b + h + 0.09, z, 0);
    box('stone', 0.62, 1.10, 0.62, x, b + h + 1.95, z - 3.15);
    box('stone', 0.74, 0.10, 0.74, x, b + h + 2.53, z - 3.15);
    box('stone', 0.52, 0.90, 0.52, x, b + h + 1.75, z + 2.55);
  })();

  /* — East teaching block: three storeys, parapet, stair head and tank — */
  (function () {
    var x = 13.6, z = -2.4, w = 6.0, d = 8.0, h = 5.4, b = 0.30;
    box('stone', w + 0.60, 0.16, d + 0.60, x, 0.08, z);
    box('stone', w + 0.35, 0.14, d + 0.35, x, 0.23, z);
    softBox('wall', w, h, d, x, b + h / 2, z, 0, 0.06);
    facadeGlass(x, z, w, d, b + 0.88, 1.52, 3, 0.64);
    box('wall2', w + 0.06, 0.22, d + 0.06, x, b + h - 0.11, z);
    parapet(x, z, w, d, b + h, 0.26);
    box('wall2', 1.9, 1.45, 1.9, x - 1.15, b + h + 0.86, z - 1.55);
    box('stone', 2.05, 0.10, 2.05, x - 1.15, b + h + 1.63, z - 1.55);
    waterTank(x + 1.65, b + h, z + 2.05);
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
    /* stone apron in front of the hall's portico */
    plate('path', 10.6, 2.6, -7.0, -2.55, 0.045);
    plate('path', 3.0, 6.4, 10.6, -6.4, 0.045);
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
    /* roofs keep the UVs authored with their slope, not a world projection */
    if (SURF[k] && k !== 'roof' && k !== 'slate') worldUV(geo, SURF[k].tile);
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

    /* Three overlapping lobes per tree instead of one ball: the silhouette
       gets a crown and a shadow with some structure, for two extra instances. */
    var LOBES = 3;
    var canopyGeo = new THREE.IcosahedronGeometry(1, 1);
    canopyGeo.scale(1, 0.82, 1);
    var canopy = new THREE.InstancedMesh(canopyGeo, std(0xffffff, 0.86), spots.length * LOBES);
    canopy.castShadow = true;
    canopy.receiveShadow = true;

    var trunkGeo = new THREE.CylinderGeometry(0.055, 0.10, 1, 6);
    trunkGeo.translate(0, 0.5, 0);
    var trunk = new THREE.InstancedMesh(trunkGeo, std(0x7E6647, 0.95), spots.length);
    trunk.castShadow = true;

    var m = new THREE.Matrix4(), q = new THREE.Quaternion(), col = new THREE.Color();
    for (var i = 0; i < spots.length; i++) {
      var s = 0.5 + Math.random() * 0.45;
      var th = 0.44 + s * 0.5;
      var golden = Math.random() < 0.24;
      var base = golden ? C.gold : (Math.random() < 0.5 ? C.leafA : C.leafB);
      for (var l = 0; l < LOBES; l++) {
        var lx = l === 0 ? 0 : (l === 1 ? -1 : 1) * s * 0.42;
        var lz = l === 0 ? 0 : s * 0.30;
        var ls = l === 0 ? 1 : 0.68 + Math.random() * 0.16;
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI);
        m.compose(
          new THREE.Vector3(spots[i][0] * SPREAD + lx, th + s * (l === 0 ? 0.58 : 0.36) + s * ls * 0.30, spots[i][1] * SPREAD + lz),
          q, new THREE.Vector3(s * ls * 1.05, s * ls * 0.92, s * ls * 1.05)
        );
        canopy.setMatrixAt(i * LOBES + l, m);
        col.setHex(base);
        col.offsetHSL(0, (Math.random() - 0.5) * 0.05, (Math.random() - 0.5) * 0.05 + (l === 0 ? 0 : 0.015));
        canopy.setColorAt(i * LOBES + l, col);
      }
      m.compose(new THREE.Vector3(spots[i][0] * SPREAD, 0, spots[i][1] * SPREAD),
        new THREE.Quaternion(), new THREE.Vector3(s * 0.9, th + s * 0.5, s * 0.9));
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
    pts.userData.noMask = true;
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
    if (RAYS) RAYS.resize(w, h);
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

  /* ---------------------------------------------------------------- sun rays
     Screen-space shafts in the spirit of the classic mask march: pass one
     renders the scene flat black on white at half resolution, which is exactly
     the open-sky mask; pass two marches every pixel toward the projected sun and
     accumulates that mask with decay; pass three adds the result over the frame.
     Roofs, canopies and the gate carve the shafts — no geometry is added for
     light. */
  var RAYS = (function () {
    if (isSmall || reduce) return null;

    var maskRT = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: true });
    var rayRT = new THREE.WebGLRenderTarget(4, 4, {
      depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter
    });
    rayRT.texture.colorSpace = THREE.NoColorSpace;

    var quadGeo = new THREE.PlaneGeometry(2, 2);
    var quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    var maskMat = new THREE.MeshBasicMaterial({ color: 0x000000 });

    var rayMat = new THREE.ShaderMaterial({
      uniforms: {
        tMask: { value: maskRT.texture },
        uSun: { value: new THREE.Vector2(0.5, 0.8) },
        uDensity: { value: 0.90 },
        uDecay: { value: 0.968 },
        uStrength: { value: 0.0 },
        uClip: { value: 0.0 },
        uTint: { value: new THREE.Color(0xFFE7C2) }
      },
      vertexShader: [
        'varying vec2 vUv;',
        'void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }'
      ].join('\n'),
      fragmentShader: [
        'precision highp float;',
        'varying vec2 vUv;',
        'uniform sampler2D tMask;',
        'uniform vec2 uSun;',
        'uniform float uDensity, uDecay, uStrength, uClip;',
        'uniform vec3 uTint;',
        'void main(){',
        '  vec2 d = (vUv - uSun) * uDensity / 28.0;',
        '  vec2 t = vUv;',
        '  float sum = 0.0, w = 1.0, ws = 0.0;',
        '  for (int i = 0; i < 28; i++){',
        '    t -= d;',
        '    if (t.x > 0.0 && t.x < 1.0 && t.y > 0.0 && t.y < 1.0) sum += texture2D(tMask, t).r * w;',
        '    ws += w; w *= uDecay;',
        '  }',
        '  float rays = sum / max(ws, 0.0001);',
        '  float open = smoothstep(0.05, 0.62, texture2D(tMask, vUv).r);',
        '  float keep = smoothstep(uClip - 0.05, uClip + 0.005, vUv.x);',
        '  gl_FragColor = vec4(uTint * rays * uStrength * open * keep, 1.0);',
        '}'
      ].join('\n')
    });

    var rayScene = new THREE.Scene();
    rayScene.add(new THREE.Mesh(quadGeo, rayMat));

    var compScene = new THREE.Scene();
    /* Custom blend so the light adds to RGB but leaves the canvas alpha alone —
       the page background has to stay transparent behind the diorama. */
    compScene.add(new THREE.Mesh(quadGeo, new THREE.MeshBasicMaterial({
      map: rayRT.texture, transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      depthTest: false, depthWrite: false, opacity: 1
    })));

    /* The visible sun is nudged into frame from the key light's direction: with
       the whole shaft pattern off-screen there is nothing to shape, and the
       offset is small enough to stay consistent with the cast shadows. */
    var rayQ = parseFloat(new URLSearchParams(location.search).get('rays'));
    var boost = isNaN(rayQ) ? 1 : rayQ;
    var nudge = new THREE.Vector2(0.26, -0.10);
    var sunDir = new THREE.Vector3();
    var sunPoint = new THREE.Vector3();
    var clearCol = new THREE.Color();
    var isOpen = false;

    function sunUV() {
      sunDir.copy(key.position).normalize();
      sunPoint.copy(camera.position).addScaledVector(sunDir, 140);
      var v = sunPoint.project(camera);
      return { x: v.x * 0.5 + 0.5, y: v.y * 0.5 + 0.5, z: v.z };
    }

    return {
      resize: function (w, h) {
        var dpr = renderer.getPixelRatio();
        var mw = Math.max(2, Math.round(w * dpr * 0.5));
        var mh = Math.max(2, Math.round(h * dpr * 0.5));
        maskRT.setSize(mw, mh);
        rayRT.setSize(mw, mh);
      },
      update: function () {
        if (!isOpen) isOpen = true;
        renderer.getClearColor(clearCol);
        var clearAlpha = renderer.getClearAlpha();

        /* sky mask */
        var hidden = [];
        scene.traverse(function (o) {
          if (o.userData && o.userData.noMask && o.visible) { o.visible = false; hidden.push(o); }
        });
        scene.overrideMaterial = maskMat;
        renderer.setRenderTarget(maskRT);
        renderer.setClearColor(0xffffff, 1);
        renderer.clear();
        renderer.render(scene, camera);
        scene.overrideMaterial = null;
        for (var i = 0; i < hidden.length; i++) hidden[i].visible = true;

        /* march toward the sun, fading it out as it leaves frame */
        var u = sunUV();
        var edge = Math.min(Math.min(u.x, 1 - u.x), Math.min(u.y, 1 - u.y));
        var fade = Math.max(0, Math.min(1, (edge + 0.30) / 0.34));
        /* The chat card is translucent, so the shafts would read straight
           through it. Stop the pass at its left edge instead of dimming the
           whole effect to the point of invisibility. The stage is mirrored, so
           a screen x maps to 1 - x / width in texture space. */
        var card = document.querySelector('.panel');
        if (card) {
          var cr = card.getBoundingClientRect();
          rayMat.uniforms.uClip.value = 1 - cr.left / window.innerWidth;
        }
        rayMat.uniforms.uSun.value.set(u.x + nudge.x, u.y + nudge.y);
        rayMat.uniforms.uStrength.value = 0.34 * fade * fade * boost;
        renderer.setRenderTarget(rayRT);
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        renderer.render(rayScene, quadCam);

        /* composite over the finished frame */
        renderer.setRenderTarget(null);
        renderer.setClearColor(clearCol, clearAlpha);
        renderer.autoClear = false;
        renderer.render(compScene, quadCam);
        renderer.autoClear = true;
      }
    };
  })();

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
  var stat = { calls: 0, tris: 0 };
  window.__sceneInfo = function () {
    return 'calls=' + stat.calls + ' tri=' + stat.tris +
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
    stat.calls = renderer.info.render.calls;
    stat.tris = renderer.info.render.triangles;
    if (RAYS) RAYS.update();

    if (window.__boatWorld) {
      window.__boatScreen = window.__proj(
        window.__boatWorld[0], window.__boatWorld[1], window.__boatWorld[2]);
    }
  }
  frame();

  window.__sceneReady = true;
})();
