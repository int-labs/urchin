'use strict';

const express = require('express');
const { getDb } = require('../db');
const { HttpError } = require('../errors');
const { toId } = require('../resources');
const { loadParts, buildPrompt, hashPrompt, findPublishProblems } = require('../prompt');
const { evaluate } = require('../observer');
const { openCall, hangUp } = require('../realtime');
const { pastDeadline, finishInterview, TURNS_UNTIL_MS } = require('../lifecycle');

const router = express.Router();

// Starts an interview on a databank's published version. The prompt is built here and
// recorded in interview_snapshot, so a client can never send instructions of its own.
router.post('/interviews', async (req, res) => {
  const databankId = toId(req.body?.databank_id, 'databank_id');
  // Checked now, so nobody reads a brief for a call that can't start
  if (!process.env.OPENAI_API_KEY) throw new HttpError(503, 'OPENAI_API_KEY is not set for the server');
  const db = getDb();

  const version = await db.collection('databank_version').findOne({ databank_id: databankId, status: 'published' });
  if (!version) throw new HttpError(409, 'This databank has no published version');

  // The library may have changed since publishing: an entry emptied, a scenario deleted
  const parts = await loadParts(version);
  const problems = await findPublishProblems(version, parts, { starting: true });
  if (problems.length) throw new HttpError(422, 'This databank can no longer start an interview', problems);

  const text = buildPrompt(parts);
  const hash = hashPrompt(text);

  // The evaluator's copy of the weights, as they stood when the interview began
  const framework = await db.collection('scoring_framework').findOne(
    { _id: version.scoring_framework_id },
    { projection: { scoring_framework: 1 } }
  );

  // What the subject reads first, frozen like the prompt. Blank counts as none
  const brief = {
    subject_brief: version.subject_brief?.trim() ? version.subject_brief : null,
    reading_minutes: version.reading_minutes ?? null,
    conversation_minutes: version.conversation_minutes ?? null
  };

  const snapshot = {
    databank_version_id: version._id,
    prompt_hash: { text, hash },
    weights_snapshot: framework.scoring_framework,
    ...brief,
    started_at: new Date()
  };
  const { insertedId } = await db.collection('interview_snapshot').insertOne(snapshot);

  res.status(201).json({
    snapshot_id: insertedId,
    databank_version_id: version._id,
    instructions: text,
    voice: parts.personaVersion.voice ?? null,
    // The transcription model is told the language, which makes it more accurate
    language: parts.personaVersion.language ?? null,
    ...brief,
    // false when library edits since publishing changed what the interviewer is told
    matches_published: hash === version.content_hash
  });
});

async function findSnapshot (id) {
  const snapshot = await getDb().collection('interview_snapshot').findOne({ _id: toId(id) });
  if (!snapshot) throw new HttpError(404, 'Interview not found');
  return snapshot;
}

// One finished turn. Saving the same item again replaces its text, so a retry is harmless
router.post('/interviews/:id/turns', async (req, res) => {
  const snapshot = await findSnapshot(req.params.id);
  if (pastDeadline(snapshot, TURNS_UNTIL_MS)) throw new HttpError(409, 'This interview\'s time is up');
  const { item_id: itemId, speaker, text, seq } = req.body ?? {};
  if (typeof itemId !== 'string' || !itemId) throw new HttpError(400, 'item_id is required');
  if (!['ai', 'subject'].includes(speaker)) throw new HttpError(400, 'speaker must be "ai" or "subject"');
  if (typeof text !== 'string') throw new HttpError(400, 'text must be a string');
  if (!Number.isInteger(seq) || seq < 0) throw new HttpError(400, 'seq must be a whole number');

  await getDb().collection('interview_turn').updateOne(
    { snapshot_id: snapshot._id, item_id: itemId },
    { $set: { speaker, text, seq }, $setOnInsert: { at: new Date() } },
    { upsert: true }
  );
  res.status(204).end();
});

// Opens the voice call with OpenAI, after any reading time. The server sends the prompt
// it froze at start, so the client passes only its SDP offer and gets the answer back
router.post('/interviews/:id/call', async (req, res) => {
  const snapshot = await findSnapshot(req.params.id);
  const sdp = req.body?.sdp;
  if (typeof sdp !== 'string' || !sdp.trim()) throw new HttpError(400, 'sdp is required');
  if (snapshot.ended_at) throw new HttpError(409, 'This interview has already ended');
  if (pastDeadline(snapshot)) throw new HttpError(409, 'This interview\'s time is up');

  const db = getDb();
  const version = await db.collection('databank_version').findOne(
    { _id: snapshot.databank_version_id }, { projection: { persona_version_id: 1 } }
  );
  const persona = version?.persona_version_id
    ? await db.collection('persona_version').findOne({ _id: version.persona_version_id }, { projection: { voice: 1, language: 1 } })
    : null;

  // Recorded before OpenAI is called, so the interview's length starts with the call.
  // A second call keeps the first one's start time
  if (!snapshot.conversation_started_at) {
    await db.collection('interview_snapshot').updateOne(
      { _id: snapshot._id, conversation_started_at: null },
      { $set: { conversation_started_at: new Date() } }
    );
  }

  let answer;
  try {
    answer = await openCall({
      sdp,
      instructions: snapshot.prompt_hash.text,
      voice: persona?.voice ?? null,
      // Two-letter codes only: the transcription model's language hint is ISO-639-1
      language: /^[a-z]{2}$/.test(persona?.language ?? '') ? persona.language : undefined
    });
  } catch (err) {
    throw new HttpError(502, err.message);
  }

  // One call per interview: a new call replaces the old one, which is hung up
  await db.collection('interview_snapshot').updateOne({ _id: snapshot._id }, { $set: { call_id: answer.callId } });
  if (snapshot.call_id && snapshot.call_id !== answer.callId) void hangUp(snapshot.call_id);
  res.json({ sdp: answer.sdp });
});

// Ends the interview from the client: marks it ended, hangs up the call and starts the observer
router.post('/interviews/:id/end', async (req, res) => {
  const snapshot = await findSnapshot(req.params.id);
  res.json(await finishInterview(snapshot));
});

// Runs the observer again, replacing the earlier result
router.post('/interviews/:id/evaluate', async (req, res) => {
  const snapshot = await findSnapshot(req.params.id);
  void evaluate(snapshot._id);
  res.status(202).json({ evaluating: true });
});

// Every interview, newest first, with what the list needs: databank, turn count and score
router.get('/interviews', async (req, res) => {
  const rows = await getDb().collection('interview_snapshot').aggregate([
    { $sort: { started_at: -1, _id: -1 } },
    { $limit: 500 },
    { $lookup: { from: 'databank_version', localField: 'databank_version_id', foreignField: '_id', as: 'version' } },
    { $lookup: { from: 'databank', localField: 'version.databank_id', foreignField: '_id', as: 'databank' } },
    { $lookup: { from: 'interview_turn', localField: '_id', foreignField: 'snapshot_id', as: 'turns', pipeline: [{ $project: { _id: 1 } }] } },
    { $lookup: { from: 'evaluation', localField: '_id', foreignField: 'snapshot_id', as: 'evaluation' } },
    {
      $project: {
        started_at: 1,
        conversation_started_at: 1,
        ended_at: 1,
        databank_version_id: 1,
        databank_name: { $first: '$databank.name' },
        turn_count: { $size: '$turns' },
        evaluation: { $first: '$evaluation' }
      }
    },
    { $project: { 'evaluation.scores': 0, 'evaluation.summary': 0 } }
  ]).toArray();
  res.json(rows);
});

// One interview: the snapshot, its transcript in order and the evaluation
router.get('/interviews/:id', async (req, res) => {
  const snapshot = await findSnapshot(req.params.id);
  const db = getDb();
  const version = await db.collection('databank_version').findOne({ _id: snapshot.databank_version_id }, { projection: { databank_id: 1, flow: 1 } });
  const databank = version ? await db.collection('databank').findOne({ _id: version.databank_id }, { projection: { name: 1 } }) : null;
  const turns = await db.collection('interview_turn').find({ snapshot_id: snapshot._id }).sort({ seq: 1, at: 1 }).toArray();
  const evaluation = await db.collection('evaluation').findOne({ snapshot_id: snapshot._id });
  res.json({
    ...snapshot,
    databank_name: databank?.name ?? null,
    stages: (version?.flow ?? []).map((s) => s.name),
    turns,
    evaluation
  });
});

module.exports = router;
