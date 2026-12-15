'use strict';

// How an interview ends: by the client, or by the server once its conversation time is up.
// The server's clock decides, so a client can't run a call longer than the databank allows.

const { getDb } = require('./db');
const { evaluate } = require('./observer');
const { hangUp } = require('./realtime');

// The client ends the call itself at the deadline. The server waits a little longer,
// and still takes turns whose transcripts arrive just after
const HANG_UP_AFTER_MS = 10 * 1000;
const TURNS_UNTIL_MS = 60 * 1000;
const SWEEP_EVERY_MS = 5 * 1000;

// When the conversation must end, or null if this interview has no time limit
function deadlineOf (snapshot) {
  if (!snapshot.conversation_minutes || !snapshot.conversation_started_at) return null;
  return new Date(snapshot.conversation_started_at.getTime() + snapshot.conversation_minutes * 60000);
}

function pastDeadline (snapshot, graceMs = 0, now = Date.now()) {
  const deadline = deadlineOf(snapshot);
  return Boolean(deadline) && now > deadline.getTime() + graceMs;
}

// Marks the interview ended, hangs up its call and starts the observer without waiting.
// An interview where nothing was said gets no evaluation
async function finishInterview (snapshot) {
  const db = getDb();
  if (!snapshot.ended_at) {
    await db.collection('interview_snapshot').updateOne(
      { _id: snapshot._id, ended_at: null },
      { $set: { ended_at: new Date() } }
    );
  }
  void hangUp(snapshot.call_id);
  const said = await db.collection('interview_turn').countDocuments({ snapshot_id: snapshot._id, speaker: 'subject' });
  const already = await db.collection('evaluation').countDocuments({ snapshot_id: snapshot._id });
  const evaluating = said > 0 && already === 0;
  if (evaluating) void evaluate(snapshot._id);
  return { evaluating };
}

// Ends every running interview whose time is up. Runs on a timer, so it also
// catches interviews left running when the server restarted
async function sweep () {
  const now = Date.now();
  const running = await getDb().collection('interview_snapshot').find(
    { ended_at: null, conversation_started_at: { $ne: null }, conversation_minutes: { $ne: null } },
    { projection: { conversation_started_at: 1, conversation_minutes: 1, call_id: 1, ended_at: 1 } }
  ).toArray();
  for (const snapshot of running) {
    if (!pastDeadline(snapshot, HANG_UP_AFTER_MS, now)) continue;
    console.log(`[interview] ${snapshot._id} reached its time limit; ending it`);
    await finishInterview(snapshot);
  }
}

function startDeadlineSweep () {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await sweep();
    } catch (err) {
      console.error(`[interview] deadline sweep failed: ${err.message}`);
    } finally {
      busy = false;
    }
  }, SWEEP_EVERY_MS);
  timer.unref();
}

module.exports = { deadlineOf, pastDeadline, finishInterview, startDeadlineSweep, TURNS_UNTIL_MS };
