/*!
 * 二维码编码（字节模式，纠错等级 L/M，版本 1–10）
 * 用途：桌面端把「配对链接」变成二维码，手机扫一下即可打开工作台并自动填好云端配置。
 * UMD：浏览器经典脚本（window.HandoffQR）与 Node（require）共用。
 * 不依赖任何外部库；正确性由 tools/verify-cloud.mjs 与本机安装的 qrcode 库逐位对拍。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HandoffQR = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------ 规格表 */

  // 版本 -> 每块纠错码字数、[块数, 每块数据码字数] 分组
  var ECC = {
    L: {
      1: [7, [[1, 19]]],
      2: [10, [[1, 34]]],
      3: [15, [[1, 55]]],
      4: [20, [[1, 80]]],
      5: [26, [[1, 108]]],
      6: [18, [[2, 68]]],
      7: [20, [[2, 78]]],
      8: [24, [[2, 97]]],
      9: [30, [[2, 116]]],
      10: [18, [[2, 68], [2, 69]]]
    },
    M: {
      1: [10, [[1, 16]]],
      2: [16, [[1, 28]]],
      3: [26, [[1, 44]]],
      4: [18, [[2, 32]]],
      5: [24, [[2, 43]]],
      6: [16, [[4, 27]]],
      7: [18, [[4, 31]]],
      8: [22, [[2, 38], [2, 39]]],
      9: [22, [[3, 36], [2, 37]]],
      10: [26, [[4, 43], [1, 44]]]
    }
  };

  // 版本 -> 对齐图形中心坐标
  var ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
  };

  var ECC_BITS = { L: 1, M: 0 };

  /* ------------------------------------------------------------ 工具 */

  function dataCapacity(version, level) {
    var spec = ECC[level][version];
    var total = 0;
    spec[1].forEach(function (group) { total += group[0] * group[1]; });
    return total;
  }

  function pickVersion(byteLength, level) {
    for (var v = 1; v <= 10; v += 1) {
      var needed = byteLength + (v <= 9 ? 2 : 3); // 模式 4bit + 计数位
      if (dataCapacity(v, level) * 8 >= needed * 8 + 4) return v;
    }
    return null;
  }

  /* ------------------------------------------------------------ GF(256) */

  var EXP = new Uint8Array(512);
  var LOG = new Uint8Array(256);
  (function initGF() {
    var x = 1;
    for (var i = 0; i < 255; i += 1) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j += 1) EXP[j] = EXP[j - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i += 1) {
      var next = new Array(poly.length + 1).fill(0);
      for (var j = 0; j < poly.length; j += 1) {
        next[j] ^= gfMul(poly[j], 1);
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, eccCount) {
    var gen = rsGenerator(eccCount);
    var res = new Uint8Array(data.length + eccCount);
    res.set(data);
    for (var i = 0; i < data.length; i += 1) {
      var factor = res[i];
      if (factor === 0) continue;
      for (var j = 0; j < gen.length; j += 1) {
        res[i + j] ^= gfMul(gen[j], factor);
      }
    }
    return res.slice(data.length);
  }

  /* ------------------------------------------------------------ 位流 */

  function BitBuffer() {
    this.bits = [];
  }
  BitBuffer.prototype.put = function (value, length) {
    for (var i = length - 1; i >= 0; i -= 1) this.bits.push((value >>> i) & 1);
  };

  function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
    var out = [];
    for (var i = 0; i < text.length; i += 1) {
      var c = text.codePointAt(i);
      if (c > 0xffff) i += 1;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  /** 把文本编成最终交织后的码字序列。 */
  function buildCodewords(bytes, version, level) {
    var spec = ECC[level][version];
    var eccPerBlock = spec[0];
    var groups = spec[1];
    var capacity = dataCapacity(version, level);

    var buffer = new BitBuffer();
    buffer.put(4, 4);                                   // 字节模式
    buffer.put(bytes.length, version <= 9 ? 8 : 16);    // 字符计数
    bytes.forEach(function (b) { buffer.put(b, 8); });

    var totalBits = capacity * 8;
    var terminator = Math.min(4, totalBits - buffer.bits.length);
    buffer.put(0, terminator);
    while (buffer.bits.length % 8 !== 0) buffer.bits.push(0);

    var codewords = [];
    for (var i = 0; i < buffer.bits.length; i += 8) {
      var byte = 0;
      for (var j = 0; j < 8; j += 1) byte = (byte << 1) | buffer.bits[i + j];
      codewords.push(byte);
    }
    var pad = [0xec, 0x11];
    var p = 0;
    while (codewords.length < capacity) {
      codewords.push(pad[p % 2]);
      p += 1;
    }

    // 分块 + 纠错
    var blocks = [];
    var dataBlocks = [];
    var offset = 0;
    groups.forEach(function (group) {
      for (var b = 0; b < group[0]; b += 1) {
        var data = Uint8Array.from(codewords.slice(offset, offset + group[1]));
        offset += group[1];
        dataBlocks.push(data);
        blocks.push({ data: data, ecc: rsEncode(data, eccPerBlock) });
      }
    });

    var maxData = Math.max.apply(null, dataBlocks.map(function (d) { return d.length; }));
    var out = [];
    for (var idx = 0; idx < maxData; idx += 1) {
      blocks.forEach(function (block) {
        if (idx < block.data.length) out.push(block.data[idx]);
      });
    }
    for (var e = 0; e < eccPerBlock; e += 1) {
      blocks.forEach(function (block) { out.push(block.ecc[e]); });
    }
    return out;
  }

  /* ------------------------------------------------------------ 矩阵 */

  function makeMatrix(version) {
    var size = version * 4 + 17;
    var modules = [];
    var reserved = [];
    for (var i = 0; i < size; i += 1) {
      modules.push(new Array(size).fill(false));
      reserved.push(new Array(size).fill(false));
    }
    return { size: size, modules: modules, reserved: reserved };
  }

  function placeFunctionPatterns(m) {
    var size = m.size;
    function finder(row, col) {
      for (var r = -1; r <= 7; r += 1) {
        for (var c = -1; c <= 7; c += 1) {
          var rr = row + r;
          var cc = col + c;
          if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
          var inRing = (r >= 0 && r <= 6 && (c === 0 || c === 6)) || (c >= 0 && c <= 6 && (r === 0 || r === 6));
          var inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          m.modules[rr][cc] = inRing || inCore;
          m.reserved[rr][cc] = true;
        }
      }
    }
    finder(0, 0);
    finder(0, size - 7);
    finder(size - 7, 0);

    for (var i = 8; i < size - 8; i += 1) {
      m.modules[6][i] = i % 2 === 0;
      m.reserved[6][i] = true;
      m.modules[i][6] = i % 2 === 0;
      m.reserved[i][6] = true;
    }

    var centers = ALIGN[m.version];
    centers.forEach(function (r) {
      centers.forEach(function (c) {
        if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) return;
        for (var dr = -2; dr <= 2; dr += 1) {
          for (var dc = -2; dc <= 2; dc += 1) {
            var on = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            m.modules[r + dr][c + dc] = on;
            m.reserved[r + dr][c + dc] = true;
          }
        }
      });
    });

    // 固定黑点 + 格式信息区预留
    m.modules[size - 8][8] = true;
    m.reserved[size - 8][8] = true;
    for (var k = 0; k <= 8; k += 1) {
      if (!m.reserved[8][k]) { m.reserved[8][k] = true; m.modules[8][k] = false; }
      if (!m.reserved[k][8]) { m.reserved[k][8] = true; m.modules[k][8] = false; }
    }
    for (var q = 0; q < 8; q += 1) {
      m.reserved[8][size - 1 - q] = true;
      m.reserved[size - 1 - q][8] = true;
    }
    if (m.version >= 7) {
      for (var v = 0; v < 6; v += 1) {
        for (var w = 0; w < 3; w += 1) {
          m.reserved[v][size - 11 + w] = true;
          m.reserved[size - 11 + w][v] = true;
        }
      }
    }
  }

  function placeData(m, codewords) {
    var size = m.size;
    var bitIndex = 0;
    var total = codewords.length * 8;
    var upward = true;
    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col = 5;
      for (var i = 0; i < size; i += 1) {
        var row = upward ? size - 1 - i : i;
        for (var c = 0; c < 2; c += 1) {
          var cc = col - c;
          if (m.reserved[row][cc]) continue;
          var bit = false;
          if (bitIndex < total) {
            bit = ((codewords[bitIndex >> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
          }
          m.modules[row][cc] = bit;
          bitIndex += 1;
        }
      }
      upward = !upward;
    }
  }

  var MASKS = [
    function (r, c) { return (r + c) % 2 === 0; },
    function (r) { return r % 2 === 0; },
    function (r, c) { return c % 3 === 0; },
    function (r, c) { return (r + c) % 3 === 0; },
    function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; },
    function (r, c) { return ((r * c) % 2) + ((r * c) % 3) === 0; },
    function (r, c) { return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; },
    function (r, c) { return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; }
  ];

  function applyMask(m, maskIndex) {
    var fn = MASKS[maskIndex];
    for (var r = 0; r < m.size; r += 1) {
      for (var c = 0; c < m.size; c += 1) {
        if (m.reserved[r][c]) continue;
        if (fn(r, c)) m.modules[r][c] = !m.modules[r][c];
      }
    }
  }

  function bchFormat(data) {
    var value = data << 10;
    var gen = 0x537;
    while (bitLength(value) - bitLength(gen) >= 0) {
      value ^= gen << (bitLength(value) - bitLength(gen));
    }
    return ((data << 10) | value) ^ 0x5412;
  }

  function bchVersion(version) {
    var value = version << 12;
    var gen = 0x1f25;
    while (bitLength(value) - bitLength(gen) >= 0) {
      value ^= gen << (bitLength(value) - bitLength(gen));
    }
    return (version << 12) | value;
  }

  function bitLength(n) {
    var len = 0;
    while (n !== 0) { len += 1; n >>>= 1; }
    return len;
  }

  function placeFormat(m, level, maskIndex) {
    var data = (ECC_BITS[level] << 3) | maskIndex;
    var bits = bchFormat(data);
    var size = m.size;
    for (var i = 0; i < 15; i += 1) {
      var bit = ((bits >>> i) & 1) === 1;
      // 左上
      if (i < 6) m.modules[i][8] = bit;
      else if (i === 6) m.modules[7][8] = bit;
      else if (i === 7) m.modules[8][8] = bit;
      else if (i === 8) m.modules[8][7] = bit;
      else m.modules[8][14 - i] = bit;
      // 右上 / 左下
      if (i < 8) m.modules[8][size - 1 - i] = bit;
      else m.modules[size - 15 + i][8] = bit;
    }
    m.modules[size - 8][8] = true;
  }

  function placeVersion(m) {
    if (m.version < 7) return;
    var bits = bchVersion(m.version);
    for (var i = 0; i < 18; i += 1) {
      var bit = ((bits >>> i) & 1) === 1;
      var r = Math.floor(i / 3);
      var c = i % 3;
      m.modules[r][m.size - 11 + c] = bit;
      m.modules[m.size - 11 + c][r] = bit;
    }
  }

  function penalty(m) {
    var size = m.size;
    var score = 0;
    var r;
    var c;
    // 规则 1：同色连续
    for (r = 0; r < size; r += 1) {
      var runRow = 1;
      var runCol = 1;
      for (c = 1; c < size; c += 1) {
        runRow = m.modules[r][c] === m.modules[r][c - 1] ? runRow + 1 : 1;
        if (runRow === 5) score += 3;
        else if (runRow > 5) score += 1;
        runCol = m.modules[c][r] === m.modules[c - 1][r] ? runCol + 1 : 1;
        if (runCol === 5) score += 3;
        else if (runCol > 5) score += 1;
      }
    }
    // 规则 2：2×2 同色
    for (r = 0; r < size - 1; r += 1) {
      for (c = 0; c < size - 1; c += 1) {
        var v = m.modules[r][c];
        if (v === m.modules[r][c + 1] && v === m.modules[r + 1][c] && v === m.modules[r + 1][c + 1]) score += 3;
      }
    }
    // 规则 3：类似定位图形的图案
    // 1:1:3:1:1 且任一侧有 4 个浅色模块，正反两个方向都要算
    var patterns = [
      [true, false, true, true, true, false, true, false, false, false, false],
      [false, false, false, false, true, false, true, true, true, false, true]
    ];
    function matches(get, start, pattern) {
      for (var i = 0; i < 11; i += 1) if (get(start + i) !== pattern[i]) return false;
      return true;
    }
    for (r = 0; r < size; r += 1) {
      for (c = 0; c <= size - 11; c += 1) {
        for (var pi = 0; pi < patterns.length; pi += 1) {
          if (matches(function (i) { return m.modules[r][i]; }, c, patterns[pi])) score += 40;
          if (matches(function (i) { return m.modules[i][r]; }, c, patterns[pi])) score += 40;
        }
      }
    }
    // 规则 4：黑白比例
    var dark = 0;
    for (r = 0; r < size; r += 1) for (c = 0; c < size; c += 1) if (m.modules[r][c]) dark += 1;
    var ratio = Math.abs((dark * 100) / (size * size) - 50);
    score += Math.floor(ratio / 5) * 10;
    return score;
  }

  /**
   * 生成二维码矩阵。
   * @param {string} text 任意 UTF-8 文本
   * @param {{level?: 'L'|'M', mask?: number}} [options]
   * @returns {{size:number, version:number, level:string, mask:number, modules:boolean[][]}}
   */
  function encode(text, options) {
    var opts = options || {};
    var level = opts.level === 'M' ? 'M' : 'L';
    var bytes = utf8Bytes(String(text));
    var version = pickVersion(bytes.length, level);
    if (!version) throw new Error('内容太长，超过版本 10 的容量：' + bytes.length + ' 字节');
    var codewords = buildCodewords(bytes, version, level);

    var best = null;
    var forced = typeof opts.mask === 'number' ? opts.mask : null;
    for (var mask = 0; mask < 8; mask += 1) {
      if (forced !== null && mask !== forced) continue;
      var m = makeMatrix(version);
      m.version = version;
      placeFunctionPatterns(m);
      placeData(m, codewords);
      placeVersion(m);
      applyMask(m, mask);
      placeFormat(m, level, mask);
      var score = penalty(m);
      if (!best || score < best.score) best = { score: score, matrix: m, mask: mask };
    }
    return {
      size: best.matrix.size,
      version: version,
      level: level,
      mask: best.mask,
      modules: best.matrix.modules.map(function (row) { return row.map(function (v) { return v ? 1 : 0; }); })
    };
  }

  /** 生成可直接插进 DOM 的 SVG 字符串（viewBox 单位 = 模块）。 */
  function toSvg(text, options) {
    var opts = options || {};
    var qr = encode(text, opts);
    var quiet = opts.quiet === undefined ? 2 : opts.quiet;
    var total = qr.size + quiet * 2;
    var dark = opts.dark || '#1c2024';
    var light = opts.light || '#ffffff';
    var path = [];
    for (var r = 0; r < qr.size; r += 1) {
      for (var c = 0; c < qr.size; c += 1) {
        if (qr.modules[r][c]) path.push('M' + (c + quiet) + ' ' + (r + quiet) + 'h1v1h-1z');
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total +
      '" shape-rendering="crispEdges" role="img" aria-label="配对二维码">' +
      '<rect width="' + total + '" height="' + total + '" fill="' + light + '"/>' +
      '<path d="' + path.join('') + '" fill="' + dark + '"/></svg>';
  }

  return {
    encode: encode,
    toSvg: toSvg,
    capacity: dataCapacity,
    pickVersion: pickVersion
  };
});
