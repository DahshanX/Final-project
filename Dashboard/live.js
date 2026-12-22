// Live connection to the server app (used by every page).
// Updates the status line. A page can set live.onReading and live.onConnect.
const live = { onReading: null, onConnect: null };

const STATUS_STYLE = { online: 'ok', warning: 'warning', offline: 'danger', unknown: 'offline' };

// Set one label in the status line
function setStatus(name, state) {
  const label = document.getElementById('status-' + name);
  label.textContent = state[0].toUpperCase() + state.slice(1);
  label.className = 'status ' + STATUS_STYLE[state];
}

function connectLive() {
  const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const socket = new WebSocket(scheme + location.host + '/ws');

  socket.onopen = () => {
    setStatus('server', 'online');
    if (live.onConnect) live.onConnect();
  };

  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.type === 'status') {
      for (const name in message.nodes) setStatus(name, message.nodes[name]);
    }
    if (message.type === 'reading') {
      document.getElementById('last-update').textContent =
        new Date(message.ts).toTimeString().slice(0, 8);
      if (live.onReading) live.onReading(message);
    }
  };

  // Connection lost: show it, then try again
  socket.onclose = () => {
    setStatus('server', 'offline');
    for (const name of ['gateway', 'sensor', 'motors']) setStatus(name, 'unknown');
    setTimeout(connectLive, 3000);
  };
}

// Start when the page is ready, without waiting for images (not when opened as a plain file)
if (location.host) document.addEventListener('DOMContentLoaded', connectLive);
