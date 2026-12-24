// Makes the admin account, or gives it a new password when it was lost.
// Run on the server: node --env-file=.env scripts/admin.js [name]
import { hash, makePassword } from '../auth.js';
import { closeDb, db } from '../db.js';

const password = makePassword();
const hashed = await hash(password);
const { rows: [old] } = await db.query(
  `UPDATE users SET password_hash = $1, must_change = true, active = true, version = version + 1
   WHERE role = 'admin' RETURNING username`, [hashed]);
const name = old?.username ?? (process.argv[2] ?? 'admin').toLowerCase();
if (!old) await db.query(`INSERT INTO users (username, password_hash, role) VALUES ($1, $2, 'admin')`, [name, hashed]);
console.log(`Name: ${name}\nPassword for the first login: ${password}`);
await closeDb();
process.exit(0);
