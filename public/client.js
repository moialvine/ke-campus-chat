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
  const remoteVideo = document.getElementById('remoteVideo');
  const startCamBtn = document.getElementById('startCamBtn');
  const toggleMicBtn = document.getElementById('toggleMicBtn');
  const toggleCamBtn = document.getElementById('toggleCamBtn');
  const endCallBtn = document.getElementById('endCallBtn');
  const callStatus = document.getElementById('callStatus');

  let peers = {};
  let pc = null;
  let localStream = null;
  let currentCallPeerId = null;

  function setStatus(text) {
    if (callStatus) callStatus.textContent = text || '';
  }

  // Presence rendering (with Call buttons)
  socket.on('presence', (list) => {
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
        btn.addEventListener('click', () => initiateCall(id));
        li.appendChild(btn);
      } else {
        const you = document.createElement('em');
        you.textContent = ' (you)';
        li.appendChild(you);
      }
      presenceList.appendChild(li);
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
  function createPeerConnection(targetId) {
    const configuration = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:global.stun.twilio.com:3478?transport=udp' }
      ]
    };
    pc = new RTCPeerConnection(configuration);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit('webrtc-ice-candidate', { targetId, candidate: event.candidate });
      }
    };
    pc.ontrack = (event) => {
      if (remoteVideo) remoteVideo.srcObject = event.streams[0];
    };
    if (localStream) {
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
    }
  }

  async function ensureLocalMedia() {
    if (localStream) return localStream;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      if (localVideo) localVideo.srcObject = localStream;
      return localStream;
    } catch (e) {
      setStatus('Could not access camera/mic.');
      throw e;
    }
  }

  async function initiateCall(targetId) {
    try {
      await ensureLocalMedia();
      createPeerConnection(targetId);
      currentCallPeerId = targetId;
      socket.emit('call-user', { targetId });
      // Create and send offer
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('webrtc-offer', { targetId, sdp: offer });
      setStatus('Calling...');
    } catch {}
  }

  // Incoming call
  socket.on('incoming-call', async ({ fromId, fromName }) => {
    const accept = confirm(`${fromName} is calling. Accept?`);
    if (!accept) return;
    await ensureLocalMedia();
    createPeerConnection(fromId);
    currentCallPeerId = fromId;
  });

  // Offer/Answer exchange
  socket.on('webrtc-offer', async ({ fromId, sdp }) => {
    if (!pc) {
      await ensureLocalMedia();
      createPeerConnection(fromId);
    }
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('webrtc-answer', { targetId: fromId, sdp: answer });
    setStatus('In call');
  });

  socket.on('webrtc-answer', async ({ fromId, sdp }) => {
    if (!pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    setStatus('In call');
  });

  socket.on('webrtc-ice-candidate', async ({ fromId, candidate }) => {
    if (!pc) return;
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {}
  });

  // UI controls
  if (startCamBtn) startCamBtn.addEventListener('click', async () => {
    await ensureLocalMedia();
  });
  if (toggleMicBtn) toggleMicBtn.addEventListener('click', () => {
    if (!localStream) return;
    const track = localStream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    toggleMicBtn.textContent = track.enabled ? 'Mute Mic' : 'Unmute Mic';
  });
  if (toggleCamBtn) toggleCamBtn.addEventListener('click', () => {
    if (!localStream) return;
    const track = localStream.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    toggleCamBtn.textContent = track.enabled ? 'Turn Camera Off' : 'Turn Camera On';
  });
  if (endCallBtn) endCallBtn.addEventListener('click', () => {
    if (pc) {
      pc.getSenders().forEach(s => s.track && s.track.stop());
      pc.close();
    }
    pc = null;
    currentCallPeerId = null;
    setStatus('Call ended');
    if (localVideo && localStream) localVideo.srcObject = localStream;
    // Do not stop local stream entirely; keep camera available
  });
})();
