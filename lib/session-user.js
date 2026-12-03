// Single source of truth for "who is logged in".
//
// The session only records which user logged in. Every check (the /api guard,
// /auth/check, the server-side page guard) re-reads that user from the DB, so
// deactivation, deletion and role changes apply on the very next request.
const { getDb } = require('../db/database');

const SESSION_COOKIE = 'connect.sid';

function publicUser(row) {
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

// Calls done(user) with the fresh public user, or done(null) if there is no
// logged-in user. If the session's user was deleted or deactivated, the session
// is destroyed (so reactivating the account does not revive it) before done(null).
function loadSessionUser(req, res, done) {
  const sessionUser = req.session && req.session.user;
  if (!sessionUser) return done(null);

  const row = getDb()
    .prepare('SELECT id, email, name, role, status FROM users WHERE id = ?')
    .get(sessionUser.id);

  if (!row || row.status !== 'active') {
    return req.session.destroy(() => {
      res.clearCookie(SESSION_COOKIE);
      done(null);
    });
  }

  req.session.user = publicUser(row);
  done(req.session.user);
}

module.exports = { publicUser, loadSessionUser, SESSION_COOKIE };
