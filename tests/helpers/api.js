// Shared helpers for API specs. Each helper returns an APIRequestContext with
// its own cookie jar, so every user in a test has an independent session.
const { expect, request: pwRequest } = require('@playwright/test');

const PASSWORD = 'Temporal#123';
const SEED_ADMIN = { email: 'admin@gmail.com', password: PASSWORD };

let seq = 0;

async function loginAs(baseURL, creds) {
  const ctx = await pwRequest.newContext({ baseURL });
  const res = await ctx.post('/auth/login', { data: creds });
  expect(res.status(), `login as ${creds.email}`).toBe(200);
  return ctx;
}

// Admin creates a brand-new user and logs in as them.
// Returns { id, email, ctx } — dispose ctx when done.
async function createUser(baseURL, adminCtx, role = 'student') {
  const email = `spec_${role}_${Date.now()}_${process.pid}_${++seq}@lumina.test`;
  const res = await adminCtx.post('/api/users', {
    data: { name: `Spec ${role}`, email, password: PASSWORD, role }
  });
  expect(res.status(), `admin creates ${role}`).toBe(201);
  const { id } = await res.json();
  const ctx = await loginAs(baseURL, { email, password: PASSWORD });
  return { id, email, ctx };
}

// Creates a course through the API as `ctx` (a teacher or admin) and walks it
// through the lifecycle to `status` (draft → published → archived).
// Returns the course row as the API returns it.
async function createCourse(ctx, { status = 'draft', ...fields } = {}) {
  const res = await ctx.post('/api/courses', {
    data: { title: `Spec course ${Date.now()}_${process.pid}_${++seq}`, ...fields }
  });
  expect(res.status(), 'create course').toBe(201);
  let course = await res.json();
  for (const next of ['published', 'archived']) {
    if (course.status === status) break;
    const r = await ctx.patch(`/api/courses/${course.id}`, { data: { status: next } });
    expect(r.status(), `course ${course.id} → ${next}`).toBe(200);
    course = await r.json();
  }
  expect(course.status).toBe(status);
  return course;
}

module.exports = { PASSWORD, SEED_ADMIN, loginAs, createUser, createCourse };
