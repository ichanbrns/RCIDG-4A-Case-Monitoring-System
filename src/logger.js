const { createLogger, format, transports } = require('winston');
const { env } = require('./config');

const logger = createLogger({
  level: env.logLevel,
  format: format.combine(
    format.timestamp(),
    format.errors({ stack: true }),
    format.printf(({ timestamp, level, message, ...meta }) => {
      const details = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
      return `${timestamp} [${level}] ${message}${details}`;
    })
  ),
  transports: [new transports.Console()]
});

module.exports = logger;