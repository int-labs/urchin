'use strict';

// Adds what an interview leaves behind: its transcript, one document per turn,
// and the observer's evaluation. Snapshots gain ended_at.
// Run from server/: node scripts/add-interview-records.js
// URCHIN_DB picks the database, as it does for the server. Safe to run twice.

const { connect, getDb } = require('../src/db');

const VALIDATORS = {
  interview_turn: {
    bsonType: 'object',
    required: ['snapshot_id', 'item_id', 'speaker', 'text', 'seq', 'at'],
    properties: {
      snapshot_id: { bsonType: 'objectId' },
      // OpenAI's conversation item id; saving the same turn twice updates it
      item_id: { bsonType: 'string' },
      speaker: { bsonType: 'string', enum: ['ai', 'subject'] },
      text: { bsonType: 'string' },
      seq: { bsonType: 'int' },
      at: { bsonType: 'date' }
    }
  },
  evaluation: {
    bsonType: 'object',
    required: ['snapshot_id', 'status', 'model', 'created_at'],
    properties: {
      snapshot_id: { bsonType: 'objectId' },
      status: { bsonType: 'string', enum: ['pending', 'done', 'failed'] },
      model: { bsonType: 'string' },
      scores: {
        bsonType: 'array',
        items: {
          bsonType: 'object',
          required: ['criterion', 'weight', 'score', 'enough_evidence', 'reasoning', 'evidence'],
          properties: {
            criterion: { bsonType: 'string' },
            weight: { bsonType: ['double', 'int'] },
            score: { bsonType: 'int', minimum: 1, maximum: 5 },
            enough_evidence: { bsonType: 'bool' },
            reasoning: { bsonType: 'string' },
            evidence: {
              bsonType: 'array',
              items: {
                bsonType: 'object',
                required: ['quote', 'found'],
                properties: { quote: { bsonType: 'string' }, found: { bsonType: 'bool' } }
              }
            }
          }
        }
      },
      total: { bsonType: ['double', 'int', 'null'] },
      stage_reached: { bsonType: ['string', 'null'] },
      summary: { bsonType: ['string', 'null'] },
      error: { bsonType: ['string', 'null'] },
      created_at: { bsonType: 'date' },
      finished_at: { bsonType: ['date', 'null'] }
    }
  },
  interview_snapshot: {
    bsonType: 'object',
    required: ['databank_version_id', 'prompt_hash', 'weights_snapshot', 'started_at'],
    properties: {
      databank_version_id: { bsonType: 'objectId' },
      prompt_hash: {
        bsonType: 'object',
        required: ['text', 'hash'],
        properties: { text: { bsonType: 'string' }, hash: { bsonType: 'string' } }
      },
      weights_snapshot: { bsonType: 'array', items: { bsonType: 'object' } },
      started_at: { bsonType: 'date' },
      ended_at: { bsonType: ['date', 'null'] }
    }
  }
};

async function main () {
  const db = await connect();
  console.log(`Adding interview records to ${db.databaseName}`);
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));

  for (const [name, schema] of Object.entries(VALIDATORS)) {
    const options = { validator: { $jsonSchema: schema }, validationLevel: 'moderate', validationAction: 'error' };
    if (existing.has(name)) {
      await db.command({ collMod: name, ...options });
      console.log(`${name}: validator updated`);
    } else {
      await db.createCollection(name, options);
      console.log(`${name}: created`);
    }
  }

  // One document per turn per interview, read back in conversation order
  await db.collection('interview_turn').createIndex({ snapshot_id: 1, item_id: 1 }, { unique: true });
  await db.collection('interview_turn').createIndex({ snapshot_id: 1, seq: 1 });
  // An interview has at most one evaluation; evaluating again replaces it
  await db.collection('evaluation').createIndex({ snapshot_id: 1 }, { unique: true });
  console.log('indexes ready');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
