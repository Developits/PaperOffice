'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
// One process-wide admission and context, including both decrypt module formats.
const KEY = Symbol.for('paperoffice.openwa.api.context.v1');
const state = globalThis[KEY] ||= { storage: new AsyncLocalStorage(), active: false };
exports.handle = (request, response, listener) => {
  // Gate the entire Node listener: Hono decodes/normalizes request targets.
  // Raw-prefix routing permits encoded and absolute-form admission bypasses.
  if (state.active) {
    response.writeHead(429, { 'content-type': 'application/json', connection: 'close', 'retry-after': '1' });
    response.end('{"success":false,"error":"MEDIA_BUSY"}');
    return;
  }
  state.active = true;
  const controller = new AbortController();
  const context = { signal: controller.signal, deadline: performance.now() + 10000 };
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    controller.abort();
    state.active = false;
    request.off('aborted', cancel);
  };
  const cancel = () => { controller.abort(); response.destroy(); };
  const timer = setTimeout(cancel, 10000);
  response.once('finish', release);
  response.once('close', release);
  request.once('aborted', cancel);
  try { return state.storage.run(context, () => listener(request, response)); }
  catch (error) { cancel(); throw error; }
};
