// The alert log with dates, and downloads: CSV files, and the alert log as a real Excel file
import express from 'express';
import { AREAS } from './areas.js';
import { need } from './auth.js';
import { db, log } from './db.js';
import { Refused } from './errors.js';
import { can } from './permissions.js';
import { settings } from './settings.js';
import { alertTitle, partName } from './texts.js';
import { makeXlsx } from './xlsx.js';

const DAY = /^\d{4}-\d\d-\d\d$/;
const PAGE = 100;
const MAX_EXCEL = 50_000;                         // rows in one Excel file

// ?from=2026-12-01&to=2026-12-24&tz=Africa/Cairo  (both days included)
async function readRange(query) {
  const { from, to, tz } = query;
  if (![from, to].every((day) => typeof day === 'string' && DAY.test(day) && !Number.isNaN(Date.parse(day)))) throw new Refused(400, 'Pick both dates');
  if (from > to) throw new Refused(400, 'The first date must come before the last date');
  if (Date.parse(to) - Date.parse(from) > 366 * 86400_000) throw new Refused(400, 'Pick at most one year');
  try {
    if (typeof tz !== 'string' || tz.length > 50 || !/^[A-Za-z]/.test(tz)) throw 0;
    new Intl.DateTimeFormat('en', { timeZone: tz });
  } catch {
    throw new Refused(400, 'Unknown time zone');
  }
  const { rows: [range] } = await db.query(
    'SELECT $1::date::timestamp AT TIME ZONE $3 AS start, ($2::date + 1)::timestamp AT TIME ZONE $3 AS end', [from, to, tz]);
  return { ...range, from, to, tz };
}

// ---------- Alert log ----------
function readFilter({ level = '', part = '' }) {
  if (!['', 'warning', 'alarm'].includes(level) || typeof part !== 'string') throw new Refused(400, 'Unknown filter');
  return { level, part };
}
const where = "started_at >= $1 AND started_at < $2 AND ($3 = '' OR level = $3) AND ($4 = '' OR key = $4)";

export const alertLogRoutes = express.Router();
alertLogRoutes.get('/', async (req, res) => {
  const { start, end } = await readRange(req.query);
  const { level, part } = readFilter(req.query);
  const page = Number(req.query.page ?? 0);
  if (!Number.isInteger(page) || page < 0 || page > 10_000) throw new Refused(400, 'Unknown filter');
  const { rows: [count] } = await db.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE level = 'alarm')::int AS alarms FROM alarms WHERE ${where}`, [start, end, level, part]);
  const { rows } = await db.query(
    `SELECT id, key, side, level, value, limit_value AS "limit", started_at, ended_at, acked_by FROM alarms WHERE ${where}
     ORDER BY started_at DESC, id LIMIT ${PAGE} OFFSET $5`, [start, end, level, part, page * PAGE]);
  res.json({ ...count, pages: Math.ceil(count.total / PAGE), rows });
});

// ---------- CSV ----------
// Text that starts like a formula gets a ' so Excel doesn't run it
function cell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const text = /^[=+\-@\t\r]/.test(value) ? "'" + value : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
const line = (cells) => cells.map(cell).join(',') + '\r\n';
const LOCAL = (column) => `to_char(${column} AT TIME ZONE $3, 'YYYY-MM-DD HH24:MI:SS')`;

const STEPS = { all: null, minute: '1 minute', quarter: '15 minutes', hour: '1 hour' };

const FILES = {
  // In pieces, so a long period doesn't fill the memory
  async *readings({ start, end, tz }, step) {
    if (!Object.hasOwn(STEPS, step)) throw new Refused(400, 'Unknown detail');
    if (step === 'all' && end - start > 32 * 86400_000) throw new Refused(400, 'Every reading: pick at most 31 days');
    const names = Object.keys(settings.sensors);
    yield line(['Time', ...names.map((name) => `${settings.sensors[name].label} (${settings.sensors[name].unit})`), ...(step === 'all' ? ['Motors'] : [])]);
    const sql = step === 'all'
      ? `SELECT ${LOCAL('ts')} AS time, ${names.map((n) => `(payload->>'${n}')::float8 AS ${n}`).join(', ')}, payload->>'motor' AS motor
         FROM readings WHERE ts >= $1 AND ts < $2 ORDER BY ts`
      : `SELECT ${LOCAL('bin')} AS time, ${names.map((n) => `round(${n}::numeric, 2)::float8 AS ${n}`).join(', ')} FROM (
           SELECT date_bin('${STEPS[step]}', ts, 'epoch') AS bin, ${names.map((n) => `avg((payload->>'${n}')::float8) AS ${n}`).join(', ')}
           FROM readings WHERE ts >= $1 AND ts < $2 GROUP BY 1) AS bins ORDER BY bin`;
    // Jump over days without readings
    const piece = step === 'all' ? 3600_000 : 86400_000;
    for (let at = start.getTime(); at < end.getTime();) {
      const { rows: [{ next }] } = await db.query('SELECT min(ts) AS next FROM readings WHERE ts >= $1 AND ts < $2', [new Date(at), end]);
      if (!next) return;
      at = Math.floor(next.getTime() / 3600_000) * 3600_000;
      const from = new Date(Math.max(at, start.getTime())), to = new Date(Math.min(at + piece, end.getTime()));
      const { rows } = await db.query(sql, [from, to, tz]);
      yield rows.map((row) => line([row.time, ...names.map((n) => row[n]), ...(step === 'all' ? [row.motor] : [])])).join('');
      at = to.getTime();
    }
  },

  async *alerts({ start, end, tz }) {
    yield line(['Started', 'Ended', 'Level', 'Alert', 'Part', 'Worst value', 'Limit', 'Seen by', 'Seen at']);
    const { rows } = await db.query(
      `SELECT *, ${LOCAL('started_at')} AS s, ${LOCAL('ended_at')} AS e, ${LOCAL('acked_at')} AS a
       FROM alarms WHERE started_at >= $1 AND started_at < $2 ORDER BY started_at`, [start, end, tz]);
    for (const row of rows) {
      yield line([row.s, row.e, row.level === 'alarm' ? 'Red alarm' : 'Yellow warning', alertTitle(row), partName(row.key), row.value, row.limit_value, row.acked_by, row.a]);
    }
  },

  async *tickets({ start, end, tz }) {
    yield line(['Ticket', 'Opened', 'Area', 'Problem', 'Made by', 'Readings', 'Fixed by', 'How', 'Fixed at', 'Closed by']);
    const { rows } = await db.query(
      `SELECT *, ${LOCAL('created_at')} AS c, ${LOCAL('fixed_at')} AS f FROM tickets WHERE created_at >= $1 AND created_at < $2 ORDER BY id`, [start, end, tz]);
    for (const row of rows) {
      const reading = Object.entries(row.reading).map(([key, value]) => `${settings.sensors[key]?.label ?? 'Motors'}: ${value}${settings.sensors[key] ? ' ' + settings.sensors[key].unit : ''}`).join('; ');
      yield line([Number(row.id), row.c, AREAS[row.area]?.name, row.problem, row.created_by ?? 'Automatic', reading, row.fixed_by, row.fixed_how, row.f, row.closed_by]);
    }
  },

  async *uptime({ start, end, tz }) {
    yield line(['Hour', 'Part', 'Minutes online']);
    const { rows } = await db.query(
      `SELECT ${LOCAL('hour')} AS h, name, up FROM uptime WHERE hour >= $1 AND hour < $2 ORDER BY hour, name`, [start, end, tz]);
    for (const row of rows) yield line([row.h, row.name === 'server' ? 'Server' : partName(row.name), Math.round(row.up / 6) / 10]);
  },

  async *activity({ start, end, tz }) {
    yield line(['Time', 'Who', 'What', 'Details']);
    const { rows } = await db.query(
      `SELECT ${LOCAL('ts')} AS t, username, action, detail FROM audit_log WHERE ts >= $1 AND ts < $2 ORDER BY id`, [start, end, tz]);
    for (const row of rows) yield line([row.t, row.username, row.action, row.detail && JSON.stringify(row.detail)]);
  }
};

export const exportRoutes = express.Router();
const busy = new Set();                           // one download at a time per person

// The alert log as Excel, with the same filters as the page
exportRoutes.get('/alerts.xlsx', need('data.export'), async (req, res) => {
  const range = await readRange(req.query);
  const { level, part } = readFilter(req.query);
  if (busy.has(req.user.id)) throw new Refused(429, 'Your last download is still running');
  busy.add(req.user.id);
  try {
    // Excel counts days since 30 Dec 1899 and knows no time zones, so it gets the local time
    const days = (column) => `(extract(epoch FROM ${column} AT TIME ZONE $5) / 86400 + 25569)::float8`;
    const { rows } = await db.query(
      `SELECT *, limit_value AS "limit", ${days('started_at')} AS s, ${days('ended_at')} AS e, ${days('acked_at')} AS a,
         (extract(epoch FROM ended_at - started_at) / 86400)::float8 AS lasted
       FROM alarms WHERE ${where} ORDER BY started_at DESC, id LIMIT ${MAX_EXCEL + 1}`, [range.start, range.end, level, part, range.tz]);
    if (rows.length > MAX_EXCEL) throw new Refused(400, 'Too many alerts for one file. Pick a shorter period.');
    const date = (value) => ({ value, style: 'date' });
    const file = makeXlsx('Alert log',
      [['Started', 20], ['Ended', 20], ['Lasted', 11], ['Level', 16], ['Alert', 32], ['Part', 20], ['Worst value', 13], ['Limit', 10], ['Unit', 8], ['Seen by', 18], ['Seen at', 20]],
      rows.map((row) => {
        const sensor = settings.sensors[row.key];
        return [date(row.s), row.e === null ? 'Still on' : date(row.e), { value: row.lasted, style: 'duration' },
          row.level === 'alarm' ? { value: 'Red alarm', style: 'red' } : { value: 'Yellow warning', style: 'yellow' },
          alertTitle(row), partName(row.key), sensor && row.value !== null ? Number(row.value.toFixed(sensor.decimals)) : null,
          row.limit, sensor?.unit, row.acked_by, date(row.a)];
      }));
    await log(req.user, 'exported data', { what: 'alerts (Excel)', from: range.from, to: range.to });
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="servosphere-alert-log-${range.from}-to-${range.to}.xlsx"`
    });
    res.end(file);
  } finally {
    busy.delete(req.user.id);
  }
});

exportRoutes.get('/:what', need('data.export'), async (req, res) => {
  const { what } = req.params;
  if (!Object.hasOwn(FILES, what)) throw new Refused(404, 'Unknown export');
  if (what === 'activity' && !can(req.user, 'log.view')) throw new Refused(403, 'Your account may not do this');
  const range = await readRange(req.query);
  if (busy.has(req.user.id)) throw new Refused(429, 'Your last download is still running');
  busy.add(req.user.id);
  try {
    const pieces = FILES[what](range, req.query.step ?? 'quarter');
    const first = await pieces.next();            // mistakes show up here, before the download starts
    await log(req.user, 'exported data', { what, from: range.from, to: range.to });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="servosphere-${what}-${range.from}-to-${range.to}.csv"` });
    res.write('\ufeff' + first.value);            // the mark makes Excel read ° correctly
    for await (const piece of pieces) {
      if (res.destroyed) return;
      if (piece && !res.write(piece)) {
        await new Promise((resolve) => { res.once('drain', resolve); res.once('close', resolve); });
      }
    }
    res.end();
  } catch (err) {
    if (!res.headersSent) throw err;
    console.error('Export stopped:', err.message);
    res.destroy();
  } finally {
    busy.delete(req.user.id);
  }
});
