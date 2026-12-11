import { normalizePublicUrl } from '../../scripts/profile-sharing.mjs';

export function mountPublishGuide(root, { draftScope, getPublicUrl }) {
  const key = `profile-publish-guide-v1:${draftScope}`;
  let progress = { provider: 'github', checks: {}, confirmedUrl: '' };
  try {
    const stored = JSON.parse(localStorage.getItem(key));
    if (stored && ['github', 'cloudflare'].includes(stored.provider) && stored.checks && typeof stored.checks === 'object') progress = stored;
  } catch { /* Optional local progress must never block profile editing. */ }
  const first = progress;
  let update = { checks: {}, confirmedUrl: '' };
  try {
    const saved = JSON.parse(localStorage.getItem(key + ':update'));
    if (saved?.checks && typeof saved.checks === 'object') update = saved;
  } catch { /* Progress is optional. */ }
  const steps = root.querySelector('#guide-steps');
  const modes = root.querySelectorAll('[data-guide-mode]');
  modes.forEach((button) => button.addEventListener('click', () => {
    steps.hidden = button.getAttribute('aria-expanded') === 'true';
    modes.forEach((item) => item.setAttribute('aria-expanded', String(!steps.hidden && item === button)));
    progress = button.dataset.guideMode === 'first' ? first : update;
    refresh(true);
  }));
  root.querySelector('#new-update').addEventListener('click', () => {
    update.checks = {};
    update.confirmedUrl = '';
    save();
    refresh(true);
  });
  const provider = root.querySelector('#publish-provider');
  const confirm = root.querySelector('#publish-confirm-site');
  const open = root.querySelector('#publish-open-site');
  const urlStatus = root.querySelector('#publish-url-status');
  const summary = root.querySelector('#publish-progress');
  const save = () => { try { localStorage.setItem(key, JSON.stringify(first)); localStorage.setItem(key + ':update', JSON.stringify(update)); } catch { /* Remains usable for this session. */ } };
  function refresh(advance = false) {
    const updating = progress === update;
    root.querySelectorAll('[data-first-only]').forEach((item) => { item.hidden = updating; });
    root.querySelectorAll('[data-update-only]').forEach((item) => { item.hidden = !updating; });
    root.querySelectorAll('ol[start]').forEach((list) => { list.start = updating ? 3 : 4; });
    provider.value = first.provider;
    root.querySelectorAll('[data-publish-platform]').forEach((section) => { section.hidden = section.dataset.publishPlatform !== first.provider; });
    const checks = [...root.querySelectorAll('[data-publish-check]')];
    checks.forEach((input) => { input.checked = progress.checks[input.dataset.publishCheck] === true; });
    let url = '';
    let error = '';
    try { url = normalizePublicUrl(getPublicUrl()); } catch (reason) { error = reason.message; }
    open.hidden = !url;
    if (url) open.href = url; else open.removeAttribute('href');
    confirm.disabled = Boolean(error);
    confirm.checked = Boolean(!error && progress.confirmedUrl === (url || 'manual'));
    if (!confirm.checked && progress.confirmedUrl) { progress.confirmedUrl = ''; save(); }
    urlStatus.textContent = error || (url ? `將開啟：${url}` : '未設定固定網址時，可直接從部署紀錄開啟網站。');
    const visible = checks.filter((input) => !input.closest('[data-first-only][hidden], [data-publish-platform][hidden]'));
    if (advance) {
      const next = visible.find((input) => !input.checked);
      root.querySelectorAll('.step-help').forEach((help) => {
        help.open = help.parentElement === next?.closest('li');
      });
    }
    const completed = visible.filter((input) => input.checked).length + Number(confirm.checked);
    summary.textContent = completed === visible.length + 1
      ? '你已手動確認所有發布步驟與正式網站。本助手未連線驗證部署狀態。'
      : `手動確認進度 ${completed} / ${visible.length + 1}；請以平台部署紀錄與實際網站為準。`;
  }
  provider.addEventListener('change', () => {
    first.provider = provider.value;
    first.confirmedUrl = update.confirmedUrl = '';
    save();
    refresh(true);
  });
  root.addEventListener('change', (event) => {
    const input = event.target.closest('[data-publish-check]');
    if (!input) return;
    progress.checks[input.dataset.publishCheck] = input.checked; save(); refresh(true);
  });
  confirm.addEventListener('change', () => {
    try { progress.confirmedUrl = confirm.checked ? (normalizePublicUrl(getPublicUrl()) || 'manual') : ''; } catch { progress.confirmedUrl = ''; }
    save(); refresh();
  });
  refresh();
  return { refresh };
}
