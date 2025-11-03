(() => {
  const roomSlug = document.body.getAttribute('data-room');
  if (!roomSlug) return;
  const socket = io();

  socket.on('connect', () => {
    socket.emit('joinRoom', { roomSlug });
  });

  const presenceList = document.getElementById('presence-list');
  const messages = document.getElementById('messages');
  const form = document.getElementById('chat-form');
  const input = document.getElementById('message-input');

  socket.on('presence', (names) => {
    presenceList.innerHTML = '';
    names.forEach(n => {
      const li = document.createElement('li');
      li.textContent = n;
      presenceList.appendChild(li);
    });
  });

  socket.on('chatMessage', (msg) => {
    const li = document.createElement('li');
    const time = new Date(msg.ts).toLocaleTimeString();
    li.textContent = `[${time}] ${msg.user}: ${msg.text}`;
    messages.appendChild(li);
    messages.scrollTop = messages.scrollHeight;
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    socket.emit('chatMessage', { roomSlug, text });
    input.value = '';
  });
})();
