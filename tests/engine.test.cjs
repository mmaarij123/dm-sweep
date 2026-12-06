const test = require('node:test');
const assert = require('node:assert/strict');
require('../engine.js');
const Engine = globalThis.DMSweepEngine;
const OWN = '111111111111111111', TARGET = '222222222222222222', CHANNEL = '333333333333333333';
const TOKEN = 'mock-session-for-tests-only-not-a-real-token';
const message = (i, author = OWN, type = 0) => ({ id: String(900000000000000000n - BigInt(i)), channel_id: CHANNEL, author: { id: author }, type });
const json = (data, status = 200, headers = {}) => new Response(status === 204 ? null : JSON.stringify(data), { status, headers });
function fixture(history = [], config = {}) {
  let now = 0;
  const requests = [], deleted = [];
  let engine;
  const channel = { id: CHANNEL, type: 1, recipients: [{ id: TARGET, username: 'recipient', global_name: 'Recipient' }] };
  const fetch = async (url, options) => {
    assert.equal(options.headers.Authorization, TOKEN);
    assert.equal(options.credentials, 'omit');
    assert.equal(new URL(url).origin, 'https://discord.com');
    if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const parsed = new URL(url);
    const req = { path: parsed.pathname.replace('/api/v9', ''), query: parsed.searchParams, method: options.method, at: now, options };
    requests.push(req);
    const overridden = await config.onFetch?.(req, { engine, now, channel, history });
    if (overridden) return overridden;
    if (req.path === '/users/@me') return json({ id: OWN, username: 'me' });
    if (req.path === '/users/@me/channels') {
      if (req.method === 'POST') {
        assert.deepEqual(JSON.parse(options.body), { recipient_id: TARGET });
        return json(config.resolvedChannel || channel);
      }
      return json(config.dmList || [channel]);
    }
    if (req.path === `/channels/${CHANNEL}`) return json(config.runChannel || channel);
    if (req.path === `/channels/${CHANNEL}/messages` && req.method === 'GET') {
      const before = req.query.get('before');
      let page = history.filter(m => !deleted.includes(m.id) && (!before || BigInt(m.id) < BigInt(before)))
        .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1).slice(0, 100);
      if (config.reversePages) page.reverse();
      return json(page);
    }
    const match = req.path.match(new RegExp(`^/channels/${CHANNEL}/messages/(\\d+)$`));
    if (match && req.method === 'DELETE') {
      const m = history.find(item => item.id === match[1]);
      assert.ok(m, 'only existing fixture messages are deleted');
      assert.equal(m.author.id, OWN, 'never delete recipient messages');
      assert.ok(![1, 2, 3, 4, 5, 21].includes(m.type), 'never delete known system messages');
      assert.ok(!deleted.includes(m.id), 'no duplicate successful deletions');
      deleted.push(m.id);
      return json(null, 204, config.deleteHeaders || {});
    }
    assert.fail(`Unexpected route ${req.method} ${req.path}`);
  };
  engine = new Engine({ fetch, now: () => now, sleep: async ms => { now += ms; await config.onSleep?.(engine, ms); }, isContextValid: () => config.valid !== false });
  return { engine, requests, deleted, history, config, now: () => now };
}
async function prepared(f) {
  assert.equal((await f.engine.connect(TOKEN)).connected, true);
  const state = await f.engine.prepare(TARGET);
  assert.equal(state.phase, 'prepared', state.message);
  assert.equal(f.deleted.length, 0, 'preview must be non-destructive');
  return f;
}
const run = f => f.engine.run({ target: TARGET, limit: 0, delay: 1 });

test('205-message pagination, own-only, system skips, reversed API order, and no token in state', async () => {
  const history = Array.from({ length: 205 }, (_, i) => message(i, i % 2 ? TARGET : OWN, i % 17 === 0 ? 3 : 0));
  const f = await prepared(fixture(history, { reversePages: true }));
  const state = await run(f);
  const expected = history.filter(m => m.author.id === OWN && m.type !== 3).length;
  assert.equal(state.phase, 'complete', state.message);
  assert.equal(state.busy, false);
  assert.equal(state.scanned, 205);
  assert.equal(state.deleted, expected);
  assert.equal(f.deleted.length, expected);
  assert.ok(f.requests.some(r => r.query.has('before')));
  assert.ok(!JSON.stringify(state).includes(TOKEN));
});
test('successful deletion limit stops exactly at three', async () => {
  const f = await prepared(fixture(Array.from({ length: 8 }, (_, i) => message(i))));
  const state = await f.engine.run({ target: TARGET, limit: 3, delay: 1 });
  assert.equal(state.phase, 'complete'); assert.equal(state.busy, false); assert.equal(state.deleted, 3);
  assert.equal(f.deleted.length, 3);
});
test('closed/missing DM resolves by recipient ID without sending messages', async () => {
  const f = await prepared(fixture([message(1)], { dmList: [] }));
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
  assert.equal(f.requests.find(r => r.method === 'POST').path, '/users/@me/channels');
  assert.equal(f.deleted.length, 0);
});
test('group DM is rejected before deletion', async () => {
  const f = fixture([], { dmList: [], resolvedChannel: { id: CHANNEL, type: 3, recipients: [{ id: TARGET }] } });
  await f.engine.connect(TOKEN);
  const state = await f.engine.prepare(TARGET);
  assert.equal(state.phase, 'error'); assert.match(state.message, /group DM/); assert.equal(f.deleted.length, 0);
});
test('recipient is rechecked before deletion', async () => {
  const f = await prepared(fixture([message(1)], { runChannel: { id: CHANNEL, type: 1, recipients: [{ id: '444444444444444444' }] } }));
  assert.equal((await run(f)).phase, 'error'); assert.equal(f.deleted.length, 0);
});
test('edited recipient requires another preview', async () => {
  const f = await prepared(fixture([message(1)]));
  const state = await f.engine.run({ target: '444444444444444444', limit: 0, delay: 1 });
  assert.match(state.message, /verify this recipient/); assert.equal(f.deleted.length, 0);
});
test('wrong-channel message response stops before DELETE', async () => {
  const config = {};
  const f = await prepared(fixture([message(1)], config));
  config.onFetch = req => req.path.endsWith('/messages') ? json([{ ...message(1), channel_id: '444444444444444444' }]) : null;
  const state = await run(f);
  assert.equal(state.phase, 'error'); assert.match(state.message, /page did not match/); assert.equal(f.deleted.length, 0);
});
test('401 disconnects and deletes nothing', async () => {
  const config = {};
  const f = await prepared(fixture([message(1)], config));
  config.onFetch = req => req.path === '/users/@me' ? json({ message: 'Unauthorized' }, 401) : null;
  const state = await run(f);
  assert.equal(state.connected, false); assert.equal(state.preview, null); assert.equal(f.deleted.length, 0);
});
test('429 waits for both body retry_after and longer Retry-After header', async () => {
  let limited = false;
  const f = await prepared(fixture([message(1)], { onFetch: req => {
    if (req.method === 'DELETE' && !limited) { limited = true; return json({ retry_after: 2.1 }, 429, { 'Retry-After': '3' }); }
  } }));
  const state = await run(f);
  const attempts = f.requests.filter(r => r.method === 'DELETE');
  assert.equal(attempts.length, 2); assert.ok(attempts[1].at - attempts[0].at >= 3000);
  assert.equal(state.deleted, 1); assert.equal(state.rateLimits, 1);
});
test('empty bucket headers delay the next request', async () => {
  const f = await prepared(fixture([message(1), message(2)], { deleteHeaders: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '4' } }));
  const state = await run(f);
  const requests = f.requests.filter(r => r.method === 'DELETE');
  assert.ok(requests[1].at - requests[0].at >= 4000); assert.equal(state.deleted, 2);
});
test('Stop during a long cooldown prevents retry', async () => {
  let limited = false;
  const f = await prepared(fixture([message(1)], {
    onFetch: req => { if (req.method === 'DELETE') { limited = true; return json({ retry_after: 120 }, 429); } },
    onSleep: engine => { if (limited) engine.stop(); }
  }));
  const state = await run(f);
  assert.equal(state.phase, 'stopped'); assert.equal(f.requests.filter(r => r.method === 'DELETE').length, 1); assert.equal(f.deleted.length, 0);
});
test('navigation during pacing prevents the next DELETE', async () => {
  const config = { onSleep: () => { config.valid = false; } };
  const f = await prepared(fixture([message(1), message(2)], config));
  const state = await run(f);
  assert.equal(state.phase, 'stopped'); assert.equal(f.deleted.length, 1);
});
test('ambiguous DELETE network failure stops without retry', async () => {
  const f = await prepared(fixture([message(1)], { onFetch: req => { if (req.method === 'DELETE') throw new Error('network'); } }));
  const state = await run(f);
  assert.equal(state.phase, 'error'); assert.match(state.message, /may already have been deleted/);
  assert.equal(f.requests.filter(r => r.method === 'DELETE').length, 1);
});
test('404 is already gone, not a successful deletion', async () => {
  const f = await prepared(fixture([message(1)], { onFetch: req => req.method === 'DELETE' ? json({ code: 10008 }, 404) : null }));
  const state = await run(f);
  assert.equal(state.phase, 'complete'); assert.equal(state.deleted, 0); assert.equal(state.alreadyGone, 1);
});
test('concurrent starts cannot launch a second deletion loop', async () => {
  const f = await prepared(fixture([message(1), message(2)]));
  const first = run(f);
  await assert.rejects(() => run(f), /already running/);
  f.engine.stop();
  assert.equal((await first).phase, 'stopped'); assert.equal(f.deleted.length, 0);
});

