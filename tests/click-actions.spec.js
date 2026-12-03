/**
 * LUMINA LMS — UI TESTS: inline handlers replaced by js/click-actions.js
 *
 * The CSP (helmet's default script-src-attr 'none') blocks every inline
 * onclick="" — "Salir" did nothing on any page. Pages now use
 * data-click="name" and load js/click-actions.js with an allowlist
 * (data-actions). These specs check:
 *   - "Salir" logs out on every page that has it;
 *   - on every page, each data-click / data-input name is on the page's
 *     allowlist and resolves to a function (catches typos and missing entries);
 *   - no inline on*="" handler is left in the served pages;
 *   - names outside the allowlist are not callable.
 *
 * Seed accounts are fine here: logging out only destroys this test's session.
 */
const { test, expect } = require('@playwright/test');
const { PASSWORD } = require('./helpers/api');

const ACCOUNTS = {
  admin:   'admin@gmail.com',
  teacher: 'profesor@gmail.com',
  student: 'estudiante@gmail.com',
};

// Every page with a logout control, with a role allowed to open it.
const SALIR_PAGES = [
  ['/index.html',               'student'],
  ['/html/courses.html',        'student'],
  ['/html/student-courses.html','student'],
  ['/html/calendar.html',       'student'],
  ['/html/schedule.html',       'student'],
  ['/html/profile.html',        'student'],
  ['/html/settings.html',       'student'],
  ['/html/blog.html',           'student'],
  ['/html/contact.html',        'student'],
  ['/html/cursos-venta.html',   'student'],
  ['/html/docente.html',        'teacher'],
  ['/html/admin.html',          'admin'],
  ['/html/usuarios.html',       'admin'],
  ['/html/reportes.html',       'admin'],
  ['/html/monitoreo.html',      'admin'],
];

// Pages with other converted handlers but no Salir.
const OTHER_PAGES = [
  ['/html/checkout.html',                     'student'],
  ['/html/cursos/html-css-avanzado.html',     'student'],
  ['/html/cursos/javascript-desde-cero.html', 'student'],
  ['/html/cursos/react-para-principiantes.html','student'],
];

async function loginViaForm(page, role) {
  await page.goto('/html/login.html');
  await page.fill('#username', ACCOUNTS[role]);
  await page.fill('#password', PASSWORD);
  await page.click('#loginBtn');
  await expect(page).not.toHaveURL(/login\.html/, { timeout: 10_000 });
}

// Same lookup rules as js/click-actions.js.
function checkActionsInPage() {
  const script = document.querySelector('script[src*="click-actions.js"]');
  const allowed = new Set(((script && script.dataset.actions) || '').split(/\s+/).filter(Boolean));
  const names = [...document.querySelectorAll('[data-click],[data-input]')]
    .map(el => el.dataset.click || el.dataset.input);
  const problems = [];
  for (const name of new Set(names)) {
    if (!allowed.has(name)) { problems.push(`${name}: not in data-actions`); continue; }
    let owner = window;
    const parts = name.split('.');
    for (const p of parts.slice(0, -1)) owner = owner && owner[p];
    if (typeof (owner && owner[parts[parts.length - 1]]) !== 'function') problems.push(`${name}: not a function`);
  }
  return { hasScript: !!script, names: [...new Set(names)], problems };
}

test.describe('"Salir" / "Cerrar sesión" logs out on every page', () => {
  for (const [path, role] of SALIR_PAGES) {
    test(`${path} (${role})`, async ({ page }) => {
      await loginViaForm(page, role);
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(path.replace(/\./g, '\\.') + '$'));

      // Topbar "Salir" button if the page has one; otherwise "Cerrar sesión" in the
      // user dropdown (Bootstrap, from a CDN that isn't reachable offline, so the
      // menu can't be opened here: dispatch the click — still goes through the
      // page's delegated listener, which is what this tests).
      const button = page.locator('[data-click="handleLogout"]:not(.dropdown-item)');
      if (await button.count()) {
        await expect(button.first()).toBeVisible();
        await button.first().click();
      } else {
        const item = page.locator('[data-click="handleLogout"].dropdown-item').first();
        await expect(item).toHaveCount(1);
        await item.dispatchEvent('click');
      }

      await expect(page).toHaveURL(/\/html\/login\.html$/);
      expect((await (await page.request.get('/auth/check')).json()).authenticated).toBe(false);
    });
  }
});

test.describe('Every click action on a page is allowed and defined', () => {
  for (const [path, role] of [...SALIR_PAGES, ...OTHER_PAGES]) {
    test(`${path}`, async ({ page }) => {
      await loginViaForm(page, role);
      await page.goto(path);
      await page.waitForLoadState('domcontentloaded');
      await page.waitForTimeout(300); // let page scripts render their templates
      const result = await page.evaluate(checkActionsInPage);
      expect(result.hasScript, 'page loads js/click-actions.js').toBe(true);
      expect(result.names.length).toBeGreaterThan(0);
      expect(result.problems).toEqual([]);
    });
  }
});

test('no inline on*="" handlers are left in the served pages', async ({ request }) => {
  for (const [path] of [...SALIR_PAGES, ...OTHER_PAGES, ['/html/login.html'], ['/html/callback.html']]) {
    const res = await request.get(path, { maxRedirects: 0 });
    if (res.status() !== 200) continue; // "/" style redirects when logged out
    const html = await res.text();
    expect(html.match(/\son(click|input|submit|change)\s*=\s*"/gi), path).toBeNull();
  }
  for (const js of ['/js/courses.js', '/js/student-courses.js', '/js/docente.js', '/js/cursos-venta.js', '/js/logout.js']) {
    const src = await (await request.get(js)).text();
    expect(src.match(/\son(click|input|submit|change)="/gi), js).toBeNull();
  }
});

test('names outside the page allowlist are not callable', async ({ page }) => {
  await loginViaForm(page, 'student');
  await page.goto('/html/student-courses.html');
  await page.evaluate(() => {
    window.__called = false;
    window.notAllowedAction = () => { window.__called = true; };
    const b = document.createElement('button');
    b.id = 'probe';
    b.dataset.click = 'notAllowedAction';
    document.body.appendChild(b);
  });
  await page.click('#probe');
  expect(await page.evaluate(() => window.__called)).toBe(false);
});
