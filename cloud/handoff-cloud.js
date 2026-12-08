/*!
 * 云端同步 · 用 GitHub 私有仓库当交换站（Contents API）
 * 两人各自 push/pull 同一个 LHP-*.json，不需要自建服务器、不需要共享账号。
 * UMD：浏览器经典脚本（window.HandoffCloud）与 Node（require）共用，只用 fetch。
 *
 * 冲突策略：push 必须带上次读到的 sha；远端变了 GitHub 会返回 409/422，
 * 这里把它翻成 { conflict: true, remote } 让调用方用 core 的 mergePackages 对账，
 * 绝不静默覆盖对方的记录。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HandoffCloud = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var API = 'https://api.github.com';
  var PAIR_VERSION = 1;

  /* ------------------------------------------------------------ 编解码 */

  function utf8ToBase64(text) {
    var bytes = new TextEncoder().encode(text);
    var binary = '';
    for (var i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    if (typeof btoa === 'function') return btoa(binary);
    return Buffer.from(bytes).toString('base64');
  }

  function base64ToUtf8(b64) {
    var clean = String(b64).replace(/\s+/g, '');
    if (typeof atob === 'function') {
      var binary = atob(clean);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
    return Buffer.from(clean, 'base64').toString('utf8');
  }

  function toBase64Url(text) {
    return utf8ToBase64(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(value) {
    var s = String(value).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4 !== 0) s += '=';
    return base64ToUtf8(s);
  }

  /** 配对载荷：二维码只带仓库位置，不带 token。 */
  function encodePairing(config) {
    return toBase64Url(JSON.stringify({
      v: PAIR_VERSION,
      owner: config.owner || '',
      repo: config.repo || '',
      branch: config.branch || 'main',
      dir: config.dir || 'handoffs'
    }));
  }

  function decodePairing(payload) {
    var data = JSON.parse(fromBase64Url(payload));
    if (!data || data.v !== PAIR_VERSION) throw new Error('配对信息版本不符');
    return {
      owner: String(data.owner || ''),
      repo: String(data.repo || ''),
      branch: String(data.branch || 'main'),
      dir: String(data.dir || 'handoffs')
    };
  }

  /* ------------------------------------------------------------ 请求 */

  function headers(token, extra) {
    var h = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (token) h.Authorization = 'Bearer ' + token;
    return Object.assign(h, extra || {});
  }

  function explain(status, body) {
    var detail = body && body.message ? body.message : '';
    if (status === 401) return 'token 无效或已过期（401）';
    if (status === 403) return '权限不足或触发限流（403）：' + detail;
    if (status === 404) return '仓库/分支/路径不存在，或 token 没有这个私有仓库的权限（404）';
    if (status === 409 || status === 422) return '远端已经有更新的版本（' + status + '）';
    return 'GitHub 返回 ' + status + (detail ? '：' + detail : '');
  }

  async function request(config, path, options) {
    var opts = options || {};
    // apiBase 让 GitHub Enterprise 与本地 mock 也能走同一套代码
    var url = (config.apiBase || API) + path;
    var response;
    try {
      response = await fetch(url, {
        method: opts.method || 'GET',
        headers: headers(config.token, opts.headers),
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
    } catch (error) {
      throw new Error('连不上 GitHub：' + error.message);
    }
    var text = await response.text();
    var data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = { raw: text }; }
    if (!response.ok) {
      var err = new Error(explain(response.status, data));
      err.status = response.status;
      err.conflict = response.status === 409 || response.status === 422;
      throw err;
    }
    return data;
  }

  function apiBaseOf(config) {
    return config.apiBase || API;
  }

  function repoPath(config) {
    if (!config.owner || !config.repo) throw new Error('还没有配置云端仓库（owner/repo）');
    return '/repos/' + encodeURIComponent(config.owner) + '/' + encodeURIComponent(config.repo);
  }

  function dirOf(config) {
    return String(config.dir || 'handoffs').replace(/^\/+|\/+$/g, '');
  }

  /* ------------------------------------------------------------ 操作 */

  /** 列出云端目录里的交接包。目录不存在时返回空表而不是报错。 */
  async function listHandoffs(config) {
    var data = await handoffDirectory(config);
    if (!data) return [];
    return data
      .filter(function (item) { return item.type === 'file' && /\.json$/i.test(item.name); })
      .map(function (item) {
        return { name: item.name, path: item.path, sha: item.sha, size: item.size };
      })
      .sort(function (a, b) { return a.name < b.name ? -1 : 1; });
  }

  async function handoffDirectory(config) {
    var branch = config.branch || 'main';
    var contents = repoPath(config) + '/contents/';
    var ref = '?ref=' + encodeURIComponent(branch);
    var data;
    try {
      data = await request(config, contents + dirOf(config) + ref);
    } catch (error) {
      if (error.status !== 404) throw error;
      try {
        await request(config, contents + ref);
      } catch (rootError) {
        if (rootError.status !== 404 && rootError.status !== 409) throw rootError;
        throw new Error('读不到分支「' + branch + '」的文件。请确认分支已有提交，并检查令牌的 Contents 读取权限。');
      }
      return null;
    }
    if (!Array.isArray(data)) throw new Error('「' + dirOf(config) + '」是文件。请选择一个交接目录。');
    return data;
  }

  async function pullHandoff(config, filePath) {
    var path = repoPath(config) + '/contents/' + filePath + '?ref=' + encodeURIComponent(config.branch || 'main');
    var data = await request(config, path);
    if (!data || !data.content) throw new Error('云端文件没有内容：' + filePath);
    return { path: data.path, sha: data.sha, text: base64ToUtf8(data.content) };
  }

  /**
   * 推送一份交接包。
   * @param {object} config owner/repo/branch/dir/token
   * @param {{filePath:string, text:string, sha?:string, message?:string}} payload
   *        sha 为上次拉取到的版本；不带 sha 表示新建文件。
   */
  async function pushHandoff(config, payload) {
    var body = {
      message: payload.message || ('lab-handoff: ' + payload.filePath),
      content: utf8ToBase64(payload.text),
      branch: config.branch || 'main'
    };
    if (payload.sha) body.sha = payload.sha;
    try {
      var data = await request(config, repoPath(config) + '/contents/' + payload.filePath, {
        method: 'PUT',
        body: body
      });
      return { ok: true, path: data.content.path, sha: data.content.sha, commit: data.commit && data.commit.sha };
    } catch (error) {
      if (!error.conflict) throw error;
      // 冲突：把远端现状带回去，让调用方合并
      var remote = await pullHandoff(config, payload.filePath).catch(function () { return null; });
      return { ok: false, conflict: true, remote: remote, reason: error.message };
    }
  }

  /** 读取仓库元数据。GitHub 返回的账户权限只是写入能力的参考。 */
  async function checkAccess(config) {
    var repo = await request(config, repoPath(config));
    var canPush = !!(repo.permissions && (repo.permissions.push || repo.permissions.admin));
    return {
      ok: true,
      fullName: repo.full_name,
      private: !!repo.private,
      defaultBranch: repo.default_branch,
      canPush: canPush
    };
  }

  async function checkTarget(config) {
    var access = await checkAccess(config);
    if (!access.private) throw new Error('交接材料只能同步至配置的私有仓库。');
    var directory = await handoffDirectory(config);
    return {
      ok: true, fullName: access.fullName, private: true, branch: config.branch || 'main',
      directory: dirOf(config), directoryExists: Boolean(directory),
      contentsReadable: true, writeVerified: false
    };
  }

  return {
    API: API,
    apiBaseOf: apiBaseOf,
    PAIR_VERSION: PAIR_VERSION,
    encodePairing: encodePairing,
    decodePairing: decodePairing,
    utf8ToBase64: utf8ToBase64,
    base64ToUtf8: base64ToUtf8,
    listHandoffs: listHandoffs,
    pullHandoff: pullHandoff,
    pushHandoff: pushHandoff,
    checkAccess: checkAccess,
    checkTarget: checkTarget
  };
});
