const fs   = require('fs');
const path = require('path');

const { DB_PATH: DB } = require('../db/database'); // honours LUMINA_DB_PATH

[DB, `${DB}-shm`, `${DB}-wal`].forEach(f => {
  if (fs.existsSync(f)) {
    fs.unlinkSync(f);
    console.log(`[seed:reset] Deleted ${path.basename(f)}`);
  }
});

console.log('[seed:reset] Done — restart the server to re-seed with demo data.');
