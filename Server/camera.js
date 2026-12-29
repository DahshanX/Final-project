// The ESP32-CAM: takes in its pictures, shows them live and saves one every 2 seconds
import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { userOf } from './auth.js';
import { db } from './db.js';
import { Refused } from './errors.js';

const TOKEN = process.env.CAMERA_TOKEN;
const KEEP_DAYS = Number(process.env.CAMERA_KEEP_DAYS) || 7;
const SAVE_MS = 1900;                            // a bit under 2 s, because pictures never come exactly on time
const MAX_WATCHERS = 20;

if (!TOKEN) console.warn('CAMERA_TOKEN is missing in .env, so the camera is off');

let last = null;                                 // newest picture: { at, jpeg }
let savedAt = 0;
let toldAt = 0;
const watchers = new Set();                      // open live views

// Set by index.js: tells the dashboards that a picture came in
export const pictures = { broadcast: () => {} };
export const cameraMessage = () => (last ? { type: 'camera', age: Date.now() - last.at } : null);

// ---------- From the camera ----------
export const cameraUpload = express.Router();

const digest = (text) => createHash('sha256').update(text).digest();
function onlyTheCamera(req, res, next) {
  if (!TOKEN) throw new Refused(503, 'The camera is not set up on the server');
  if (!timingSafeEqual(digest(req.get('authorization') ?? ''), digest('Bearer ' + TOKEN))) {
    throw new Refused(401, 'Wrong camera key');
  }
  next();
}

// Answers 200 when somebody is watching (send fast) and 204 when nobody is (send slowly)
cameraUpload.post('/frame', onlyTheCamera, express.raw({ type: 'image/jpeg', limit: '500kb' }), (req, res) => {
  const jpeg = req.body;
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 100 || jpeg[0] !== 0xFF || jpeg[1] !== 0xD8) {
    throw new Refused(400, 'This is not a JPEG picture');
  }
  const now = Date.now();
  last = { at: now, jpeg };
  for (const watcher of watchers) send(watcher, jpeg);
  if (now - toldAt >= 1000) {
    toldAt = now;
    pictures.broadcast(cameraMessage());
  }
  if (now - savedAt >= SAVE_MS) {
    savedAt = now;
    db.query('INSERT INTO camera_frames (picture) VALUES ($1)', [jpeg])
      .catch((err) => console.error('Could not save a picture:', err.message));
  }
  res.sendStatus(watchers.size ? 200 : 204);
});

// ---------- To the website (index.js checks the login first) ----------
export const cameraRoutes = express.Router();

// The frame line goes after each picture, so browsers show it right away
function send(res, jpeg) {
  if (res.writableNeedDrain) return;             // slow connection: skip this picture
  res.write(`Content-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
  res.write(jpeg);
  res.write('\r\n--frame\r\n');
}

cameraRoutes.get('/live', (req, res) => {
  if (watchers.size >= MAX_WATCHERS) throw new Refused(503, 'Too many people are watching');
  res.set({ 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'X-Accel-Buffering': 'no' });
  res.write('--frame\r\n');
  if (last) send(res, last.jpeg);
  watchers.add(res);

  // Logged out or blocked: stop the live view
  const check = setInterval(async () => {
    const user = await new Promise((resolve) => req.session.reload((err) => resolve(err ? null : userOf(req.session))))
      .catch(() => null);
    if (!user || user.must_change) res.end();
  }, 10_000);
  res.on('error', () => res.destroy());
  res.on('close', () => { clearInterval(check); watchers.delete(res); });
});

export function closeWatchers() {
  for (const watcher of watchers) watcher.destroy();
}

// ---------- Delete old pictures ----------
const cleanUp = () => db.query('DELETE FROM camera_frames WHERE ts < now() - make_interval(days => $1)', [KEEP_DAYS])
  .catch((err) => console.error('Could not delete old pictures:', err.message));
if (TOKEN) {
  cleanUp();
  setInterval(cleanUp, 3600_000).unref();
}
