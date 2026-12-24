// Commands for the arm: who is in control, STOP, home and gripper.
// The joystick remote and the arm itself always come first (see docs/system-design.md).
import { randomUUID } from 'node:crypto';
import express from 'express';
import { need } from './auth.js';
import { log } from './db.js';
import { Refused } from './errors.js';

const ACTIONS = ['home', 'open', 'close'];
const ANSWER_MS = 5_000;                          // how long the arm may take to answer
const IDLE_MS = 2 * 60_000;                       // control ends after 2 quiet minutes

let control = null;                               // { id, name, at }
let stopped = false;                              // STOP was pressed on the site
let last = null;                                  // { action, by, result, at }
const waiting = new Map();                        // command id -> resolve

// Set by index.js
export const link = { publish: null, armOnline: () => false, broadcast: () => {} };

export const armMessage = () => ({
  type: 'arm', control: control && { name: control.name }, stopped, last
});
const tell = () => link.broadcast(armMessage());

// Answer from the arm: {"id":"...","ok":true}
export function onAnswer(message) {
  try {
    const { id, ok } = JSON.parse(message.toString());
    waiting.get(id)?.(ok === true ? 'done' : 'refused');
  } catch {
    console.warn('Ignored a bad answer from the arm');
  }
}

// Send a command and wait: 'done', 'refused' or 'no answer'
async function send(topic, data) {
  const id = randomUUID();
  let timer;
  const answer = new Promise((resolve) => {
    waiting.set(id, resolve);
    timer = setTimeout(() => resolve('no answer'), ANSWER_MS);
  });
  try {
    await link.publish(topic, { id, ...data });
    return await answer;
  } finally {
    clearTimeout(timer);
    waiting.delete(id);
  }
}

async function run(user, action, topic, data) {
  let result = 'not sent';
  try {
    result = await send(topic, data);
  } finally {
    last = { action, by: user.username, result, at: Date.now() };
    tell();
    log(user, 'arm: ' + action, { result }).catch((err) => console.error('Could not write the log:', err.message));
  }
  return result;
}

// Called every second: free the arm when its user is gone, quiet, or not allowed any more
export function checkControl(stillHere) {
  if (control && (Date.now() - control.at > IDLE_MS || !stillHere(control.id))) {
    control = null;
    tell();
  }
}

export const armRoutes = express.Router();

armRoutes.post('/control', need('arm.move'), async (req, res) => {
  const { user } = req;
  const mine = control?.id === user.id;
  if (req.body?.take === true) {
    if (control && !mine && user.role !== 'admin') throw new Refused(409, `${control.name} is controlling the arm`);
    const from = control && !mine ? control.name : undefined;
    control = { id: user.id, name: user.username, at: Date.now() };
    if (!mine) await log(user, 'took control of the arm', from ? { from } : null);
  } else if (mine) {
    control = null;
    await log(user, 'gave back control of the arm');
  }
  tell();
  res.json(armMessage());
});

// STOP doesn't need control, and is sent even when the arm looks offline
armRoutes.post('/stop', need('arm.stop', 'arm.move'), async (req, res) => {
  stopped = true;
  control = null;
  tell();
  res.json({ result: await run(req.user, 'STOP', 'servosphere/arm/stop', { clear: false }) });
});

armRoutes.post('/release', need('arm.release'), async (req, res) => {
  const result = await run(req.user, 'release STOP', 'servosphere/arm/stop', { clear: true });
  if (result === 'done') { stopped = false; tell(); }
  res.json({ result });
});

armRoutes.post('/cmd', need('arm.move'), async (req, res) => {
  const { action } = req.body ?? {};
  if (!ACTIONS.includes(action)) throw new Refused(400, 'Unknown command');
  if (stopped) throw new Refused(409, 'The arm is stopped. Release STOP first.');
  if (control?.id !== req.user.id) throw new Refused(409, 'Take control first');
  if (!link.armOnline()) throw new Refused(409, 'The arm is not online');
  control.at = Date.now();
  res.json({ result: await run(req.user, action, 'servosphere/arm/cmd', { action }) });
});
