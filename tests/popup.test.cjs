const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');
const TARGET = '222222222222222222';
const preview = { targetId: TARGET, name: 'Alex', sampled: 100, recentOwn: 45, channelId: '333333333333333333' };
const initial = () => ({ phase: 'ready', connected: true, busy: false, running: false, preview: null,
  deleted: 0, scanned: 123, skipped: 56, alreadyGone: 0, rateLimits: 7, account: { username: 'test' } });
async function fixture(startState = initial()) {
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(match => [match[1], {
    value: '', textContent: '', hidden: false, disabled: false, listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; }
  }]));
  const calls = [];
  let state = startState, poll;
  const context = vm.createContext({
    document: { getElementById: id => { assert.ok(elements[id], `missing element ${id}`); return elements[id]; } },
    window: { addEventListener() {} }, clearInterval() {}, setInterval(fn) { poll = fn; return 1; },
    chrome: {
      tabs: { query: async () => [{ id: 1, url: 'https://discord.com/app' }], sendMessage: async (_id, msg) => {
        calls.push(msg);
        if (msg.action === 'connect') state = initial();
        if (msg.action === 'prepare') state = { ...initial(), phase: 'prepared', preview };
        if (msg.action === 'start') state = { ...state, phase: 'running', busy: true, running: true, message: 'Deleting your messages…' };
        if (msg.action === 'stop') state = { ...state, phase: 'stopped', busy: false, running: false, message: 'Stopped.' };
        return { ok: true, state };
      } },
      scripting: { executeScript: async options => options.world === 'MAIN' ? [{ result: 'mock-session-not-a-real-secret' }] : [] }
    }
  });
  vm.runInContext(source, context);
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  return { elements, calls, update: async next => { state = { ...state, ...next }; await poll(); } };
}
async function find(f) {
  f.elements.target.value = TARGET;
  await f.elements.lookup.listeners.submit({ preventDefault() {} });
}
test('ready UI has no technical controls or counters', async () => {
  const f = await fixture();
  assert.equal(f.elements.start.disabled, true);
  assert.equal(f.elements.stop.hidden, true);
  assert.equal(f.elements.connect.hidden, true);
  assert.equal(f.elements.count.hidden, true);
  assert.doesNotMatch(html, /id="(?:limit|delay|account)"|Scanned|Skipped|Cooldown|latest 100|api\/v9/);
});
test('lookup shows recipient name and enables Delete', async () => {
  const f = await fixture(); await find(f);
  assert.equal(f.elements.preview.textContent, 'Alex');
  assert.equal(f.elements.preview.hidden, false); assert.equal(f.elements.start.disabled, false);
  assert.equal(f.elements.count.hidden, true);
});
test('Delete sends fixed defaults and progress shows only deleted count', async () => {
  const f = await fixture(); await find(f); await f.elements.start.listeners.click();
  const message = f.calls.find(call => call.action === 'start');
  assert.equal(message.target, TARGET); assert.equal(message.limit, 0); assert.equal(message.delay, 2.5);
  assert.equal(f.elements.stop.hidden, false); assert.equal(f.elements.target.disabled, true);
  await f.update({ deleted: 42, message: 'Discord cooldown: waiting 15 seconds…' });
  assert.equal(f.elements.status.textContent, 'Waiting a moment…');
  assert.equal(f.elements.count.textContent, '42 messages deleted');
  assert.doesNotMatch(f.elements.status.textContent, /15|HTTP|429|cooldown/i);
});
test('Stop stays functional', async () => {
  const f = await fixture(); await find(f); await f.elements.start.listeners.click(); await f.elements.stop.listeners.click();
  assert.ok(f.calls.some(call => call.action === 'stop'));
  assert.equal(f.elements.stop.hidden, true); assert.equal(f.elements.status.textContent, 'Stopped.');
});
test('changing recipient invalidates the deletion button', async () => {
  const f = await fixture(); await find(f);
  f.elements.target.value = '444444444444444444'; f.elements.target.listeners.input();
  assert.equal(f.elements.start.disabled, true); assert.equal(f.elements.preview.hidden, true);
});
test('session connects automatically without exposing credentials', async () => {
  const f = await fixture({ ...initial(), phase: 'idle', connected: false });
  assert.ok(f.calls.some(call => call.action === 'connect'));
  for (const element of Object.values(f.elements)) assert.doesNotMatch(element.textContent, /mock-session/);
});
test('technical errors become simple recovery text', async () => {
  const f = await fixture();
  await f.update({ phase: 'error', message: 'Discord returned HTTP 500 (code 12345). Stopped.' });
  assert.equal(f.elements.status.textContent, 'Could not continue. Reload Discord and try again.');
});
test('invalid user ID does not start lookup or deletion', async () => {
  const f = await fixture(); f.elements.target.value = 'abc';
  await f.elements.lookup.listeners.submit({ preventDefault() {} });
  assert.equal(f.calls.some(call => call.action === 'prepare' || call.action === 'start'), false);
  assert.equal(f.elements.status.textContent, 'Paste the other person’s user ID.');
});
