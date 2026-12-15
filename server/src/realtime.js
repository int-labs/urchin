'use strict';

// The server's side of the voice call: it opens the call with OpenAI using its own key
// and can end it, so no client ever holds the key or decides how long a call runs.

const MODEL = process.env.URCHIN_MODEL || 'gpt-realtime-2.1';
const VOICE = process.env.URCHIN_VOICE || 'marin';
// A separate, cheaper model writes down what the subject says; the realtime model only hears audio
const TRANSCRIBE_MODEL = process.env.URCHIN_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe';
const API = 'https://api.openai.com/v1/realtime/calls';

function apiKey () {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY is not set for the server');
  return key;
}

// Sends the browser's SDP offer with the session settings. Returns OpenAI's SDP answer
// and the call's id, which OpenAI gives in the Location header
async function openCall ({ sdp, instructions, voice, language }) {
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

  const response = await fetch(API, {
    method: 'POST',
    // When real users exist, set OpenAI-Safety-Identifier here to a stable hashed user id
    headers: { Authorization: `Bearer ${apiKey()}` },
    body: form
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`OpenAI returned ${response.status}: ${body.slice(0, 400)}`);

  // The docs don't fix the header's format, so take its last path segment either way
  const location = response.headers.get('location') ?? '';
  const callId = location.split('/').filter(Boolean).pop() || null;
  return { sdp: body, callId };
}

// Ends a call from the server. Failures are logged, not thrown: the call may already be over
async function hangUp (callId) {
  if (!callId) return;
  try {
    const response = await fetch(`${API}/${encodeURIComponent(callId)}/hangup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey()}` }
    });
    if (!response.ok) console.error(`[call] hanging up ${callId}: OpenAI returned ${response.status}`);
  } catch (err) {
    console.error(`[call] hanging up ${callId}: ${err.message}`);
  }
}

module.exports = { openCall, hangUp, MODEL };
