import { startValidator } from './security/validator-service.js';

// Intentionally does NOT import loadConfig or load any application .env/keys.
const server = await startValidator({
  socketPath: '/run/paperoffice-validator/validate.sock',
  scratchRoot: '/scratch', maxBytes: 15 * 1024 * 1024, maxPages: 15,
});
console.log('private validator ready');
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  server.close(() => process.exit(0));
});
