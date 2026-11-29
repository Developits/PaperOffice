# State event bridge compatibility (OpenWA 5.14.1)

## Evidence (read-only live investigation)

`/health` reported READY/connected=true but lowerLevel.phase=degraded,
runtimeOperational=true, runtimeBridgeReady=false, missingRuntimeMethods=[].
The exact registration failure in container logs:

- bridgeId: session.state.changed
- bindingName: OpenWA_RuntimeStateChanged
- wapiMethod: onStateChanged
- installStatus: failed
- installError: Cannot read properties of undefined (reading 'on')
- stack: window.WAPI.onStateChanged, packaged wapi.js line 1130

Read-only CDP evaluation confirmed Store.State exists, State.default is absent,
State.Socket exists with on=function, and the installed WAPI method still calls
window.Store.State.default.on('change:state', ...).
No chat/contact/message contents or identity values were inspected.

The InjectionController marks required bridge registration failures unhealthy
regardless of method presence. missingRuntimeMethods only records absent methods,
not existing methods that throw. Thus this is a real failed state-event bridge,
not merely inaccurate readiness metadata. Earlier init-patch failures do not need
to be bypassed to explain this exact failure: the available Socket emitter is
being addressed using the wrong export. Other failed optional/init patches are
not repaired or validated by this change.

## Fix scope

`state-bridge-patch.mjs` changes just the state-event registration emitter to
`(window.Store.State.Socket || window.Store.State.default)`. It requires exactly
one original match and refuses unknown/duplicate/already patched input. It does
not change readiness policy, profile persistence, getState(), or live browser state.
Do not claim the legacy WAPI.getState method is fixed by this registration patch.

## Validation

```
OPENWA_WAPI_ASSET=<copied-core-dist>/transport/assets/wapi.js \
  node --test deploy/openwa/*.test.mjs
```

The modern Socket fixture failed with the exact TypeError before implementation,
then passed. Coverage also checks default compatibility, missing emitter failure,
fail-closed patching and the real installed asset. All nine deployment tests
passed when run against the copied installed wapi.js. No live injection/restart
or outbound message test was performed.

## Coordinated application proposal (not performed)

Parent owns Dockerfile/profile recovery. Add these build instructions after npm
installation, independently of the persistent-profile patch:

```
COPY state-bridge-patch.mjs ./
RUN node state-bridge-patch.mjs /opt/openwa/node_modules/@open-wa/core/dist/transport/assets/wapi.js
```

1. Keep worker/scheduler stopped. Preserve current known-good private profile
   backup and gateway data. Do not run two Chromium instances against one profile.
2. Build a new image with both independently guarded patches. Run deployment
   tests and existing offline contract smoke before replacing the live gateway.
3. Coordinate a graceful gateway stop with the parent's profile-restore procedure;
   copy the saved profile into the configured persistent userDataDir with correct
   ownership. Start only one gateway using the rebuilt image and existing data.
4. Read /health until reinjectionSettled=true, runtimeOperational=true,
   runtimeBridgeReady=true and no lower-level pending bridge. Confirm absence of
   new required bridge registration failures. Use only booleans/type probes if
   needed; do not invoke listener registration as a diagnostic.
5. Keep application workers stopped until the parent separately verifies linked
   business identity. READY/bridge readiness does not verify account identity or
   demonstrate outbound delivery.
6. If readiness remains false, collect the exact required bridge error and stop;
   do not force metadata or repeatedly inject scripts. Roll back image/profile
   from preserved copies only after stopping the replacement browser.

No conflict with the parent's persistent-profile patch: it targets core/dist/
index.cjs; this patch targets core/dist/transport/assets/wapi.js. Both are image
build changes and require a controlled restart to take effect.
