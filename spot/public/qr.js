/* Minimal spec-compliant offline QR Code SVG generator (Versions 1-4, Byte mode, ECC L) */
(function (global) {
  "use strict";

  const VERSIONS = [
    { v: 1, size: 21, dataBytes: 19, eccBytes: 7, align: [] },
    { v: 2, size: 25, dataBytes: 34, eccBytes: 10, align: [6, 18] },
    { v: 3, size: 29, dataBytes: 55, eccBytes: 15, align: [6, 22] },
    { v: 4, size: 33, dataBytes: 80, eccBytes: 20, align: [6, 26] }
  ];

  // GF(256) tables with primitive polynomial 0x11d
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsCompute(data, eccLen) {
    const gen = rsGenerator(eccLen);
    const buf = new Uint8Array(data.length + eccLen);
    buf.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return buf.slice(data.length);
  }

  function encodeData(bytes, dataCap) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8); // 8-bit count for versions 1-9
    for (const b of bytes) pushBits(b, 8);

    const maxBits = dataCap * 8;
    const term = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < term; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const out = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
      out.push(byte);
    }
    const pads = [0xec, 0x11];
    let p = 0;
    while (out.length < dataCap) {
      out.push(pads[p & 1]);
      p++;
    }
    return new Uint8Array(out);
  }

  function createMatrix(ver) {
    const n = ver.size;
    const m = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
    const fixed = Array.from({ length: n }, () => new Uint8Array(n));

    const setFixed = (r, c, v) => {
      if (r >= 0 && r < n && c >= 0 && c < n) {
        m[r][c] = v;
        fixed[r][c] = 1;
      }
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || r >= n || c < 0 || c >= n) continue;
          const on =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFixed(r, c, on ? 1 : 0);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    // Alignment patterns
    for (const ar of ver.align) {
      for (const ac of ver.align) {
        if (fixed[ar][ac]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setFixed(ar + dr, ac + dc, on ? 1 : 0);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < n - 8; i++) {
      const bit = i % 2 === 0 ? 1 : 0;
      if (!fixed[6][i]) setFixed(6, i, bit);
      if (!fixed[i][6]) setFixed(i, 6, bit);
    }

    // Dark module + reserve format info
    setFixed(n - 8, 8, 1);
    for (let i = 0; i < 9; i++) {
      if (!fixed[8][i]) setFixed(8, i, 0);
      if (!fixed[i][8]) setFixed(i, 8, 0);
    }
    for (let i = n - 8; i < n; i++) {
      if (!fixed[8][i]) setFixed(8, i, 0);
      if (!fixed[i][8]) setFixed(i, 8, 0);
    }

    return { m, fixed, n };
  }

  function placeCodewords(grid, allBytes) {
    const { m, fixed, n } = grid;
    let bitIdx = 0;
    const totalBits = allBytes.length * 8;
    let dir = -1;

    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let i = 0; i < n; i++) {
        const r = dir === -1 ? n - 1 - i : i;
        for (let colOffset = 0; colOffset < 2; colOffset++) {
          const c = right - colOffset;
          if (fixed[r][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (allBytes[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          m[r][c] = bit;
        }
      }
      dir = -dir;
    }
  }

  const MASK_FNS = [
    (r, c) => (r + c) % 2 === 0,
    (r, c) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  ];

  // Precomputed 15-bit format strings for ECC L (01) + mask 0..7
  const FORMAT_L = [
    0x77c4, 0x72f3, 0x7daa, 0x789d,
    0x662f, 0x6318, 0x6c41, 0x6976
  ];

  function applyMaskAndFormat(base, fixed, n, maskId) {
    const mat = base.map((row) => Int8Array.from(row));
    const fn = MASK_FNS[maskId];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!fixed[r][c] && fn(r, c)) mat[r][c] ^= 1;
      }
    }
    const fmt = FORMAT_L[maskId];
    const fmtBit = (i) => (fmt >>> i) & 1;
    for (let i = 0; i <= 5; i++) mat[8][i] = fmtBit(14 - i);
    mat[8][7] = fmtBit(8);
    mat[8][8] = fmtBit(7);
    mat[7][8] = fmtBit(6);
    for (let i = 0; i <= 5; i++) mat[5 - i][8] = fmtBit(5 - i);

    for (let i = 0; i <= 7; i++) mat[8][n - 1 - i] = fmtBit(i);
    for (let i = 0; i <= 6; i++) mat[n - 1 - i][8] = fmtBit(14 - i);
    return mat;
  }

  function penaltyScore(mat, n) {
    let score = 0;
    for (let r = 0; r < n; r++) {
      let run = 1;
      for (let c = 1; c < n; c++) {
        if (mat[r][c] === mat[r][c - 1]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else {
          run = 1;
        }
      }
    }
    for (let c = 0; c < n; c++) {
      let run = 1;
      for (let r = 1; r < n; r++) {
        if (mat[r][c] === mat[r - 1][c]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else {
          run = 1;
        }
      }
    }
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const s = mat[r][c] + mat[r][c + 1] + mat[r + 1][c] + mat[r + 1][c + 1];
        if (s === 0 || s === 4) score += 3;
      }
    }
    return score;
  }

  function generateQrSvg(text, sizePx = 220) {
    const bytes = new TextEncoder().encode(text);
    const ver = VERSIONS.find((v) => bytes.length <= v.dataBytes - 2);
    if (!ver) {
      return `<svg width="${sizePx}" height="${sizePx}" viewBox="0 0 100 100"><text x="10" y="55" font-size="10">URL too long</text></svg>`;
    }

    const data = encodeData(bytes, ver.dataBytes);
    const ecc = rsCompute(data, ver.eccBytes);
    const allBytes = new Uint8Array(data.length + ecc.length);
    allBytes.set(data);
    allBytes.set(ecc, data.length);

    const grid = createMatrix(ver);
    placeCodewords(grid, allBytes);

    let bestMat = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const mat = applyMaskAndFormat(grid.m, grid.fixed, grid.n, mask);
      const sc = penaltyScore(mat, grid.n);
      if (sc < bestScore) {
        bestScore = sc;
        bestMat = mat;
      }
    }

    const n = grid.n;
    const quiet = 3;
    const total = n + quiet * 2;
    let pathD = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (bestMat[r][c]) {
          pathD += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="Classroom QR code"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${pathD}" fill="#191b20"/></svg>`;
  }

  global.SpotQR = { generateQrSvg };
})(typeof window !== "undefined" ? window : globalThis);
