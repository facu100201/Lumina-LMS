// Where the Playwright suite's throwaway database lives. Shared by
// scripts/test-server.js (which creates it) and tests/helpers/db.js (which
// reads it to check API results against what is actually stored).
// Override with LUMINA_DB_PATH (it must be set for the whole `playwright test` run).
const path = require('path');

const DEV_DB  = path.resolve(__dirname, '..', 'db', 'lumina.db');
const TEST_DB = path.resolve(process.env.LUMINA_DB_PATH || path.join(__dirname, '..', 'db', 'lumina.test.db'));

module.exports = { DEV_DB, TEST_DB };
