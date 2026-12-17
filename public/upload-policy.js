// Shared by Electron's renderer, browser mode and the Express server.
const uploadPolicy = Object.freeze({
  batchBytes: 3 * 1024 ** 3,
  chunkBytes: 4 * 1024 ** 2
});
if (typeof module !== 'undefined') module.exports = uploadPolicy;
