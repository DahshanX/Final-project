// Set the Gmail account that sends the alerts. Run: node --env-file=.env scripts/mail.js
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import nodemailer from 'nodemailer';

// Shows what you type, except while "hidden" is on
let hidden = false;
const screen = new Writable({ write(text, encoding, done) { if (!hidden) process.stdout.write(text); done(); } });
const rl = createInterface({ input: process.stdin, output: screen, terminal: true });
const ask = (text, secret) => new Promise((resolve) => {
  rl.question(text, (answer) => { hidden = false; if (secret) console.log(); resolve(answer.trim()); });
  hidden = Boolean(secret);
});
rl.on('SIGINT', () => process.exit(1));

const user = (await ask('Gmail address: ')).toLowerCase();
const password = (await ask('App password (16 letters, nothing shows while you type): ', true)).replace(/\s/g, '');
rl.close();
if (!/^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(user) || !/^[A-Za-z0-9]{16}$/.test(password)) {
  console.log('This does not look right. An app password has 16 letters. Nothing was changed.');
  process.exit(1);
}

console.log('Trying to log in and send a test mail to', user, '...');
const host = process.env.MAIL_HOST || 'smtp.gmail.com';
const sender = nodemailer.createTransport({
  host, port: Number(process.env.MAIL_PORT) || 587, requireTLS: host !== '127.0.0.1', auth: { user, pass: password }
});
try {
  await sender.sendMail({ from: { name: 'ServoSphere', address: user }, to: user, subject: 'ServoSphere can send mail', text: 'It works. Alerts will come from this address.' });
} catch (err) {
  console.log('Gmail said no:', err.message, '\nNothing was changed.');
  process.exit(1);
}

// Replace the two lines in .env, keep the rest
const rest = readFileSync('.env', 'utf8').split('\n').filter((line) => !/^MAIL_(USER|PASSWORD)=/.test(line)).join('\n').trimEnd();
writeFileSync('.env.new', `${rest}\nMAIL_USER=${user}\nMAIL_PASSWORD=${password}\n`, { mode: 0o600 });
renameSync('.env.new', '.env');

// Restart the live app, so it uses the new account (the service starts it again)
if (process.cwd() === '/var/www/servosphere.dev/app') {
  process.kill(Number(execFileSync('systemctl', ['show', '-p', 'MainPID', '--value', 'servosphere']).toString()));
}
console.log('MAIL IS READY. The site is back in about 10 seconds.');
