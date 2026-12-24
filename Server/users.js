// Accounts page. Admin only.
import express from 'express';
import { hash, live, makePassword, need } from './auth.js';
import { db, log } from './db.js';
import { Refused } from './errors.js';
import { DEFAULTS, EDITABLE, PERMISSIONS, ROLES, tidy } from './permissions.js';

export const userRoutes = express.Router();
userRoutes.use(need('users.manage'));

// Type and permissions from the form. There is only one admin.
function readType({ role, permissions = [] } = {}) {
  if (typeof role !== 'string' || !Object.hasOwn(ROLES, role) || role === 'admin') throw new Refused(400, 'Pick an account type');
  if (!Array.isArray(permissions) || !permissions.every((p) => Object.hasOwn(PERMISSIONS, p))) {
    throw new Refused(400, 'Unknown permission');
  }
  return { role, permissions: role === 'custom' ? [...new Set(permissions)] : [] };
}

// Pop-ups and mails: on, unless the admin switches them off
function readSwitch(value, now = true) {
  if (value === undefined) return now;
  if (typeof value !== 'boolean') throw new Refused(400, 'Pop-ups and mails can only be on or off');
  return value;
}

// What the admin changed about the types, read once at the start
export async function loadRoles() {
  const { rows } = await db.query('SELECT role, permissions FROM role_permissions');
  for (const { role, permissions } of rows) {
    if (EDITABLE.includes(role)) ROLES[role].permissions = tidy(permissions);
  }
}

// The admin account itself can't be changed here, so nobody can lock themselves out
async function findUser(id) {
  const { rows: [user] } = /^\d{1,18}$/.test(id) ? await db.query('SELECT * FROM users WHERE id = $1', [id]) : { rows: [] };
  if (!user) throw new Refused(404, 'This account does not exist');
  if (user.role === 'admin') throw new Refused(400, 'The admin account can\'t be changed here');
  return user;
}

userRoutes.get('/', async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, username, role, permissions, active, must_change, last_login, popup, mail, email
     FROM users ORDER BY role <> 'admin', username`);
  res.json({ users: rows, roles: ROLES, permissions: PERMISSIONS, defaults: DEFAULTS });
});

// Change what whole types may do: { technician: ['arm.stop', ...], ... }
userRoutes.put('/types', async (req, res) => {
  const wanted = Object.entries(req.body ?? {});
  if (!wanted.length) throw new Refused(400, 'Nothing to change');
  for (const [role, permissions] of wanted) {
    if (!EDITABLE.includes(role)) throw new Refused(400, 'This type can\'t be changed');
    if (!Array.isArray(permissions) || !permissions.every((p) => typeof p === 'string' && Object.hasOwn(PERMISSIONS, p))) {
      throw new Refused(400, 'Unknown permission');
    }
  }
  const next = wanted.map(([role, permissions]) => [role, tidy(permissions)]);

  // One query, so either all types change or none
  await db.query(
    `INSERT INTO role_permissions (role, permissions)
     SELECT key, ARRAY(SELECT jsonb_array_elements_text(value)) FROM jsonb_each($1::jsonb)
     ON CONFLICT (role) DO UPDATE SET permissions = excluded.permissions`, [JSON.stringify(Object.fromEntries(next))]);
  for (const [role, permissions] of next) {
    const before = ROLES[role].permissions;
    ROLES[role].permissions = permissions;
    const names = (list) => list.map((p) => PERMISSIONS[p]).join(', ') || undefined;     // empty = left out
    await log(req.user, 'changed account type', {
      type: ROLES[role].name,
      added: names(permissions.filter((p) => !before.includes(p))),
      removed: names(before.filter((p) => !permissions.includes(p)))
    });
  }

  // Their open pages reload with the new permissions
  const { rows } = await db.query('SELECT id FROM users WHERE role = ANY($1)', [next.map(([role]) => role)]);
  for (const { id } of rows) live.close({ userId: id });
  res.json({ ok: true });
});

userRoutes.post('/', async (req, res) => {
  const username = String(req.body?.username ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
    throw new Refused(400, 'Use 3 to 30 letters, numbers, dots or dashes for the name');
  }
  const { role, permissions } = readType(req.body);
  const popup = readSwitch(req.body.popup), mail = readSwitch(req.body.mail);
  const password = makePassword();
  const { rowCount } = await db.query(
    `INSERT INTO users (username, password_hash, role, permissions, popup, mail) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (username) DO NOTHING`, [username, await hash(password), role, permissions, popup, mail]);
  if (!rowCount) throw new Refused(409, 'This name is already used');
  await log(req.user, 'added account', { username, role, permissions });
  res.json({ username, password });                 // shown once
});

userRoutes.patch('/:id', async (req, res) => {
  const user = await findUser(req.params.id);
  const { role, permissions } = readType(req.body);
  if (typeof req.body.active !== 'boolean') throw new Refused(400, 'Say if the account is on or off');
  const popup = readSwitch(req.body.popup, user.popup), mail = readSwitch(req.body.mail, user.mail);
  await db.query('UPDATE users SET role = $1, permissions = $2, active = $3, popup = $4, mail = $5 WHERE id = $6',
    [role, permissions, req.body.active, popup, mail, user.id]);
  live.close({ userId: user.id });
  await log(req.user, 'changed account', { username: user.username, role, permissions, active: req.body.active, popup, mail });
  res.json({ ok: true });
});

userRoutes.post('/:id/password', async (req, res) => {
  const user = await findUser(req.params.id);
  const password = makePassword();
  await db.query('UPDATE users SET password_hash = $1, must_change = true, version = version + 1 WHERE id = $2',
    [await hash(password), user.id]);
  live.close({ userId: user.id });
  await log(req.user, 'gave a new password', { username: user.username });
  res.json({ username: user.username, password });  // shown once
});

userRoutes.delete('/:id', async (req, res) => {
  const user = await findUser(req.params.id);
  await db.query('DELETE FROM users WHERE id = $1', [user.id]);
  live.close({ userId: user.id });
  await log(req.user, 'deleted account', { username: user.username });
  res.json({ ok: true });
});
