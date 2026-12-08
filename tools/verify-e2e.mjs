/**
 * 端到端：不共享内存，只通过交接包 JSON 文本在两个人之间传递。
 * 运行：node tools/verify-e2e.mjs
 */
import { strict as assert } from 'node:assert';
import Handoff from '../core/handoff-core.js';
import Sample from '../web/sample.js';

let passed = 0;
let failed = 0;
function step(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (error) {
    failed += 1;
    console.log('  ✗ ' + name + '\n      ' + String(error.message).split('\n')[0]);
  }
}

const idsOf = (pkg) => ({
  params: pkg.params.map((x) => x.id),
  results: pkg.results.map((x) => x.id),
  evidence: pkg.evidence.map((x) => x.id),
  requests: pkg.requests.map((x) => x.id)
});

console.log('\n[1] 提交方：导出一轮结果');
const submitter = Sample.buildHandoff();
const exported = Handoff.exportJSON(submitter);
const fileA = exported.json;
step('交接包已封印，ID 形如 LHP-XXXXXXXXXX', () => assert.match(exported.pkg.id, /^LHP-[0-9A-F]{10}$/));
step('状态为待复核', () => assert.equal(Handoff.statusOf(exported.pkg), 'handoff'));
step('4 个待复核项', () => assert.equal(Handoff.pendingRequests(exported.pkg).length, 4));
step('JSON 可被重新解析且哈希一致', () => {
  const again = Handoff.parsePackage(fileA);
  assert.equal(again.report.ok, true);
  assert.equal(again.pkg.id, exported.pkg.id);
});
const idsBefore = idsOf(exported.pkg);

console.log('\n[2] 复核方：只拿到文件，逐项复测并署名');
const received = Handoff.parsePackage(fileA).pkg; // 独立副本，模拟另一台机器
const reviewed = Handoff.addReview(received, {
  author: Sample.people.zhou,
  at: '2026-12-02T02:30:00.000Z',
  body: '同批试剂复测。B 管仍偏高，A 管与标曲在容差内。',
  items: [
    { requestId: 'REQ-01', measured: 0.0481, verdict: 'match', note: '五点重拟合' },
    { requestId: 'REQ-02', measured: 0.709, verdict: 'deviation', note: '比提交值高 0.021' },
    { requestId: 'REQ-03', measured: 0.407, verdict: 'match', note: '与提交值差 0.005' },
    { requestId: 'REQ-04', verdict: 'match', note: '批号一致' }
  ]
});
const replyA = Handoff.exportJSON(reviewed.pkg, { prev: exported.pkg.id });
step('复核后待复核归零', () => assert.equal(Handoff.pendingRequests(reviewed.pkg).length, 0));
step('状态变为已回执', () => assert.equal(Handoff.statusOf(reviewed.pkg), 'returned'));
step('新条目 C-02 带 64 位签名', () => assert.match(reviewed.entry.sig, /^[0-9a-f]{64}$/));
step('偏差由核心计算（+0.021 / 容差 0.010）', () => {
  const item = reviewed.entry.decision.items.find((i) => i.requestId === 'REQ-02');
  assert.equal(item.check.delta, 0.021);
  assert.equal(item.check.limit, 0.01);
  assert.equal(item.check.ok, false);
});
step('判 match 但超差时自动改为 deviation', () => {
  const probe = Handoff.addReview(received, {
    author: Sample.people.zhou,
    items: [{ requestId: 'REQ-02', measured: 0.8, verdict: 'match' }]
  });
  assert.equal(probe.entry.decision.items[0].verdict, 'deviation');
});
step('数值复核不可跳过测量，未完成可以暂缓', () => {
  for (const verdict of ['match', 'deviation']) {
    assert.throws(() => Handoff.addReview(received, {
      author: Sample.people.zhou, items: [{ requestId: 'REQ-02', verdict }]
    }), /先填写复测值/);
  }
  const partial = Handoff.addReview(received, {
    author: Sample.people.zhou,
    items: [{ requestId: 'REQ-02', verdict: 'hold' }, { requestId: 'REQ-04', verdict: 'match' }]
  });
  assert.equal(Handoff.reviewSummary(partial.pkg).holds, 1);
  assert.equal(Handoff.reviewSummary(partial.pkg).pending, 2);
});
step('复核包 prev 指向原包', () => {
  assert.equal(replyA.pkg.prev, exported.pkg.id);
  assert.notEqual(replyA.pkg.id, exported.pkg.id);
});
step('回执里原记录 C-01 原样保留', () => {
  const c01 = replyA.pkg.log.find((e) => e.id === 'C-01');
  assert.ok(c01, 'C-01 丢失');
  assert.equal(c01.sig, exported.pkg.log[0].sig);
});
step('回执校验通过', () => assert.equal(Handoff.verify(replyA.pkg).ok, true));

console.log('\n[3] 提交方：导入回执、回看原记录、确认闭合');
const back = Handoff.parsePackage(replyA.json);
step('回执可解析且哈希一致', () => assert.equal(back.report.ok, true));
step('稳定 ID 未被重编号', () => assert.deepEqual(idsOf(back.pkg), idsBefore));
step('看到 1 项超差', () => assert.equal(Handoff.reviewSummary(back.pkg).deviations, 1));
step('原记录仍可回看（C-01 文本一致）', () => {
  const original = Handoff.parsePackage(fileA).pkg;
  const c01 = back.pkg.log.find((e) => e.id === 'C-01');
  assert.equal(c01.body, original.log[0].body);
  assert.equal(c01.at, original.log[0].at);
});
const acked = Handoff.addAck(back.pkg, {
  author: Sample.people.lin,
  at: '2026-12-02T03:10:00.000Z',
  body: '确认。下一轮回到 12 min，B 管补三点。',
  refs: ['REQ-02']
});
step('确认后状态为已确认', () => assert.equal(Handoff.statusOf(acked.pkg), 'closed'));
const finalA = Handoff.exportJSON(acked.pkg);
step('最终包校验通过', () => assert.equal(Handoff.verify(finalA.pkg).ok, true));
step('差异视图能列出新增的两条记录', () => {
  const diff = Handoff.diffPackages(exported.pkg, finalA.pkg);
  assert.deepEqual(diff.log.map((e) => e.id), ['C-02', 'C-03']);
  assert.equal(diff.status.before, 'handoff');
  assert.equal(diff.status.after, 'closed');
});

console.log('\n[4] 篡改与冲突检测');
step('改结果数值 → 哈希不符', () => {
  const bad = JSON.parse(finalA.json);
  bad.results[1].value = 0.7;
  const report = Handoff.verify(bad);
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((i) => /哈希不符/.test(i)));
});
step('改评论正文 → 条目签名不符', () => {
  const bad = JSON.parse(finalA.json);
  const entry = bad.log.find((e) => e.id === 'C-02');
  entry.body = '改过的正文';
  const report = Handoff.verify(bad);
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((i) => /签名不符/.test(i)));
});
step('改复测值 → 偏差记录与原值不一致', () => {
  const bad = JSON.parse(finalA.json);
  const entry = bad.log.find((e) => e.id === 'C-02');
  const item = entry.decision.items.find((i) => i.requestId === 'REQ-02');
  item.measured = 0.699;
  const report = Handoff.verify(bad);
  assert.ok(report.issues.some((i) => /偏差记录被改动/.test(i)));
});
step('重复 ID → 报错', () => {
  const bad = JSON.parse(finalA.json);
  bad.results.push({ ...bad.results[0] });
  const report = Handoff.verify(bad);
  assert.ok(report.issues.some((i) => /ID 重复/.test(i)));
});
step('悬空引用 → 提示', () => {
  const pkg = Handoff.addComment(finalA.pkg, {
    author: Sample.people.lin,
    body: '引用一个不存在的证据',
    refs: ['EV-99']
  }).pkg;
  const report = Handoff.verify(Handoff.seal(pkg));
  assert.ok(report.warnings.some((w) => /EV-99/.test(w)));
});

console.log('\n[5] 两条线并行后合并（换一个人继续也能走通）');
step('双方各自追加的记录都能保留（撞号自动重编号）', () => {
  const local = Handoff.addComment(exported.pkg, {
    author: Sample.people.lin, at: '2026-12-02T01:00:00.000Z', body: '本地补充：B 管同批试剂余量不足。'
  }).pkg;
  const merged = Handoff.mergePackages(local, replyA.pkg);
  const kinds = merged.pkg.log.map((e) => e.kind);
  assert.ok(kinds.includes('comment') && kinds.includes('decision'), '两种记录都要在：' + kinds.join(','));
  assert.equal(merged.added.log, 1);
  assert.equal(merged.renumbered.length, 1, '撞号的记录应被重编号');
  assert.equal(merged.conflicts.length, 0);
  assert.equal(Handoff.verify(merged.pkg).ok, true);
});
step('同一 ID 内容不同 → 报冲突并保留当前版本', () => {
  const other = JSON.parse(replyA.json);
  other.log[0].body = '被另一条线改过的 C-01';
  const merged = Handoff.mergePackages(exported.pkg, other);
  assert.ok(merged.conflicts.some((c) => /C-01/.test(c)));
  assert.equal(merged.pkg.log.find((e) => e.id === 'C-01').body, exported.pkg.log[0].body);
});

console.log('\n[6] 换一份结构不同的材料仍能走通');
step('两种结果、无复核人、无证据的材料也能往返', () => {
  const pkg = Handoff.blankPackage({
    round: { label: 'T2 · 另一份材料' },
    from: { name: '成员甲' },
    context: { project: '另一课题' }
  });
  pkg.results = [
    { label: '长度', value: 12.5, unit: 'cm', tol: 0.2, tolType: 'abs' },
    { label: '质量', value: 3.02, unit: 'g', tol: 0.05, tolType: 'abs' }
  ];
  pkg.requests = [{ title: '复测长度', target: 'R-01', needs: 'remeasure' }];
  const one = Handoff.seal(Handoff.normalize(pkg));
  assert.equal(Handoff.pendingRequests(one).length, 1);
  const two = Handoff.addReview(one, {
    author: { id: 'yi', name: '成员乙', role: 'reviewer' },
    items: [{ requestId: 'REQ-01', measured: 12.9, verdict: 'match' }]
  }).pkg;
  assert.equal(Handoff.statusOf(two), 'returned');
  const item = two.log[0].decision.items[0];
  assert.equal(item.verdict, 'deviation');
  assert.equal(Handoff.verify(Handoff.seal(two)).ok, true);
});

console.log('\n结果：' + passed + ' 通过，' + failed + ' 失败');
process.exit(failed === 0 ? 0 : 1);
