/**
 * ESM 解析钩子：把测试用的 DSH 说明符指到本机安装里的真实模块。
 * 只在验证脚本里用；正式安装时该说明符由 DSH 自己解析。
 */
let modules = {};

export function initialize(data) {
  modules = data?.modules || {};
}

export async function resolve(specifier, context, nextResolve) {
  if (Object.hasOwn(modules, specifier)) {
    return { url: modules[specifier], shortCircuit: true, format: 'module' };
  }
  return nextResolve(specifier, context);
}
