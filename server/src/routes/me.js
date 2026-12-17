'use strict';

// The signed-in user's own interviews and results, for the web client.
// Every query is filtered by the caller's user id, so nobody sees another user's

const express = require('express');
const { getDb } = require('../db');
const { HttpError } = require('../errors');
const { toId } = require('../resources');
const { userOf } = require('../identity');
const { detailOf } = require('../interview-view');

const router = express.Router();

function requireUser (req) {
  const user = userOf(req);
  if (!user) throw new HttpError(401, 'Sign in to see your results');
  return user;
}

// The user's interviews, newest first, with what the list shows
router.get('/me/interviews', async (req, res) => {
  const user = requireUser(req);
  const rows = await getDb().collection('interview_snapshot').aggregate([
    { $match: { user_id: user } },
    { $sort: { started_at: -1, _id: -1 } },
    { $limit: 200 },
    { $lookup: { from: 'databank_version', localField: 'databank_version_id', foreignField: '_id', as: 'version' } },
    { $lookup: { from: 'databank', localField: 'version.databank_id', foreignField: '_id', as: 'databank' } },
    { $lookup: { from: 'evaluation', localField: '_id', foreignField: 'snapshot_id', as: 'evaluation' } },
    {
      $project: {
        started_at: 1,
        conversation_started_at: 1,
        ended_at: 1,
        databank_name: { $first: '$databank.name' },
        // Only what the list shows, or null when there's no evaluation
        evaluation: {
          $let: {
            vars: { e: { $first: '$evaluation' } },
            in: { $cond: [{ $ifNull: ['$$e', false] }, { status: '$$e.status', total: '$$e.total', stage_reached: '$$e.stage_reached' }, null] }
          }
        }
      }
    }
  ]).toArray();
  res.json(rows);
});

// One of the user's interviews: what they read, what the AI was told, what was said and the score
router.get('/me/interviews/:id', async (req, res) => {
  const user = requireUser(req);
  const snapshot = await getDb().collection('interview_snapshot').findOne({ _id: toId(req.params.id), user_id: user });
  if (!snapshot) throw new HttpError(404, 'Interview not found');

  const detail = await detailOf(snapshot);
  const evaluation = detail.evaluation;
  res.json({
    _id: detail._id,
    databank_name: detail.databank_name,
    started_at: detail.started_at,
    conversation_started_at: detail.conversation_started_at ?? null,
    ended_at: detail.ended_at ?? null,
    reading_minutes: detail.reading_minutes ?? null,
    conversation_minutes: detail.conversation_minutes ?? null,
    subject_brief: detail.subject_brief ?? null,
    // The prompt is shown on purpose, so the user sees everything the AI was told
    instructions: detail.prompt_hash.text,
    stages: detail.stages,
    turns: detail.turns.map(({ _id, speaker, text, seq }) => ({ _id, speaker, text, seq })),
    evaluation: evaluation
      ? {
          status: evaluation.status,
          total: evaluation.total ?? null,
          stage_reached: evaluation.stage_reached ?? null,
          summary: evaluation.summary ?? null,
          scores: evaluation.scores ?? [],
          error: evaluation.error ?? null
        }
      : null
  });
});

module.exports = router;
