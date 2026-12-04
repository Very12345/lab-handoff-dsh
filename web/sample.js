/*!
 * 演示样例 · 全部为虚构数据，用于验证交接流程。
 * 由 buildDemo 系列函数按真实代码路径组装：addComment / addReview / addAck，
 * 因此签名、偏差记录、状态机与手工操作产生的结果完全一致。
 * 浏览器（经典脚本）与 Node（require）共用。
 */
(function (root, factory) {
  var H = root.HandoffCore || null;
  var E = root.HandoffSampleEvidence || null;
  if ((!H || !E) && typeof module === 'object' && module.exports) {
    H = H || require('../core/handoff-core.js');
    try { E = E || require('./sample-evidence.js'); } catch (error) { E = E || {}; }
  }
  var api = factory(H, E || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HandoffSample = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (H, EVIDENCE) {
  'use strict';

  if (!H) throw new Error('handoff-sample: 需要先加载 handoff-core.js');

  /** 证据摘要一律取自真实文件的 sha256（tools/gen-sample.mjs 生成），不手写。 */
  function digestsOf(ref) {
    var entry = EVIDENCE[ref];
    return {
      digest: entry ? entry.sha256 : '',
      size: entry ? entry.size : null
    };
  }

  function evidence(spec) {
    var d = digestsOf(spec.ref);
    return Object.assign({}, spec, {
      digest: d.digest,
      digestAlgo: 'sha256',
      size: d.size
    });
  }

  var PEOPLE = {
    lin: { id: 'lin', name: '林澄', role: 'submitter', org: '环境分析小组' },
    zhou: { id: 'zhou', name: '周牧', role: 'reviewer', org: '质控与比对组' },
    he: { id: 'he', name: '何嘉', role: 'submitter', org: '计量小组' },
    su: { id: 'su', name: '苏芮', role: 'reviewer', org: '计量小组' }
  };

  var AT = {
    submit: '2026-11-30T06:12:00.000Z',
    review: '2026-11-30T09:40:00.000Z',
    ack: '2026-12-01T01:05:00.000Z'
  };

  /** 交接包骨架：一轮氨氮比色复测。 */
  function baseSpec() {
    return {
      createdAt: AT.submit,
      round: {
        label: 'R3 · 氨氮比色复测（11-30）',
        purpose: '显色时间由 12 min 调到 15 min 后复测三点，确认 B 管偏高是否随之而来。'
      },
      from: PEOPLE.lin,
      to: PEOPLE.zhou,
      context: {
        project: '河段氮磷通量小样本观测（演示课题）',
        method: '水杨酸-次氯酸盐显色，550 nm 比色，每点双平行取均值。',
        note: '演示数据：人物、批号、数值均为虚构，用来验证离线双人交接流程。'
      }
    };
  }

  function fillBody(pkg) {
    pkg.params = [
      { id: 'P-01', label: '显色时间', value: 15, unit: 'min', note: '上一轮 R2 为 12 min，本轮唯一改动',
        rationale: 'R2 的显色偏浅，怀疑没显色完全；这次拉长到 15 min，看 B 管会不会跟着变。' },
      { id: 'P-02', label: '比色波长', value: 550, unit: 'nm', note: '沿用 R2',
        rationale: '换波长会同时动标曲，这一轮只想知道显色时间的影响，所以其余条件一律不动。' },
      { id: 'P-03', label: '标准曲线批号', value: 'CAL-1128', note: '5 点拟合，R² = 0.9991',
        rationale: '和 R2 同一批标曲，避免把标曲的差异算到样品头上。' },
      { id: 'P-04', label: '平行样', value: 2, unit: '份', note: '取均值上报',
        rationale: '两点取均值只能发现大偏差，所以另请对方独立复测一次。' }
    ];
    pkg.results = [
      { id: 'R-01', label: 'A 管吸光度', value: 0.412, unit: 'AU', tol: 0.010, tolType: 'abs', method: '550 nm，双平行均值',
        rationale: 'A 管是低浓度端，只用来看显色时间拉长有没有把低端也抬高。' },
      { id: 'R-02', label: 'B 管吸光度', value: 0.688, unit: 'AU', tol: 0.010, tolType: 'abs', method: '550 nm，双平行均值；本轮重点',
        rationale: '比 R2 高 0.021，超出平时的波动范围，是本轮唯一需要别人独立确认的数。' },
      { id: 'R-03', label: '标准曲线斜率', value: 0.0482, unit: 'AU/(mg·L⁻¹)', tol: 0.0010, tolType: 'abs', method: 'CAL-1128 五点线性拟合',
        rationale: '斜率若漂了，A/B 两个数就都不可信，所以先请对方重拟合一遍。' }
    ];
    pkg.evidence = [
      evidence({
        id: 'EV-01', kind: 'table', title: '原始吸光度表', primary: true,
        ref: 'data/absorbance-2026-11-30.csv',
        note: '两平行取均值在第 3 列；reagent_lot 列记录了批号 R-2291。'
      }),
      evidence({
        id: 'EV-02', kind: 'figure', title: '标准曲线图',
        ref: 'figures/calibration-1128.svg',
        note: '五点线性，用于核对 R-03。'
      }),
      evidence({
        id: 'EV-03', kind: 'text', title: '显色批次记录',
        ref: 'notes/reagent-lot-1130.txt',
        note: '显色剂批号 R-2291，11-29 配制。'
      }),
      evidence({
        id: 'EV-04', kind: 'text', title: '方法与参数卡',
        ref: 'methods/ammonia-colorimetric.md',
        note: '含比色步骤与容差约定。'
      })
    ];
    pkg.requests = [
      { id: 'REQ-01', title: '标曲斜率能否沿用', detail: '按 EV-02 重新拟合五点，核对斜率是否仍在容差内。', target: 'R-03', needs: 'remeasure',
        rationale: '斜率是另外两个数的前提，它先站得住，后面的比较才有意义。' },
      { id: 'REQ-02', title: 'B 管独立复测', detail: '同批试剂、同 15 min，独立复测一次，重点看是否超差。', target: 'R-02', needs: 'remeasure',
        rationale: '这是本轮唯一超出平时波动的数，需要别人独立测一次才敢下结论。' },
      { id: 'REQ-03', title: 'A 管是否受显色时间影响', detail: '与 R2 的 12 min 结果对比，判断 A 管变化是否在容差内。', target: 'R-01', needs: 'remeasure',
        rationale: '如果 A 管基本没动，就说明显色时间主要影响高浓度端，下一轮可以只调 B 管。' },
      { id: 'REQ-04', title: '证据引用是否齐全', detail: '确认 EV-01 与 EV-03 的试剂批号能对上。', target: null, needs: 'read',
        rationale: '批号对不上，前面所有比较都不成立，所以先花一分钟确认。' }
    ];
    return pkg;
  }

  /** 状态一：刚提交，等待复核。 */
  function buildHandoff() {
    var pkg = fillBody(H.blankPackage(baseSpec()));
    var r = H.addComment(pkg, {
      author: PEOPLE.lin,
      at: AT.submit,
      body: '本轮只改了显色时间（P-01），其余沿用 R2。B 管比 R2 高 0.021，先不下结论，等复测。',
      refs: ['P-01', 'R-02']
    });
    return H.seal(r.pkg);
  }

  /** 状态二：复核方已回执、提交方已确认（含超差与第二人回复）。 */
  function buildReviewed() {
    var handoff = buildHandoff();
    var review = H.addReview(handoff, {
      author: PEOPLE.zhou,
      at: AT.review,
      body: '按 EV-02 重拟合五点，斜率 0.0480；A 管复测 0.418；B 管复测 0.721，偏差 +0.033、超出容差，先记超差，原因待查。',
      items: [
        { requestId: 'REQ-01', measured: 0.0480, verdict: 'match', note: '五点重拟合 R² = 0.9990' },
        { requestId: 'REQ-02', measured: 0.721, verdict: 'deviation', note: '同批试剂、15 min 复测，比提交值高 0.033' },
        { requestId: 'REQ-03', measured: 0.418, verdict: 'match', note: '与提交值差 0.006，未超容差' },
        { requestId: 'REQ-04', verdict: 'match', note: 'EV-01 第 5 行批号 R-2291 与 EV-03 一致' }
      ]
    });
    var ack = H.addAck(review.pkg, {
      author: PEOPLE.lin,
      at: AT.ack,
      body: '收到。B 管偏高可能来自 15 min 显色过头；下一轮回到 12 min 并补做 B 管三点，REQ-02 暂留超差。',
      refs: ['REQ-02', 'EV-03']
    });
    return H.seal(H.withPrev(ack.pkg, handoff.id));
  }

  /**
   * 第二份材料：结构故意与第一份不同——没有指定复核人、证据没有摘要、
   * 一项相对容差、一项无需复测值的核对项。用来验证「换一份材料仍能走通」。
   */
  function buildSecond() {
    var pkg = H.blankPackage({
      createdAt: '2026-12-02T02:20:00.000Z',
      round: {
        label: 'C1 · 温度传感器比对（12-02）',
        purpose: '两台记录仪与参比温度计同时在恒温槽里读数，确认偏差是否在允许范围内。'
      },
      from: PEOPLE.he,
      to: null,
      context: {
        project: '冷链温度记录仪比对（演示课题）',
        method: '恒温槽 25.0 ℃ 稳定 30 min，每分钟读一次，取后 10 次均值。',
        note: '演示数据：人名、证书号与数值均为虚构。'
      }
    });
    pkg.params = [
      { id: 'P-01', label: '采样间隔', value: 60, unit: 's', note: '每台记录仪独立计时' },
      { id: 'P-02', label: '恒温槽设定', value: 25.0, unit: '℃', note: '稳定 30 min 后开始取值' },
      { id: 'P-03', label: '参比温度计', value: 'T-118', note: '证书号 DEMO-2026-0417' }
    ];
    pkg.results = [
      { id: 'R-01', label: '记录仪 A 偏差', value: 0.08, unit: '℃', tol: 0.15, tolType: 'abs', method: '后 10 次均值减参比',
        rationale: 'A 在容差内，作为"这台没问题"的对照。' },
      { id: 'R-02', label: '记录仪 B 偏差', value: 0.42, unit: '℃', tol: 0.15, tolType: 'abs', method: '后 10 次均值减参比',
        rationale: '接近容差的三倍，决定要不要送修就看这个数。' },
      { id: 'R-03', label: '示值重复性', value: 0.05, unit: '℃', tol: 0.2, tolType: 'rel', method: '10 次读数极差',
        rationale: '重复性好但偏差大，通常指向系统偏差而不是噪声，所以用相对容差分开看。' }
    ];
    pkg.evidence = [
      evidence({
        id: 'EV-01', kind: 'table', title: '原始读数表', primary: true,
        ref: 'data/logger-2026-12-02.csv',
        note: '三列：A、B、参比，每分钟一行。'
      }),
      evidence({
        id: 'EV-02', kind: 'text', title: '参比温度计证书',
        ref: 'certs/T-118-demo.txt',
        note: '有效期到 2027-04。'
      })
    ];
    pkg.requests = [
      { id: 'REQ-01', title: '复核记录仪 A 偏差', detail: '按同一段读数重算偏差。', target: 'R-01', needs: 'remeasure' },
      { id: 'REQ-02', title: '复核记录仪 B 偏差', detail: '重点看是否超差。', target: 'R-02', needs: 'remeasure',
        rationale: '送修要走流程，得先有第二个人确认这个偏差是真的。' },
      { id: 'REQ-03', title: '重复性是否需要复检', detail: '相对容差 20%，判断当前读数是否够用。', target: 'R-03', needs: 'remeasure' },
      { id: 'REQ-04', title: '核对参比温度计证书', detail: '确认证书在有效期内。', target: null, needs: 'read' }
    ];
    var withComment = H.addComment(pkg, {
      author: PEOPLE.he,
      at: '2026-12-02T02:20:00.000Z',
      body: 'B 记录仪偏差 0.42 ℃，明显大于允许的 0.15 ℃，先请复核一遍再决定是否送修。',
      refs: ['R-02']
    });
    return H.seal(withComment.pkg);
  }

  return {
    people: PEOPLE,
    times: AT,
    buildHandoff: buildHandoff,
    buildReviewed: buildReviewed,
    buildSecond: buildSecond
  };
});
