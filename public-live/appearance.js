(() => {
  const root = document.documentElement;
  const key = 'tarmachold-theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  function apply(value) {
    const choice = value === 'dark' || value === 'light' ? value : 'system';
    root.dataset.appearance = choice;
    root.dataset.theme = choice === 'system' ? (system.matches ? 'dark' : 'light') : choice;
    const select = document.getElementById('appearance');
    if (select) select.value = choice;
  }
  function restore() {
    try { apply(localStorage.getItem(key)); } catch { apply('system'); }
  }
  restore();
  system.addEventListener('change', () => apply(root.dataset.appearance));
  window.addEventListener('storage', e => {
    if (e.key === key || e.key === null) restore();
  });
  window.addEventListener('pageshow', e => { if (e.persisted) restore(); });
  document.addEventListener('change', e => {
    if (e.target.id !== 'appearance') return;
    apply(e.target.value);
    try { localStorage.setItem(key, root.dataset.appearance); } catch { /* Keep this tab's choice. */ }
  });
})();
