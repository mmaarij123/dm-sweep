(() => {
  if (globalThis.__dmSweepV2) return;
  let runPath = null;
  const engine = new DMSweepEngine({
    origin: location.origin,
    isContextValid: () => runPath === null || location.pathname === runPath
  });
  globalThis.__dmSweepV2 = true;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.scope !== 'dm-sweep-v2' || sender.id !== chrome.runtime.id) return;
    const respond = state => reply({ ok: true, state });
    const fail = error => reply({ ok: false, error: error.message });
    if (message.action === 'status') { respond(engine.snapshot()); return; }
    if (message.action === 'stop') { engine.stop(); respond(engine.snapshot()); return; }
    if (message.action === 'connect') {
      if (!engine.snapshot().busy) runPath = null;
      engine.connect(message.token).then(respond, fail);
      return true;
    }
    if (message.action === 'prepare') {
      if (!engine.snapshot().busy) runPath = null;
      engine.prepare(message.target).then(respond, fail);
      return true;
    }
    if (message.action === 'start') {
      if (engine.snapshot().busy) { fail(new Error('An operation is already running.')); return; }
      runPath = location.pathname;
      const task = engine.run({ target: message.target, limit: message.limit, delay: message.delay });
      task.catch(() => {});
      respond(engine.snapshot());
    }
  });
})();
