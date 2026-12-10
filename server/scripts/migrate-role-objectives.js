'use strict';

// One-off migration: topics become role and objectives, versions gain a
// conversation flow, and rules gain an optional reason.
// Run from server/: node scripts/migrate-role-objectives.js
// URCHIN_DB picks the database, as it does for the server. Safe to run twice.

const { connect, getDb } = require('../src/db');

const objectIds = { bsonType: 'array', items: { bsonType: 'objectId' } };

const VALIDATORS = {
  role_objectives: {
    bsonType: 'object',
    required: ['role_objective'],
    properties: {
      role_objective: { bsonType: 'string' },
      position: { bsonType: 'int' }
    }
  },
  context_entry: {
    bsonType: 'object',
    required: ['content', 'role_objective_id'],
    properties: {
      role_objective_id: { bsonType: 'objectId' },
      question: { bsonType: ['string', 'null'] },
      content: { bsonType: ['string', 'null'] },
      position: { bsonType: 'int' }
    }
  },
  databank_version: {
    bsonType: 'object',
    required: ['databank_id', 'persona_version_id', 'status'],
    properties: {
      persona_version_id: { bsonType: 'objectId' },
      databank_id: { bsonType: 'objectId' },
      scoring_framework_id: { bsonType: 'objectId' },
      context_entry_ids: objectIds,
      scenario_ids: objectIds,
      role_objective_ids: objectIds,
      // In conversation order. The last step needs no exit_when
      flow: {
        bsonType: 'array',
        items: {
          bsonType: 'object',
          required: ['name', 'goal'],
          additionalProperties: false,
          properties: {
            name: { bsonType: 'string' },
            goal: { bsonType: 'string' },
            exit_when: { bsonType: ['string', 'null'] }
          }
        }
      },
      status: { bsonType: 'string', enum: ['draft', 'published', 'archived'] },
      content_hash: { bsonType: 'string' },
      published_at: { bsonType: 'date' },
      position: { bsonType: 'int' }
    }
  },
  rules: {
    bsonType: 'object',
    required: ['rule'],
    properties: {
      rule: { bsonType: 'string' },
      reason: { bsonType: ['string', 'null'] },
      position: { bsonType: 'int' }
    }
  }
};

// Renames a field on every document that still has the old name.
// Validation is bypassed because the old validator still requires the old name
async function renameField (db, collection, from, to) {
  const { modifiedCount } = await db.collection(collection).updateMany(
    { [from]: { $exists: true } },
    { $rename: { [from]: to } },
    { bypassDocumentValidation: true }
  );
  console.log(`${collection}: ${from} → ${to} on ${modifiedCount} document(s)`);
}

async function setValidator (db, collection) {
  await db.command({
    collMod: collection,
    validator: { $jsonSchema: VALIDATORS[collection] },
    validationLevel: 'moderate',
    validationAction: 'error'
  });
  console.log(`${collection}: validator updated`);
}

async function main () {
  const db = await connect();
  console.log(`Migrating ${db.databaseName}`);
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);

  if (names.includes('topics') && names.includes('role_objectives')) {
    throw new Error('Both topics and role_objectives exist. Resolve that by hand before migrating.');
  }
  if (names.includes('topics')) {
    await db.collection('topics').rename('role_objectives');
    console.log('topics renamed to role_objectives');
  }

  await renameField(db, 'role_objectives', 'topic_name', 'role_objective');
  await renameField(db, 'context_entry', 'topic_id', 'role_objective_id');
  await renameField(db, 'databank_version', 'topic_ids', 'role_objective_ids');

  for (const collection of Object.keys(VALIDATORS)) await setValidator(db, collection);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
