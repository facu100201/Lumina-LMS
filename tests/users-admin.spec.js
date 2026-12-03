/**
 * LUMINA LMS — API TESTS: session revalidation + admin safety rules
 *
 * Contract:
 *   - Every /api request, /auth/check and the page guard (/, /index.html,
 *     /login) re-read the user from the DB:
 *       deactivated or deleted user → 401 and the session is destroyed;
 *       role changes apply on the next request, without re-login.
 *   - An admin cannot delete, deactivate or demote themselves        → 400
 *   - Nobody can delete, deactivate or demote the last active admin  → 409
 *     (the requester is always an active admin, so this is the sole admin
 *      acting on themselves; 409 wins over 400 there)
 *
 * ⚠ Active-admin count is global state. The "last active admin" tests need
 * exactly one active admin (the seed admin), so:
 *   - this is the ONLY spec file that may create admin users;
 *   - tests here run in order in one worker, and afterEach deletes every user
 *     a test created;
 *   - the seed admin is never successfully modified (other files log in as it).
 */
const { test, expect } = require('@playwright/test');
const { PASSWORD, SEED_ADMIN, loginAs, createUser } = require('./helpers/api');

test.describe.configure({ mode: 'default' }); // in order, same worker, even if fullyParallel is enabled

let admin;        // seed admin context
let seedAdminId;
let created;      // users created by the current test: { id, ctx }

async function make(baseURL, role) {
  const u = await createUser(baseURL, admin, role);
  created.push(u);
  return u;
}

async function usersById() {
  const res = await admin.get('/api/users');
  expect(res.status()).toBe(200);
  return Object.fromEntries((await res.json()).map(u => [u.id, u]));
}

async function activeAdminCount() {
  return Object.values(await usersById()).filter(u => u.role === 'admin' && u.status === 'active').length;
}

test.beforeEach(async ({ baseURL }) => {
  created = [];
  admin = await loginAs(baseURL, SEED_ADMIN);
  seedAdminId = (await (await admin.get('/auth/check')).json()).user.id;
});

test.afterEach(async () => {
  for (const u of created) {
    const res = await admin.delete(`/api/users/${u.id}`);
    expect([200, 404], `cleanup of user ${u.id}`).toContain(res.status());
    await u.ctx.dispose();
  }
  await admin.dispose();
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Session is re-validated against the DB on every /api request', () => {

  test('deactivated user gets 401 and the session is destroyed', async ({ baseURL }) => {
    const s = await make(baseURL, 'student');
    expect((await s.ctx.get('/api/dashboard')).status()).toBe(200);

    expect((await admin.patch(`/api/users/${s.id}`, { data: { status: 'inactive' } })).status()).toBe(200);

    expect((await s.ctx.get('/api/dashboard')).status()).toBe(401);
    expect((await (await s.ctx.get('/auth/check')).json()).authenticated).toBe(false);

    // Destroyed, not just blocked: reactivating doesn't revive the old session…
    expect((await admin.patch(`/api/users/${s.id}`, { data: { status: 'active' } })).status()).toBe(200);
    expect((await s.ctx.get('/api/dashboard')).status()).toBe(401);

    // …but the user can log in again.
    const again = await loginAs(baseURL, { email: s.email, password: PASSWORD });
    expect((await again.get('/api/dashboard')).status()).toBe(200);
    await again.dispose();
  });

  test('deleted user gets 401 and the session is destroyed', async ({ baseURL }) => {
    const s = await make(baseURL, 'student');
    expect((await s.ctx.get('/api/courses')).status()).toBe(200);

    expect((await admin.delete(`/api/users/${s.id}`)).status()).toBe(200);

    expect((await s.ctx.get('/api/courses')).status()).toBe(401);
    expect((await (await s.ctx.get('/auth/check')).json()).authenticated).toBe(false);
  });

  test('promotion applies on the next request without re-login', async ({ baseURL }) => {
    const s = await make(baseURL, 'student');
    expect((await s.ctx.get('/api/users')).status()).toBe(403);

    expect((await admin.patch(`/api/users/${s.id}`, { data: { role: 'admin' } })).status()).toBe(200);

    expect((await s.ctx.get('/api/users')).status()).toBe(200);
    // The session itself was refreshed, not just this one check.
    expect((await (await s.ctx.get('/auth/check')).json()).user.role).toBe('admin');
  });

  test('demotion applies on the next request without re-login', async ({ baseURL }) => {
    const a = await make(baseURL, 'admin');
    expect((await a.ctx.get('/api/users')).status()).toBe(200);

    expect((await admin.patch(`/api/users/${a.id}`, { data: { role: 'teacher' } })).status()).toBe(200);

    expect((await a.ctx.get('/api/users')).status()).toBe(403);
    expect((await a.ctx.get('/api/dashboard')).status()).toBe(200); // still logged in, just not admin
    expect((await (await a.ctx.get('/auth/check')).json()).user.role).toBe('teacher');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Same re-validation outside /api: /auth/check and the server-side page guard
// (/, /index.html, /login). Each test's first request after the change goes
// straight to that path, so it proves the path checks the DB on its own.
test.describe('Logged out everywhere: /auth/check and page guard', () => {

  const check = async ctx => (await ctx.get('/auth/check')).json();
  const page  = (ctx, path) => ctx.get(path, { maxRedirects: 0 });

  test('deactivated: /auth/check reports logged out and the session is gone', async ({ baseURL }) => {
    const s = await make(baseURL, 'student');
    expect((await check(s.ctx)).authenticated).toBe(true);

    expect((await admin.patch(`/api/users/${s.id}`, { data: { status: 'inactive' } })).status()).toBe(200);

    expect(await check(s.ctx)).toEqual({ authenticated: false });
    // Destroyed by /auth/check, so reactivation doesn't bring it back.
    expect((await admin.patch(`/api/users/${s.id}`, { data: { status: 'active' } })).status()).toBe(200);
    expect((await check(s.ctx)).authenticated).toBe(false);
    expect((await s.ctx.get('/api/dashboard')).status()).toBe(401);
  });

  test('deactivated: / and /index.html redirect to login, /login no longer bounces to /', async ({ baseURL }) => {
    const s = await make(baseURL, 'student');
    expect((await page(s.ctx, '/')).status()).toBe(200);
    expect((await page(s.ctx, '/login')).headers().location).toBe('/');

    expect((await admin.patch(`/api/users/${s.id}`, { data: { status: 'inactive' } })).status()).toBe(200);

    const root = await page(s.ctx, '/');
    expect(root.status()).toBe(302);
    expect(root.headers().location).toBe('/html/login.html');
    expect((await page(s.ctx, '/index.html')).headers().location).toBe('/html/login.html');
    expect((await page(s.ctx, '/login')).headers().location).toBe('/html/login.html');
    expect((await check(s.ctx)).authenticated).toBe(false);
  });

  test('deleted: page guard and /auth/check both log the user out', async ({ baseURL }) => {
    const s1 = await make(baseURL, 'student');
    const s2 = await make(baseURL, 'student');
    expect((await admin.delete(`/api/users/${s1.id}`)).status()).toBe(200);
    expect((await admin.delete(`/api/users/${s2.id}`)).status()).toBe(200);

    expect((await page(s1.ctx, '/')).headers().location).toBe('/html/login.html');
    expect(await check(s2.ctx)).toEqual({ authenticated: false });
  });

  test('role change shows in /auth/check without any /api request', async ({ baseURL }) => {
    const s = await make(baseURL, 'student');
    expect((await admin.patch(`/api/users/${s.id}`, { data: { role: 'teacher', name: 'Now A Teacher' } })).status()).toBe(200);
    expect((await check(s.ctx)).user).toMatchObject({ id: s.id, role: 'teacher', name: 'Now A Teacher' });
  });

  test('UI: deactivated user opening the dashboard lands on login and stays there', async ({ browser, baseURL }) => {
    const s = await make(baseURL, 'student');
    const ctx = await browser.newContext({ baseURL });
    try {
      // Real login form: sets the server session and the localStorage user that
      // a deactivated user's browser will still have afterwards.
      const tab = await ctx.newPage();
      await tab.goto('/html/login.html');
      await tab.fill('#username', s.email);
      await tab.fill('#password', PASSWORD);
      await tab.click('#loginBtn');
      await expect(tab).toHaveURL(u => new URL(u).pathname === '/index.html', { timeout: 10_000 });

      expect((await admin.patch(`/api/users/${s.id}`, { data: { status: 'inactive' } })).status()).toBe(200);

      // Server guard sends / to the login page. There, login.js sees the stale
      // localStorage and asks /auth/check before redirecting; it must stay put
      // (previously it bounced login → /index.html → login … forever).
      let navigations = 0;
      tab.on('framenavigated', f => { if (f === tab.mainFrame()) navigations++; });
      const authCheck = tab
        .waitForResponse(r => r.url().endsWith('/auth/check'), { timeout: 10_000 })
        .catch(() => null);

      await tab.goto('/', { waitUntil: 'commit' });
      await authCheck;                 // login.js has made its decision
      await tab.waitForTimeout(1000);  // negative check: nothing may navigate in this window

      // "/" → 302 → login.html is a single committed navigation.
      expect(navigations, 'must land on login once, not loop').toBe(1);
      await expect(tab).toHaveURL(/\/html\/login\.html$/);
      await expect(tab.locator('#loginForm')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Admins cannot remove themselves (400)', () => {

  test('delete / deactivate / demote self → 400, account unchanged', async ({ baseURL }) => {
    const a = await make(baseURL, 'admin'); // seed admin is also active → not the last admin
    expect(await activeAdminCount()).toBe(2);

    const attempts = [
      ['delete self',     () => a.ctx.delete(`/api/users/${a.id}`)],
      ['deactivate self', () => a.ctx.patch(`/api/users/${a.id}`, { data: { status: 'inactive' } })],
      ['demote self',     () => a.ctx.patch(`/api/users/${a.id}`, { data: { role: 'student' } })],
      ['demote + rename', () => a.ctx.patch(`/api/users/${a.id}`, { data: { role: 'teacher', name: 'Should Not Apply' } })],
    ];
    for (const [label, call] of attempts) {
      const res = await call();
      expect(res.status(), label).toBe(400);
      expect(await res.json(), label).toHaveProperty('error');
    }

    const me = (await usersById())[a.id];
    expect(me).toMatchObject({ role: 'admin', status: 'active', name: 'Spec admin' });
    expect((await a.ctx.get('/api/users')).status()).toBe(200);
  });

  test('control: admin can still edit own name and send no-op role/status', async ({ baseURL }) => {
    const a = await make(baseURL, 'admin');
    const res = await a.ctx.patch(`/api/users/${a.id}`, { data: { name: 'Renamed Admin', role: 'admin', status: 'active' } });
    expect(res.status()).toBe(200);
    expect((await usersById())[a.id]).toMatchObject({ name: 'Renamed Admin', role: 'admin', status: 'active' });
  });

  test('control: admin can delete, deactivate and demote OTHER admins', async ({ baseURL }) => {
    const a1 = await make(baseURL, 'admin');
    const a2 = await make(baseURL, 'admin');
    const a3 = await make(baseURL, 'admin');

    expect((await admin.patch(`/api/users/${a1.id}`, { data: { role: 'student' } })).status()).toBe(200);
    expect((await admin.patch(`/api/users/${a2.id}`, { data: { status: 'inactive' } })).status()).toBe(200);
    expect((await admin.delete(`/api/users/${a3.id}`)).status()).toBe(200);

    const users = await usersById();
    expect(users[a1.id].role).toBe('student');
    expect(users[a2.id].status).toBe('inactive');
    expect(users[a3.id]).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Last active admin cannot be removed (409)', () => {

  test('sole active admin: delete / deactivate / demote self → 409, account unchanged', async () => {
    expect(await activeAdminCount(), 'precondition: seed admin is the only active admin').toBe(1);

    const attempts = [
      ['delete',     () => admin.delete(`/api/users/${seedAdminId}`)],
      ['deactivate', () => admin.patch(`/api/users/${seedAdminId}`, { data: { status: 'inactive' } })],
      ['demote',     () => admin.patch(`/api/users/${seedAdminId}`, { data: { role: 'teacher' } })],
    ];
    for (const [label, call] of attempts) {
      const res = await call();
      expect(res.status(), label).toBe(409);
      expect(await res.json(), label).toHaveProperty('error');
    }

    expect((await usersById())[seedAdminId]).toMatchObject({ role: 'admin', status: 'active' });
  });

  test('inactive admins do not count towards "last active admin"', async ({ baseURL }) => {
    const a = await make(baseURL, 'admin');
    expect((await admin.patch(`/api/users/${a.id}`, { data: { status: 'inactive' } })).status()).toBe(200);
    expect(await activeAdminCount()).toBe(1);

    const res = await admin.patch(`/api/users/${seedAdminId}`, { data: { role: 'student' } });
    expect(res.status()).toBe(409);
    expect((await usersById())[seedAdminId]).toMatchObject({ role: 'admin', status: 'active' });
  });
});
