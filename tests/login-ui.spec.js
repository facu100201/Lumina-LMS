/**
 * LUMINA LMS — UI TESTS: login form works for any active user in the DB
 *
 * The form used to accept only the hard-coded demo accounts, and the client
 * guard derived roles from a hard-coded email map. These use users created
 * through the admin API. (No admins are created here: users-admin.spec.js
 * relies on the seed admin being the only active admin.)
 */
const { test, expect } = require('@playwright/test');
const { PASSWORD, SEED_ADMIN, loginAs, createUser } = require('./helpers/api');

let admin;
let owned;

test.beforeEach(async ({ baseURL }) => {
  admin = await loginAs(baseURL, SEED_ADMIN);
  owned = [];
});

test.afterEach(async () => {
  for (const ctx of owned) await ctx.dispose();
  await admin.dispose();
});

async function fresh(baseURL, role) {
  const u = await createUser(baseURL, admin, role);
  owned.push(u.ctx);
  return u;
}

async function submitLogin(page, email, password) {
  await page.goto('/html/login.html');
  await page.fill('#username', email);
  await page.fill('#password', password);
  await page.click('#loginBtn');
}

// After landing, nothing may navigate again (e.g. the client guard bouncing a
// teacher it mistakes for a student to /index.html).
async function expectToStayOn(page, pathname) {
  await expect(page).toHaveURL(u => new URL(u).pathname === pathname, { timeout: 10_000 });
  await page.waitForLoadState('domcontentloaded');
  let navigations = 0;
  page.on('framenavigated', f => { if (f === page.mainFrame()) navigations++; });
  await page.waitForTimeout(1000);
  expect(navigations, `stays on ${pathname}`).toBe(0);
  expect(new URL(page.url()).pathname).toBe(pathname);
}

test('new teacher logs in through the form and lands on the teacher dashboard', async ({ page, baseURL }) => {
  const t = await fresh(baseURL, 'teacher');
  await submitLogin(page, t.email, PASSWORD);
  await expectToStayOn(page, '/html/docente.html');

  const check = await (await page.request.get('/auth/check')).json();
  expect(check.user).toMatchObject({ id: t.id, role: 'teacher' });
});

test('new student logs in through the form and lands on the student dashboard', async ({ page, baseURL }) => {
  const s = await fresh(baseURL, 'student');
  await submitLogin(page, s.email, PASSWORD);
  await expectToStayOn(page, '/index.html');

  const check = await (await page.request.get('/auth/check')).json();
  expect(check.user).toMatchObject({ id: s.id, role: 'student' });
});

test('deactivated user is refused by the form', async ({ page, baseURL }) => {
  const s = await fresh(baseURL, 'student');
  expect((await admin.patch(`/api/users/${s.id}`, { data: { status: 'inactive' } })).status()).toBe(200);

  await submitLogin(page, s.email, PASSWORD);
  await expect(page.locator('#errorAlert')).toBeVisible({ timeout: 5000 });
  expect(new URL(page.url()).pathname).toBe('/html/login.html');
  expect((await (await page.request.get('/auth/check')).json()).authenticated).toBe(false);
});

test('wrong password for a real user is refused by the form', async ({ page, baseURL }) => {
  const s = await fresh(baseURL, 'student');
  await submitLogin(page, s.email, 'WrongPassword#1');
  await expect(page.locator('#errorAlert')).toBeVisible({ timeout: 5000 });
  expect((await (await page.request.get('/auth/check')).json()).authenticated).toBe(false);
});
