// The frame around every page: title bar, status bar, option panel, menu and bottom navigation.
// The places of these parts follow the Siemens HMI Template Suite guide.

const PAGES = [
  { file: 'index.html',   name: 'Overview',     icon: 'home' },
  { file: 'history.html', name: '24 h history', icon: 'chart' },
  { file: 'arm.html',     name: 'Arm & camera', icon: 'arm' },
  { file: 'alarms.html',  name: 'Alarms',       icon: 'bell' },
  { file: 'system.html',  name: 'System',       icon: 'chip' }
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
  theme: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18',
  save: 'M12 4v11M7 11l5 5 5-5M4 20h16',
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
  document.dispatchEvent(new Event('theme'));
}

function switchFullScreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
}

// ---------- Build the frame ----------
const here = PAGES.find((page) => page.file === document.body.dataset.page);
const pageLinks = () => PAGES.map((page) =>
  `<a href="${page.file}"${page === here ? ' aria-current="page"' : ''}>${icon(page.icon)}<span>${page.name}</span></a>`).join('');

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
        <span>User<b>Viewer</b></span></div>
      <div class="stop-zone">
        <span>No arm control yet</span>
        <button class="stop" disabled title="Works once the arm is linked. Use the power switch.">STOP</button>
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

  <!-- Main menu -->
  <dialog class="menu" id="menu" aria-label="Menu">
    <div class="menu-head"><b>Menu</b>
      <button class="icon-button" id="menu-close" aria-label="Close menu">${icon('close')}</button></div>
    <nav aria-label="Menu pages">${pageLinks()}</nav>
    <h2>Options</h2>
    <div id="menu-options"></div>
  </dialog>`);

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
}
addOption('theme', 'Light or dark', switchTheme);
addOption('full', 'Full screen', switchFullScreen);

// Open and close the menu (a click outside closes it too)
byId('menu-open').onclick = () => byId('menu').showModal();
byId('menu-close').onclick = () => byId('menu').close();
byId('menu').onclick = (event) => { if (event.target === byId('menu')) byId('menu').close(); };

// ---------- Notification ----------
let hideTimer;
function notify(level, text) {
  const box = byId('notification');
  if (level === 'warning' && !box.hidden && box.classList.contains('alarm')) return;   // an alarm stays on top
  box.className = 'notification ' + level;
  box.innerHTML = `${icon('bell')}<p>${text}</p><a href="alarms.html">Open alarms</a>
    <button class="icon-button" aria-label="Close message">${icon('close')}</button>`;
  box.querySelector('button').onclick = () => { box.hidden = true; };
  box.hidden = false;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { box.hidden = true; }, 8000);
}

// ---------- Clock ----------
const timeText = (ms) => new Date(ms).toTimeString().slice(0, 8);
const dateText = (ms) => new Date(ms).toLocaleDateString('en-GB');
function showClock() { byId('clock').textContent = dateText(Date.now()) + ' ' + timeText(Date.now()); }
showClock();
setInterval(showClock, 1000);
