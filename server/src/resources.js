'use strict';

const { ObjectId } = require('mongodb');
const { HttpError } = require('./errors');

// From OpenAI's Realtime docs, checked 2026-11-27. Kept in code rather than a
// database enum, so a new voice is a one-line change here.
const VOICES = [
  'alloy', 'ash', 'ballad', 'coral', 'echo',
  'sage', 'shimmer', 'verse', 'marin', 'cedar'
];

// The shared library: edited in place, no drafts, no versions.
const LIBRARY = ['rules', 'role_objectives', 'context_entry', 'scenario', 'scoring_framework'];

// What a client may write, per collection. 'id' and 'ids' become ObjectIds;
// 'value' passes through for the collection's own validator to check.
const WRITABLE = {
  rules: { rule: 'value', reason: 'value', position: 'value' },
  role_objectives: { role_objective: 'value', position: 'value' },
  context_entry: {
    role_objective_id: 'id', question: 'value', content: 'value', position: 'value'
  },
  scenario: {
    title: 'value', situation: 'value', handling: 'value', position: 'value'
  },
  scoring_framework: {
    category: 'value',
    allowed_rules: 'ids',
    // The weights: [{ criterion, weight }]. Evaluator-only, see prompt.js
    scoring_framework: 'value',
    position: 'value'
  },

  persona: { display_name: 'value', position: 'value' },
  persona_version: {
    title: 'value', tone: 'value', speaking_style: 'value',
    opening: 'value', closing: 'value', language: 'value',
    voice: 'value', position: 'value'
  },

  databank: { name: 'value', position: 'value' },
  databank_version: {
    persona_version_id: 'id',
    scoring_framework_id: 'id',
    context_entry_ids: 'ids',
    scenario_ids: 'ids',
    role_objective_ids: 'ids',
    // The conversation flow: [{ name, goal, exit_when }], checked by the validator
    flow: 'value',
    // What the subject reads before the call, and the two timers. Never sent to the AI
    subject_brief: 'value',
    reading_minutes: 'value',
    conversation_minutes: 'value',
    position: 'value'
  }
};

const HEX_ID = /^[0-9a-f]{24}$/i;

// ObjectId.isValid() also accepts any 12-character string, such as "benefits1234",
// so ids are checked against the 24-character hex form instead.
function toId (value, field = 'id') {
  if (typeof value !== 'string' || !HEX_ID.test(value)) {
    throw new HttpError(400, `${field} must be a 24-character hex id`);
  }
  return new ObjectId(value);
}

// Builds the document to write from a request body. Any field not listed above,
// including server-owned ones like status or content_hash, is refused outright.
function pickWritable (collection, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }

  const spec = WRITABLE[collection];
  const doc = {};

  for (const [field, value] of Object.entries(body)) {
    const kind = spec[field];
    if (!kind) {
      throw new HttpError(400, `"${field}" is not a writable field of ${collection}`);
    }

    if (kind === 'id') {
      doc[field] = value === null ? null : toId(value, field);
    } else if (kind === 'ids') {
      if (!Array.isArray(value)) {
        throw new HttpError(400, `${field} must be an array of ids`);
      }
      doc[field] = value.map((v, i) => toId(v, `${field}[${i}]`));
    } else {
      doc[field] = value;
    }
  }

  if (collection === 'persona_version' && 'voice' in doc && !VOICES.includes(doc.voice)) {
    throw new HttpError(400, `voice must be one of: ${VOICES.join(', ')}`);
  }

  return doc;
}

module.exports = { VOICES, LIBRARY, WRITABLE, toId, pickWritable };
