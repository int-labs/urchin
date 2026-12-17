'use strict';

const path = require('node:path');
const express = require('express');
const { PORT, HOST, DB_NAME } = require('./config');
const { connect } = require('./db');
const { HttpError, errorHandler } = require('./errors');
const { startDeadlineSweep } = require('./lifecycle');

async function main () {
  await connect();

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // One line per request, so a QA pass can see exactly what the UI called
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      console.log(`${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - started}ms)`);
    });
    next();
  });

  app.get('/api/health', (req, res) => res.json({ ok: true, db: DB_NAME }));
  app.use('/api/library', require('./routes/library'));
  app.use('/api', require('./routes/personas'));
  app.use('/api', require('./routes/databanks'));
  app.use('/api', require('./routes/records'));
  app.use('/api', require('./routes/interviews'));
  app.use('/api', require('./routes/me'));

  // The interview room, for browsers: the built page Electron also loads (npm run build:web).
  // web-bridge.js stands in for the preload there
  app.use(express.static(path.resolve(__dirname, '..', '..', 'out', 'web')));

  app.use((req, res, next) => next(new HttpError(404, `No route for ${req.method} ${req.path}`)));
  app.use(errorHandler);

  // Express 5 passes a listen failure (such as the port being taken) to this callback
  app.listen(PORT, HOST, (err) => {
    if (err) {
      console.error(`Could not listen on ${HOST}:${PORT}: ${err.message}`);
      process.exit(1);
    }
    console.log(`urchin-server listening on http://${HOST}:${PORT} (database: ${DB_NAME})`);
    if (!process.env.OPENAI_API_KEY) console.warn('OPENAI_API_KEY is not set: interviews and scoring will fail');
    startDeadlineSweep();
  });
}

main().catch((err) => {
  console.error('Failed to start:', err.message);
  process.exit(1);
});
