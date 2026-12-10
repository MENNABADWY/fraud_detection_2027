const fs = require('fs');
const app = require('./app');
const config = require('./config');
const connectDB = require('./config/db');
const { recoverInterrupted } = require('./services/analysis.service');
const { recoverInterruptedEvaluations } = require('./services/evaluation.service');

(async () => {
  fs.mkdirSync(config.uploadDir, { recursive: true });
  await connectDB();
  await recoverInterrupted();
  await recoverInterruptedEvaluations();
  app.listen(config.port, () => console.log(`FraudGuard API on http://localhost:${config.port}`));
})().catch((e) => {
  console.error('Failed to start', e);
  process.exit(1);
});
