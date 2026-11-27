'use strict';

const { versionedRouter } = require('./versioned');

// A persona (identity, e.g. "Nadia") owns persona_versions holding her text.
// She can be shared across databanks, which point at one of her versions.
module.exports = versionedRouter({
  parent: { collection: 'persona', path: 'personas', label: 'Persona' },
  version: { collection: 'persona_version', path: 'persona-versions', parentField: 'persona_id' },
  copyFields: ['title', 'tone', 'speaking_style', 'opening', 'closing', 'language', 'voice']
});
