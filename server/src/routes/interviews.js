'use strict';

const express = require('express');
const { getDb } = require('../db');
const { HttpError } = require('../errors');
const { toId } = require('../resources');
const { loadParts, buildPrompt, hashPrompt, findPublishProblems } = require('../prompt');

const router = express.Router();

// Starts an interview on a databank's published version. The prompt is built here and
// recorded in interview_snapshot, so a client can never send instructions of its own.
router.post('/interviews', async (req, res) => {
  const databankId = toId(req.body?.databank_id, 'databank_id');
  const db = getDb();

  const version = await db.collection('databank_version').findOne({ databank_id: databankId, status: 'published' });
  if (!version) throw new HttpError(409, 'This databank has no published version');

  // The library may have changed since publishing: an entry emptied, a scenario deleted
  const parts = await loadParts(version);
  const problems = await findPublishProblems(version, parts, { requirePublishedPersona: false });
  if (problems.length) throw new HttpError(422, 'This databank can no longer start an interview', problems);

  const text = buildPrompt(parts);
  const hash = hashPrompt(text);

  // The evaluator's copy of the weights, as they stood when the interview began
  const framework = await db.collection('scoring_framework').findOne(
    { _id: version.scoring_framework_id },
    { projection: { scoring_framework: 1 } }
  );

  const snapshot = {
    databank_version_id: version._id,
    prompt_hash: { text, hash },
    weights_snapshot: framework.scoring_framework,
    started_at: new Date()
  };
  const { insertedId } = await db.collection('interview_snapshot').insertOne(snapshot);

  res.status(201).json({
    snapshot_id: insertedId,
    databank_version_id: version._id,
    instructions: text,
    voice: parts.personaVersion.voice ?? null,
    // false when library edits since publishing changed what the interviewer is told
    matches_published: hash === version.content_hash
  });
});

module.exports = router;
