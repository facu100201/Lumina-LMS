/**
 * LUMINA LMS — UI TESTS: student side
 *
 *   html/courses.html          catalog of published courses from GET /api/courses,
 *                              with Inscribirme / Abandonar buttons that call the
 *                              API and show its errors
 *   html/student-courses.html  "Mis Cursos Activos": the student's enrollments
 *                              with their progress
 *
 * Every test logs in through the real login form as a fresh student and uses
 * courses created by a fresh teacher, so assertions target known card ids. The
 * catalog also contains courses other workers publish concurrently, so tests
 * never assume the full list.
 */
const { test, expect } = require('@playwright/test');
const { PASSWORD, SEED_ADMIN, loginAs, createUser, createCourse } = require('./helpers/api');

let admin, teacher, student, owned;

test.beforeEach(async ({ baseURL }) => {
  admin   = await loginAs(baseURL, SEED_ADMIN);
  teacher = await createUser(baseURL, admin, 'teacher');
  student = await createUser(baseURL, admin, 'student');
  owned   = [teacher.ctx, student.ctx];
});

test.afterEach(async () => {
  for (const ctx of owned) await ctx.dispose();
  await admin.dispose();
});

async function loginViaForm(page, email) {
  await page.goto('/html/login.html');
  await page.fill('#username', email);
  await page.fill('#password', PASSWORD);
  await page.click('#loginBtn');
  await expect(page).not.toHaveURL(/login\.html/, { timeout: 10_000 });
}

// Fails the test on any uncaught error in our own scripts. (js/main.js has a
// pre-existing init error on student-courses.html, unrelated to this feature.)
function trackPageErrors(page) {
  const errors = [];
  page.on('pageerror', e => { if (!/js\/main\.js/.test(e.stack || '')) errors.push(e.message); });
  return errors;
}

const card = (page, id) => page.locator(`.course-card[data-course-id="${id}"]`);
const enrolledOnServer = async (courseId) =>
  (await (await student.ctx.get('/api/courses')).json()).find(c => c.id === courseId);

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Catalog: html/courses.html', () => {

  test('shows published courses from the API with real data; drafts and archived are not listed', async ({ page }) => {
    const errors = trackPageErrors(page);
    const pub      = await createCourse(teacher.ctx, { status: 'published', description: 'Descripción real', level: 'Avanzado', duration_h: 12, price: 150, category: 'Ciencias' });
    const draft    = await createCourse(teacher.ctx, { status: 'draft' });
    const archived = await createCourse(teacher.ctx, { status: 'archived' });

    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');
    await expect(card(page, pub.id)).toBeVisible();

    const c = card(page, pub.id);
    await expect(c.locator('.course-title')).toHaveText(pub.title);
    await expect(c.locator('.course-description')).toHaveText('Descripción real');
    await expect(c.locator('.course-difficulty')).toContainText('Avanzado');
    await expect(c.locator('.course-meta')).toContainText('12 horas');
    await expect(c.locator('.course-meta')).toContainText('Spec teacher');
    await expect(c.locator('.course-stats')).toContainText('150');
    await expect(c.locator('.enrollment-state')).toHaveText('Disponible');
    await expect(c.locator('[data-action=enroll]')).toBeVisible();

    await expect(card(page, draft.id)).toHaveCount(0);
    await expect(card(page, archived.id)).toHaveCount(0);
    // Seed courses are published for the whole run.
    for (const id of [1, 2, 3, 4, 5, 6]) await expect(card(page, id)).toHaveCount(1);
    // The old hard-coded demo courses are gone.
    await expect(page.locator('.course-title', { hasText: 'JavaScript desde Cero' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('enrolled courses show the stored progress; KPIs count only enrollments', async ({ page }) => {
    const a = await createCourse(teacher.ctx, { status: 'published', duration_h: 10 });
    const b = await createCourse(teacher.ctx, { status: 'published', duration_h: 30 });
    for (const [course, pct] of [[a, 35], [b, 80]]) {
      expect((await student.ctx.post(`/api/enroll/${course.id}`)).status()).toBe(200);
      expect((await student.ctx.patch(`/api/progress/${course.id}`, { data: { pct } })).status()).toBe(200);
    }

    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');
    await expect(card(page, a.id).locator('.progress-percentage')).toHaveText('35%');
    await expect(card(page, b.id).locator('.progress-percentage')).toHaveText('80%');
    await expect(card(page, a.id).locator('.enrollment-state')).toHaveText('Inscrito');
    await expect(card(page, a.id).locator('[data-action=leave]')).toBeVisible();

    await expect(page.locator('#totalCourses')).toHaveText('2');
    await expect(page.locator('#totalHoursKpi')).toHaveText('40h');
    await expect(page.locator('#overallProgressKpi')).toHaveText('58%'); // (35 + 80) / 2 = 57.5
  });

  test('Inscribirme enrolls through the API and updates the card and KPIs', async ({ page }) => {
    const errors = trackPageErrors(page);
    const course = await createCourse(teacher.ctx, { status: 'published', duration_h: 20 });
    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');
    await expect(page.locator('#totalCourses')).toHaveText('0');

    const enrollResponse = page.waitForResponse(r => r.url().endsWith(`/api/enroll/${course.id}`) && r.request().method() === 'POST');
    await card(page, course.id).locator('[data-action=enroll]').click();
    expect((await enrollResponse).status()).toBe(200);

    await expect(card(page, course.id).locator('.enrollment-state')).toHaveText('Inscrito');
    await expect(card(page, course.id).locator('[data-action=leave]')).toBeVisible();
    await expect(card(page, course.id).locator('.progress-percentage')).toHaveText('0%');
    await expect(page.locator('#totalCourses')).toHaveText('1');
    await expect(page.locator('#totalHoursKpi')).toHaveText('20h');
    expect((await enrolledOnServer(course.id)).enrolled).toBe(1);
    expect(errors).toEqual([]);
  });

  test('Abandonar asks for confirmation, then leaves through the API (progress removed)', async ({ page }) => {
    const course = await createCourse(teacher.ctx, { status: 'published' });
    expect((await student.ctx.post(`/api/enroll/${course.id}`)).status()).toBe(200);
    expect((await student.ctx.patch(`/api/progress/${course.id}`, { data: { pct: 40 } })).status()).toBe(200);
    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');
    const leave = card(page, course.id).locator('[data-action=leave]');

    // Cancel: nothing happens.
    page.once('dialog', d => d.dismiss());
    await leave.click();
    await expect(card(page, course.id).locator('.enrollment-state')).toHaveText('Inscrito');
    expect((await enrolledOnServer(course.id)).enrolled).toBe(1);

    // Accept: leaves.
    let message = '';
    page.once('dialog', d => { message = d.message(); d.accept(); });
    await leave.click();
    await expect(card(page, course.id).locator('.enrollment-state')).toHaveText('Disponible');
    await expect(card(page, course.id).locator('[data-action=enroll]')).toBeVisible();
    expect(message).toContain(course.title);
    expect(await enrolledOnServer(course.id)).toMatchObject({ enrolled: 0, progress: 0 });
  });

  test('shows the API error on the card (409: already enrolled from another tab)', async ({ page }) => {
    const course = await createCourse(teacher.ctx, { status: 'published' });
    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');
    await expect(card(page, course.id).locator('[data-action=enroll]')).toBeVisible();

    // Enrolled elsewhere; this page still shows the stale "Inscribirme" button.
    const apiError = await (async () => {
      expect((await student.ctx.post(`/api/enroll/${course.id}`)).status()).toBe(200);
      const again = await student.ctx.post(`/api/enroll/${course.id}`);
      return (await again.json()).error;
    })();

    await card(page, course.id).locator('[data-action=enroll]').click();
    const errorBox = card(page, course.id).locator('.course-action-error');
    await expect(errorBox).toBeVisible();
    await expect(errorBox).toHaveText(apiError);               // exactly the API's message
    await expect(card(page, course.id).locator('.enrollment-state')).toHaveText('Inscrito'); // refreshed
  });

  test('shows the API error above the grid when the course disappeared (404: archived meanwhile)', async ({ page }) => {
    const course = await createCourse(teacher.ctx, { status: 'published' });
    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');
    await expect(card(page, course.id).locator('[data-action=enroll]')).toBeVisible();

    expect((await teacher.ctx.patch(`/api/courses/${course.id}`, { data: { status: 'archived' } })).status()).toBe(200);
    await card(page, course.id).locator('[data-action=enroll]').click();

    await expect(page.locator('#catalogAlert')).toBeVisible();
    await expect(page.locator('#catalogAlert')).toHaveText(`${course.title}: Curso no encontrado`);
    await expect(card(page, course.id)).toHaveCount(0);
  });

  test('Continuar opens the details modal with the real course data; it closes', async ({ page }) => {
    const course = await createCourse(teacher.ctx, { status: 'published', duration_h: 25 });
    expect((await student.ctx.post(`/api/enroll/${course.id}`)).status()).toBe(200);
    expect((await student.ctx.patch(`/api/progress/${course.id}`, { data: { pct: 64 } })).status()).toBe(200);
    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');

    await card(page, course.id).locator('[data-action=continue]').click();
    const modal = page.locator('#courseDetailsModal');
    await expect(modal).toBeVisible();
    await expect(page.locator('#modalCourseTitle')).toHaveText(course.title);
    await expect(page.locator('#completedLessons')).toHaveText('64%');
    await expect(page.locator('#timeSpent')).toHaveText('25 horas');
    await modal.locator('.close-modal').click();
    await expect(modal).toBeHidden();
  });

  test('course text from teachers is rendered as text, never as HTML', async ({ page }) => {
    const errors = trackPageErrors(page);
    const evil = '<img src=x onerror="window.__xss=1">Curso <b>HTML</b>';
    const course = await createCourse(teacher.ctx, { status: 'published', title: evil, description: '<script>window.__xss=2</script>' });
    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');

    const c = card(page, course.id);
    await expect(c.locator('.course-title')).toHaveText(evil);
    await expect(c.locator('.course-title img, .course-title b')).toHaveCount(0);
    await expect(c.locator('.course-description')).toHaveText('<script>window.__xss=2</script>');
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test('teachers see the catalog without enroll/leave buttons', async ({ page }) => {
    const course = await createCourse(teacher.ctx, { status: 'published' });
    await loginViaForm(page, teacher.email);
    await page.goto('/html/courses.html');
    await expect(card(page, course.id)).toBeVisible();
    await expect(page.locator('.course-card [data-action=enroll], .course-card [data-action=leave]')).toHaveCount(0);
  });

  test('without a session the catalog sends you to login', async ({ page }) => {
    await page.goto('/html/courses.html');
    await expect(page).toHaveURL(/\/html\/login\.html$/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('My courses: html/student-courses.html', () => {
  const item = (page, id) => page.locator(`.student-course[data-course-id="${id}"]`);

  test("lists exactly the student's enrollments with their stored progress", async ({ page }) => {
    const errors = trackPageErrors(page);
    const a = await createCourse(teacher.ctx, { status: 'published' });
    const b = await createCourse(teacher.ctx, { status: 'published' });
    const c = await createCourse(teacher.ctx, { status: 'published' });
    const notMine = await createCourse(teacher.ctx, { status: 'published' });
    for (const [course, pct] of [[a, 35], [c, 100]]) {
      expect((await student.ctx.post(`/api/enroll/${course.id}`)).status()).toBe(200);
      expect((await student.ctx.patch(`/api/progress/${course.id}`, { data: { pct } })).status()).toBe(200);
    }
    expect((await student.ctx.post(`/api/enroll/${b.id}`)).status()).toBe(200); // no progress yet
    // An archived enrollment is kept, with its progress.
    const arch = await createCourse(teacher.ctx, { status: 'published' });
    expect((await student.ctx.post(`/api/enroll/${arch.id}`)).status()).toBe(200);
    expect((await student.ctx.patch(`/api/progress/${arch.id}`, { data: { pct: 60 } })).status()).toBe(200);
    expect((await teacher.ctx.patch(`/api/courses/${arch.id}`, { data: { status: 'archived' } })).status()).toBe(200);

    await loginViaForm(page, student.email);
    await page.goto('/html/student-courses.html');
    await expect(item(page, a.id)).toBeVisible();

    // Same set and progress as the API reports for this student.
    const fromApi = (await (await student.ctx.get('/api/courses')).json()).filter(x => x.enrolled === 1);
    const shown = await page.$$eval('.student-course', els => els.map(e => ({
      id: Number(e.dataset.courseId),
      progress: e.querySelector('.student-course-progress').textContent,
      state: e.querySelector('.student-course-state').textContent,
      title: e.querySelector('.student-course-title').textContent,
    })));
    expect(shown.map(s => s.id).sort((x, y) => x - y)).toEqual(fromApi.map(x => x.id).sort((x, y) => x - y));
    for (const s of shown) {
      const row = fromApi.find(x => x.id === s.id);
      expect(s.progress).toBe(`${row.progress}%`);
      expect(s.title).toBe(row.title);
    }
    expect(Object.fromEntries(shown.map(s => [s.id, [s.progress, s.state]]))).toEqual({
      [a.id]: ['35%', 'En Progreso'],
      [b.id]: ['0%', 'Sin empezar'],
      [c.id]: ['100%', 'Completado'],
      [arch.id]: ['60%', 'Archivado'],
    });
    await expect(item(page, notMine.id)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('Ver Detalles shows the real course details; the panel closes', async ({ page }) => {
    const course = await createCourse(teacher.ctx, { status: 'published', description: 'Sobre el curso', level: 'Intermedio', duration_h: 18 });
    expect((await student.ctx.post(`/api/enroll/${course.id}`)).status()).toBe(200);
    await loginViaForm(page, student.email);
    await page.goto('/html/student-courses.html');

    await item(page, course.id).locator('[data-details]').click();
    const panel = page.locator('#courseDetailsContainer');
    await expect(panel).toBeVisible();
    await expect(page.locator('#courseTitle')).toHaveText(course.title);
    await expect(page.locator('#courseMeta')).toContainText('Sobre el curso');
    await expect(page.locator('#courseMeta')).toContainText('Intermedio · 18 horas · Progreso 0%');
    await panel.locator('[data-click=hideCourseDetails]').click();
    await expect(panel).toBeHidden();
  });

  test('a student without enrollments gets an empty state linking to the catalog', async ({ page }) => {
    await loginViaForm(page, student.email);
    await page.goto('/html/student-courses.html');
    await expect(page.locator('#coursesContainer')).toContainText('Aún no estás inscrito en ningún curso');
    await page.locator('#coursesContainer a[href="courses.html"]').click();
    await expect(page).toHaveURL(/\/html\/courses\.html$/);
  });

  test('enrolling in the catalog shows up in My courses', async ({ page }) => {
    const course = await createCourse(teacher.ctx, { status: 'published' });
    await loginViaForm(page, student.email);
    await page.goto('/html/courses.html');
    await card(page, course.id).locator('[data-action=enroll]').click();
    await expect(card(page, course.id).locator('.enrollment-state')).toHaveText('Inscrito');

    await page.goto('/html/student-courses.html');
    await expect(item(page, course.id)).toBeVisible();
    await expect(item(page, course.id).locator('.student-course-progress')).toHaveText('0%');
  });

  test('Salir logs out (inline onclick is blocked by the CSP, so it must be wired in JS)', async ({ page }) => {
    await loginViaForm(page, student.email);
    await page.goto('/html/student-courses.html');
    await page.locator('.topbar [data-click=handleLogout]').click();
    await expect(page).toHaveURL(/\/html\/login\.html$/);
    expect((await (await page.request.get('/auth/check')).json()).authenticated).toBe(false);
  });
});
