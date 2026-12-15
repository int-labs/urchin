'use strict';

const path = require('node:path');
const { mkdir, writeFile } = require('node:fs/promises');
const {
  app, BrowserWindow, ipcMain, session, shell, systemPreferences
} = require('electron');

require('dotenv').config();

const databank = require('./databank-access');

// `npm run dev` passes --dev: the databank UI then comes from Vite's dev server
const DEV_UI_URL = process.argv.includes('--dev') ? 'http://localhost:5173' : null;

const MODEL = process.env.URCHIN_MODEL || 'gpt-realtime-2.1';
const VOICE = process.env.URCHIN_VOICE || 'marin';
// A separate, cheaper model writes down what the subject says; the realtime model only hears audio
const TRANSCRIBE_MODEL = process.env.URCHIN_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe';

// The interview running in the room, so its turns and its end reach the right snapshot.
// Main keeps it; the renderer never sees the id
let currentInterview = null;

// Asks the databank server to start the interview. It writes the snapshot and returns
// the published prompt, so the instructions never pass through the renderer.
async function startInterview (databankId) {
  if (typeof databankId !== 'string' || !/^[0-9a-f]{24}$/i.test(databankId)) {
    throw new Error('Choose a databank before starting');
  }
  const { status, body } = await databank.request({
    method: 'POST', path: '/interviews', body: { databank_id: databankId }
  });
  if (status >= 400) {
    const details = Array.isArray(body?.details) ? ` ${body.details.join('; ')}` : '';
    throw new Error(`${body?.error ?? `Databank server returned ${status}`}.${details}`);
  }
  return body;
}

// dotenv reads .env from the folder the app was started in, so name it in errors
const ENV_FILE = path.resolve('.env');

function requireApiKey () {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error(
      `OPENAI_API_KEY is not set. No key was found in ${ENV_FILE}. Start the app from the folder that holds your .env.`
    );
  }
  return apiKey;
}

// What the call will need once the subject has read the brief. Kept in main,
// so the instructions never reach the renderer
let pendingCall = null;

// Step one: writes the snapshot and returns only what the subject may see.
// The key is checked now, so nobody reads a brief for a call that can't start
async function beginInterview (databankId) {
  requireApiKey();
  await endInterview();
  const interview = await startInterview(databankId);
  currentInterview = interview.snapshot_id;
  pendingCall = {
    instructions: interview.instructions,
    voice: interview.voice,
    // Two-letter codes only: the transcription model's language hint is ISO-639-1
    language: /^[a-z]{2}$/.test(interview.language ?? '') ? interview.language : undefined
  };
  return {
    subject_brief: interview.subject_brief ?? null,
    reading_minutes: interview.reading_minutes ?? null,
    conversation_minutes: interview.conversation_minutes ?? null
  };
}

// Step two, standing in for the backend: forwards the renderer's SDP offer to OpenAI
// using the real key, so no credential ever reaches the renderer.
async function createSession (sdp) {
  const apiKey = requireApiKey();
  if (!currentInterview || !pendingCall) throw new Error('Start the interview before connecting');
  const { instructions, voice, language } = pendingCall;

  // Recorded before OpenAI is called, so the interview's length starts with the call
  const { status, body: connectBody } = await databank.request({
    method: 'POST', path: `/interviews/${currentInterview}/connect`
  });
  if (status >= 400) throw new Error(connectBody?.error ?? `Databank server returned ${status}`);

  const form = new FormData();
  form.set('sdp', sdp);
  form.set('session', JSON.stringify({
    type: 'realtime',
    model: MODEL,
    instructions,
    audio: {
      input: { transcription: { model: TRANSCRIBE_MODEL, ...(language && { language }) } },
      output: { voice: voice || VOICE }
    }
  }));

  const response = await fetch('https://api.openai.com/v1/realtime/calls', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`
      // When real users exist, set OpenAI-Safety-Identifier here to a stable
      // hashed recruiter id. It must be set server-side, never by the client.
    },
    body: form
  });

  const body = await response.text();
  if (!response.ok) {
    throw new Error(`OpenAI returned ${response.status}: ${body.slice(0, 400)}`);
  }
  return body; // raw SDP answer
}

// Saves one finished turn of the running interview. Goes through the role gate like any databank call
async function saveTurn (turn) {
  if (!currentInterview) return { saved: false };
  const { status, body } = await databank.request({
    method: 'POST', path: `/interviews/${currentInterview}/turns`, body: turn
  });
  if (status >= 400) throw new Error(body?.error ?? `Saving the turn failed (${status})`);
  return { saved: true };
}

// Ends the running interview, which starts the observer. Safe to call when none is running
async function endInterview () {
  const id = currentInterview;
  if (!id) return { ended: false };
  currentInterview = null;
  pendingCall = null;
  const { status, body } = await databank.request({ method: 'POST', path: `/interviews/${id}/end` });
  if (status >= 400) console.error(`[interview] ending ${id} failed: ${body?.error ?? status}`);
  return { ended: status < 400, evaluating: Boolean(body?.evaluating) };
}

// macOS and Windows both report status. Linux does not implement it.
function readAccessStatus (kind) {
  try {
    return systemPreferences.getMediaAccessStatus(kind);
  } catch {
    return 'unknown';
  }
}

// Checked before every request so an already-granted device is never
// re-prompted, and a denied one fails fast instead of hanging.
async function ensureMediaAccess (kind) {
  const platform = process.platform;
  const status = readAccessStatus(kind);
  console.log(`[permission] ${kind} reported as "${status}" on ${platform}`);

  if (status === 'granted' || status === 'unknown') {
    return { ok: true, status, kind, platform };
  }

  // Never recoverable in-app. The OS settings must change first.
  if (status === 'denied' || status === 'restricted') {
    return { ok: false, status, kind, platform };
  }

  // Status is not-determined. Only macOS can raise the system prompt;
  // elsewhere Chromium handles it when getUserMedia runs.
  if (platform !== 'darwin') {
    return { ok: true, status, kind, platform };
  }

  const granted = await systemPreferences.askForMediaAccess(kind);
  return {
    ok: granted,
    status: granted ? 'granted' : 'denied',
    kind,
    platform
  };
}

// The home window: the databank UI, built by Vite from src/databank/
function createDatabankWindow () {
  const win = new BrowserWindow({
    width: 1100,
    height: 820,
    backgroundColor: '#f8fafc',
    title: 'urchin',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (DEV_UI_URL) {
    win.loadURL(DEV_UI_URL);
  } else {
    win.loadFile(path.join(__dirname, '..', '..', 'out', 'databank', 'index.html'));
  }
}

// The interview room, in its own window so the databank stays open behind it.
// The databank is chosen in the room's lobby, just before the call starts.
let interviewWindow = null;

function openInterviewWindow () {
  if (interviewWindow && !interviewWindow.isDestroyed()) {
    interviewWindow.focus();
    return;
  }
  interviewWindow = new BrowserWindow({
    width: 1000,
    height: 820,
    backgroundColor: '#13151a',
    title: 'urchin interview',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  interviewWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Closing the window mid-call still ends the interview, so it gets evaluated
  interviewWindow.on('closed', () => {
    interviewWindow = null;
    void endInterview();
  });
}

app.whenReady().then(() => {
  // Asynchronous path: Chromium asks, we answer.
  session.defaultSession.setPermissionRequestHandler(
    (_contents, permission, callback) => {
      console.log(`[permission] request for "${permission}"`);
      callback(permission === 'media');
    }
  );

  // Synchronous path. Without this, Electron's default denies media for a
  // file:// page, and getUserMedia can sit unresolved instead of failing.
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => {
    console.log(`[permission] check for "${permission}"`);
    return permission === 'media';
  });

  ipcMain.handle('media:ensure', (_event, kind) => {
    if (kind !== 'microphone' && kind !== 'camera') {
      throw new Error(`Unsupported media kind: ${kind}`);
    }
    return ensureMediaAccess(kind);
  });

  // Camera and microphone are separate panes in System Settings.
  ipcMain.handle('media:openSettings', async (_event, kind) => {
    if (process.platform !== 'darwin') return false;
    const pane = kind === 'camera' ? 'Privacy_Camera' : 'Privacy_Microphone';
    await shell.openExternal(
      `x-apple.systempreferences:com.apple.preference.security?${pane}`
    );
    return true;
  });

  ipcMain.handle('interview:begin', (_event, databankId) => beginInterview(databankId));

  ipcMain.handle('session:create', (_event, sdp) => {
    if (typeof sdp !== 'string' || !sdp.trim()) {
      throw new Error('An SDP offer is required');
    }
    return createSession(sdp);
  });

  // Writes both SDP documents to logs/ so a session can be read afterwards.
  // logs/ is already covered by the *.log rule in .gitignore.
  ipcMain.handle('debug:logSdp', async (_event, pair) => {
    const dir = path.join(app.getAppPath(), 'logs');
    await mkdir(dir, { recursive: true });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `sdp-${stamp}.log`);

    // A null answer means the handshake was rejected. Keep the offer anyway.
    await writeFile(file, [
      '=== OFFER (this app) ===',
      pair.offer,
      '',
      '=== ANSWER (OpenAI) ===',
      pair.answer ?? '(none: handshake failed before an answer was returned)',
      ''
    ].join('\n'), 'utf8');

    return file;
  });

  ipcMain.handle('app:info', () => ({
    model: MODEL,
    voice: VOICE,
    hasKey: Boolean(process.env.OPENAI_API_KEY),
    envFile: ENV_FILE,
    platform: process.platform
  }));

  // The databank UI's only way to the server. Main checks the role first
  ipcMain.handle('databank:request', (_event, call) => databank.request(call ?? {}));
  ipcMain.handle('databank:access', () => databank.describeAccess());
  ipcMain.handle('interview:open', () => openInterviewWindow());
  ipcMain.handle('interview:turn', (_event, turn) => saveTurn(turn ?? {}));
  ipcMain.handle('interview:end', () => endInterview());

  createDatabankWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createDatabankWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
