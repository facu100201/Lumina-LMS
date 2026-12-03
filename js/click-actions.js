// ==================== //
// CLICK ACTIONS — replacement for inline on*="" handlers
// ==================== //
// The CSP (helmet's default `script-src-attr 'none'`) blocks every inline
// onclick="…" / oninput="…" attribute, so those handlers never ran. Instead:
//
//   <script src="../js/click-actions.js" data-actions="handleLogout nextMonth history.back"></script>
//   <button data-click="handleLogout">Salir</button>
//   <button data-click="exportReport" data-args='["cursos"]'>…</button>
//   <button data-click="setPeriod" data-pass-el data-args='["7d"]'>…</button>   → setPeriod(button, '7d')
//   <input data-input="filterUsers">
//
// Only the names listed in the page's data-actions can be called (looked up on
// window at click time, so they may be defined by any later script). Markup
// injected into the page can't reach arbitrary globals through this.
(function () {
    const script = document.currentScript;
    const allowed = new Set(((script && script.dataset.actions) || '').split(/\s+/).filter(Boolean));

    function resolve(name) {
        if (!allowed.has(name)) return null;
        const parts = name.split('.');
        let owner = window;
        for (let i = 0; i < parts.length - 1; i++) {
            owner = owner && owner[parts[i]];
        }
        const fn = owner && owner[parts[parts.length - 1]];
        return typeof fn === 'function' ? { owner, fn } : null;
    }

    function run(el, name) {
        const target = resolve(name);
        if (!target) {
            console.warn(`[click-actions] acción no permitida o no definida: ${name}`);
            return;
        }
        let args = [];
        if (el.dataset.args) {
            try { args = JSON.parse(el.dataset.args); } catch (_) {
                console.warn(`[click-actions] data-args inválido en ${name}`);
                return;
            }
        }
        if (el.hasAttribute('data-pass-el')) args.unshift(el);
        return target.fn.apply(target.owner === window ? el : target.owner, args);
    }

    document.addEventListener('click', (e) => {
        const el = e.target.closest('[data-click]');
        if (!el) return;
        if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
        run(el, el.dataset.click);
    });

    document.addEventListener('input', (e) => {
        const el = e.target.closest('[data-input]');
        if (el) run(el, el.dataset.input);
    });
})();
