// The frame around every page: title bar, status bar, option panel, menu and bottom navigation.
// The places of these parts follow the Siemens HMI Template Suite guide.

// "only" = needs this permission
const PAGES = [
  { file: 'index.html',   name: 'Overview',     icon: 'home' },
  { file: 'history.html', name: 'History',      icon: 'chart' },
  { file: 'arm.html',     name: 'Arm & camera', icon: 'arm' },
  { file: 'alarms.html',  name: 'Alarms',       icon: 'bell' },
  { file: 'system.html',  name: 'System',       icon: 'chip' },
  { file: 'users.html',   name: 'Accounts',     icon: 'user', only: 'users.manage' },
  // These open from the tabs on the Alarms page
  { file: 'log.html',     name: 'Alert log',      under: 'alarms.html' },
  { file: 'tickets.html', name: 'Repair tickets', under: 'alarms.html' }
];

// ---------- Icons ----------
const ICONS = {
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  chart: 'M4 4v16h16M7 15l4-5 3 3 5-7',
  arm: 'M4 20h8M8 20v-5M8 15l3-8 7 2M18 9v4M16 16v-3h4v3M8 15h.01M11 7h.01',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
  power: 'M12 3v9M7 6.5a8 8 0 1 0 10 0',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-5 3-7 8-7s8 2 8 7',
  full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  up: 'M12 20V5M6 11l6-6 6 6',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  save: 'M12 4v11M7 11l5 5 5-5M4 20h16',
  key: 'M14 10a4 4 0 1 0-4 4l1.5-1.5H14V15h2.5v2.5H20V14zM8 8h.01',
  out: 'M10 4H5v16h5M14 8l4 4-4 4M18 12H9',
  camera: 'M3 7h12v10H3zM15 11l6-3v8l-6-3'
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

// ---------- Small helpers ----------
const byId = (id) => document.getElementById(id);

// Only touch the page when something changed, so focus and selected text are kept
const drawn = new Map();
function setHtml(id, html) {
  if (drawn.get(id) === html) return;
  drawn.set(id, html);
  byId(id).innerHTML = html;
}

// Saved in this browser only
const store = {
  get(name, fallback) {
    try { return JSON.parse(localStorage.getItem(name)) ?? fallback; } catch { return fallback; }
  },
  set(name, value) {
    try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* storage is blocked */ }
  }
};

// ---------- Light / dark ----------
const setTheme = (theme) => { document.documentElement.dataset.theme = theme; };
setTheme(store.get('theme', 'light'));

function switchTheme() {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  store.set('theme', theme);
  setTheme(theme);
  showThemeIcon();
  document.dispatchEvent(new Event('theme'));
}

function switchFullScreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
}

// ---------- Build the frame ----------
const here = PAGES.find((page) => page.file === document.body.dataset.page);
const pageLinks = () => PAGES.filter((page) => !page.under).map((page) =>
  `<a href="${page.file}"${page.only ? ` hidden data-only="${page.only}"` : ''}${page === here || page.file === here.under ? ' aria-current="page"' : ''}>${icon(page.icon)}<span>${page.name}</span></a>`).join('');

document.querySelector('main').insertAdjacentHTML('beforebegin', `
  <header>
    <!-- Title bar: click the title to go to the overview -->
    <div class="title-bar">
      <a class="home" href="index.html" title="Go to the overview">${icon('home')}</a>
      <h1><a href="index.html">ServoSphere</a> <span>${here.name}</span></h1>
      <button class="icon-button" id="menu-open" aria-label="Open menu" aria-haspopup="dialog">${icon('menu')}</button>
    </div>

    <!-- Status bar: state, alarms, arm, user, STOP, time -->
    <div class="status-bar" id="status-bar">
      <a class="state" href="index.html"><i class="state-icon" id="state-icon">${icon('power')}</i>
        <span>State<b id="state-text">Connecting</b></span></a>
      <a class="state" href="alarms.html"><i class="state-icon" id="alarm-icon">${icon('bell')}</i>
        <span>Alarms<b id="alarm-text">None</b></span></a>
      <a class="state optional" href="arm.html"><i class="state-icon" id="arm-icon">${icon('arm')}</i>
        <span>Arm<b id="arm-text">No data</b></span></a>
      <div class="state optional hide-tablet"><i class="state-icon">${icon('user')}</i>
        <span id="user-type">User<b id="user-name">–</b></span></div>
      <div class="stop-zone">
        <span id="stop-info"></span>
        <button class="stop" id="stop" disabled>STOP</button>
      </div>
      <div class="state clock"><span>Date and time<b id="clock"></b></span></div>
    </div>
  </header>`);

document.querySelector('main').insertAdjacentHTML('afterend', `
  <!-- Option panel: extra actions -->
  <aside class="option-panel" id="option-panel" aria-label="Options"></aside>

  <!-- Bottom navigation -->
  <nav class="sub-nav" aria-label="Pages">${pageLinks()}</nav>

  <!-- Notification: covers the bottom navigation for a few seconds -->
  <div class="notification" id="notification" role="status" hidden></div>

  <!-- Pop-ups: new alerts and tickets -->
  <div class="popups" id="popups" role="alert"></div>

  <!-- Phones: back to the top of a long page -->
  <button class="to-top" id="to-top" aria-label="Back to the top" hidden>${icon('up')}</button>

  <!-- Main menu -->
  <dialog class="menu" id="menu" aria-label="Menu">
    <div class="menu-head"><b>Menu</b>
      <button class="icon-button" id="menu-close" aria-label="Close menu">${icon('close')}</button></div>
    <nav aria-label="Menu pages">${pageLinks()}</nav>
    <h2>Your account</h2>
    <p class="menu-user" id="menu-user"></p>
    <div class="menu-list">
      <button id="change-password">${icon('key')}<span>Change password</span></button>
      <button id="alert-mails">${icon('mail')}<span>Alert emails</span></button>
      <button id="log-out">${icon('out')}<span>Log out</span></button>
    </div>
    <h2>Options</h2>
    <div class="menu-list" id="menu-options"></div>
  </dialog>

  <!-- Form window, used for every edit -->
  <dialog class="form" id="form" aria-labelledby="form-title"></dialog>`);

// Each option gets an icon in the panel and a text button in the menu
function addOption(iconName, label, action) {
  const small = document.createElement('button');
  small.className = 'icon-button';
  small.title = label;
  small.setAttribute('aria-label', label);
  small.innerHTML = icon(iconName);
  const big = document.createElement('button');
  big.innerHTML = icon(iconName) + `<span>${label}</span>`;
  small.onclick = action;
  big.onclick = () => { byId('menu').close(); action(); };
  byId('option-panel').append(small);
  byId('menu-options').append(big);
  return [small, big];
}
const themeButtons = addOption('moon', 'Dark mode', switchTheme);
addOption('full', 'Full screen', switchFullScreen);

// Moon = go dark, sun = go light
function showThemeIcon() {
  const [name, label] = document.documentElement.dataset.theme === 'dark' ? ['sun', 'Light mode'] : ['moon', 'Dark mode'];
  const [small, big] = themeButtons;
  small.title = label;
  small.setAttribute('aria-label', label);
  small.innerHTML = icon(name);
  big.innerHTML = icon(name) + `<span>${label}</span>`;
}
showThemeIcon();

// ---------- Phones ----------
// The height you can really see, without the address bar and the keyboard
const screenView = window.visualViewport;
if (screenView) {
  const measure = () => {
    if (screenView.scale < 1.01) document.documentElement.style.setProperty('--seen', screenView.height + 'px');   // not while zoomed in
  };
  measure();
  screenView.addEventListener('resize', measure);
}

byId('to-top').onclick = () => scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
addEventListener('scroll', () => { byId('to-top').hidden = scrollY < 300; }, { passive: true });

// ---------- Menu ----------
// Open and close the menu (a click outside closes it too)
byId('menu-open').onclick = () => byId('menu').showModal();
byId('menu-close').onclick = () => byId('menu').close();
byId('menu').onclick = (event) => { if (event.target === byId('menu')) byId('menu').close(); };

// ---------- Notification ----------
let hideTimer;
// level: ok, warning or alarm
function notify(level, text, link = '') {
  const box = byId('notification');
  if (level !== 'alarm' && !box.hidden && box.classList.contains('alarm')) return;   // an alarm stays on top
  box.className = 'notification ' + level;
  box.innerHTML = `${icon('bell')}<p>${text}</p>${link}
    <button class="icon-button" aria-label="Close message">${icon('close')}</button>`;
  box.querySelector('button').onclick = () => { box.hidden = true; };
  box.hidden = false;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { box.hidden = true; }, 8000);
}

// ---------- Pop-ups ----------
// A red one stays until you close it, a yellow one goes after 12 seconds
// Closed ones stay closed on the next pages too, unless it gets worse (until the tab is closed)
const closedPopups = new Set();
try { for (const key of JSON.parse(sessionStorage.getItem('closed')) ?? []) closedPopups.add(key); } catch { /* none */ }

function popup({ id, level, title, text = '', buttons = '' }) {
  const key = id + level;
  if (closedPopups.has(key)) return;
  document.querySelector(`[data-popup="${id}"]`)?.remove();
  const card = document.createElement('div');
  card.className = 'popup ' + level;
  card.dataset.popup = id;
  card.innerHTML = `${icon('bell')}<div><b>${title}</b><p>${text}</p><div class="buttons">${buttons}</div></div>
    <button class="icon-button" aria-label="Close">${icon('close')}</button>`;
  const close = () => {
    card.remove();
    closedPopups.add(key);
    try { sessionStorage.setItem('closed', JSON.stringify([...closedPopups].slice(-100))); } catch { /* storage is blocked */ }
  };
  card.onclick = (event) => { if (event.target.closest('a, .icon-button')) close(); };
  byId('popups').prepend(card);
  while (byId('popups').children.length > 3) byId('popups').lastChild.remove();
  if (level !== 'alarm') setTimeout(close, 12_000);
}

// ---------- Tabs of the Alarms pages ----------
if (here.file === 'alarms.html' || here.under === 'alarms.html') {
  document.querySelector('main').insertAdjacentHTML('afterbegin', `<nav class="tabs" aria-label="Alarms">${
    [['alarms.html', 'Alerts now'], ['log.html', 'Alert log'], ['tickets.html', 'Repair tickets']].map(([file, name]) =>
      `<a href="${file}"${file === here.file ? ' aria-current="page"' : ''}>${name}</a>`).join('')}</nav>`);
}

// ---------- Dates ----------
const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
// "2026-12-24", some days ago
function dayText(daysAgo = 0) {
  const day = new Date();
  day.setDate(day.getDate() - daysAgo);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

// A time for a date-and-time field: "2026-12-24T14:30"
const fieldTime = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

// ---------- Form window ----------
// fields: { name, label, type, value, hint, options }  type: text, long, number, password, select, check, checks, datetime-local
// save(values) sends them; an error is shown in the window
function openForm({ title, text = '', fields = [], button = 'Save', save }) {
  const box = byId('form');
  const input = ({ name, label, type = 'text', value = '', options = {} }) => {
    if (type === 'select') {
      return `<select name="${name}">${Object.entries(options).map(([key, option]) =>
        `<option value="${key}"${key === value ? ' selected' : ''}>${esc(option)}</option>`).join('')}</select>`;
    }
    if (type === 'long') return `<textarea name="${name}" rows="3">${esc(value)}</textarea>`;
    const extra = type === 'number' ? ' step="any"' : type === 'password' ? ` autocomplete="${name === 'next' ? 'new-password' : 'current-password'}"` : ' autocomplete="off"';
    return `<input name="${name}" type="${type}" value="${esc(value ?? '')}"${extra}>`;
  };
  const row = (field) => {
    if (field.type === 'check') return `<label class="tick"><input type="checkbox" name="${field.name}"${field.value ? ' checked' : ''}> ${field.label}</label>`;
    if (field.type === 'checks') {
      return `<fieldset data-field="${field.name}"><legend>${field.label}</legend>${Object.entries(field.options).map(([key, option]) =>
        `<label class="tick"><input type="checkbox" name="${field.name}" value="${key}"${field.value.includes(key) ? ' checked' : ''}> ${option}</label>`).join('')}</fieldset>`;
    }
    return `<label class="field${field.half ? ' half' : ''}">${field.label}${input(field)}${field.hint ? `<small>${field.hint}</small>` : ''}</label>`;
  };

  box.innerHTML = `<form><h2 id="form-title">${title}</h2>
    <div class="form-body" tabindex="-1">${text ? `<p class="note">${text}</p>` : ''}
      <div class="fields">${fields.map(row).join('')}</div></div>
    <p class="form-error" role="alert"></p>
    <div class="buttons"><button class="button">${button}</button>
      <button class="pick" type="button" id="form-cancel">${save ? 'Cancel' : 'Close'}</button></div></form>`;
  const form = box.querySelector('form');
  if (!save) form.querySelector('.button').hidden = true;
  byId('form-cancel').onclick = () => box.close();

  form.onsubmit = async (event) => {
    event.preventDefault();
    const values = {};
    for (const { name, type } of fields) {
      const item = form.elements[name];
      values[name] = type === 'check' ? item.checked
        : type === 'checks' ? [...form.querySelectorAll(`[name="${name}"]:checked`)].map((box) => box.value)
        : type === 'number' ? (item.value === '' ? null : Number(item.value)) : item.value;
    }
    const submit = form.querySelector('.button');
    submit.disabled = true;
    try {
      const done = await save(values);
      if (done !== 'keep open') box.close();
    } catch (err) {
      box.querySelector('.form-error').textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  };
  if (!box.open) box.showModal();
  // Computers start in the first field. Phones don't, or the keyboard would cover the form.
  if (matchMedia('(pointer: fine)').matches) form.querySelector('.fields input, .fields select, .fields textarea, .button:not([hidden]), #form-cancel').focus();
  return form;
}

// ---------- Clock ----------
const timeText = (ms) => new Date(ms).toTimeString().slice(0, 8);
const dateText = (ms) => new Date(ms).toLocaleDateString('en-GB');
function showClock() { byId('clock').textContent = dateText(Date.now()) + ' ' + timeText(Date.now()); }
showClock();
setInterval(showClock, 1000);
