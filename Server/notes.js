// Repair notes, the activity log and server details (System page)
import express from 'express';
import { need } from './auth.js';
import { db, log } from './db.js';
import { Refused } from './errors.js';

export const notesRoutes = express.Router();

notesRoutes.get('/notes', async (req, res) => {
  const { rows } = await db.query('SELECT * FROM notes ORDER BY ts DESC LIMIT 50');
  res.json(rows);
});

notesRoutes.post('/notes', need('notes.write'), async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 500) throw new Refused(400, 'Use 1 to 500 characters');
  await db.query('INSERT INTO notes (username, text) VALUES ($1, $2)', [req.user.username, text]);
  res.json({ ok: true });
});

// Your own note, or any note for the admin
notesRoutes.delete('/notes/:id', need('notes.write'), async (req, res) => {
  if (!/^\d{1,18}$/.test(req.params.id)) throw new Refused(404, 'This note does not exist');
  const { rowCount } = await db.query('DELETE FROM notes WHERE id = $1 AND (username = $2 OR $3)',
    [req.params.id, req.user.username, req.user.role === 'admin']);
  if (!rowCount) throw new Refused(404, 'You can only delete your own notes');
  await log(req.user, 'deleted a note');
  res.json({ ok: true });
});

notesRoutes.get('/log', need('log.view'), async (req, res) => {
  const { rows } = await db.query('SELECT id, username, action, detail, ts FROM audit_log ORDER BY id DESC LIMIT 100');
  res.json(rows);
});

export const details = { get: () => ({}) };       // set by index.js
notesRoutes.get('/details', need('details.view'), async (req, res) => {
  const { rows: [row] } = await db.query(
    `SELECT pg_size_pretty(pg_total_relation_size('readings')) AS size, (SELECT max(ts) FROM readings) AS newest`);
  res.json({ ...details.get(), size: row.size, newest: row.newest });
});
