/*!
 * 实验接力 lab-handoff · 核心协议
 * 单实现（single implementation）：浏览器经典 <script> 与 Node 共同加载，
 * 不含 DOM、不含 fs；I/O 由 web/app.js 与 plugin/ 各自负责。
 *
 * 交接包是一份可往返的 JSON：
 *   提交方 → 导出 round-01.json（含参数、结果、证据、待复核项、自己的署名评论）
 *   复核方 → 导入、逐项复测、写署名决策 → 导出 round-01.review.json（prev 指向原包）
 *   提交方 → 导入回执，回看原记录，写回复/确认 → 可再导出下一轮
 * 稳定 ID（P-/R-/EV-/REQ-/C-/RV-）导入导出后不重编号；条目签名绑定内容，
 * 包级 sha256 绑定整包；两者都能离线重算。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HandoffCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCHEMA = 'lab-handoff/1';
  var VERSION = '1.0.0';

  var STATUS = {
    READBACK: 'readback',
    HANDOFF: 'handoff',
    IN_REVIEW: 'in_review',
    RETURNED: 'returned',
    CLOSED: 'closed'
  };

  var STATUS_LABEL = {
    readback: '待确认理解',
    handoff: '待复核',
    in_review: '复核中',
    returned: '已回执',
    closed: '已确认'
  };

  var KIND_LABEL = {
    comment: '评论',
    readback: '理解复述',
    decision: '复核决策',
    ack: '作者回复'
  };

  var VERDICT_LABEL = {
    match: '一致',
    deviation: '超差',
    hold: '待定'
  };

  var COLLECTIONS = ['params', 'results', 'evidence', 'requests'];
  var ID_PREFIX = { params: 'P', results: 'R', evidence: 'EV', requests: 'REQ', log: 'C' };

  /* ---------------------------------------------------------------- 基础工具 */

  function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    var out = {};
    for (var key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) out[key] = clone(value[key]);
    }
    return out;
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  /** 稳定序列化：键排序、去 undefined、数字保留原样。哈希与导出都走这里。 */
  function canonical(value) {
    if (value === null) return 'null';
    var t = typeof value;
    if (t === 'number') {
      if (!isFinite(value)) throw new Error('canonical(): 数字不可为 NaN/Infinity');
      return JSON.stringify(value === 0 ? 0 : value);
    }
    if (t === 'string' || t === 'boolean') return JSON.stringify(value);
    if (t === 'undefined') return 'null';
    if (Array.isArray(value)) {
      return '[' + value.map(function (item) { return canonical(item === undefined ? null : item); }).join(',') + ']';
    }
    if (isPlainObject(value)) {
      var keys = Object.keys(value).filter(function (k) { return value[k] !== undefined; }).sort();
      return '{' + keys.map(function (k) {
        return JSON.stringify(k) + ':' + canonical(value[k]);
      }).join(',') + '}';
    }
    throw new Error('canonical(): 不支持的类型 ' + t);
  }

  /* --------------------------------------------------------------- SHA-256 */

  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  var encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  function utf8Bytes(text) {
    if (encoder) return encoder.encode(text);
    var out = [];
    for (var i = 0; i < text.length; i += 1) {
      var c = text.codePointAt(i);
      if (c > 0xffff) i += 1;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  /** 直接对字节数组求 sha256（浏览器里核对二进制证据文件时用）。 */
  function sha256Bytes(input) {
    var bytes = input instanceof Uint8Array ? input : Uint8Array.from(input || []);
    var bitLen = bytes.length * 8;
    var blocks = Math.ceil((bytes.length + 9) / 64);
    var buffer = new Uint8Array(blocks * 64);
    buffer.set(bytes);
    buffer[bytes.length] = 0x80;
    var view = new DataView(buffer.buffer);
    view.setUint32(blocks * 64 - 8, Math.floor(bitLen / 4294967296));
    view.setUint32(blocks * 64 - 4, bitLen % 4294967296);

    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var W = new Array(64);

    for (var b = 0; b < blocks; b += 1) {
      for (var w = 0; w < 16; w += 1) W[w] = view.getUint32(b * 64 + w * 4);
      for (w = 16; w < 64; w += 1) {
        var s0 = rotr(W[w - 15], 7) ^ rotr(W[w - 15], 18) ^ (W[w - 15] >>> 3);
        var s1 = rotr(W[w - 2], 17) ^ rotr(W[w - 2], 19) ^ (W[w - 2] >>> 10);
        W[w] = (W[w - 16] + s0 + W[w - 7] + s1) | 0;
      }
      var a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (w = 0; w < 64; w += 1) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[w] + W[w]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & bb) ^ (a & c) ^ (bb & c);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + bb) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }

    var hex = '';
    for (var i = 0; i < 8; i += 1) hex += ('00000000' + (H[i] >>> 0).toString(16)).slice(-8);
    return hex;
  }

  function sha256(text) {
    return sha256Bytes(utf8Bytes(String(text)));
  }

  /* ------------------------------------------------------------------ 时间 */

  function nowIso() { return new Date().toISOString(); }

  function formatTime(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return (pad(d.getMonth() + 1)) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /* ------------------------------------------------------------------ 身份 */

  function person(spec, role) {
    var p = spec || {};
    var name = String(p.name || '').trim();
    if (!name) throw new Error('交接包缺少署名：每个人都需要显示名');
    var out = {
      id: String(p.id || slugId(name)),
      name: name,
      role: role || p.role || 'submitter',
      org: p.org ? String(p.org) : ''
    };
    // 身份补充：只在这些字段真的存在时才写进署名，保证旧包的哈希不变。
    if (p.orcid) out.orcid = String(p.orcid);
    if (p.coi) out.coi = String(p.coi);
    if (p.model) out.model = String(p.model);
    if (p.im) {
      out.im = {
        provider: String(p.im.provider || 'im'),
        openId: String(p.im.openId || ''),
        chatId: p.im.chatId ? String(p.im.chatId) : ''
      };
    }
    return out;
  }

  function slugId(name) {
    var base = String(name).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '');
    return base || 'user-' + sha256(name).slice(0, 6);
  }

  function personKey(p) { return p && p.id ? p.id : (p && p.name) || ''; }

  /* ------------------------------------------------------------------ 编号 */

  function nextId(list, prefix) {
    var max = 0;
    (list || []).forEach(function (item) {
      if (!item || !item.id) return;
      var m = String(item.id).match(new RegExp('^' + prefix + '-(\\d+)$'));
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    return prefix + '-' + ('0' + (max + 1)).slice(-2);
  }

  function refsOf(list) {
    return (list || []).map(function (item) { return item && item.id; }).filter(Boolean);
  }

  /* -------------------------------------------------------------- 交接包骨架 */

  function blankPackage(spec) {
    spec = spec || {};
    var submitter = person(spec.from, 'submitter');
    var reviewer = spec.to ? person(spec.to, 'reviewer') : null;
    var ts = spec.createdAt || nowIso();
    return {
      schema: SCHEMA,
      version: VERSION,
      id: '',
      prev: spec.prev || null,
      createdAt: ts,
      updatedAt: ts,
      status: STATUS.HANDOFF,
      round: {
        label: String((spec.round && spec.round.label) || '未命名轮次'),
        purpose: String((spec.round && spec.round.purpose) || '')
      },
      from: submitter,
      to: reviewer,
      context: {
        project: String((spec.context && spec.context.project) || ''),
        method: String((spec.context && spec.context.method) || ''),
        note: String((spec.context && spec.context.note) || '')
      },
      params: [],
      results: [],
      evidence: [],
      requests: [],
      log: [],
      integrity: null
    };
  }

  function normalizeItem(kind, item, index) {
    var prefix = ID_PREFIX[kind];
    var base = clone(item) || {};
    base.id = String(base.id || prefix + '-' + ('0' + (index + 1)).slice(-2));
    return base;
  }

  function normalize(pkg) {
    if (!isPlainObject(pkg)) throw new Error('交接包必须是 JSON 对象');
    var out = clone(pkg);
    out.schema = out.schema || SCHEMA;
    out.status = out.status || STATUS.HANDOFF;
    out.round = out.round || { label: '未命名轮次', purpose: '' };
    out.context = out.context || { project: '', method: '', note: '' };
    out.from = person(out.from, 'submitter');
    out.to = out.to ? person(out.to, 'reviewer') : null;
    COLLECTIONS.forEach(function (kind) {
      if (!Array.isArray(out[kind])) out[kind] = [];
      out[kind] = out[kind].map(function (item, i) { return normalizeItem(kind, item, i); });
      out[kind] = out[kind].sort(byId);
    });
    if (!Array.isArray(out.log)) out.log = [];
    out.log = out.log.map(function (entry, i) {
      var e = clone(entry);
      e.id = String(e.id || ID_PREFIX.log + '-' + ('0' + (i + 1)).slice(-2));
      e.kind = e.kind || 'comment';
      e.refs = Array.isArray(e.refs) ? e.refs.map(String) : [];
      e.author = person(e.author, e.author && e.author.role);
      if (e.decision && Array.isArray(e.decision.items)) {
        e.decision.items = e.decision.items.map(function (it) {
          var item = {
            requestId: String(it.requestId || ''),
            verdict: VERDICT_LABEL[it.verdict] ? it.verdict : 'hold',
            measured: typeof it.measured === 'number' ? it.measured : null,
            note: String(it.note || '')
          };
          // The decision hash includes the recorded deviation, including an explicit null.
          if (Object.prototype.hasOwnProperty.call(it, 'check')) item.check = clone(it.check);
          return item;
        });
      }
      return e;
    }).sort(byTime);
    return out;
  }

  function byId(a, b) { return String(a.id).localeCompare(String(b.id), 'en', { numeric: true }); }
  function byTime(a, b) {
    var ta = Date.parse(a.at || '') || 0;
    var tb = Date.parse(b.at || '') || 0;
    if (ta !== tb) return ta - tb;
    return String(a.id).localeCompare(String(b.id), 'en', { numeric: true });
  }

  /* ------------------------------------------------------------ 身份与签名 */

  /** 条目签名：只覆盖条目自身字段，因此合入另一份包后仍可重算。 */
  function entryPayload(entry) {
    return {
      v: 1,
      kind: entry.kind,
      id: entry.id,
      author: entry.author,
      at: entry.at,
      body: entry.body || '',
      refs: entry.refs || [],
      decision: entry.decision || null
    };
  }

  function signEntry(entry) { return sha256(canonical(entryPayload(entry))); }

  function sealEntry(entry) {
    var e = clone(entry);
    e.sig = signEntry(e);
    return e;
  }

  function sigShort(sig) { return sig ? String(sig).slice(0, 8) : '未签名'; }

  /* -------------------------------------------------------------- 包级封印 */

  function packageBody(pkg) {
    var body = {};
    Object.keys(pkg).forEach(function (k) {
      if (k === 'id' || k === 'integrity') return;
      body[k] = pkg[k];
    });
    return body;
  }

  function computeHash(pkg) { return sha256(canonical(packageBody(pkg))); }

  /** 写入 id / integrity；id 由整包哈希前 10 位派生，同内容必然同 id。 */
  function seal(pkg) {
    var out = clone(pkg);
    var hash = computeHash(out);
    out.integrity = { algorithm: 'sha256', hash: hash, sealedAt: out.updatedAt || nowIso() };
    out.id = 'LHP-' + hash.slice(0, 10).toUpperCase();
    return out;
  }

  function integrityOf(pkg) {
    var hash = computeHash(pkg);
    var declared = pkg.integrity && pkg.integrity.hash;
    return {
      hash: hash,
      declared: declared || '',
      ok: !declared || declared === hash,
      idOk: !pkg.id || pkg.id === 'LHP-' + hash.slice(0, 10).toUpperCase()
    };
  }

  /* ------------------------------------------------------------ 偏差与判定 */

  /** 容差：tolType=abs 用绝对值；rel 用 |value|*tol 换算。 */
  function deviation(result, measured) {
    var value = Number(result.value);
    var tol = Number(result.tol || 0);
    var limit = result.tolType === 'rel' ? Math.abs(value) * tol : tol;
    var delta = measured - value;
    var rel = value === 0 ? null : delta / Math.abs(value);
    var ok = Math.abs(delta) <= limit + 1e-12;
    return {
      delta: round(delta, 6),
      rel: rel === null ? null : round(rel, 6),
      limit: round(limit, 6),
      ok: ok,
      ratio: limit > 0 ? round(Math.abs(delta) / limit, 3) : null
    };
  }

  function round(n, digits) {
    var f = Math.pow(10, digits || 0);
    return Math.round(n * f) / f;
  }

  /** 参考值的小数位，用于让复测值/偏差与提交值对齐显示（0.0480 不塌成 0.048）。 */
  function decimalsOf(n) {
    if (typeof n !== 'number' || !isFinite(n)) return 0;
    var m = String(n).match(/\.(\d+)(?:e[-+]\d+)?$/i);
    return m ? m[1].length : 0;
  }

  function formatNumber(n, digits) {
    if (typeof n !== 'number' || !isFinite(n)) return String(n);
    var d = Math.min(6, Math.max(0, digits === undefined ? decimalsOf(n) : digits));
    return n.toFixed(d);
  }

  function findResult(pkg, id) {
    return (pkg.results || []).find(function (r) { return r.id === id; }) || null;
  }

  function findRequest(pkg, id) {
    return (pkg.requests || []).find(function (r) { return r.id === id; }) || null;
  }

  /** 待复核项：没有任何决策条目覆盖的 request。 */
  function pendingRequests(pkg) {
    var decided = {};
    (pkg.log || []).forEach(function (entry) {
      if (!entry.decision || !Array.isArray(entry.decision.items)) return;
      entry.decision.items.forEach(function (item) { decided[item.requestId] = true; });
    });
    return (pkg.requests || []).filter(function (req) { return !decided[req.id]; });
  }

  /** 每个 request 的最新决策（后写覆盖先写）。 */
  function decisionFor(pkg, requestId) {
    var found = null;
    (pkg.log || []).forEach(function (entry) {
      if (!entry.decision || !Array.isArray(entry.decision.items)) return;
      entry.decision.items.forEach(function (item) {
        if (item.requestId === requestId) found = { entry: entry, item: item };
      });
    });
    return found;
  }

  /** 最近一条"理解复述"（复核方用自己的话说明他要核对什么）。 */
  function lastReadback(pkg) {
    var found = null;
    (pkg.log || []).forEach(function (entry) {
      if (entry.kind === 'readback') found = entry;
    });
    return found;
  }

  /** 复述之后是否有提交方的确认（ack）。I-PASS 的 Synthesis by receiver 就落在这一步。 */
  function readbackConfirmed(pkg, entry) {
    if (!entry) return true;
    var index = (pkg.log || []).indexOf(entry);
    if (index < 0) return false;
    return (pkg.log || []).slice(index + 1).some(function (later) { return later.kind === 'ack'; });
  }

  function statusOf(pkg) {
    var readback = lastReadback(pkg);
    if (readback && !readbackConfirmed(pkg, readback)) return STATUS.READBACK;
    var decisions = (pkg.log || []).filter(function (e) { return e.decision; });
    if (!decisions.length) return STATUS.HANDOFF;
    if (pendingRequests(pkg).length) return STATUS.IN_REVIEW;
    var last = (pkg.log || [])[pkg.log.length - 1];
    if (last && last.kind === 'ack') return STATUS.CLOSED;
    return STATUS.RETURNED;
  }

  function reviewSummary(pkg) {
    var rows = (pkg.requests || []).map(function (req) {
      var d = decisionFor(pkg, req.id);
      var result = req.target ? findResult(pkg, req.target) : null;
      var check = null;
      if (d && result && typeof d.item.measured === 'number') check = deviation(result, d.item.measured);
      return {
        request: req,
        decision: d ? d.item : null,
        entry: d ? d.entry : null,
        result: result,
        check: check
      };
    });
    var done = rows.filter(function (r) { return r.decision; });
    var readback = lastReadback(pkg);
    return {
      rows: rows,
      total: rows.length,
      decided: done.length,
      pending: rows.length - done.length,
      deviations: rows.filter(function (r) { return r.decision && r.decision.verdict === 'deviation'; }).length,
      holds: rows.filter(function (r) { return r.decision && r.decision.verdict === 'hold'; }).length,
      readback: readback,
      readbackConfirmed: readback ? readbackConfirmed(pkg, readback) : null
    };
  }

  /* ---------------------------------------------------------------- 写条目 */

  function pushEntry(pkg, entry, options) {
    options = options || {};
    var out = normalize(pkg);
    var e = {
      id: nextId(out.log, ID_PREFIX.log),
      kind: entry.kind || 'comment',
      author: person(entry.author, entry.author && entry.author.role),
      at: entry.at || options.now || nowIso(),
      body: String(entry.body || ''),
      refs: Array.isArray(entry.refs) ? entry.refs.map(String) : [],
      decision: entry.decision || null
    };
    out.log.push(sealEntry(e));
    out.updatedAt = e.at;
    out.status = statusOf(out);
    return { pkg: out, entry: out.log[out.log.length - 1] };
  }

  function addComment(pkg, spec, options) {
    return pushEntry(pkg, {
      kind: 'comment',
      author: spec.author,
      body: spec.body,
      refs: spec.refs,
      at: spec.at
    }, options);
  }

  /** 复核方复述理解：只写"我理解要核对什么、打算怎么核"，还没下判定。 */
  function addReadback(pkg, spec, options) {
    return pushEntry(pkg, {
      kind: 'readback',
      author: spec.author,
      body: spec.body,
      refs: spec.refs,
      at: spec.at
    }, options);
  }

  function addAck(pkg, spec, options) {
    return pushEntry(pkg, {
      kind: 'ack',
      author: spec.author,
      body: spec.body,
      refs: spec.refs,
      at: spec.at
    }, options);
  }

  /**
   * 一次复核 = 一条署名决策条目，可覆盖多个待复核项。
   * measured 会自动按目标结果算偏差并存进条目（签名因此覆盖数值判断）。
   */
  function requiresMeasurement(request, result) {
    return Boolean(result && request.needs === 'remeasure');
  }

  function addReview(pkg, spec, options) {
    var input = normalize(pkg);
    var items = (spec.items || []).map(function (item) {
      var req = findRequest(input, item.requestId);
      if (!req) throw new Error('待复核项不存在：' + item.requestId);
      var target = req.target ? findResult(input, req.target) : null;
      var measured = typeof item.measured === 'number' && isFinite(item.measured) ? item.measured : null;
      var verdict = item.verdict || 'hold';
      var record = {
        requestId: req.id,
        verdict: VERDICT_LABEL[verdict] ? verdict : 'hold',
        measured: measured,
        note: String(item.note || '')
      };
      if (requiresMeasurement(req, target) && measured === null && record.verdict !== 'hold') {
        throw new Error(req.id + '：先填写复测值，或选择「暂缓」');
      }
      if (target && measured !== null) {
        var check = deviation(target, measured);
        record.check = check;
        if (verdict !== 'hold' && verdict === 'match' && !check.ok) record.verdict = 'deviation';
      } else {
        record.check = null;
      }
      return record;
    });
    if (!items.length) throw new Error('复核条目至少要包含一个待复核项');
    return pushEntry(input, {
      kind: 'decision',
      author: spec.author,
      body: spec.body,
      refs: items.map(function (i) { return i.requestId; }),
      at: spec.at,
      decision: { items: items }
    }, options);
  }

  /* ------------------------------------------------------------ 校验与合并 */

  function collectIds(pkg) {
    var seen = {};
    var dups = [];
    var all = [];
    COLLECTIONS.forEach(function (kind) {
      (pkg[kind] || []).forEach(function (item) { all.push({ kind: kind, id: item.id }); });
    });
    (pkg.log || []).forEach(function (item) { all.push({ kind: 'log', id: item.id }); });
    all.forEach(function (item) {
      if (seen[item.id]) dups.push(item.id);
      seen[item.id] = true;
    });
    return dups;
  }

  function knownRefs(pkg) {
    var set = {};
    COLLECTIONS.forEach(function (kind) {
      (pkg[kind] || []).forEach(function (item) { set[item.id] = true; });
    });
    (pkg.log || []).forEach(function (item) { set[item.id] = true; });
    return set;
  }

  function verify(pkg) {
    var issues = [];
    var warnings = [];
    var normalized;
    try {
      normalized = normalize(pkg);
    } catch (cause) {
      return { ok: false, issues: [cause.message], warnings: [], hash: null, sigs: [] };
    }
    var integrity = integrityOf(normalized);
    if (normalized.integrity && !integrity.ok) {
      issues.push('整包哈希不符：文件在导出后被修改（' + integrity.declared.slice(0, 8) + ' ≠ ' + integrity.hash.slice(0, 8) + '）');
    }
    if (!integrity.idOk) issues.push('包 ID 与内容哈希不匹配：' + normalized.id);

    var dups = collectIds(normalized);
    if (dups.length) issues.push('ID 重复：' + dups.join('、'));

    var known = knownRefs(normalized);
    var sigs = [];
    (normalized.log || []).forEach(function (entry) {
      var expected = signEntry(entry);
      var ok = expected === entry.sig;
      if (!ok) issues.push('条目 ' + entry.id + ' 签名不符（内容被改或缺少签名）');
      sigs.push({ id: entry.id, author: entry.author.name, ok: ok, sig: entry.sig || '' });
      (entry.refs || []).forEach(function (ref) {
        if (!known[ref]) warnings.push(entry.id + ' 引用了不存在的对象 ' + ref);
      });
      if (entry.decision) {
        entry.decision.items.forEach(function (item) {
          var req = findRequest(normalized, item.requestId);
          if (!req) { issues.push(entry.id + ' 指向不存在的待复核项 ' + item.requestId); return; }
          var result = req.target ? findResult(normalized, req.target) : null;
          if (result && typeof item.measured === 'number') {
            var recomputed = deviation(result, item.measured);
            if (item.check && (Math.abs(item.check.delta - recomputed.delta) > 1e-9)) {
              issues.push(entry.id + ' / ' + item.requestId + ' 偏差记录被改动');
            }
            if (item.verdict === 'match' && !recomputed.ok) {
              warnings.push(entry.id + ' / ' + item.requestId + ' 判为一致，但数值超出容差');
            }
          }
          if (result && item.measured === null && item.verdict === 'match') {
            warnings.push(entry.id + ' / ' + item.requestId + ' 判为一致，但没有复测值');
          }
        });
      }
    });

    var declaredCount = (normalized.log || []).length;
    if (!declaredCount) warnings.push('暂无讨论记录');

    return {
      ok: issues.length === 0,
      issues: issues,
      warnings: warnings,
      hash: integrity.hash,
      id: normalized.id,
      sigs: sigs,
      status: statusOf(normalized),
      merged: normalized
    };
  }

  /**
   * 把 incoming 并入 base：按稳定 ID 对齐，新条目追加，同 ID 不同内容记为冲突且保留原值。
   * 用于「本地已有记录，又收到同一交接包的另一版」。
   */
  function mergePackages(base, incoming) {
    var a = normalize(base);
    var b = normalize(incoming);
    var conflicts = [];
    var added = { params: 0, results: 0, evidence: 0, requests: 0, log: 0 };

    if (a.id && b.id && a.id === b.id) {
      return { pkg: b, added: added, conflicts: conflicts };
    }

    var merged = clone(a);
    COLLECTIONS.forEach(function (kind) {
      var index = {};
      merged[kind].forEach(function (item) { index[item.id] = item; });
      b[kind].forEach(function (item) {
        if (!index[item.id]) {
          merged[kind].push(clone(item));
          added[kind] += 1;
        } else if (canonical(index[item.id]) !== canonical(item)) {
          conflicts.push(kind + ' ' + item.id + ' 内容不同，保留当前版本');
        }
      });
      merged[kind] = merged[kind].sort(byId);
    });

    var logIndex = {};
    merged.log.forEach(function (entry) { logIndex[entry.id] = entry; });
    var renumbered = [];
    b.log.forEach(function (entry) {
      if (!logIndex[entry.id]) {
        var copy = clone(entry);
        merged.log.push(copy);
        logIndex[entry.id] = copy;
        added.log += 1;
      } else if (canonical(logIndex[entry.id]) !== canonical(entry)) {
        if (!entry.sig || signEntry(entry) !== entry.sig) {
          conflicts.push('记录 ' + entry.id + ' 与本地同号但内容与签名不符，保留当前版本');
        } else {
          // 两条线在不同机器上各自追加，会撞同一个编号。两边签名都自洽，
          // 说明是两份真实工作：改编号并重算签名，不丢任何一方。
          var moved = clone(entry);
          moved.id = nextId(merged.log, ID_PREFIX.log);
          moved.sig = signEntry(moved);
          merged.log.push(moved);
          logIndex[moved.id] = moved;
          renumbered.push({ from: entry.id, to: moved.id, author: entry.author.name });
          added.log += 1;
        }
      }
    });
    merged.log = merged.log.sort(byTime);

    if (b.to) merged.to = b.to;
    if (b.prev) merged.prev = b.prev;
    merged.updatedAt = b.updatedAt || merged.updatedAt;
    merged.status = statusOf(merged);
    return { pkg: seal(merged), added: added, conflicts: conflicts, renumbered: renumbered };
  }

  function diffPackages(before, after) {
    var a = normalize(before);
    var b = normalize(after);
    var out = { id: { before: a.id, after: b.id }, changed: {}, log: [] };
    COLLECTIONS.forEach(function (kind) {
      var byIdBefore = {};
      a[kind].forEach(function (item) { byIdBefore[item.id] = item; });
      var byIdAfter = {};
      b[kind].forEach(function (item) { byIdAfter[item.id] = item; });
      out.changed[kind] = {
        added: b[kind].filter(function (i) { return !byIdBefore[i.id]; }).map(function (i) { return i.id; }),
        removed: a[kind].filter(function (i) { return !byIdAfter[i.id]; }).map(function (i) { return i.id; }),
        edited: b[kind].filter(function (i) {
          return byIdBefore[i.id] && canonical(byIdBefore[i.id]) !== canonical(i);
        }).map(function (i) { return i.id; })
      };
    });
    var logBefore = {};
    a.log.forEach(function (e) { logBefore[e.id] = true; });
    out.log = b.log.filter(function (e) { return !logBefore[e.id]; }).map(function (e) {
      return { id: e.id, kind: e.kind, author: e.author.name, at: e.at };
    });
    out.status = { before: statusOf(a), after: statusOf(b) };
    return out;
  }

  var LEVEL_LABEL = {
    1: 'L1 · 交接中',
    2: 'L2 · 已复核',
    3: 'L3 · 独立复核'
  };

  /**
   * 可信等级（对齐 VeriScience 的 L1/L2/L3 思路，但按我们自己的语义）：
   *   L1 交接中  —— 还没有完整复核
   *   L2 已复核  —— 所有待复核项都有决策，且（若有复述）复述已被确认
   *   L3 独立复核 —— 在 L2 之上，有 ≥2 份**互相独立**的复核（不同人或不同模型）
   * 独立性的定义很重要：同一个人复核两次、或同一个模型复核两次，都不算。
   */
  function assuranceLevel(pkg) {
    var summary = reviewSummary(pkg);
    var decisions = (pkg.log || []).filter(function (entry) { return entry.decision; });
    var reviewers = [];
    decisions.forEach(function (entry) {
      var key = personKey(entry.author) + '|' + ((entry.author && entry.author.model) || '');
      if (reviewers.indexOf(key) < 0) reviewers.push(key);
    });

    // 两两判断：不同作者，且模型标识不同（没有模型 = 人）
    function modelOf(entry) { return (entry.author && entry.author.model) || ''; }
    var independent = 0;
    for (var i = 0; i < decisions.length; i += 1) {
      for (var j = i + 1; j < decisions.length; j += 1) {
        if (personKey(decisions[i].author) === personKey(decisions[j].author)) continue;
        if (modelOf(decisions[i]) === modelOf(decisions[j])) continue;
        independent += 1;
      }
    }

    var level = 1;
    var need = null;
    if (summary.total === 0) {
      need = '先列出需要对方核对的项目';
    } else if (summary.pending > 0) {
      need = '还有 ' + summary.pending + ' 项待复核';
    } else if (summary.readback && !summary.readbackConfirmed) {
      need = '等对方确认理解复述';
    } else {
      level = 2;
      if (independent === 0) need = '请第二位复核人独立复核（不同人，或不同模型）';
      else level = 3;
    }

    return {
      level: level,
      label: LEVEL_LABEL[level],
      reviewers: reviewers,
      independent: independent,
      decisions: decisions.length,
      next: level < 3 && need ? { level: level + 1, need: need } : null
    };
  }

  /**
   * 证据哈希核对。resolver(ref) 返回 { sha256, size } 或 null（拿不到文件）。
   * 结果分四种：match / mismatch / missing / unhashed。
   */
  function verifyEvidence(pkg, resolver) {
    var items = (pkg.evidence || []).map(function (ev) {
      var recalculated = null;
      var error = null;
      if (typeof resolver === 'function') {
        try {
          recalculated = resolver(ev.ref);
        } catch (cause) {
          error = cause.message;
        }
      }
      var declared = ev.digest ? String(ev.digest).toLowerCase() : '';
      var status;
      if (!declared) status = 'unhashed';
      else if (error) status = 'missing';
      else if (!recalculated) status = 'missing';
      else if (String(recalculated.sha256).toLowerCase() === declared) status = 'match';
      else status = 'mismatch';
      var sizeOk = null;
      if (status === 'match' && typeof ev.size === 'number' && recalculated && typeof recalculated.size === 'number') {
        sizeOk = ev.size === recalculated.size;
        if (!sizeOk) status = 'mismatch';
      }
      return {
        id: ev.id,
        ref: ev.ref,
        title: ev.title,
        declared: declared,
        recalculated: recalculated ? String(recalculated.sha256).toLowerCase() : null,
        size: recalculated ? recalculated.size : null,
        declaredSize: typeof ev.size === 'number' ? ev.size : null,
        status: status,
        error: error
      };
    });
    var bad = items.filter(function (item) { return item.status === 'mismatch'; });
    var unhashed = items.filter(function (item) { return item.status === 'unhashed'; });
    return {
      items: items,
      ok: bad.length === 0,
      matched: items.filter(function (item) { return item.status === 'match'; }).length,
      mismatched: bad.length,
      missing: items.filter(function (item) { return item.status === 'missing'; }).length,
      unhashed: unhashed.length
    };
  }

  /* ---------------------------------------------------------------- 读与写 */

  /** 派生版本时把上一版记进 prev，链条可核对。 */
  function withPrev(pkg, prevId) {
    var out = normalize(pkg);
    out.prev = prevId || null;
    return out;
  }

  function exportJSON(pkg, options) {
    options = options || {};
    var base = options.prev ? withPrev(pkg, options.prev) : normalize(pkg);
    var sealed = seal(base);
    return { json: JSON.stringify(sealed, null, 2) + '\n', pkg: sealed };
  }

  function parsePackage(text) {
    var raw = typeof text === 'string' ? JSON.parse(text) : text;
    var pkg = normalize(raw);
    var report = verify(raw);
    return { pkg: pkg, report: report };
  }

  /* ---------------------------------------------------------------- 渲染 */

  function valueText(value, unit) {
    if (value === null || value === undefined || value === '') return '—';
    var n = typeof value === 'number' ? String(value) : String(value);
    return unit ? n + ' ' + unit : n;
  }

  function renderStatusLine(pkg) {
    var s = reviewSummary(pkg);
    var status = statusOf(pkg);
    return STATUS_LABEL[status] + ' · 待复核 ' + s.pending + '/' + s.total +
      (s.deviations ? ' · 超差 ' + s.deviations : '') +
      ' · ' + sigShort(pkg.integrity && pkg.integrity.hash);
  }

  function renderBrief(pkg) {
    var p = normalize(pkg);
    var s = reviewSummary(p);
    var lines = [];
    lines.push('# 实验接力 · ' + p.round.label);
    lines.push('');
    lines.push('> 交接包 ' + (p.id || '（未封印）') + ' · 状态 ' + STATUS_LABEL[statusOf(p)] +
      (p.prev ? ' · 上一版 ' + p.prev : ''));
    lines.push('> ' + p.from.name + ' → ' + (p.to ? p.to.name : '待指定复核人'));
    lines.push('');
    if (p.round.purpose) { lines.push('**本轮目的**：' + p.round.purpose); lines.push(''); }
    if (p.context.project) lines.push('- 课题：' + p.context.project);
    if (p.context.method) lines.push('- 方法：' + p.context.method);
    if (p.context.note) lines.push('- 补充：' + p.context.note);
    lines.push('');

    lines.push('## 参数');
    lines.push('');
    lines.push('| ID | 参数 | 值 | 说明 |');
    lines.push('| --- | --- | --- | --- |');
    p.params.forEach(function (it) {
      lines.push('| ' + it.id + ' | ' + (it.label || '') + ' | ' + valueText(it.value, it.unit) + ' | ' + (it.note || '') + ' |');
    });
    lines.push('');

    lines.push('## 结果');
    lines.push('');
    lines.push('| ID | 指标 | 值 | 容差 |');
    lines.push('| --- | --- | --- | --- |');
    p.results.forEach(function (it) {
      var tol = it.tolType === 'rel' ? '±' + (Number(it.tol) * 100) + '%' : '±' + it.tol;
      lines.push('| ' + it.id + ' | ' + (it.label || '') + ' | ' + valueText(it.value, it.unit) + ' | ' + tol + ' |');
    });
    lines.push('');

    lines.push('## 证据');
    lines.push('');
    p.evidence.forEach(function (ev) {
      lines.push('- **' + ev.id + '** ' + (ev.title || '') + (ev.primary ? '（主证据）' : '') +
        ' · `' + (ev.ref || '') + '`' +
        (ev.digest ? ' · sha256 `' + String(ev.digest).slice(0, 16) + '…`' : ' · （未记录哈希）'));
      if (ev.note) lines.push('  - ' + ev.note);
    });
    lines.push('');

    lines.push('## 待复核项');
    lines.push('');
    lines.push('| ID | 内容 | 关联 | 状态 |');
    lines.push('| --- | --- | --- | --- |');
    s.rows.forEach(function (row) {
      var state = row.decision ? VERDICT_LABEL[row.decision.verdict] : '待复核';
      lines.push('| ' + row.request.id + ' | ' + (row.request.title || '') + ' | ' + (row.request.target || '—') + ' | ' + state + ' |');
    });
    lines.push('');

    var reasons = [];
    p.params.forEach(function (it) { if (it.rationale) reasons.push('`' + it.id + '` ' + (it.label || '') + '：' + it.rationale); });
    p.results.forEach(function (it) { if (it.rationale) reasons.push('`' + it.id + '` ' + (it.label || '') + '：' + it.rationale); });
    p.requests.forEach(function (it) { if (it.rationale) reasons.push('`' + it.id + '` ' + (it.title || '') + '：' + it.rationale); });
    if (reasons.length) {
      lines.push('## 为什么这么做');
      lines.push('');
      reasons.forEach(function (line) { lines.push('- ' + line); });
      lines.push('');
    }

    var level = assuranceLevel(p);
    lines.push('> 可信等级：**' + level.label + '**' +
      (level.next ? '（距离下一级还要：' + level.next.need + '）' : '（已是最高的独立复核）'));
    lines.push('');

    lines.push('## 讨论与决策');
    lines.push('');
    p.log.forEach(function (entry) {
      var head = '- `' + entry.id + '` ' + KIND_LABEL[entry.kind] + ' · ' + entry.author.name +
        ' · ' + formatTime(entry.at) + ' · sig ' + sigShort(entry.sig);
      lines.push(head);
      if (entry.body) lines.push('  ' + entry.body.replace(/\n/g, '\n  '));
      if (entry.decision) {
        entry.decision.items.forEach(function (item) {
          var req = findRequest(p, item.requestId);
          var target = req && req.target ? findResult(p, req.target) : null;
          var digits = target ? decimalsOf(target.value) : 3;
          var tail = '  - ' + item.requestId + ' → ' + VERDICT_LABEL[item.verdict];
          if (item.measured !== null) tail += '，复测 ' + formatNumber(item.measured, digits);
          if (item.check) tail += '，偏差 ' + (item.check.delta > 0 ? '+' : '') + formatNumber(item.check.delta, digits) +
            '（容差 ±' + formatNumber(item.check.limit, digits) + '）';
          if (item.note) tail += '，' + item.note;
          lines.push(tail);
        });
      }
    });
    lines.push('');
    lines.push('---');
    lines.push('由「实验接力」生成 · 内容哈希 ' + ((p.integrity && p.integrity.hash) || '未封印'));
    lines.push('');
    return lines.join('\n');
  }

  function renderStatusText(pkg) {
    var p = normalize(pkg);
    var report = verify(p);
    var s = reviewSummary(p);
    var lines = [];
    lines.push('交接包 ' + (p.id || '未封印') + ' · ' + STATUS_LABEL[statusOf(p)]);
    lines.push('轮次 ' + p.round.label + ' · ' + p.from.name + ' → ' + (p.to ? p.to.name : '待指定'));
    lines.push('待复核 ' + s.pending + '/' + s.total + '，超差 ' + s.deviations + '，待定 ' + s.holds);
    lines.push('完整性 ' + (report.ok ? '通过' : '异常') + ' · 哈希 ' + (report.hash || '').slice(0, 16));
    if (p.evidence.length) {
      var primary = p.evidence.find(function (e) { return e.primary; }) || p.evidence[0];
      lines.push('主证据 ' + primary.id + ' ' + primary.title + ' → ' + primary.ref);
    }
    if (s.readback && !s.readbackConfirmed) {
      lines.push('理解复述待确认：' + s.readback.author.name + ' 说「' + String(s.readback.body).slice(0, 50) + '」');
    }
    var level = assuranceLevel(pkg);
    lines.push('可信等级：' + level.label +
      (level.next ? '（还差：' + level.next.need + '）' : ''));
    var pendingRows = s.rows.filter(function (row) { return !row.decision; });
    if (pendingRows.length) {
      lines.push('待办：');
      pendingRows.forEach(function (row) {
        var req = row.request;
        lines.push('  ' + req.id + ' ' + req.title + (req.target ? '（关联 ' + req.target + '）' : ''));
      });
    }
    var last = p.log[p.log.length - 1];
    if (last) lines.push('最新记录 ' + last.id + ' ' + last.author.name + '：' + String(last.body).slice(0, 60));
    if (report.issues.length) {
      lines.push('问题：');
      report.issues.forEach(function (i) { lines.push('  - ' + i); });
    }
    return lines.join('\n');
  }

  return {
    SCHEMA: SCHEMA,
    VERSION: VERSION,
    STATUS: STATUS,
    STATUS_LABEL: STATUS_LABEL,
    KIND_LABEL: KIND_LABEL,
    VERDICT_LABEL: VERDICT_LABEL,
    canonical: canonical,
    sha256: sha256,
    sha256Bytes: sha256Bytes,
    clone: clone,
    nowIso: nowIso,
    formatTime: formatTime,
    person: person,
    slugId: slugId,
    personKey: personKey,
    nextId: nextId,
    blankPackage: blankPackage,
    normalize: normalize,
    entryPayload: entryPayload,
    signEntry: signEntry,
    sealEntry: sealEntry,
    sigShort: sigShort,
    computeHash: computeHash,
    seal: seal,
    integrityOf: integrityOf,
    deviation: deviation,
    round: round,
    decimalsOf: decimalsOf,
    formatNumber: formatNumber,
    findResult: findResult,
    findRequest: findRequest,
    pendingRequests: pendingRequests,
    decisionFor: decisionFor,
    statusOf: statusOf,
    reviewSummary: reviewSummary,
    addComment: addComment,
    addReadback: addReadback,
    addAck: addAck,
    requiresMeasurement: requiresMeasurement,
    addReview: addReview,
    verify: verify,
    verifyEvidence: verifyEvidence,
    assuranceLevel: assuranceLevel,
    LEVEL_LABEL: LEVEL_LABEL,
    lastReadback: lastReadback,
    readbackConfirmed: readbackConfirmed,
    mergePackages: mergePackages,
    diffPackages: diffPackages,
    withPrev: withPrev,
    exportJSON: exportJSON,
    parsePackage: parsePackage,
    renderBrief: renderBrief,
    renderStatusLine: renderStatusLine,
    renderStatusText: renderStatusText
  };
});
