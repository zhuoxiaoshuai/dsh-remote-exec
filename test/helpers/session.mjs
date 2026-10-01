/**
 * Fake RemoteExecSession: whatever a test needs an adapter to hand back.
 * `emitLifecycle` simulates the transport dying underneath the service.
 */
export function fakeSession(exec = async () => ({ output: 'ok', exitCode: 0 })) {
  let outputHandler
  let lifecycle
  return {
    exec,
    input() {},
    resize() {},
    async close() {},
    setOutputHandler(handler) { outputHandler = handler },
    setLifecycleHandler(handler) { lifecycle = handler },
    /** Push PTY output the way the transport would — during an exec or idle. */
    push(text) { outputHandler?.({ stream: 'stdout', text }) },
    emitLifecycle(event) { lifecycle?.(event) },
  }
}
