'use strict';

const { getDb } = require('./db');

// One entry per change to a persona or databank. Library wordings are not logged:
// each interview_snapshot keeps the exact prompt it ran on instead.
async function audit ({ entity, entityId, action, changedFields = [] }, session) {
  await getDb().collection('audit_log').insertOne({
    entity,
    entity_id: entityId,
    action,
    changed_fields: changedFields,
    // actor_id is left out until auth exists to say who made the change
    at: new Date()
  }, { session });
}

module.exports = { audit };
