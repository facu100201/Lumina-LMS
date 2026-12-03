// Direct access to the suite's throwaway DB (never db/lumina.db), so specs can
// compare API results with what is actually stored. Each call opens and closes
// its own connection; the server keeps running on its own connection (WAL).
const Database = require('better-sqlite3');
const { TEST_DB, DEV_DB } = require('../../scripts/test-db-path');

function withDb(fn, { readonly = true } = {}) {
  if (TEST_DB === DEV_DB) throw new Error('Refusing to open the dev database from a spec');
  const db = new Database(TEST_DB, { readonly, fileMustExist: true });
  try { return fn(db); } finally { db.close(); }
}

// Per-student stored progress for a course, straight from the tables:
// every enrollment, with its progress row's pct or null if there is none.
function storedEnrollments(courseId) {
  return withDb(db => db.prepare(`
    SELECT e.user_id, p.pct
    FROM enrollments e
    LEFT JOIN progress p ON p.user_id = e.user_id AND p.course_id = e.course_id
    WHERE e.course_id = ?
    ORDER BY e.user_id
  `).all(courseId));
}

module.exports = { withDb, storedEnrollments };
