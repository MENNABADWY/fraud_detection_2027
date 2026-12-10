const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const swaggerUi = require('swagger-ui-express');
const config = require('./config');
const { applyRateLimits } = require('./middleware/rateLimit');
const { notFound, errorHandler } = require('./middleware/error');

const app = express();
if (config.trustProxy !== false) app.set('trust proxy', config.trustProxy);

// API docs first: Swagger UI needs inline scripts, which helmet's default CSP would block
app.get('/api/openapi.json', (req, res) => res.json(require('./docs/openapi')));
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(require('./docs/openapi'), { customSiteTitle: 'FraudGuard AI API' }));

app.use(helmet());
app.use(cors({ origin: config.corsOrigin }));
app.use(express.json({ limit: '1mb' }));
if (config.env !== 'test') app.use(morgan('dev'));
applyRateLimits(app, config.rateLimit);

app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));
app.use('/api/datasets', require('./routes/datasets.routes'));
app.use('/api/analyses', require('./routes/analyses.routes'));
app.use('/api/dashboard', require('./routes/dashboard.routes'));
app.use('/api/evaluations', require('./routes/evaluations.routes'));
app.use('/api/performance', require('./routes/performance.routes'));
app.use('/api/models', require('./routes/models.routes'));

app.use(express.static(path.join(__dirname, '..', 'frontend')));
app.use(notFound);
app.use(errorHandler);
module.exports = app;
