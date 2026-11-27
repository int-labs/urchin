'use strict';

const { MongoClient } = require('mongodb');
const { MONGO_URI, DB_NAME } = require('./config');

const client = new MongoClient(MONGO_URI);
let db = null;

async function connect () {
  await client.connect();
  db = client.db(DB_NAME);
  return db;
}

function getDb () {
  if (!db) throw new Error('Database is not connected yet');
  return db;
}

// Runs fn inside one transaction: every write in it lands, or none do.
// The result is captured here rather than taken from withTransaction's return.
async function inTransaction (fn) {
  const session = client.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      result = await fn(session);
    });
  } finally {
    await session.endSession();
  }
  return result;
}

// New items go to the end of their list unless the client chose a position.
async function nextPosition (collection, filter = {}) {
  const [last] = await collection
    .find(filter, { projection: { position: 1 } })
    .sort({ position: -1 })
    .limit(1)
    .toArray();
  return Number.isInteger(last?.position) ? last.position + 1 : 0;
}

module.exports = { connect, getDb, inTransaction, nextPosition };
