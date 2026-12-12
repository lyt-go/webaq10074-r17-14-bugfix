import { noticeIdentity } from './reader-service-state.js';

const CHECK_TIMEOUT_MS = 6000;

function inspectReader(frame, readerUrl, notice) {
  const readerWindow = frame.contentWindow;
  const document = frame.contentDocument;
  const timing = readerWindow.performance;
  const navigation = timing.getEntriesByType('navigation')[0];
  const entry = document.querySelector('script[type="module"][src]');
  const entryUrl = entry && new URL(entry.getAttribute('src'), readerUrl);
  const resources = timing.getEntriesByType('resource')
    .filter(resource => new URL(resource.name).origin === readerUrl.origin);
  const script = entryUrl && resources.find(resource => resource.name === entryUrl.href);
  const article = document.querySelector('#reader-notice');
  const readerVersion = document.querySelector('#reader-version');
  const served = navigation?.responseStatus === undefined || navigation.responseStatus === 200;
  const scriptReady = Boolean(script?.responseEnd && (script.responseStatus === undefined || script.responseStatus === 200));
  const domMatches = Boolean(article?.textContent.trim() && article.innerHTML === notice.markup
    && readerVersion?.value === notice.version);
  return {
    notice: noticeIdentity(notice),
    checkedAt: new Date().toISOString(),
    documentStatus: navigation?.responseStatus ?? null,
    scriptStatus: script?.responseStatus ?? null,
    resources: resources.length,
    documentMs: Math.round(navigation?.responseEnd ?? 0),
    scriptMs: Math.round(script?.responseEnd ?? 0),
    domMs: Math.round(timing.now()),
    domMatches,
    ready: served && scriptReady && domMatches,
  };
}

export function measureReader(preview, notice) {
  const readerUrl = new URL('./release-notice.html', location.href);
  readerUrl.searchParams.set('version', notice.version);
  const frame = document.createElement('iframe');
  frame.title = '实际读者页检查';
  frame.width = '100%';
  frame.height = '320';
  frame.src = readerUrl.href;
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(null), CHECK_TIMEOUT_MS);
    frame.addEventListener('load', () => {
      try {
        finish(inspectReader(frame, readerUrl, notice));
      } catch {
        finish(null);
      }
    }, { once: true });
    preview.replaceChildren(frame);

    function finish(result) {
      clearTimeout(timer);
      resolve(result);
    }
  });
}

// 复测专用：同时与明确期限赛跑。期限先到即返回 null（复测按超时记未通过），
// 迟到的实际读者页即使之后返回，也不再改变这次复测结论。
export function measureReaderWithin(preview, notice, deadlineMs) {
  const readerUrl = new URL('./release-notice.html', location.href);
  readerUrl.searchParams.set('version', notice.version);
  const frame = document.createElement('iframe');
  frame.title = '实际读者页复测';
  frame.width = '100%';
  frame.height = '320';
  frame.src = readerUrl.href;
  return new Promise(resolve => {
    let settled = false;
    const deadline = setTimeout(() => finish(null), deadlineMs);
    const timeout = setTimeout(() => finish(null), CHECK_TIMEOUT_MS);
    frame.addEventListener('load', () => {
      try {
        finish(inspectReader(frame, readerUrl, notice));
      } catch {
        finish(null);
      }
    }, { once: true });
    preview.replaceChildren(frame);

    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      clearTimeout(timeout);
      resolve(result);
    }
  });
}
