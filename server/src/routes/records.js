'use strict';

const express = require('express');
const { getDb } = require('../db');
const { describeCollections } = require('../schema');

const router = express.Router();

// The UI's description of every collection: groups, labels and field types
router.get('/schema', async (req, res) => {
  res.json(await describeCollections());
});

// Read-only records, newest first. Capped, since both only ever grow
const LIMIT = 500;

router.get('/audit-log', async (req, res) => {
  res.json(await getDb().collection('audit_log').find().sort({ at: -1, _id: -1 }).limit(LIMIT).toArray());
});

router.get('/interview-snapshots', async (req, res) => {
  res.json(await getDb().collection('interview_snapshot').find().sort({ started_at: -1, _id: -1 }).limit(LIMIT).toArray());
});

module.exports = router;
