'use strict';

const { getDb } = require('../db');
const { HttpError } = require('../errors');
const { toId } = require('../resources');
const { versionedRouter } = require('./versioned');
const { loadParts, buildPrompt, hashPrompt, findPublishProblems } = require('../prompt');

// A databank (e.g. "Sales interview") owns databank_versions. Each version picks
// a persona version and selects items from the shared library by id.
const router = versionedRouter({
  parent: { collection: 'databank', path: 'databanks', label: 'Databank' },
  version: { collection: 'databank_version', path: 'databank-versions', parentField: 'databank_id' },
  // Every content field, so a draft made from a version keeps all of it
  copyFields: [
    'persona_version_id', 'scoring_framework_id',
    'context_entry_ids', 'scenario_ids', 'role_objective_ids', 'flow',
    'subject_brief', 'reading_minutes', 'conversation_minutes'
  ],
  onParentCreate: () => ({ created_at: new Date() }),

  findPublishProblems: async (version) => findPublishProblems(version, await loadParts(version)),

  // content_hash fingerprints the prompt as it stood at publish time.
  // Library edits after this change later prompts; interview snapshots record those
  onPublish: async (version) => ({
    content_hash: hashPrompt(buildPrompt(await loadParts(version))),
    published_at: new Date()
  })
});

// Preview of the exact instructions this version would send, for any status.
// Lists what would block publishing (or with ?for=interview, starting an interview).
router.get('/databank-versions/:id/prompt', async (req, res) => {
  const version = await getDb().collection('databank_version').findOne({ _id: toId(req.params.id) });
  if (!version) throw new HttpError(404, 'Version not found');

  const parts = await loadParts(version);
  const text = buildPrompt(parts);
  const forInterview = req.query.for === 'interview';
  res.json({
    status: version.status,
    text,
    hash: hashPrompt(text),
    problems: await findPublishProblems(version, parts, { starting: forInterview })
  });
});

module.exports = router;
