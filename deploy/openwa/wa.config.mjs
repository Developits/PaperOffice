const required = (name) => {
  const value = process.env[name]?.trim();
  if (!value || value === 'replace_me') throw new Error(`Set ${name}`);
  return value;
};
export default {
  sessionId: required('OPENWA_SESSION_ID'),
  host: process.env.OPENWA_INTERNAL_NETWORK === 'true' ? '0.0.0.0' : '127.0.0.1', port: 8080,
  apiKey: required('OPENWA_API_KEY'), apiLifecycle: 'hybrid',
  executablePath: '/usr/bin/chromium', headless: true,
  // Sandbox is mandatory. Unsupported hosts must fail closed, never fall back.
  chromiumArgs: [],
  sessionDataPath: '/data', userDataDir: '/data/browser',
  qrTimeout: 0, qrLogSkip: true, ezqr: true, popup: false, dashboard: false,
  // Use an absolute path so OpenWA skips runtime projectResolver writes under --read-only
  // and never falls back to runtime npm installs.
  plugins: ['/opt/openwa/node_modules/@open-wa/integration-webhook/dist/index.mjs'],
  pluginConfig: {
    webhook: {
      url: 'http://127.0.0.1:8091/events', events: ['message.received'],
      headers: { 'X-Webhook-Secret': required('OPENWA_PLUGIN_SECRET') },
      durability: { enabled: true, path: '/data/webhook-deliveries.sqlite' },
      timeout: 15000, retries: 3,
    },
  },
};
