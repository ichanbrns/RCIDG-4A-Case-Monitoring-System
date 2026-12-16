const { runMigrations } = require('../src/migrations');
const logger = require('../src/logger');

runMigrations()
  .then(() => {
    logger.info('Migrations completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    logger.error('Migration failed', { message: error.message, stack: error.stack });
    process.exit(1);
  });
