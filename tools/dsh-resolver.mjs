/**
 * ESM 解析钩子：把 @deepseek-ai/dsh-tools 指到本机 DSH 安装里的真实模块。
 * 只在验证脚本里用；正式安装时该说明符由 DSH 自己解析。
 */
let target = '';

export function initialize(data) {
  target = data && data.toolsModuleUrl ? data.toolsModuleUrl : '';
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@deepseek-ai/dsh-tools' && target) {
    return { url: target, shortCircuit: true, format: 'module' };
  }
  return nextResolve(specifier, context);
}
