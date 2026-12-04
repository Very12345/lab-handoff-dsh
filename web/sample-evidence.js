/*!
 * 演示证据的真实哈希（由 tools/gen-sample.mjs 生成，请勿手改）。
 * 对应文件在 sample/evidence/ 下，可用 handoff_verify({ baseDir: 'sample/evidence' }) 复核。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HandoffSampleEvidence = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  return {
    "data/absorbance-2026-11-30.csv": {
      "sha256": "33146c81499cd5754bf092ccbbe56e03f9af350e5c224a2d7113587c7984c4cc",
      "size": 134
    },
    "methods/ammonia-colorimetric.md": {
      "sha256": "23a44b0cf628baa9e75ebf0f1b0a2b8bce2ddb0c179988aaed1be55d8a01e392",
      "size": 278
    },
    "notes/reagent-lot-1130.txt": {
      "sha256": "3fabf293b4f336d6391dc5c19f14099c0dc08ce4bb785fe5b38651d5b5ea4622",
      "size": 138
    },
    "figures/calibration-1128.svg": {
      "sha256": "4001c53a70db0e264a4df2f08a138c46518b209ada9f1b7107fe01019d2e2334",
      "size": 360
    },
    "data/logger-2026-12-02.csv": {
      "sha256": "c09fb4156db9cf372d023b1e4b6c0424d745762d9ff1a99c083af71b9760f440",
      "size": 141
    },
    "certs/T-118-demo.txt": {
      "sha256": "76fd1d1f44565498107405378d4aa348778da7ea852ecc34a722f39517cb571a",
      "size": 118
    }
  };
});
