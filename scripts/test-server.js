// Starts server.js against a throwaway SQLite database so the Playwright suite
// never reads or writes db/lumina.db. Used as playwright.config.js `webServer`.
//
// The test DB is deleted on every start, so each run begins from the same seed.
// Override the location with LUMINA_DB_PATH (default: db/lumina.test.db).
const fs = require('fs');
const { DEV_DB, TEST_DB } = require('./test-db-path');

if (TEST_DB === DEV_DB) {
  console.error(`[test-server] Refusing to use the dev database (${DEV_DB}) for tests.`);
  process.exit(1);
}

for (const f of [TEST_DB, `${TEST_DB}-shm`, `${TEST_DB}-wal`]) {
  fs.rmSync(f, { force: true });
}

process.env.LUMINA_DB_PATH = TEST_DB;
console.log(`[test-server] Using fresh test database ${TEST_DB}`);

require('../server.js');
