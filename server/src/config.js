'use strict';

const path = require('node:path');

// Shares the repo-root .env with the app until the backend gets its own.
// Variables already set in the environment win over the file.
require('dotenv').config({
  path: path.resolve(__dirname, '..', '..', '.env'),
  quiet: true
});

if (!process.env.MONGO_URI_LOCAL) {
  throw new Error('MONGO_URI_LOCAL is not set. Add it to the repo-root .env.');
}

module.exports = {
  MONGO_URI: process.env.MONGO_URI_LOCAL,
  // Named explicitly, so a wrong path in the URI can't select another database
  DB_NAME: process.env.URCHIN_DB || 'urchin_databank',
  PORT: Number(process.env.PORT) || 5000,
  // Loopback only: there is no auth yet, so nothing else on the network may connect
  HOST: '127.0.0.1'
};
