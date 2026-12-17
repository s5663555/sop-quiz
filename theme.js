// 顯示模式：跟隨裝置、淺色、深色。放在 <head> 先執行，避免載入時閃白。兩頁共用，選擇記在這台裝置。
(() => {
  const KEY = 'sopquiz.theme', root = document.documentElement, dark = matchMedia('(prefers-color-scheme:dark)');
  const svg = (d) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const MODES = {
    auto: ['跟隨裝置', svg('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>')],
    light: ['淺色', svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>')],
    dark: ['深色', svg('<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>')],
  };
  let mode = 'auto', box = null;
  try { const m = localStorage.getItem(KEY); if (Object.hasOwn(MODES, m)) mode = m; } catch { /* 無法儲存時跟隨裝置 */ }
  function apply() {
    root.classList.toggle('dark', mode === 'dark' || (mode === 'auto' && dark.matches));
    if (!box) return;
    const btn = box.firstElementChild;
    btn.innerHTML = MODES[mode][1]; btn.setAttribute('aria-label', `顯示模式：${MODES[mode][0]}`);
    box.querySelectorAll('[data-m]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.m === mode));
  }
  function open(on) { box.lastElementChild.hidden = !on; box.firstElementChild.setAttribute('aria-expanded', on); }
  dark.addEventListener('change', apply);
  apply();
  document.addEventListener('DOMContentLoaded', () => {
    box = document.createElement('div'); box.className = 'thm';
    box.innerHTML = `<button type="button" class="thm-btn" aria-expanded="false"></button><div class="thm-menu" role="group" aria-label="顯示模式" hidden>${Object.entries(MODES).map(([k, [name, icon]]) => `<button type="button" data-m="${k}">${icon}${name}</button>`).join('')}</div>`;
    document.querySelector('.hd').append(box);
    apply();
    box.firstElementChild.onclick = () => open(box.lastElementChild.hidden);
    box.lastElementChild.onclick = (e) => {
      const b = e.target.closest('[data-m]'); if (!b) return;
      mode = b.dataset.m; try { localStorage.setItem(KEY, mode); } catch { /* 只在這次有效 */ }
      apply(); open(false); box.firstElementChild.focus();
    };
    document.addEventListener('click', (e) => { if (!box.contains(e.target)) open(false); });
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { open(false); box.firstElementChild.focus(); } });
  });
})();
