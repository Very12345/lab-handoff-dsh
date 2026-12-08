import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

let definition;
const source = await readFile(new URL('../plugin/client.js', import.meta.url), 'utf8');
vm.runInNewContext(source, { URL, window: { __ModuleLoader__: { load(entry) { definition = entry; } } } });
assert.equal(definition.id, 'dsh-lab-handoff');

let cursor = 0;
const state = [];
const plugin = definition.factory(name => {
  assert.equal(name, 'react');
  return {
    createElement(type, props, ...children) { return { type, props, children }; },
    useState(initial) {
      const index = cursor++;
      if (state.length <= index) state.push(initial);
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    }
  };
});
let slot;
let component;
plugin.apply({
  effect(run) { run(); },
  slots: {
    inject(name, run) { assert.equal(name, 'plugins.row.config'); return run(); },
    register(entry, render) { slot = entry; component = render; }
  }
});
assert.equal(slot.key, 'dsh-lab-handoff#lab-handoff');

const calls = [];
const form = {
  state: { value: { gatewayUrl: 'http://localhost:8787', cloudToken: 'must-not-render', cloudBranch: 'main' }, revision: 7 },
  async mutate(operations, revision) {
    calls.push(JSON.parse(JSON.stringify({ operations, revision })));
    for (const { path, value } of operations) this.state.value[path[0]] = value;
    this.state.revision++;
  }
};
const render = () => { cursor = 0; return component({ form, view: 'page' }); };
function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object') return [];
  return [node, ...node.children.flatMap(elements)];
}
const find = (type, predicate) => elements(render()).find(node => node.type === type && predicate(node));
const input = name => find('input', node => node.props.name === name).props;
const submitButton = () => find('button', node => node.props.type === 'submit');
const switchTo = key => find('button', node => node.props.key === key).props.onClick();
const change = (name, value) => input(name).onChange({ target: { value } });
const submit = () => render().props.onSubmit({ preventDefault() {} });

assert.equal(input('gatewayUrl').value, 'http://localhost:8787');
change('gatewayUrl', 'ftp://localhost:8787');
assert.equal(submitButton().props.disabled, true);
find('button', node => node.children.includes('填入本机网关')).props.onClick();
assert.equal(input('gatewayUrl').value, 'http://127.0.0.1:8787');
switchTo('cloud');
assert.equal(input('cloudToken').value, '');
change('repositoryLink', 'https://github.com/example/group-private/tree/topic/results');
change('repositoryLink', 'https://github.example/example/group-private');
assert.equal(submitButton().props.disabled, true);
await submit();
assert.equal(calls.length, 0);
change('repositoryLink', 'https://github.com/example/group-private.git');
await submit();
switchTo('gateway');
assert.equal(input('gatewayUrl').value, 'http://127.0.0.1:8787');
await submit();
assert.deepEqual(calls, [
  { revision: 7, operations: [
    { op: 'set', path: ['cloudOwner'], value: 'example' },
    { op: 'set', path: ['cloudRepo'], value: 'group-private' }
  ] },
  { revision: 8, operations: [
    { op: 'set', path: ['gatewayUrl'], value: 'http://127.0.0.1:8787' }
  ] }
]);
switchTo('cloud');
assert.equal(input('repositoryLink').value, 'https://github.com/example/group-private');
assert.equal(input('cloudToken').value, '');
console.log('DSH 配置页的自动填入、地址校验、分项保存、草稿保留和令牌隐藏均通过。');
