(function () {
  'use strict';
  var button = document.getElementById('installApp');
  var message = document.getElementById('appMessage');
  var deferredPrompt = null;
  if (/^https?:$/.test(location.protocol)) {
    var manifest = document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = 'manifest.webmanifest';
    document.head.append(manifest);
  }
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) button.hidden = true;
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredPrompt = event;
    button.hidden = false;
  });
  window.addEventListener('appinstalled', function () { button.hidden = true; });
  button.addEventListener('click', async function () {
    if (!window.isSecureContext || location.protocol === 'file:') {
      message.textContent = '安装需从 HTTPS 或本机服务器打开；当前文件版仍可离线编辑。';
    } else if (!deferredPrompt) {
      message.textContent = '在浏览器菜单选择「安装应用」或「添加到主屏幕」。';
    } else {
      var prompt = deferredPrompt;
      deferredPrompt = null;
      try { await prompt.prompt(); }
      catch (error) { message.textContent = '请从浏览器菜单安装。'; }
    }
  });
  if (window.isSecureContext && /^https?:$/.test(location.protocol) && navigator.serviceWorker) {
    navigator.serviceWorker.register('./sw.js').catch(function () {
      message.textContent = '当前浏览器未完成离线缓存。仍可在线打开工作台。';
    });
  }
})();
