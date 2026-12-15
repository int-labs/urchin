'use strict';

const $ = (id) => document.getElementById(id);

const el = {
  env: $('env'),
  lobby: $('lobby'),
  room: $('room'),

  micDevice: $('mic-device'),
  micTest: $('mic-test'),
  micStop: $('mic-stop'),
  micSettings: $('mic-settings'),
  micOut: $('mic-settings-out'),
  meter: $('meter-fill'),

  start: $('start'),
  startAudio: $('start-audio'),
  status: $('status'),
  databank: $('databank'),
  databankSummary: $('databank-summary'),
  databankProblems: $('databank-problems'),

  cam: $('cam'),
  camNote: $('cam-note'),
  orb: $('ai-orb'),
  aiState: $('ai-state'),
  meState: $('me-state'),
  roomStatus: $('room-status'),
  leave: $('leave'),

  transcript: $('transcript'),
  clear: $('clear'),

  netlost: $('netlost'),
  netlostSub: $('netlost-sub'),
  netlostEnd: $('netlost-end'),

  brief: $('brief'),
  briefClock: $('brief-clock'),
  briefLede: $('brief-lede'),
  briefText: $('brief-text'),
  briefStatus: $('brief-status'),
  briefLeave: $('brief-leave'),
  briefStart: $('brief-start'),
  roomClock: $('room-clock'),
  briefShow: $('brief-show'),
  briefOverlay: $('brief-overlay'),
  briefOverlayText: $('brief-overlay-text'),
  briefClose: $('brief-close')
};

// Chromium's WebRTC stack implements these. Asking is not the same as
// getting, so describeTrack() reads back what was actually applied.
const AUDIO_CONSTRAINTS = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  }
};

const VIDEO_CONSTRAINTS = {
  video: { width: { ideal: 1280 }, height: { ideal: 720 } }
};

// --- Device access ---

// One live stream per device. Asking for a second while the first is still
// open is what makes getUserMedia hang on some Windows audio drivers.
const liveStreams = { microphone: null, camera: null };

function releaseDevice (kind) {
  liveStreams[kind]?.getTracks().forEach((track) => track.stop());
  liveStreams[kind] = null;
}

// A held device can leave getUserMedia pending forever, so cap the wait.
function withTimeout (promise, ms, label) {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      `The ${label} did not respond within ${ms / 1000}s. ` +
      'It may be in use by another application.'
    )), ms);
  });
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer));
}

const DEVICE_TIMEOUT_MS = 10000;
const PERMISSION_TIMEOUT_MS = 5000;

async function openDevice (kind, constraints) {
  // Timestamped so a stall shows exactly which step never returned.
  const t0 = performance.now();
  const mark = (step) =>
    console.log(`[device:${kind}] ${step} @${Math.round(performance.now() - t0)}ms`);

  // Always start from a released device, never reuse an open stream.
  releaseDevice(kind);
  mark('previous stream released');

  const access = await withTimeout(
    window.urchin.ensureMediaAccess(kind),
    PERMISSION_TIMEOUT_MS,
    `${kind} permission check`
  );
  mark(`permission check returned "${access.status}"`);

  if (!access.ok) {
    const err = new Error(
      `${kind} access is ${access.status}. It has to be granted in the ` +
      'system settings before it can be used.'
    );
    err.kind = kind;
    err.needsSettings = access.platform === 'darwin';
    throw err;
  }

  mark('calling getUserMedia');
  const stream = await withTimeout(
    navigator.mediaDevices.getUserMedia(constraints),
    DEVICE_TIMEOUT_MS,
    kind
  );
  mark('stream acquired');

  liveStreams[kind] = stream;
  return stream;
}

// exact, not ideal: a missing device should fail loudly, not fall back to another mic
async function openMic () {
  const deviceId = el.micDevice.value;
  const audio = deviceId ? { ...AUDIO_CONSTRAINTS.audio, deviceId: { exact: deviceId } } : AUDIO_CONSTRAINTS.audio;
  try {
    return await openDevice('microphone', { audio });
  } catch (err) {
    if (err.name !== 'OverconstrainedError') throw err;
    // Chromium can throw this with an empty message, so give it one
    listMics();
    throw new Error('The chosen input device is no longer available. Pick another one and try again.');
  }
}
const openCamera = () => openDevice('camera', VIDEO_CONSTRAINTS);

// Labels stay empty until a permission for that kind has been granted,
// so a blank label is itself a signal.
async function logDevices (tag) {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const rows = devices
      .filter((d) => d.kind !== 'audiooutput')
      .map((d) => ({
        kind: d.kind,
        label: d.label || '(hidden until granted)',
        id: d.deviceId.slice(0, 16)
      }));
    console.log(`[devices:${tag}] ${rows.length} capture device(s)`);
    console.table(rows);
  } catch (err) {
    console.warn(`[devices:${tag}] enumerate failed:`, err.message);
  }
}

// --- Lobby: microphone diagnostics ---

let micStream = null;
let meterStop = null;

function describeTrack (track) {
  const s = track.getSettings();
  const flag = (name) => {
    const v = s[name];
    if (v === undefined) return `  ${name}: (not reported by this platform)`;
    return `  <span class="${v ? 'ok' : 'no'}">${v ? '✓' : '✗'} ${name}: ${v}</span>`;
  };

  return [
    `device: ${track.label || '(unnamed)'}`,
    '',
    'processing:',
    flag('echoCancellation'),
    flag('noiseSuppression'),
    flag('autoGainControl'),
    '',
    'format:',
    `  sampleRate: ${s.sampleRate ?? '—'}`,
    `  channelCount: ${s.channelCount ?? '—'}`,
    '',
    s.echoCancellation
      ? '<span class="ok">AEC is on. Speakers are safe.</span>'
      : '<span class="no">AEC is OFF. Use headphones or the model interrupts itself.</span>'
  ].join('\n');
}

// Drives a width-based level meter from the stream's peak amplitude.
function startMeter (stream, onLevel) {
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);

  const buf = new Uint8Array(analyser.frequencyBinCount);
  let raf;

  const tick = () => {
    analyser.getByteTimeDomainData(buf);
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
    onLevel(peak / 128);
    raf = requestAnimationFrame(tick);
  };
  tick();

  return () => {
    cancelAnimationFrame(raf);
    src.disconnect();
    ctx.close();
  };
}

el.micTest.addEventListener('click', async () => {
  el.micTest.disabled = true;
  el.micOut.textContent = 'Requesting…';
  try {
    micStream = await openMic();
    // Names only appear once a mic has been opened, so refresh the list
    listMics();
    el.micOut.innerHTML = describeTrack(micStream.getAudioTracks()[0]);
    meterStop = startMeter(micStream, (level) => {
      el.meter.style.width = Math.min(100, level * 140).toFixed(1) + '%';
    });
    el.micStop.disabled = false;
  } catch (err) {
    el.micOut.innerHTML = `<span class="no">${err.message}</span>`;
    el.micSettings.hidden = !err.needsSettings;
    el.micTest.disabled = false;
  }
});

el.micStop.addEventListener('click', () => {
  stopMeter();
  releaseDevice('microphone');
  micStream = null;
  el.micStop.disabled = true;
  el.micTest.disabled = false;
});

// Stops the animation only. The stream stays open for the session to reuse.
function stopMeter () {
  meterStop?.();
  meterStop = null;
  el.meter.style.width = '0%';
}

el.micSettings.addEventListener('click', () =>
  window.urchin.openMediaSettings('microphone'));

// --- Lobby: input device choice ---

const MIC_KEY = 'urchin.micDeviceId';

// "default" is skipped because the first option already means the system default
async function listMics () {
  let mics = [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default');
  } catch (err) {
    console.warn('[devices] enumerate failed:', err.message);
  }

  let wanted = el.micDevice.value;
  if (!wanted) {
    try { wanted = localStorage.getItem(MIC_KEY) || ''; } catch { /* storage blocked */ }
  }

  const options = mics.map((d, i) => new Option(d.label || `Microphone ${i + 1}`, d.deviceId));
  el.micDevice.replaceChildren(new Option('System default', ''), ...options);
  // An unplugged choice falls back to the default instead of failing the next call
  el.micDevice.value = mics.some((d) => d.deviceId === wanted) ? wanted : '';
}

el.micDevice.addEventListener('change', () => {
  try { localStorage.setItem(MIC_KEY, el.micDevice.value); } catch { /* storage blocked */ }
  // A running test restarts on the new device, so the meter shows the right one
  if (micStream) {
    el.micStop.click();
    el.micTest.click();
  }
});

navigator.mediaDevices.addEventListener('devicechange', listMics);
listMics();

// --- SDP diagnostics ---

function summariseSdp (sdp) {
  const lines = sdp.split(/\r?\n/);
  const starting = (prefix) => lines.filter((l) => l.startsWith(prefix));

  return {
    media: starting('m=')[0] ?? '(none)',
    codecs: starting('a=rtpmap:').map((l) => l.split(' ')[1]).join(', '),
    direction: ['a=sendrecv', 'a=sendonly', 'a=recvonly', 'a=inactive']
      .find((d) => lines.includes(d)) ?? '(unset)',
    candidates: starting('a=candidate:').length,
    bytes: sdp.length
  };
}

function printSdp (label, sdp) {
  console.groupCollapsed(`[sdp] ${label}`);
  console.log(sdp);
  console.groupEnd();
}

// Writes to logs/ even when answerSdp is null, so a failed handshake still
// leaves the offer behind as evidence.
async function logSdpExchange (offerSdp, answerSdp) {
  const summary = { offer: summariseSdp(offerSdp) };
  if (answerSdp) summary.answer = summariseSdp(answerSdp);
  console.table(summary);

  try {
    const file = await window.urchin.logSdp({
      offer: offerSdp,
      answer: answerSdp ?? null
    });
    console.log('[sdp] written to', file);
  } catch (err) {
    console.warn('[sdp] could not write log file:', err.message);
  }
}

// IPC rejections arrive as one long string with the API's JSON inside.
// Pull out the human sentence so the status line is readable.
function readableError (err) {
  const text = String(err?.message ?? err);
  const brace = text.indexOf('{');
  if (brace === -1) return text;

  try {
    const parsed = JSON.parse(text.slice(brace));
    return parsed?.error?.message ?? text;
  } catch {
    return text;
  }
}

// --- Network-loss overlay ---

// How long 'disconnected' may spin before we stop implying recovery.
// WebRTC can re-establish from 'disconnected'; it cannot from 'failed'.
const RECONNECT_GRACE_MS = 20000;
let stallTimer = null;

function showNetworkOverlay (terminal) {
  clearTimeout(stallTimer);
  stallTimer = null;

  el.netlost.hidden = false;
  el.netlost.classList.toggle('stalled', Boolean(terminal));

  if (terminal) {
    el.netlostSub.textContent =
      'The session could not be recovered. Everything up to this point is kept.';
    el.netlostEnd.hidden = false;
    return;
  }

  el.netlostSub.textContent = 'Reconnecting…';
  el.netlostEnd.hidden = true;
  // Bound the spinner. One that never resolves is worse than an error.
  stallTimer = setTimeout(() => showNetworkOverlay(true), RECONNECT_GRACE_MS);
}

function hideNetworkOverlay () {
  clearTimeout(stallTimer);
  stallTimer = null;
  el.netlost.hidden = true;
  el.netlost.classList.remove('stalled');
  el.netlostEnd.hidden = true;
}

// --- Status helpers ---

function setStatus (text, kind) {
  el.status.textContent = text;
  el.status.className = 'status' + (kind ? ' ' + kind : '');
}

function setRoomStatus (text, kind) {
  el.roomStatus.textContent = text;
  el.roomStatus.className = 'room-status' + (kind ? ' ' + kind : '');
}

function setAiState (text, kind) {
  el.aiState.textContent = text;
  el.aiState.className = 'tile-state' + (kind ? ' ' + kind : '');
  el.orb.classList.toggle('offline', kind === 'err');
}

function setMeState (text, kind) {
  el.meState.textContent = text;
  el.meState.className = 'tile-state' + (kind ? ' ' + kind : '');
}

// --- Timers ---

// Counts down against the wall clock, so a busy page can't make it drift.
// Returns a function that stops it
function countdown (ms, onTick, onDone) {
  const end = Date.now() + ms;
  const stop = () => clearInterval(timer);
  const tick = () => {
    const left = Math.max(0, end - Date.now());
    onTick(left);
    if (left === 0) { stop(); onDone(); }
  };
  const timer = setInterval(tick, 250);
  tick();
  return stop;
}

// m:ss, rounded up, so the clock reads 0:00 only when time is really up
function setClock (node, ms, lowBelowMs) {
  const s = Math.ceil(ms / 1000);
  node.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  node.classList.toggle('low', ms <= lowBelowMs);
}

// --- Transcript ---

const turns = new Map();

function writeTurn (id, who, text, append) {
  if (el.transcript.querySelector('em')) el.transcript.innerHTML = '';

  let node = turns.get(id);
  if (!node) {
    node = document.createElement('div');
    node.className = 'turn ' + who;
    node.innerHTML = `<span class="who">${who}</span><span class="body"></span>`;
    el.transcript.appendChild(node);
    turns.set(id, node);
  }
  const body = node.querySelector('.body');
  body.textContent = append ? body.textContent + text : text;
  el.transcript.scrollTop = el.transcript.scrollHeight;
}

// --- Saving the transcript ---

// Each message's place in the conversation, numbered as OpenAI adds it. A subject's
// transcript can arrive after the AI has started replying, so arrival order isn't enough
const order = new Map();
let nextSeq = 0;
const pendingSaves = new Set();

function seqOf (itemId) {
  if (!order.has(itemId)) order.set(itemId, nextSeq++);
  return order.get(itemId);
}

// Saves are tracked so ending the interview can wait for the last ones
function saveTurn (itemId, speaker, text) {
  if (!itemId || !text.trim()) return;
  const saving = window.urchin.saveTurn({ item_id: itemId, speaker, text, seq: seqOf(itemId) })
    .catch((err) => console.error('[transcript] save failed:', err))
    .finally(() => pendingSaves.delete(saving));
  pendingSaves.add(saving);
}

function resetTranscriptOrder () {
  order.clear();
  nextSeq = 0;
}

// The AI's own words, from a finished message item
const transcriptOf = (item) =>
  (item.content ?? []).map((part) => part.transcript ?? part.text ?? '').join(' ').trim();

function handleEvent (event) {
  const t = event.type || '';

  // A message joined the conversation: this fixes its place
  if (t === 'conversation.item.added' || t === 'conversation.item.created') {
    if (event.item?.type === 'message') seqOf(event.item.id);
    return;
  }

  if (t.endsWith('output_audio_transcript.delta')) {
    writeTurn(event.item_id || event.response_id, 'assistant', event.delta || '', true);
    return;
  }

  // The AI's message is complete, including when the subject cut it short
  if (t === 'conversation.item.done') {
    if (event.item?.role === 'assistant') saveTurn(event.item.id, 'ai', transcriptOf(event.item));
    return;
  }

  if (t === 'conversation.item.input_audio_transcription.failed') {
    console.warn('[transcript] could not transcribe a turn:', event.error);
    return;
  }

  if (t.includes('input_audio_transcription')) {
    const text = event.transcript ?? event.delta ?? '';
    if (text) {
      writeTurn(event.item_id || 'user-' + Date.now(), 'user', text, t.endsWith('delta'));
    }
    if (t.endsWith('.completed')) saveTurn(event.item_id, 'subject', event.transcript ?? '');
    return;
  }

  if (t === 'error') {
    setAiState('Error', 'err');
    setRoomStatus('Session error: ' + (event.error?.message || 'unknown'), 'err');
    return;
  }

  console.debug('[realtime]', t, event);
}

// --- Room view ---

let camStream = null;
let orbStop = null;

function enterRoom () {
  // The lobby meter is hidden now, so stop its animation frame loop.
  stopMeter();
  el.lobby.hidden = true;
  el.room.hidden = false;
}

function leaveRoom () {
  el.room.hidden = true;
  el.brief.hidden = true;
  el.briefOverlay.hidden = true;
  el.lobby.hidden = false;
}

// Camera failure is not fatal. The interview can run without a preview.
async function startCamera () {
  try {
    camStream = await openCamera();
    el.cam.srcObject = camStream;
    el.camNote.hidden = true;
    setMeState('Live', 'live');
  } catch (err) {
    console.warn('[camera] failed:', err.message);
    // Show what the OS does expose, so a missing device is distinguishable
    // from one that is present but held by another application.
    logDevices('after camera failure');
    setMeState('Camera unavailable', 'err');
    el.camNote.textContent = err.message;
    el.camNote.hidden = false;
  }
}

function stopCamera () {
  releaseDevice('camera');
  camStream = null;
  el.cam.srcObject = null;
  // Clear any note, so the next interview starts from a clean tile.
  el.camNote.hidden = true;
  setMeState('Camera off');
}

// The AI has no video, so its tile reacts to the remote audio level instead.
function startOrb (stream) {
  orbStop?.();
  orbStop = startMeter(stream, (level) => {
    el.orb.style.transform = `scale(${(1 + Math.min(level, 1) * 0.35).toFixed(3)})`;
  });
}

function stopOrb () {
  orbStop?.();
  orbStop = null;
  el.orb.style.transform = 'scale(1)';
}

// --- Realtime session ---

let pc = null;
let dc = null;
let sessionStream = null;
let audioEl = null;
let lastOffer = null;

// Both start buttons lock together, so one interview cannot start twice.
// They also wait for a databank that is ready to run.
let startAllowed = true;
// Assumed until main reports otherwise, so Start isn't held back while it answers
let keyLoaded = true;

function setStartEnabled (enabled) {
  startAllowed = enabled;
  const ready = enabled && keyLoaded && databankReady();
  el.start.disabled = !ready;
  el.startAudio.disabled = !ready;
  el.databank.disabled = !enabled || el.databank.options.length <= 1;
}

// What the begun interview shows the subject: its brief and timers. Never the instructions
let interview = null;
let stopReading = null;
let stopCall = null;

function stopClocks () {
  stopReading?.();
  stopCall?.();
  stopReading = null;
  stopCall = null;
  el.briefClock.hidden = true;
  el.roomClock.hidden = true;
}

// withCamera: false skips the camera request entirely.
async function startSession ({ withCamera }) {
  setStartEnabled(false);
  resetTranscriptOrder();
  setStatus('Requesting microphone…');

  // The mic is the one device the interview cannot run without. It's checked
  // first, so a broken one fails before any reading time or snapshot
  try {
    sessionStream = await openMic();
  } catch (err) {
    setStatus(err.message, 'err');
    el.micSettings.hidden = !err.needsSettings;
    setStartEnabled(true);
    return;
  }

  setStatus('Starting the interview…');
  try {
    interview = await window.urchin.beginInterview(chosen.databankId);
  } catch (err) {
    releaseDevice('microphone');
    sessionStream = null;
    setStatus(readableError(err), 'err');
    setStartEnabled(true);
    return;
  }

  if (!interview.subject_brief) return connectCall({ withCamera });
  // Not held while reading; it's opened again when the call starts
  releaseDevice('microphone');
  sessionStream = null;
  showBrief({ withCamera });
}

// The call isn't connected while the subject reads, so reading costs nothing on OpenAI
function showBrief ({ withCamera }) {
  stopMeter();
  el.lobby.hidden = true;
  el.brief.hidden = false;
  el.briefText.textContent = interview.subject_brief;
  el.briefStatus.textContent = '';
  el.briefStatus.className = 'status';
  el.briefStart.disabled = false;
  el.briefStart.onclick = () => connectCall({ withCamera });

  const minutes = interview.reading_minutes;
  el.briefLede.textContent = minutes
    ? `You have ${minutes} minute${minutes === 1 ? '' : 's'} to read this. The conversation starts when the time is up, or when you press Start.`
    : 'Read this, then press Start when you\'re ready.';
  el.briefClock.hidden = !minutes;
  if (minutes) {
    stopReading = countdown(minutes * 60000, (left) => setClock(el.briefClock, left, 60000),
      () => connectCall({ withCamera }));
  }
}

function setBriefStatus (text, kind) {
  el.briefStatus.textContent = text;
  el.briefStatus.className = 'status' + (kind ? ' ' + kind : '');
}

async function connectCall ({ withCamera }) {
  // Coming from the brief, the mic was released for the reading time
  if (!sessionStream) {
    stopReading?.();
    stopReading = null;
    el.briefStart.disabled = true;
    setBriefStatus('Requesting microphone…');
    try {
      sessionStream = await openMic();
    } catch (err) {
      setBriefStatus(err.message, 'err');
      el.briefStart.disabled = false;
      return;
    }
  }
  el.brief.hidden = true;
  el.briefClock.hidden = true;
  el.briefShow.hidden = !interview?.subject_brief;

  // The room opens on local devices alone, before any network call.
  // Audio calls drop the candidate tile, so only the interviewer shows.
  el.room.classList.toggle('audio-only', !withCamera);
  enterRoom();
  setAiState('Connecting…');
  setRoomStatus('Connecting to the interviewer…');
  if (withCamera) startCamera();

  try {
    pc = new RTCPeerConnection();

    // The remote track carries the interviewer's synthesised voice.
    audioEl = new Audio();
    audioEl.autoplay = true;
    pc.ontrack = (e) => {
      audioEl.srcObject = e.streams[0];
      startOrb(e.streams[0]);
    };

    for (const track of sessionStream.getAudioTracks()) {
      pc.addTrack(track, sessionStream);
    }

    // The data channel must exist before the offer is created.
    const channel = pc.createDataChannel('oai-events');
    dc = channel;
    dc.addEventListener('open', () => {
      setAiState('Live', 'live');
      setRoomStatus('Interview running.', 'live');
      // The conversation's time starts once the AI can hear and answer
      startCallClock();
    });
    dc.addEventListener('message', (e) => {
      try { handleEvent(JSON.parse(e.data)); } catch { /* non-JSON frame */ }
    });
    // 'close' fires after teardownPeer() has already set dc to null.
    // Only an unexpected close may change the label; ours keeps 'Unavailable'.
    dc.addEventListener('close', () => {
      if (dc === channel) setAiState('Disconnected', 'err');
    });

    pc.addEventListener('connectionstatechange', () => {
      if (!pc) return;
      switch (pc.connectionState) {
        case 'connected':
          hideNetworkOverlay();
          setRoomStatus('Interview running.', 'live');
          break;

        // ICE lost the path but may re-establish. The spinner is honest here.
        case 'disconnected':
          showNetworkOverlay(false);
          setRoomStatus('Connection interrupted.', 'err');
          break;

        // Not recoverable without a fresh handshake.
        case 'failed':
          showNetworkOverlay(true);
          setAiState('Disconnected', 'err');
          setRoomStatus('Connection failed.', 'err');
          break;
      }
    });

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    // Printed before the handshake so a rejected session still shows one.
    lastOffer = offer.sdp;
    printSdp('offer (this app)', offer.sdp);

    // Handshake goes through the main process, which holds the API key.
    const answerSdp = await window.urchin.createSession(offer.sdp);
    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

    printSdp('answer (OpenAI)', answerSdp);
    logSdpExchange(offer.sdp, answerSdp);
  } catch (err) {
    // The room stays open. Only the interviewer is unavailable.
    console.error('[session] handshake failed:', err);
    setAiState('Unavailable', 'err');
    setRoomStatus(readableError(err), 'err');
    if (lastOffer) logSdpExchange(lastOffer, null);
    teardownPeer();
  }
}

// Closes the peer connection only. Camera and room stay as they are.
function teardownPeer () {
  hideNetworkOverlay();
  stopOrb();
  dc?.close();
  pc?.close();
  dc = null;
  pc = null;
  releaseDevice('microphone');
  sessionStream = null;
  micStream = null;
  if (audioEl) { audioEl.srcObject = null; audioEl = null; }
}

// The cue comes this long before the end, or at 80% for a short conversation
const CUE_LEAD_MS = 2 * 60000;

// Neutral, so it suits an interviewer who leads or a character who follows
function closingCue (minutesLeft) {
  const left = minutesLeft === 1 ? 'About a minute of the session remains' : `About ${minutesLeft} minutes of the session remain`;
  return `${left}. Don't mention the time unless the other person does. ` +
    'If you are leading the conversation, start bringing it to a close. If they are leading, keep your replies short so they have room to wrap up.';
}

// A system message joins the conversation without making the AI reply;
// it's read with the next reply. Not saved to the transcript
function sendClosingCue (minutesLeft) {
  if (dc?.readyState !== 'open') return;
  dc.send(JSON.stringify({
    type: 'conversation.item.create',
    item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: closingCue(minutesLeft) }] }
  }));
}

function startCallClock () {
  const minutes = interview?.conversation_minutes;
  if (!minutes || stopCall) return;
  const total = minutes * 60000;
  const cueAt = Math.min(CUE_LEAD_MS, total * 0.2);
  let cued = false;
  el.roomClock.hidden = false;
  stopCall = countdown(total, (left) => {
    setClock(el.roomClock, left, cueAt);
    if (!cued && left <= cueAt) {
      cued = true;
      sendClosingCue(Math.max(1, Math.round(left / 60000)));
    }
  }, () => endInterview({ timeUp: true }));
}

async function endInterview ({ timeUp = false } = {}) {
  stopClocks();
  teardownPeer();
  stopCamera();
  leaveRoom();
  setStatus('Saving the transcript…');
  // The last turns may still be on their way to the server
  await Promise.allSettled([...pendingSaves]);
  let result = null;
  try {
    result = await window.urchin.endInterview();
  } catch (err) {
    console.error('[interview] end failed:', err);
  }
  resetTranscriptOrder();
  interview = null;
  setStartEnabled(true);
  const ended = timeUp ? 'Time is up. The interview has ended.' : 'Interview ended.';
  setStatus(result?.evaluating
    ? `${ended} The transcript is saved and being scored; see Interviews in the databank window.`
    : ended);
}

// Wrapped so the click event is never passed in as the options object.
el.start.addEventListener('click', () => startSession({ withCamera: true }));
el.startAudio.addEventListener('click', () => startSession({ withCamera: false }));
el.leave.addEventListener('click', () => endInterview());
el.netlostEnd.addEventListener('click', () => endInterview());
// Leaving during the reading time ends the interview; nothing was said, so nothing is scored
el.briefLeave.addEventListener('click', () => endInterview());

el.briefShow.addEventListener('click', () => {
  el.briefOverlayText.textContent = interview?.subject_brief ?? '';
  el.briefOverlay.hidden = false;
});
el.briefClose.addEventListener('click', () => { el.briefOverlay.hidden = true; });

el.clear.addEventListener('click', () => {
  turns.clear();
  el.transcript.innerHTML = '<em>Nothing yet.</em>';
});

// Report the environment on load. Without a key an interview can't begin, so Start stays off
window.urchin.info().then((info) => {
  el.env.textContent =
    `${info.platform} · ${info.model} · ${info.hasKey ? 'key loaded' : 'no API key'}`;
  keyLoaded = info.hasKey;
  if (!info.hasKey) {
    setStatus(`No OPENAI_API_KEY found in ${info.envFile}. Start the app from the folder that holds your .env.`, 'err');
  }
  setStartEnabled(startAllowed);
});

// --- Databank choice ---

// What the start buttons will run: the chosen databank and whether it can start
const chosen = { databankId: null, problems: null };

function databankReady () {
  return Boolean(chosen.databankId) && Array.isArray(chosen.problems) && chosen.problems.length === 0;
}

// Reads go through main, which applies the same role check as the databank window
async function databankGet (path) {
  const { status, body } = await window.urchin.databank.request('GET', path);
  if (status >= 400) throw new Error(body?.error ?? `Databank server returned ${status}`);
  return body;
}

const catalog = {};

async function loadDatabanks () {
  try {
    const [databanks, versions, personaVersions, personas, frameworks, objectives, scenarios] = await Promise.all([
      databankGet('/databanks'), databankGet('/databank-versions'), databankGet('/persona-versions'),
      databankGet('/personas'), databankGet('/library/scoring_framework'),
      databankGet('/library/role_objectives'), databankGet('/library/scenario')
    ]);
    Object.assign(catalog, { versions, personaVersions, personas, frameworks, objectives, scenarios });

    // Only databanks with a live version can start an interview
    const live = databanks.filter((d) => versions.some((v) => v.databank_id === d._id && v.status === 'published'));
    el.databank.replaceChildren(new Option(live.length ? 'Choose a databank…' : 'No databank is published yet', ''));
    for (const d of live) el.databank.append(new Option(d.name || 'Untitled databank', d._id));
  } catch (err) {
    el.databank.replaceChildren(new Option('Databank unavailable', ''));
    setStatus(err.message, 'err');
  }
  setStartEnabled(startAllowed);
}

// Built with textContent only: names come from the database, never trusted as HTML
function showSummary (rows) {
  el.databankSummary.replaceChildren();
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value || 'None';
    el.databankSummary.append(dt, dd);
  }
  el.databankSummary.hidden = rows.length === 0;
}

function showProblems (problems) {
  el.databankProblems.replaceChildren(...problems.map((p) => {
    const li = document.createElement('li');
    li.textContent = p;
    return li;
  }));
  el.databankProblems.hidden = problems.length === 0;
}

el.databank.addEventListener('change', async () => {
  const databankId = el.databank.value || null;
  Object.assign(chosen, { databankId, problems: null });
  showProblems([]);
  setStartEnabled(startAllowed);

  const version = catalog.versions?.find((v) => v.databank_id === databankId && v.status === 'published');
  if (!version) {
    showSummary([]);
    return;
  }

  const names = (list, ids, field) => (list ?? []).filter((x) => ids?.includes(x._id)).map((x) => x[field]).join(', ');
  const pv = catalog.personaVersions?.find((p) => p._id === version.persona_version_id);
  const persona = catalog.personas?.find((p) => p._id === pv?.persona_id);
  const framework = catalog.frameworks?.find((f) => f._id === version.scoring_framework_id);
  showSummary([
    ['Interviewer', [persona?.display_name, pv?.title].filter(Boolean).join(', ')],
    ['Voice', pv?.voice],
    ['Language', pv?.language],
    ['Role and objectives', names(catalog.objectives, version.role_objective_ids, 'role_objective')],
    ['Context entries', String(version.context_entry_ids?.length ?? 0)],
    ['Scenarios', names(catalog.scenarios, version.scenario_ids, 'title')],
    ['Scoring', framework?.category]
  ]);

  // The same check the server runs on start, so a broken databank is caught here
  try {
    const preview = await databankGet(`/databank-versions/${version._id}/prompt?for=interview`);
    if (chosen.databankId !== databankId) return;
    chosen.problems = preview.problems;
    showProblems(preview.problems);
  } catch (err) {
    chosen.problems = [err.message];
    showProblems(chosen.problems);
  }
  setStartEnabled(startAllowed);
});

// Locks the start buttons at once; they open when a ready databank is chosen
setStartEnabled(startAllowed);
loadDatabanks();
