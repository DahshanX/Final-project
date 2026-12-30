// Old readings: the last 24 hours, a period you pick, or one moment
import express from 'express';
import { getHistory, getMoment, getPeriod } from './db.js';
import { Refused } from './errors.js';

const MINUTE = 60_000, DAY = 86400_000;
// Seconds per point. The smallest one that gives at most 250 points is used.
const STEPS = [10, 30, 60, 300, 900, 1800, 3600, 7200, 10800];

export const historyRoutes = express.Router();
const busy = new Set();                          // one period at a time per person

// "1766998800000" -> number
function readTime(text) {
  const time = typeof text === 'string' && /^\d{12,13}$/.test(text) ? Number(text) : NaN;
  if (Number.isNaN(time)) throw new Refused(400, 'Pick a date and a time');
  return time;
}

// Last 24 hours, one row per 15 minutes
historyRoutes.get('/', async (req, res) => {
  try {
    res.json(await getHistory());
  } catch (err) {
    console.error('Could not load history:', err.message);
    throw new Refused(503, 'History is not available');
  }
});

// ?from=...&to=...  (ms) -> { from, to, step, rows }
historyRoutes.get('/period', async (req, res) => {
  const from = readTime(req.query.from), to = Math.min(readTime(req.query.to), Date.now());
  if (from >= Date.now()) throw new Refused(400, 'The start must be in the past');
  if (to - from < MINUTE) throw new Refused(400, 'The end must be at least 1 minute after the start');
  if (to - from > 31 * DAY) throw new Refused(400, 'Pick at most 31 days');
  if (busy.has(req.user.id)) throw new Refused(429, 'Your last graph is still loading');
  busy.add(req.user.id);
  try {
    const step = STEPS.find((seconds) => (to - from) / 1000 / seconds <= 250);
    res.json({ from, to, step: step * 1000, rows: await getPeriod(from, to, step) });
  } finally {
    busy.delete(req.user.id);
  }
});

// ?time=...  (ms) -> { values: { temp: { value, t }, ... }, closest }
historyRoutes.get('/moment', async (req, res) => {
  const time = readTime(req.query.time);
  if (time > Date.now()) throw new Refused(400, 'Pick a time in the past');
  res.json(await getMoment(time));
});
