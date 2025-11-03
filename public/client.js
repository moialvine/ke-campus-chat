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

  // AV elements
  const localVideo = document.getElementById('localVideo');
  const remoteVideos = document.getElementById('remoteVideos');
  const startCamBtn = document.getElementById('startCamBtn');
  const startMicOnlyBtn = document.getElementById('startMicOnlyBtn');
  const toggleMicBtn = document.getElementById('toggleMicBtn');
  const toggleCamBtn = document.getElementById('toggleCamBtn');
  const endCallBtn = document.getElementById('endCallBtn');
  const callStatus = document.getElementById('callStatus');

  let peers = {}; // peerId -> RTCPeerConnection
  let streams = {}; // peerId -> MediaStream
  let localStream = null;
  let currentPresence = []; // latest presence list

  function setStatus(text) {
    if (callStatus) callStatus.textContent = text || '';
  }

  function emitMediaState() {
    const videoOn = !!(localStream && localStream.getVideoTracks()[0] && localStream.getVideoTracks()[0].enabled);
    const audioOn = !!(localStream && localStream.getAudioTracks()[0] && localStream.getAudioTracks()[0].enabled);
    socket.emit('media-state', { video: videoOn, audio: audioOn });
  }

  // Presence rendering (with Call buttons)
  socket.on('presence', (list) => {
    currentPresence = list;
    presenceList.innerHTML = '';
    list.forEach(({ id, name }) => {
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.textContent = name;
      li.appendChild(span);
      if (id !== socket.id) {
        const btn = document.createElement('button');
        btn.textContent = 'Call';
        btn.className = 'small';
        btn.addEventListener('click', () => startPeerWith(id));
        li.appendChild(btn);
      } else {
        const you = document.createElement('em');
        you.textContent = ' (you)';
        li.appendChild(you);
      }
      presenceList.appendChild(li);
    });

    // Clean up videos for peers no longer present
    const presentIds = new Set(list.map(p => p.id));
    Object.keys(peers).forEach(pid => {
      if (!presentIds.has(pid)) removePeer(pid);
    });
  });

  // Chat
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

  // WebRTC helpers
  function ensureVideoEl(peerId) {
    let el = document.getElementById(`remoteVideo-${peerId}`);
    if (!el) {
      const card = document.createElement('div');
      card.className = 'video-card';
      const label = document.createElement('div');
      label.className = 'label';
      label.textContent = 'Remote';
      el = document.createElement('video');
      el.autoplay = true; el.playsInline = true;
      el.id = `remoteVideo-${peerId}`;
      card.appendChild(label);
      card.appendChild(el);
      if (remoteVideos) remoteVideos.appendChild(card);
    }
    return el;
  }

  let iceConfig = null;
  async function getIceConfig() {
    if (iceConfig) return iceConfig;
    try {
      const res = await fetch('/ice-config');
      iceConfig = await res.json();
    } catch {
      iceConfig = { iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:global.stun.twilio.com:3478?transport=udp' }
      ]};
    }
    return iceConfig;
  }

  async function createPeerConnection(targetId) {
    const configuration = await getIceConfig();
    const pc = new RTCPeerConnection(configuration);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit('webrtc-ice-candidate', { targetId, candidate: event.candidate });
      }
    };
    pc.ontrack = (event) => {
      streams[targetId] = event.streams[0];
      const el = ensureVideoEl(targetId);
      el.srcObject = streams[targetId];
    };
    if (localStream) {
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
    }
    peers[targetId] = pc;
    return pc;
  }

  async function ensureLocalMedia() {
    if (localStream) return localStream;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      if (localVideo) localVideo.srcObject = localStream;
      emitMediaState();
      return localStream;
    } catch (e) {
      setStatus('Could not access camera/mic.');
      throw e;
    }
  }

  async function ensureAudioOnly() {
    if (localStream) return localStream;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (localVideo) localVideo.srcObject = new MediaStream();
      emitMediaState();
      return localStream;
    } catch (e) {
      setStatus('Could not access microphone.');
      throw e;
    }
  }

  async function startPeerWith(targetId) {
    try {
      await ensureLocalMedia();
      const pc = await createPeerConnection(targetId);
      socket.emit('call-user', { targetId });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('webrtc-offer', { targetId, sdp: offer });
      setStatus('Connecting...');
    } catch {}
  }

  // Incoming call
  socket.on('incoming-call', async ({ fromId, fromName }) => {
    // Auto-prepare to connect (no modal to ease mesh connections)
    await ensureLocalMedia();
    if (!peers[fromId]) await createPeerConnection(fromId);
  });

  // Offer/Answer exchange
  socket.on('webrtc-offer', async ({ fromId, sdp }) => {
    await ensureLocalMedia();
    const pc = peers[fromId] || await createPeerConnection(fromId);
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('webrtc-answer', { targetId: fromId, sdp: answer });
    setStatus('Connected');
  });

  socket.on('webrtc-answer', async ({ fromId, sdp }) => {
    const pc = peers[fromId];
    if (!pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    setStatus('Connected');
  });

  socket.on('webrtc-ice-candidate', async ({ fromId, candidate }) => {
    const pc = peers[fromId];
    if (!pc) return;
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {}
  });

  // UI controls
  if (startCamBtn) startCamBtn.addEventListener('click', async () => {
    await ensureLocalMedia();
    // Try to connect to all present peers
    currentPresence.filter(p => p.id !== socket.id).forEach(p => {
      if (!peers[p.id]) startPeerWith(p.id);
    });
  });
  if (startMicOnlyBtn) startMicOnlyBtn.addEventListener('click', async () => {
    await ensureAudioOnly();
    currentPresence.filter(p => p.id !== socket.id).forEach(p => {
      if (!peers[p.id]) startPeerWith(p.id);
    });
  });
  if (toggleMicBtn) toggleMicBtn.addEventListener('click', () => {
    if (!localStream) return;
    const track = localStream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    toggleMicBtn.textContent = track.enabled ? 'Mute Mic' : 'Unmute Mic';
    emitMediaState();
  });
  if (toggleCamBtn) toggleCamBtn.addEventListener('click', () => {
    if (!localStream) return;
    const track = localStream.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    toggleCamBtn.textContent = track.enabled ? 'Turn Camera Off' : 'Turn Camera On';
    emitMediaState();
  });
  if (endCallBtn) endCallBtn.addEventListener('click', () => {
    Object.entries(peers).forEach(([pid, pc]) => {
      try { pc.close(); } catch {}
    });
    peers = {};
    Object.keys(streams).forEach(pid => removePeer(pid));
    setStatus('Call ended');
  });

  function removePeer(peerId) {
    const el = document.getElementById(`remoteVideo-${peerId}`);
    if (el && el.parentElement) el.parentElement.remove();
    if (peers[peerId]) { try { peers[peerId].close(); } catch {} delete peers[peerId]; }
    delete streams[peerId];
  }

  // Reflect media state from others
  socket.on('media-state', ({ id, video, audio }) => {
    const badgeId = `media-badge-${id}`;
    let badge = document.getElementById(badgeId);
    if (!badge) {
      badge = document.createElement('div');
      badge.id = badgeId;
      badge.className = 'status';
      const card = document.getElementById(`remoteVideo-${id}`)?.parentElement;
      if (card) card.appendChild(badge);
    }
    badge.textContent = `${audio ? '🎤' : '🔇'} ${video ? '📹' : '🚫'}`;
  });
  socket.on('media-states', (states) => {
    Object.entries(states || {}).forEach(([id, st]) => {
      const evt = new CustomEvent('media-state');
      socket.emit('media-state', st); // ensure ours is sent too
      const badgeId = `media-badge-${id}`;
      let badge = document.getElementById(badgeId);
      if (!badge) {
        badge = document.createElement('div');
        badge.id = badgeId;
        badge.className = 'status';
        const card = document.getElementById(`remoteVideo-${id}`)?.parentElement;
        if (card) card.appendChild(badge);
      }
      badge.textContent = `${st.audio ? '🎤' : '🔇'} ${st.video ? '📹' : '🚫'}`;
    });
  });
})();
