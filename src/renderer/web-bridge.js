'use strict';

// In a browser there is no preload, so this builds window.urchin on fetch to the server.
// In Electron the preload has already set window.urchin, and this does nothing
(function () {
  if (window.urchin) return;

  // The interview running in this tab, so its turns and its end reach the right snapshot
  let currentInterview = null;

  // Stand-in for your auth module: one random id per browser, kept across visits.
  // Replace with the signed-in user, or drop it once the server reads your session
  const USER_KEY = 'urchin.userId';
  let userId = localStorage.getItem(USER_KEY);
  if (!userId) {
    userId = crypto.randomUUID();
    localStorage.setItem(USER_KEY, userId);
  }

  async function api (method, path, body) {
    const headers = { 'x-urchin-user': userId };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await fetch(`/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (err) {
      return { status: 503, body: { error: 'The server could not be reached', details: err.message } };
    }
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { error: text.slice(0, 400) };
    }
    return { status: response.status, body: parsed };
  }

  // Throws the server's error, with any details, the way main does
  async function call (method, path, body) {
    const { status, body: result } = await api(method, path, body);
    if (status >= 400) {
      const details = Array.isArray(result?.details) ? ` ${result.details.join('; ')}` : '';
      throw new Error(`${result?.error ?? `Server returned ${status}`}.${details}`);
    }
    return result;
  }

  async function endInterview () {
    const id = currentInterview;
    if (!id) return { ended: false };
    currentInterview = null;
    const { status, body } = await api('POST', `/interviews/${id}/end`);
    return { ended: status < 400, evaluating: Boolean(body?.evaluating), interview_id: id };
  }

  window.urchin = {
    info: async () => ({ platform: 'web' }),
    // The browser asks for the microphone itself when getUserMedia runs
    ensureMediaAccess: async (kind) => ({ ok: true, status: 'prompt', kind, platform: 'web' }),
    openMediaSettings: async () => false,

    beginInterview: async (databankId) => {
      await endInterview();
      const interview = await call('POST', '/interviews', { databank_id: databankId });
      currentInterview = interview.snapshot_id;
      return {
        subject_brief: interview.subject_brief ?? null,
        reading_minutes: interview.reading_minutes ?? null,
        conversation_minutes: interview.conversation_minutes ?? null
      };
    },
    createSession: async (sdp) => {
      if (!currentInterview) throw new Error('Start the interview before connecting');
      const { sdp: answer } = await call('POST', `/interviews/${currentInterview}/call`, { sdp });
      return answer;
    },
    // Electron writes the SDP to a log file; the browser console already shows it
    logSdp: async () => null,

    saveTurn: async (turn) => {
      if (!currentInterview) return { saved: false };
      await call('POST', `/interviews/${currentInterview}/turns`, turn);
      return { saved: true };
    },
    endInterview,

    databank: {
      request: (method, path, body) => api(String(method).toUpperCase(), path, body),
      access: async () => ({ role: 'member', memberCreate: [] })
    },
    openInterview: async () => {}
  };
})();
