'use strict';

// The observer: reads a finished interview's transcript and scores the subject
// against the criteria in the interview's weights_snapshot. It runs on the server,
// after the call, with a text model; the interviewer model never sees any of this.

const { getDb } = require('./db');

const MODEL = process.env.URCHIN_EVAL_MODEL || 'gpt-5.4-mini';
const SCALE = [1, 2, 3, 4, 5];

// Fixed for every databank, like the gap rule: what the observer is and how it scores.
// Neutral, so it suits an interview or a role-play; the case text says which it is
const INSTRUCTIONS = [
  'You are an observer assessing a recorded conversation between a human subject and an AI playing a character.',
  'You assess the SUBJECT only: the human, whose lines are marked "Subject:". The AI\'s lines are context for what the subject was responding to.',
  'Never assess or summarise the AI\'s character. Every score, reason and the summary are about what the subject did.',
  '',
  'You are given the AI\'s instructions, the subject\'s own brief if they had one, the steps of the conversation flow, the criteria, and the transcript.',
  'Both documents say "you": in the AI\'s instructions "you" is the AI\'s character; in the subject\'s brief "you" is the subject.',
  'The AI\'s instructions may contain things the subject was never told. Judge the subject on what they could reasonably know from their brief and the conversation, and on what they said and did.',
  '',
  'For each criterion:',
  '- Score 1 to 5. 1: clearly weak or counter-productive. 2: weak. 3: adequate. 4: strong. 5: exceptional and consistent.',
  '- Quote the subject\'s exact words as evidence, copied from the transcript. Do not paraphrase inside a quote. Give at most 4 quotes.',
  '- Set enough_evidence to false when the conversation gave too little to judge that criterion; still give your best score.',
  '- Explain the score in two to four sentences, pointing at the quotes.',
  '',
  'stage_reached is the furthest step of the conversation flow the AI clearly reached, using the step\'s name exactly, or null if there is no flow.',
  'Ignore the subject\'s accent, grammar and fluency; judge what they did. Transcription errors are possible: do not penalise words that look mis-heard.',
  'summary: three to five sentences on how the subject, the human, handled the conversation overall.'
].join('\n');

function responseSchema (criteria, stages) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['scores', 'stage_reached', 'summary'],
    properties: {
      scores: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['criterion', 'score', 'enough_evidence', 'reasoning', 'evidence'],
          properties: {
            criterion: { type: 'string', enum: criteria },
            score: { type: 'integer' },
            enough_evidence: { type: 'boolean' },
            reasoning: { type: 'string' },
            evidence: { type: 'array', items: { type: 'string' } }
          }
        }
      },
      // A flow-less version has no stages to name
      stage_reached: stages.length ? { type: ['string', 'null'], enum: [...stages, null] } : { type: 'null' },
      summary: { type: 'string' }
    }
  };
}

const speakerLabel = (speaker) => (speaker === 'ai' ? 'AI' : 'Subject');

function transcriptText (turns) {
  return turns.map((t) => `[${t.seq}] ${speakerLabel(t.speaker)}: ${t.text}`).join('\n');
}

// Quotes are checked against what the subject actually said, ignoring case and punctuation
const normalise = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// The model sometimes wraps a quote in its own quotation marks or brackets; the page adds its own
const unwrap = (quote) => quote.trim().replace(/^["'“”‘’[\]\s]+|["'“”‘’[\]\s]+$/g, '');

function checkQuotes (quotes, turns) {
  const said = normalise(turns.filter((t) => t.speaker === 'subject').map((t) => t.text).join(' '));
  return quotes.map(unwrap).map((quote) => ({ quote, found: normalise(quote).length > 0 && said.includes(normalise(quote)) }));
}

// The Responses API's text lives in output[] → message → content[] → output_text
function outputText (body) {
  for (const item of body.output ?? []) {
    if (item.type !== 'message') continue;
    for (const part of item.content ?? []) {
      if (part.type === 'refusal') throw new Error(`The model refused: ${part.refusal}`);
      if (part.type === 'output_text') return part.text;
    }
  }
  throw new Error('The model returned no text');
}

async function askModel ({ caseText, subjectBrief, stages, criteria, turns }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY is not set for the server');

  const input = [
    '# The AI\'s instructions ("you" is the AI\'s character, not the subject)',
    caseText,
    '',
    '# The subject\'s brief, read before the conversation ("you" is the subject)',
    subjectBrief ?? '(none)',
    '',
    '# Conversation flow steps',
    stages.length ? stages.map((s, i) => `${i + 1}. ${s}`).join('\n') : '(none)',
    '',
    '# Criteria',
    criteria.map((c) => `- ${c}`).join('\n'),
    '',
    '# Transcript',
    transcriptText(turns)
  ].join('\n');

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      instructions: INSTRUCTIONS,
      input,
      text: { format: { type: 'json_schema', name: 'evaluation', strict: true, schema: responseSchema(criteria, stages) } }
    })
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`OpenAI returned ${response.status}: ${body?.error?.message ?? 'no details'}`);
  return JSON.parse(outputText(body));
}

// Checks the model's answer and adds what code should decide: weights, quote checks, the total
function toScores (answer, weights, turns) {
  const scores = weights.map(({ criterion, weight }) => {
    const matches = answer.scores.filter((s) => s.criterion === criterion);
    if (matches.length !== 1) throw new Error(`Expected one score for "${criterion}", got ${matches.length}`);
    const [s] = matches;
    if (!SCALE.includes(s.score)) throw new Error(`Score for "${criterion}" is outside 1 to 5: ${s.score}`);
    return {
      criterion,
      weight,
      score: s.score,
      enough_evidence: s.enough_evidence,
      reasoning: s.reasoning,
      evidence: checkQuotes(s.evidence.slice(0, 4), turns)
    };
  });
  const weightSum = scores.reduce((sum, s) => sum + s.weight, 0);
  // Weighted mean on the same 1-to-5 scale, rounded to two places
  const total = weightSum > 0 ? Math.round((scores.reduce((sum, s) => sum + s.weight * s.score, 0) / weightSum) * 100) / 100 : null;
  return { scores, total };
}

// Runs the observer for one interview and stores the result, replacing any earlier one.
// Never throws: a failure is stored on the evaluation, so the page can show it
async function evaluate (snapshotId) {
  const db = getDb();
  const evaluations = db.collection('evaluation');
  await evaluations.updateOne(
    { snapshot_id: snapshotId },
    {
      $set: { status: 'pending', model: MODEL, created_at: new Date(), finished_at: null, error: null },
      $unset: { scores: '', total: '', stage_reached: '', summary: '' }
    },
    { upsert: true }
  );

  try {
    const snapshot = await db.collection('interview_snapshot').findOne({ _id: snapshotId });
    if (!snapshot) throw new Error('Interview not found');
    const version = await db.collection('databank_version').findOne({ _id: snapshot.databank_version_id }, { projection: { flow: 1 } });
    const turns = await db.collection('interview_turn').find({ snapshot_id: snapshotId }).sort({ seq: 1, at: 1 }).toArray();
    if (!turns.some((t) => t.speaker === 'subject')) throw new Error('The subject said nothing that was transcribed');

    const weights = snapshot.weights_snapshot.filter((w) => typeof w.criterion === 'string' && typeof w.weight === 'number');
    if (!weights.length) throw new Error('The interview\'s scoring framework has no criteria');
    const stages = (version?.flow ?? []).map((s) => s.name);

    const answer = await askModel({ caseText: snapshot.prompt_hash.text, subjectBrief: snapshot.subject_brief, stages, criteria: weights.map((w) => w.criterion), turns });
    const { scores, total } = toScores(answer, weights, turns);
    const stage = stages.includes(answer.stage_reached) ? answer.stage_reached : null;

    await evaluations.updateOne({ snapshot_id: snapshotId }, {
      $set: { status: 'done', scores, total, stage_reached: stage, summary: answer.summary, finished_at: new Date() }
    });
  } catch (err) {
    console.error(`[observer] ${snapshotId}: ${err.message}`);
    await evaluations.updateOne({ snapshot_id: snapshotId }, {
      $set: { status: 'failed', error: err.message, finished_at: new Date() }
    });
  }
}

module.exports = { evaluate, MODEL, INSTRUCTIONS, responseSchema, toScores, checkQuotes };
