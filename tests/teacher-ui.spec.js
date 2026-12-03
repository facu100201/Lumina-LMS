/**
 * LUMINA LMS — UI TESTS: teacher dashboard (html/docente.html)
 *
 *   - the teacher's courses from GET /api/teacher/courses with enrolled count
 *     and average progress (checked against the API and the stored data)
 *   - create a draft (POST /api/courses), publish and archive
 *     (PATCH /api/courses/:id), with confirmations and the API's errors shown
 *   - the student list of a course (GET /api/courses/:id/students)
 *
 * Each test uses a fresh teacher (logged in through the real form) whose
 * courses and students are created through the API.
 */
const { test, expect } = require('@playwright/test');
const { PASSWORD, SEED_ADMIN, loginAs, createUser, createCourse } = require('./helpers/api');
const { storedEnrollments } = require('./helpers/db');

let admin, teacher, owned;

test.beforeEach(async ({ baseURL }) => {
  admin   = await loginAs(baseURL, SEED_ADMIN);
  teacher = await createUser(baseURL, admin, 'teacher');
  owned   = [teacher.ctx];
});

test.afterEach(async () => {
  for (const ctx of owned) await ctx.dispose();
  await admin.dispose();
});

async function student(baseURL) {
  const s = await createUser(baseURL, admin, 'student');
  owned.push(s.ctx);
  return s;
}

async function enrollWithProgress(s, course, pct) {
  expect((await s.ctx.post(`/api/enroll/${course.id}`)).status()).toBe(200);
  if (pct !== undefined) {
    expect((await s.ctx.patch(`/api/progress/${course.id}`, { data: { pct } })).status()).toBe(200);
  }
}

async function openDashboard(page) {
  await page.goto('/html/login.html');
  await page.fill('#username', teacher.email);
  await page.fill('#password', PASSWORD);
  await page.click('#loginBtn');
  await expect(page).toHaveURL(/\/html\/docente\.html$/, { timeout: 10_000 });
  await expect(page.locator('#teacherCourses [role=status]')).toHaveCount(0); // finished loading
}

function trackPageErrors(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  return errors;
}

const row = (page, id) => page.locator(`.course-row[data-course-id="${id}"]`);
const serverCourse = async id => (await (await teacher.ctx.get('/api/teacher/courses')).json()).find(c => c.id === id);

// Same rules as the API (enrolled students; no progress row = 0; 1 decimal).
function avgFromDb(courseId) {
  const rows = storedEnrollments(courseId);
  if (!rows.length) return null;
  return Math.round((rows.reduce((a, r) => a + (r.pct ?? 0), 0) / rows.length) * 10) / 10;
}

test('lists the teacher’s courses with enrolled count and average from the API (and the stored data)', async ({ page, baseURL }) => {
  const errors = trackPageErrors(page);
  const pub   = await createCourse(teacher.ctx, { status: 'published', duration_h: 20, level: 'Intermedio' });
  const draft = await createCourse(teacher.ctx, { status: 'draft', duration_h: 5 });
  const arch  = await createCourse(teacher.ctx, { status: 'published', duration_h: 8 });
  const [s1, s2, s3] = [await student(baseURL), await student(baseURL), await student(baseURL)];
  await enrollWithProgress(s1, pub, 10);
  await enrollWithProgress(s2, pub, 20);
  await enrollWithProgress(s3, pub);          // no progress yet → counts as 0
  await enrollWithProgress(s1, arch, 90);
  expect((await teacher.ctx.patch(`/api/courses/${arch.id}`, { data: { status: 'archived' } })).status()).toBe(200);

  await openDashboard(page);
  const fromApi = await (await teacher.ctx.get('/api/teacher/courses')).json();
  await expect(page.locator('.course-row')).toHaveCount(fromApi.length);

  for (const c of fromApi) {
    const meta = row(page, c.id).locator('.course-meta');
    await expect(row(page, c.id).locator('.course-name')).toHaveText(c.title);
    if (c.enrolled_count) {
      await expect(meta).toContainText(`${c.enrolled_count} estudiante`);
      await expect(meta).toContainText(`Promedio ${c.avg_progress}%`);
    } else {
      await expect(meta).toContainText('Sin estudiantes');
    }
    expect(c.avg_progress).toBe(avgFromDb(c.id)); // API agrees with the stored rows
  }
  // The values this test wrote: (10 + 20 + 0) / 3 = 10, and 90.
  await expect(row(page, pub.id).locator('.course-meta')).toContainText('3 estudiantes • Promedio 10%');
  await expect(row(page, arch.id).locator('.course-meta')).toContainText('1 estudiante • Promedio 90%');
  await expect(row(page, pub.id).locator('.course-badge')).toHaveText('Publicado');
  await expect(row(page, draft.id).locator('.course-badge')).toHaveText('Borrador');
  await expect(row(page, arch.id).locator('.course-badge')).toHaveText('Archivado');

  // KPIs: published, drafts, enrollments (all courses), hours of published courses.
  await expect(page.locator('#kpiPublished')).toHaveText('1');
  await expect(page.locator('#kpiDrafts')).toHaveText('1');
  await expect(page.locator('#kpiEnrollments')).toHaveText('4');
  await expect(page.locator('#kpiHours')).toHaveText('20h');
  // Progress panel: courses with students and their average.
  await expect(page.locator(`.prog-item[data-course-id="${pub.id}"] .prog-pct`)).toHaveText('10%');
  await expect(page.locator(`.prog-item[data-course-id="${draft.id}"]`)).toHaveCount(0);
  // The old made-up content is gone.
  await expect(page.locator('text=Programación Web Avanzada')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a teacher without courses sees an empty state and zero KPIs', async ({ page }) => {
  await openDashboard(page);
  await expect(page.locator('#teacherCourses')).toContainText('Aún no tienes cursos');
  for (const id of ['#kpiPublished', '#kpiDrafts', '#kpiEnrollments']) await expect(page.locator(id)).toHaveText('0');
  await expect(page.locator('#kpiHours')).toHaveText('0h');
});

test('create a draft: the API’s validation error is shown, then the draft is created', async ({ page }) => {
  const errors = trackPageErrors(page);
  await openDashboard(page);
  await page.click('#createCourseTile');
  const form = page.locator('#createCourseForm');
  await expect(form).toBeVisible();

  await form.locator('[name=title]').fill('ab');
  const bad = page.waitForResponse(r => r.url().endsWith('/api/courses') && r.request().method() === 'POST');
  await page.click('#createCourseSubmit');
  const badBody = await (await bad).json();
  await expect(page.locator('#createCourseError')).toHaveText(badBody.error); // exactly the API message
  await expect(page.locator('.course-row')).toHaveCount(0);

  await form.locator('[name=title]').fill('Física I');
  await form.locator('[name=description]').fill('Mecánica clásica');
  await form.locator('[name=category]').fill('Ciencias');
  await form.locator('[name=level]').selectOption('Avanzado');
  await form.locator('[name=duration_h]').fill('24');
  await form.locator('[name=price]').fill('120');
  await page.click('#createCourseSubmit');

  const created = page.locator('.course-row', { hasText: 'Física I' });
  await expect(created).toBeVisible();
  await expect(created.locator('.course-badge')).toHaveText('Borrador');
  await expect(page.locator('#teacherNotice')).toContainText('Física I');
  await expect(form).toBeHidden();
  await expect(page.locator('#kpiDrafts')).toHaveText('1');

  const id = Number(await created.getAttribute('data-course-id'));
  const stored = await (await teacher.ctx.get(`/api/courses/${id}`)).json();
  expect(stored).toMatchObject({
    title: 'Física I', description: 'Mecánica clásica', category: 'Ciencias', level: 'Avanzado',
    duration_h: 24, price: 120, status: 'draft', teacher_id: teacher.id,
  });
  expect(errors).toEqual([]);
});

test('publish asks for confirmation; cancel keeps the draft, accept publishes it', async ({ page }) => {
  const draft = await createCourse(teacher.ctx, { status: 'draft' });
  await openDashboard(page);

  page.once('dialog', d => d.dismiss());
  await row(page, draft.id).locator('[data-do=publish]').click();
  await expect(row(page, draft.id).locator('.course-badge')).toHaveText('Borrador');
  expect((await serverCourse(draft.id)).status).toBe('draft');

  let message = '';
  page.once('dialog', d => { message = d.message(); d.accept(); });
  await row(page, draft.id).locator('[data-do=publish]').click();
  await expect(row(page, draft.id).locator('.course-badge')).toHaveText('Publicado');
  await expect(row(page, draft.id).locator('[data-do=archive]')).toBeVisible();
  expect(message).toContain(draft.title);
  expect((await serverCourse(draft.id)).status).toBe('published');
  await expect(page.locator('#kpiPublished')).toHaveText('1');
});

test('archive asks for confirmation and keeps the enrollments', async ({ page, baseURL }) => {
  const course = await createCourse(teacher.ctx, { status: 'published' });
  const s = await student(baseURL);
  await enrollWithProgress(s, course, 70);
  await openDashboard(page);

  page.once('dialog', d => d.accept());
  await row(page, course.id).locator('[data-do=archive]').click();
  await expect(row(page, course.id).locator('.course-badge')).toHaveText('Archivado');
  await expect(row(page, course.id).locator('[data-do=publish], [data-do=archive]')).toHaveCount(0); // teachers can't reopen
  expect(await serverCourse(course.id)).toMatchObject({ status: 'archived', enrolled_count: 1, avg_progress: 70 });
  await expect(row(page, course.id).locator('.course-meta')).toContainText('1 estudiante • Promedio 70%');
});

test('shows the API error when an action is refused (course reassigned meanwhile)', async ({ page, baseURL }) => {
  const other = await createUser(baseURL, admin, 'teacher');
  owned.push(other.ctx);
  const course = await createCourse(teacher.ctx, { status: 'draft' });
  const keep   = await createCourse(teacher.ctx, { status: 'draft' });
  await openDashboard(page);

  // An admin hands the course to another teacher while the page is open.
  expect((await admin.patch(`/api/courses/${course.id}`, { data: { teacher_id: other.id } })).status()).toBe(200);
  page.once('dialog', d => d.accept());
  const refused = page.waitForResponse(r => r.url().endsWith(`/api/courses/${course.id}`) && r.request().method() === 'PATCH');
  await row(page, course.id).locator('[data-do=publish]').click();
  const apiError = (await (await refused).json()).error;

  await expect(page.locator('#teacherNotice')).toHaveText(`${course.title}: ${apiError}`);
  await expect(page.locator('#teacherNotice')).toHaveAttribute('role', 'alert');
  await expect(row(page, course.id)).toHaveCount(0);       // no longer theirs
  await expect(row(page, keep.id)).toHaveCount(1);
  expect((await (await other.ctx.get(`/api/courses/${course.id}`)).json()).status).toBe('draft');
});

test('student list shows each enrolled student with their stored progress', async ({ page, baseURL }) => {
  const course = await createCourse(teacher.ctx, { status: 'published' });
  const empty  = await createCourse(teacher.ctx, { status: 'published' });
  const [s1, s2, s3] = [await student(baseURL), await student(baseURL), await student(baseURL)];
  await enrollWithProgress(s1, course, 45);
  await enrollWithProgress(s2, course);
  await enrollWithProgress(s3, course, 100);
  expect((await admin.patch(`/api/users/${s3.id}`, { data: { status: 'inactive' } })).status()).toBe(200);
  await openDashboard(page);

  await row(page, course.id).locator('[data-do=students]').click();
  await expect(page.locator('#studentsTitle')).toHaveText(`Estudiantes — ${course.title} (3)`);
  await expect(row(page, course.id)).toHaveClass(/selected/);

  const fromApi = await (await teacher.ctx.get(`/api/courses/${course.id}/students`)).json();
  await expect(page.locator('.student-row')).toHaveCount(fromApi.length);
  for (const st of fromApi) {
    const item = page.locator(`.student-row[data-student-id="${st.id}"]`);
    await expect(item).toContainText(st.name);
    await expect(item).toContainText(st.email);
    await expect(item.locator('.student-progress')).toHaveText(`${st.progress}%`);
  }
  await expect(page.locator(`.student-row[data-student-id="${s1.id}"] .student-progress`)).toHaveText('45%');
  await expect(page.locator(`.student-row[data-student-id="${s2.id}"] .student-progress`)).toHaveText('0%');
  await expect(page.locator(`.student-row[data-student-id="${s3.id}"]`)).toContainText('Inactivo');

  await row(page, empty.id).locator('[data-do=students]').click();
  await expect(page.locator('#studentsTitle')).toHaveText(`Estudiantes — ${empty.title} (0)`);
  await expect(page.locator('#studentList')).toContainText('Aún no hay estudiantes inscritos');
});

test('course titles and student names are rendered as text, never as HTML', async ({ page, baseURL }) => {
  const errors = trackPageErrors(page);
  const evil = '<img src=x onerror="window.__xss=1">Curso <b>raro</b>';
  const course = await createCourse(teacher.ctx, { status: 'published', title: evil });
  const s = await student(baseURL);
  expect((await admin.patch(`/api/users/${s.id}`, { data: { name: '<img src=x onerror="window.__xss=2">Ana' } })).status()).toBe(200);
  await enrollWithProgress(s, course, 10);
  await openDashboard(page);

  await expect(row(page, course.id).locator('.course-name')).toHaveText(evil);
  await row(page, course.id).locator('[data-do=students]').click();
  await expect(page.locator('.student-row')).toContainText('<img src=x onerror="window.__xss=2">Ana');
  await expect(page.locator('#teacherCourses img, #courseProgress img, #studentList img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(errors).toEqual([]);
});
