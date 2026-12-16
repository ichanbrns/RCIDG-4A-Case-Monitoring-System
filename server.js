module.exports = require('./src/server');

// Electron imports this module and starts its own loopback listener.
if (require.main === module) {
  module.exports.startServer().catch(error => {
    console.error('Failed to start server:', error.message);
    process.exit(1);
  });
}
