// Zero-dependency ISO/IEC 18004 QR Code (Model 2, Byte mode, EC Level L) SVG builder.
// Used locally in the browser for desktop-to-phone onboarding handoff so tokens never leave to third-party QR APIs.
(function (global) {
  'use strict';

  // Capacities & RS blocks for Versions 1..10, Error Correction Level L:
  // [version, size, dataCodewords, ecPerBlock, blocksG1, dcG1, blocksG2, dcG2, alignmentCoords]
  var VERSIONS = [
    null,
    [1,  21,  19,  7, 1, 19, 0,  0, []],
    [2,  25,  34, 10, 1, 34, 0,  0, [6, 18]],
    [3,  29,  55, 15, 1, 55, 0,  0, [6, 22]],
    [4,  33,  80, 20, 1, 80, 0,  0, [6, 26]],
    [5,  37, 108, 26, 1,108, 0,  0, [6, 30]],
    [6,  41, 136, 18, 2, 68, 0,  0, [6, 34]],
    [7,  45, 156, 20, 2, 78, 0,  0, [6, 22, 38]],
    [8,  49, 194, 24, 2, 97, 0,  0, [6, 24, 42]],
    [9,  53, 232, 30, 2,116, 0,  0, [6, 26, 46]],
    [10, 57, 274, 18, 2, 68, 2, 69, [6, 28, 50]]
  ];

  // GF(256) with primitive poly 0x11d (285)
  var GF_EXP = new Uint8Array(512);
  var GF_LOG = new Uint8Array(256);
  (function initGf() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) GF_EXP[j] = GF_EXP[j - 255];
  })();

  function gfMul(a, b) {
    return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1).fill(0);
      var factor = GF_EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeEc(data, ecCount) {
    var gen = rsGenerator(ecCount);
    var res = new Array(ecCount).fill(0);
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ res[0];
      res.shift();
      res.push(0);
      if (factor !== 0) {
        for (var j = 0; j < ecCount; j++) {
          res[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return res;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str));
    var out = [];
    for (var i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0xff);
    return out;
  }

  function pickVersion(byteLen) {
    for (var v = 1; v < VERSIONS.length; v++) {
      var spec = VERSIONS[v];
      var countBits = v <= 9 ? 8 : 16;
      var neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= spec[2] * 8) return spec;
    }
    return null;
  }

  function encodeData(bytes, spec) {
    var ver = spec[0];
    var capBytes = spec[2];
    var capBits = capBytes * 8;
    var bits = [];
    function pushBits(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }
    pushBits(0x4, 4); // Byte mode
    pushBits(bytes.length, ver <= 9 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
    var term = Math.min(4, capBits - bits.length);
    for (var t = 0; t < term; t++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    var codewords = [];
    for (var b = 0; b < bits.length; b += 8) {
      var cw = 0;
      for (var k = 0; k < 8; k++) cw = (cw << 1) | bits[b + k];
      codewords.push(cw);
    }
    var pads = [0xec, 0x11];
    var pi = 0;
    while (codewords.length < capBytes) {
      codewords.push(pads[pi & 1]);
      pi++;
    }
    return codewords;
  }

  function interleaveAndEc(data, spec) {
    var ecLen = spec[3];
    var blocks = [];
    var offset = 0;
    for (var i = 0; i < spec[4]; i++) {
      var d1 = data.slice(offset, offset + spec[5]);
      offset += spec[5];
      blocks.push({ d: d1, ec: rsComputeEc(d1, ecLen) });
    }
    for (var j = 0; j < spec[6]; j++) {
      var d2 = data.slice(offset, offset + spec[7]);
      offset += spec[7];
      blocks.push({ d: d2, ec: rsComputeEc(d2, ecLen) });
    }
    var out = [];
    var maxD = Math.max(spec[5], spec[7]);
    for (var c = 0; c < maxD; c++) {
      for (var b = 0; b < blocks.length; b++) {
        if (c < blocks[b].d.length) out.push(blocks[b].d[c]);
      }
    }
    for (var e = 0; e < ecLen; e++) {
      for (var b2 = 0; b2 < blocks.length; b2++) out.push(blocks[b2].ec[e]);
    }
    return out;
  }

  function makeMatrix(spec) {
    var n = spec[1];
    var mat = [];
    var res = [];
    for (var r = 0; r < n; r++) {
      mat.push(new Int8Array(n));
      res.push(new Uint8Array(n));
    }
    function setMod(r, c, dark, reserved) {
      mat[r][c] = dark ? 1 : 0;
      if (reserved) res[r][c] = 1;
    }
    function finder(row, col) {
      for (var dr = -1; dr <= 7; dr++) {
        for (var dc = -1; dc <= 7; dc++) {
          var r = row + dr, c = col + dc;
          if (r < 0 || r >= n || c < 0 || c >= n) continue;
          var inBorder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          var dark = inBorder && (
            dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
          );
          setMod(r, c, dark, true);
        }
      }
    }
    finder(0, 0);
    finder(0, n - 7);
    finder(n - 7, 0);

    // Alignment patterns
    var coords = spec[8];
    for (var i = 0; i < coords.length; i++) {
      for (var j = 0; j < coords.length; j++) {
        var ar = coords[i], ac = coords[j];
        if (res[ar][ac]) continue;
        for (var dr = -2; dr <= 2; dr++) {
          for (var dc = -2; dc <= 2; dc++) {
            var d = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setMod(ar + dr, ac + dc, d, true);
          }
        }
      }
    }

    // Timing patterns
    for (var k = 8; k < n - 8; k++) {
      setMod(6, k, k % 2 === 0, true);
      setMod(k, 6, k % 2 === 0, true);
    }

    // Dark module + reserve format info areas
    setMod(n - 8, 8, true, true);
    for (var f = 0; f < 9; f++) {
      if (f !== 6) {
        res[8][f] = 1;
        res[f][8] = 1;
      }
    }
    for (var f2 = n - 8; f2 < n; f2++) {
      res[8][f2] = 1;
      if (f2 > n - 8) res[f2][8] = 1;
    }

    // Reserve version info if >= 7
    if (spec[0] >= 7) {
      for (var vr = 0; vr < 6; vr++) {
        for (var vc = 0; vc < 3; vc++) {
          res[vr][n - 11 + vc] = 1;
          res[n - 11 + vc][vr] = 1;
        }
      }
    }

    return { n: n, mat: mat, res: res };
  }

  function placeData(m, bytes) {
    var n = m.n, mat = m.mat, res = m.res;
    var bitIdx = 0;
    var totalBits = bytes.length * 8;
    var dir = -1;
    for (var col = n - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (var i = 0; i < n; i++) {
        var r = dir === -1 ? (n - 1 - i) : i;
        for (var dc = 0; dc < 2; dc++) {
          var c = col - dc;
          if (!res[r][c]) {
            var bit = 0;
            if (bitIdx < totalBits) {
              bit = (bytes[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            mat[r][c] = bit;
          }
        }
      }
      dir = -dir;
    }
  }

  function applyMaskFn(maskId, r, c) {
    switch (maskId) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
      case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
      case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
      default: return false;
    }
  }

  function writeFormatAndVersion(n, mat, ver, maskId) {
    // EC Level L = 01
    var fmtData = (1 << 3) | maskId;
    var rem = fmtData << 10;
    for (var i = 4; i >= 0; i--) {
      if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
    }
    var fmt = ((fmtData << 10) | rem) ^ 0x5412;
    for (var b = 0; b < 15; b++) {
      var bit = (fmt >>> b) & 1;
      // Top-left vertical then horizontal
      if (b < 6) mat[b][8] = bit;
      else if (b < 8) mat[b + 1][8] = bit;
      else mat[n - 15 + b][8] = bit;

      if (b < 8) mat[8][n - 1 - b] = bit;
      else if (b < 9) mat[8][7] = bit;
      else mat[8][14 - b] = bit;
    }
    if (ver >= 7) {
      var vrem = ver << 12;
      for (var k = 5; k >= 0; k--) {
        if (vrem & (1 << (k + 12))) vrem ^= 0x1f25 << k;
      }
      var vbits = (ver << 12) | vrem;
      for (var idx = 0; idx < 18; idx++) {
        var vb = (vbits >>> idx) & 1;
        var r = Math.floor(idx / 3), c = n - 11 + (idx % 3);
        mat[r][c] = vb;
        mat[c][r] = vb;
      }
    }
  }

  function penaltyScore(n, mat) {
    var score = 0;
    // Run lengths in rows & cols
    for (var r = 0; r < n; r++) {
      var run = 1, runC = 1;
      for (var c = 1; c < n; c++) {
        if (mat[r][c] === mat[r][c - 1]) { run++; if (run === 5) score += 3; else if (run > 5) score++; } else run = 1;
        if (mat[c][r] === mat[c - 1][r]) { runC++; if (runC === 5) score += 3; else if (runC > 5) score++; } else runC = 1;
      }
    }
    // 2x2 blocks
    for (var r2 = 0; r2 < n - 1; r2++) {
      for (var c2 = 0; c2 < n - 1; c2++) {
        var v = mat[r2][c2];
        if (v === mat[r2][c2 + 1] && v === mat[r2 + 1][c2] && v === mat[r2 + 1][c2 + 1]) score += 3;
      }
    }
    return score;
  }

  function encode(text) {
    var bytes = utf8Bytes(String(text || ''));
    var spec = pickVersion(bytes.length);
    if (!spec) return null;
    var data = encodeData(bytes, spec);
    var stream = interleaveAndEc(data, spec);
    var base = makeMatrix(spec);
    placeData(base, stream);

    var bestMask = 0, bestMat = null, bestScore = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      var cloned = base.mat.map(function (row) { return new Int8Array(row); });
      for (var r = 0; r < base.n; r++) {
        for (var c = 0; c < base.n; c++) {
          if (!base.res[r][c] && applyMaskFn(mask, r, c)) cloned[r][c] ^= 1;
        }
      }
      writeFormatAndVersion(base.n, cloned, spec[0], mask);
      var s = penaltyScore(base.n, cloned);
      if (s < bestScore) { bestScore = s; bestMask = mask; bestMat = cloned; }
    }
    return { size: base.n, modules: bestMat };
  }

  function renderSvg(text, px) {
    var qr = encode(text);
    if (!qr) return '';
    var size = px || 168;
    var n = qr.size;
    var quiet = 3;
    var total = n + quiet * 2;
    var paths = [];
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (qr.modules[r][c]) paths.push('M' + (c + quiet) + ',' + (r + quiet) + 'h1v1h-1z');
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + total + ' ' + total + '" role="img" aria-label="QR code to open this setup on your phone" shape-rendering="crispEdges">' +
      '<rect width="' + total + '" height="' + total + '" fill="#fff"/>' +
      '<path d="' + paths.join('') + '" fill="#0f172a"/>' +
      '</svg>';
  }

  var api = { encode: encode, renderSvg: renderSvg };
  global.TTQr = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = { TTQr: api };
})(typeof window !== 'undefined' ? window : globalThis);
