'use strict';

// The navbar and the user's own results. Wrapped so its names can't clash with
// renderer.js, which shares the page's global scope; showResult is the one it exposes
(function () {
  const $ = (id) => document.getElementById(id);
  const ui = {
    navStart: $('nav-start'),
    navResults: $('nav-results'),
    lobby: $('lobby'),
    results: $('results'),
    list: $('results-list'),
    listStatus: $('results-status'),
    items: $('results-items'),
    result: $('result'),
    back: $('result-back'),
    title: $('result-title'),
    total: $('result-total'),
    meta: $('result-meta'),
    status: $('result-status'),
    body: $('result-body')
  };

  // Polls a result still being scored. Cleared whenever another view opens
  const POLL_MS = 3000;
  let pollTimer = null;
  function stopPolling () {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  async function get (path) {
    const { status, body } = await window.urchin.databank.request('GET', path);
    if (status >= 400) throw new Error(body?.error ?? `Server returned ${status}`);
    return body;
  }

  // Every text below comes from the database or the model, so it is set with textContent
  function node (tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function setStatus (target, text, kind) {
    target.textContent = text ?? '';
    target.className = 'status' + (kind ? ' ' + kind : '');
  }

  const when = (iso) => (iso ? new Date(iso).toLocaleString() : '');

  function minutesBetween (from, to) {
    if (!from || !to) return null;
    const mins = Math.round((new Date(to) - new Date(from)) / 60000);
    return mins < 1 ? 'under a minute' : `${mins} min`;
  }

  // ---- Views ----

  function showView (name) {
    stopPolling();
    ui.lobby.hidden = name !== 'start';
    ui.results.hidden = name !== 'results';
    ui.navStart.classList.toggle('active', name === 'start');
    ui.navResults.classList.toggle('active', name === 'results');
  }

  async function showList () {
    showView('results');
    ui.list.hidden = false;
    ui.result.hidden = true;
    ui.items.replaceChildren();
    setStatus(ui.listStatus, 'Loading…');
    try {
      const rows = await get('/me/interviews');
      setStatus(ui.listStatus, rows.length ? '' : 'No interviews yet. Start one, and its result appears here.');
      ui.items.replaceChildren(...rows.map(listItem));
    } catch (err) {
      setStatus(ui.listStatus, err.message, 'err');
    }
  }

  function listItem (row) {
    const li = node('li');
    const button = node('button', 'result-item');
    button.append(node('span', 'result-item-name', row.databank_name || 'Interview'));
    button.append(node('span', 'result-item-when', when(row.started_at)));
    button.append(node('span', 'result-item-score', scoreLabel(row)));
    button.addEventListener('click', () => showResult(row._id));
    li.append(button);
    return li;
  }

  function scoreLabel (row) {
    const e = row.evaluation;
    if (!e) return row.ended_at ? 'Not scored' : 'Not finished';
    if (e.status === 'pending') return 'Scoring…';
    if (e.status === 'failed') return 'Scoring failed';
    return e.total === null ? 'Scored' : `${e.total} / 5`;
  }

  async function showResult (id, { notice } = {}) {
    showView('results');
    ui.list.hidden = true;
    ui.result.hidden = false;
    ui.title.textContent = 'Your result';
    ui.total.hidden = true;
    ui.meta.textContent = '';
    ui.body.replaceChildren();
    setStatus(ui.status, notice ? `${notice} Loading the result…` : 'Loading…');
    await loadResult(id, notice);
  }

  async function loadResult (id, notice) {
    let detail;
    try {
      detail = await get(`/me/interviews/${id}`);
    } catch (err) {
      setStatus(ui.status, err.message, 'err');
      return;
    }
    // The user may have moved on while this was loading
    if (ui.result.hidden) return;
    renderResult(detail, notice);

    if (detail.evaluation?.status === 'pending') {
      pollTimer = setTimeout(() => loadResult(id, notice), POLL_MS);
    }
  }

  function renderResult (d, notice) {
    ui.title.textContent = d.databank_name || 'Your result';
    const length = minutesBetween(d.conversation_started_at ?? d.started_at, d.ended_at);
    ui.meta.textContent = [when(d.started_at), length && `${length} of conversation`].filter(Boolean).join(' · ');

    const e = d.evaluation;
    ui.total.hidden = !(e?.status === 'done' && e.total !== null);
    if (!ui.total.hidden) ui.total.textContent = `${e.total} / 5`;

    const prefix = notice ? `${notice} ` : '';
    if (!e) setStatus(ui.status, `${prefix}${d.ended_at ? 'Nothing you said was transcribed, so there is no score.' : 'This interview hasn\'t ended.'}`);
    else if (e.status === 'pending') setStatus(ui.status, `${prefix}Your answers are being scored. This takes about a minute, and the page fills in by itself.`, 'live');
    else if (e.status === 'failed') setStatus(ui.status, `Scoring failed: ${e.error ?? 'unknown error'}`, 'err');
    else setStatus(ui.status, notice ?? '');

    const parts = [];
    if (e?.status === 'done') parts.push(feedbackCard(d, e));
    parts.push(transcriptCard(d));
    if (d.subject_brief) parts.push(foldCard('Your brief', d.subject_brief));
    parts.push(foldCard('What the AI was told', d.instructions));
    ui.body.replaceChildren(...parts);
  }

  function feedbackCard (d, e) {
    const card = node('section', 'card result-card');
    card.append(node('h2', null, 'Feedback'));
    if (d.stages.length) {
      const stage = node('p', 'result-stage');
      stage.append(node('strong', null, 'Stage reached: '), document.createTextNode(e.stage_reached ?? 'None of the steps clearly'));
      stage.append(node('span', 'muted', ` (of ${d.stages.length}: ${d.stages.join(' → ')})`));
      card.append(stage);
    }
    if (e.summary) card.append(node('p', 'result-summary', e.summary));
    for (const s of e.scores) card.append(criterionBlock(s));
    return card;
  }

  function criterionBlock (s) {
    const block = node('div', 'criterion');
    const head = node('div', 'criterion-head');
    head.append(node('h3', null, s.criterion));
    if (!s.enough_evidence) head.append(node('span', 'pill warn', 'Little evidence'));
    head.append(node('span', 'criterion-score', `${s.score} / 5`));
    block.append(head);
    block.append(node('p', 'criterion-why', s.reasoning));
    const quotes = (s.evidence ?? []).filter((q) => q.found);
    if (quotes.length) {
      const ul = node('ul', 'quotes');
      for (const q of quotes) ul.append(node('li', null, `“${q.quote}”`));
      block.append(ul);
    }
    return block;
  }

  function transcriptCard (d) {
    const card = node('section', 'card result-card');
    card.append(node('h2', null, 'Transcript'));
    if (!d.turns.length) card.append(node('p', 'muted', 'Nothing was transcribed.'));
    const list = node('div', 'transcript result-transcript');
    for (const t of d.turns) {
      const turn = node('div', `turn ${t.speaker === 'subject' ? 'user' : 'assistant'}`);
      turn.append(node('span', 'who', t.speaker === 'subject' ? 'You' : 'AI'), document.createTextNode(t.text));
      list.append(turn);
    }
    card.append(list);
    return card;
  }

  // Long texts stay folded, so the feedback comes first
  function foldCard (title, text) {
    const card = node('details', 'card result-card fold');
    card.append(node('summary', null, title));
    card.append(node('div', 'brief-text', text));
    return card;
  }

  ui.navStart.addEventListener('click', () => showView('start'));
  ui.navResults.addEventListener('click', () => showList());
  ui.back.addEventListener('click', () => showList());

  window.showResult = showResult;
})();
