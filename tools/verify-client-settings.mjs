import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

let definition;
const source = await readFile(new URL('../plugin/client.js', import.meta.url), 'utf8');
vm.runInNewContext(source, { window: { __ModuleLoader__: { load(entry) { definition = entry; } } } });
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
  async mutate(operations, revision) { calls.push(JSON.parse(JSON.stringify({ operations, revision }))); }
};
const render = () => { cursor = 0; return component({ form, view: 'page' }); };
function inputs(node) {
  if (Array.isArray(node)) return node.flatMap(inputs);
  if (!node || typeof node !== 'object') return [];
  return node.type === 'input' ? [node] : node.children.flatMap(inputs);
}
function input(name, tree) { return inputs(tree).find(node => node.props.name === name).props; }

const first = render();
assert.equal(input('gatewayUrl', first).value, 'http://localhost:8787');
assert.equal(input('cloudToken', first).value, '');
input('cloudRepo', first).onChange({ target: { value: 'group-private' } });
await render().props.onSubmit({ preventDefault() {} });
assert.deepEqual(calls, [{ revision: 7, operations: [
  { op: 'set', path: ['cloudRepo'], value: 'group-private' }
] }]);
assert.equal(input('cloudToken', render()).value, '');
console.log('DSH 插件行配置页注册、原值显示、令牌隐藏和逐字段保存均通过。');
