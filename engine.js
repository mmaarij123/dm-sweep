(() => {
  if (globalThis.DMSweepEngine) return;
  const ID = /^\d{17,20}$/;
  const SYSTEM = new Set([1, 2, 3, 4, 5, 21]);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const compare = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
  class StopError extends Error {}

  globalThis.DMSweepEngine = class DMSweepEngine {
    #token = null;
    #me = null;
    #preview = null;
    #busy = false;
    #cancelled = false;
    #controller = null;
    #fetch;
    #sleep;
    #now;
    #valid;
    #base;
    #bucketAt = 0;
    #state = {
      phase: 'idle', busy: false, connected: false, running: false,
      message: 'Open Discord web to connect.', account: null, preview: null,
      deleted: 0, scanned: 0, skipped: 0, alreadyGone: 0, rateLimits: 0
    };
    constructor(options = {}) {
      const origin = options.origin || 'https://discord.com';
      if (!/^https:\/\/(?:canary\.|ptb\.)?discord\.com$/.test(origin)) throw new Error('Unsupported Discord origin.');
      this.#base = `${origin}/api/v9`;
      this.#fetch = options.fetch || globalThis.fetch.bind(globalThis);
      this.#sleep = options.sleep || sleep;
      this.#now = options.now || Date.now;
      this.#valid = options.isContextValid || (() => true);
    }
    snapshot() { return JSON.parse(JSON.stringify(this.#state)); }
    #check() {
      if (this.#cancelled) throw new StopError('Stopped.');
      if (!this.#valid()) throw new StopError('Stopped because you navigated away.');
    }
    #begin(phase, message) {
      if (this.#busy) throw new Error('An operation is already running.');
      this.#busy = true;
      this.#cancelled = false;
      this.#controller = new AbortController();
      Object.assign(this.#state, { phase, message, busy: true, running: phase === 'running' });
    }
    #end() {
      this.#busy = false;
      this.#controller = null;
      Object.assign(this.#state, { busy: false, running: false });
    }
    #error(error) {
      const stopped = this.#cancelled || error instanceof StopError;
      this.#state.phase = stopped ? 'stopped' : 'error';
      this.#state.message = this.#cancelled ? 'Stopped.' : error.message || 'Operation failed.';
    }
    stop() {
      if (!this.#busy) return;
      this.#cancelled = true;
      this.#state.message = 'Stopping…';
      this.#controller?.abort();
    }
    async #wait(ms, message) {
      this.#check();
      if (message) this.#state.message = message;
      let remaining = Math.max(0, ms);
      while (remaining > 0) {
        const step = Math.min(250, remaining);
        await this.#sleep(step);
        remaining -= step;
        this.#check();
      }
    }
    #retryDelay(response, data) {
      const body = Number(data?.retry_after);
      const raw = response.headers.get('retry-after');
      const seconds = raw == null ? NaN : Number(raw);
      const dateMs = raw == null || Number.isFinite(seconds) ? NaN : Date.parse(raw) - this.#now();
      return Math.max(1000, Number.isFinite(body) ? body * 1000 : 0,
        Number.isFinite(seconds) ? seconds * 1000 : 0, Number.isFinite(dateMs) ? dateMs : 0) + 250;
    }
    async #request(path, { method = 'GET', body } = {}) {
      for (let attempt = 0; attempt < 10; attempt++) {
        this.#check();
        await this.#wait(Math.max(0, this.#bucketAt - this.#now()));
        let response;
        try {
          response = await this.#fetch(`${this.#base}${path}`, {
            method, credentials: 'omit', cache: 'no-store',
            headers: { Authorization: this.#token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}), signal: this.#controller.signal
          });
        } catch (error) {
          this.#check();
          if (method === 'GET' && attempt < 2) {
            await this.#wait(1000 * (attempt + 1), 'Connection interrupted. Retrying read…');
            continue;
          }
          throw new Error(method === 'DELETE'
            ? 'Connection interrupted during deletion. Stopped; that message may already have been deleted.'
            : 'Could not reach Discord. Check your connection and retry.');
        }
        const reset = Number(response.headers.get('x-ratelimit-reset-after'));
        if (response.headers.get('x-ratelimit-remaining') === '0' && Number.isFinite(reset)) {
          this.#bucketAt = Math.max(this.#bucketAt, this.#now() + Math.max(0, reset) * 1000);
        }
        // A completed DELETE counts even if Stop arrived while it was in flight.
        const data = response.status === 204 ? null : await response.json().catch(() => null);
        if (response.status === 429) {
          this.#state.rateLimits++;
          const delay = this.#retryDelay(response, data);
          this.#bucketAt = Math.max(this.#bucketAt, this.#now() + delay);
          await this.#wait(delay, `Discord cooldown: waiting ${Math.ceil(delay / 1000)} seconds…`);
          continue;
        }
        if (response.status === 401) {
          this.#token = null;
          this.#me = null;
          this.#preview = null;
          Object.assign(this.#state, { connected: false, account: null, preview: null });
          throw new Error('Discord session expired. Reload Discord, then reconnect.');
        }
        if (response.ok || method === 'DELETE' && response.status === 404) return { status: response.status, data };
        if (method === 'DELETE' && (response.status === 400 || response.status === 403) && data?.code === 50021) {
          return { status: response.status, data };
        }
        if (method === 'GET' && response.status >= 500 && attempt < 2) {
          await this.#wait(1000 * (attempt + 1), 'Discord is temporarily unavailable. Retrying read…');
          continue;
        }
        if (response.status === 403) throw new Error('Discord denied access. Nothing further will be deleted.');
        if (response.status === 404) throw new Error('DM not found or no longer accessible.');
        throw new Error(`Discord returned HTTP ${response.status}${data?.code ? ` (code ${data.code})` : ''}. Stopped.`);
      }
      throw new Error('Discord kept rate limiting requests. Stopped; wait before restarting.');
    }
    #requireSession() {
      if (!this.#token || !this.#me) throw new Error('Connect your Discord session first.');
    }
    #verifyChannel(channel, target) {
      const others = Array.isArray(channel?.recipients)
        ? channel.recipients.filter(user => String(user.id) !== String(this.#me.id)) : [];
      if (!ID.test(String(channel?.id)) || channel.type !== 1 || others.length !== 1 || String(others[0].id) !== target) {
        throw new Error('Recipient mismatch or group DM. Nothing was deleted.');
      }
      return others[0];
    }
    #validateBatch(batch, channelId, before) {
      if (!Array.isArray(batch) || batch.length > 100) throw new Error('Unexpected messages response. Stopped.');
      const ids = new Set();
      for (const message of batch) {
        const id = String(message?.id || '');
        if (!ID.test(id) || !ID.test(String(message?.author?.id || '')) || String(message?.channel_id) !== channelId
          || ids.has(id) || before && compare(id, before) >= 0) {
          throw new Error('Message page did not match the selected DM or cursor. Stopped.');
        }
        ids.add(id);
      }
      return batch.slice().sort((a, b) => compare(String(b.id), String(a.id)));
    }
    async connect(token) {
      this.#begin('connecting', 'Connecting to Discord…');
      try {
        this.#token = null;
        this.#me = null;
        this.#preview = null;
        Object.assign(this.#state, { connected: false, account: null, preview: null });
        if (typeof token !== 'string' || token.length < 20 || token.length > 2048 || /[\s"\r\n]/.test(token)) {
          throw new Error('Could not read your Discord session. Reload Discord and reconnect.');
        }
        this.#token = token;
        const { data: me } = await this.#request('/users/@me');
        this.#check();
        if (!ID.test(String(me?.id))) throw new Error('Could not identify your Discord account.');
        this.#me = { id: String(me.id), username: me.username || me.global_name || String(me.id) };
        Object.assign(this.#state, { connected: true, account: { ...this.#me }, phase: 'ready', message: 'Connected. Enter the recipient user ID.' });
      } catch (error) {
        this.#token = null;
        this.#me = null;
        this.#error(error);
      } finally { this.#end(); }
      return this.snapshot();
    }
    async prepare(rawTarget) {
      this.#begin('resolving', 'Finding the recipient’s DM…');
      try {
        this.#requireSession();
        const target = String(rawTarget || '').trim();
        this.#preview = null;
        this.#state.preview = null;
        if (!ID.test(target)) throw new Error('Enter a valid recipient user ID (17–20 digits).');
        if (target === this.#me.id) throw new Error('Enter the other person’s user ID, not your own.');
        const { data: channels } = await this.#request('/users/@me/channels');
        this.#check();
        if (!Array.isArray(channels)) throw new Error('Unexpected DM list response.');
        let channel = channels.find(ch => ch.type === 1 && Array.isArray(ch.recipients)
          && ch.recipients.some(user => String(user.id) === target));
        if (!channel) {
          // Opens/resolves a DM only; this endpoint does not send a message.
          ({ data: channel } = await this.#request('/users/@me/channels', { method: 'POST', body: { recipient_id: target } }));
        }
        const recipient = this.#verifyChannel(channel, target);
        this.#check();
        const channelId = String(channel.id);
        const { data } = await this.#request(`/channels/${channelId}/messages?limit=100`);
        const recent = this.#validateBatch(data, channelId, null);
        this.#check();
        this.#preview = { targetId: target, channelId, name: recipient.global_name || recipient.username || target,
          username: recipient.username || '', sampled: recent.length,
          recentOwn: recent.filter(message => String(message.author.id) === this.#me.id && !SYSTEM.has(message.type)).length };
        Object.assign(this.#state, { preview: { ...this.#preview }, phase: 'prepared', message: 'DM verified. Ready to delete your own messages.' });
      } catch (error) { this.#error(error); }
      finally { this.#end(); }
      return this.snapshot();
    }
    async run(options = {}) {
      this.#begin('running', 'Verifying the selected DM…');
      Object.assign(this.#state, { deleted: 0, scanned: 0, skipped: 0, alreadyGone: 0, rateLimits: 0 });
      try {
        this.#requireSession();
        const target = String(options.target || '').trim();
        const limit = Number(options.limit);
        const delay = Number(options.delay);
        if (!this.#preview || target !== this.#preview.targetId) throw new Error('Find and verify this recipient’s DM first.');
        if (!Number.isInteger(limit) || limit < 0 || limit > 100000 || !Number.isFinite(delay) || delay < 1 || delay > 60) {
          throw new Error('Limit must be 0–100000. Delay must be 1–60 seconds.');
        }
        const { data: me } = await this.#request('/users/@me');
        if (String(me?.id) !== this.#me.id) throw new Error('Account changed. Reconnect and find the DM again.');
        const channelId = this.#preview.channelId;
        const { data: channel } = await this.#request(`/channels/${channelId}`);
        this.#verifyChannel(channel, target);
        this.#check();
        let before = null;
        let lastDeleteAt = null;
        const handled = new Set();
        history: while (true) {
          this.#check();
          this.#state.message = 'Reading message history…';
          const { data } = await this.#request(`/channels/${channelId}/messages?limit=100${before ? `&before=${before}` : ''}`);
          const batch = this.#validateBatch(data, channelId, before);
          this.#check();
          if (!batch.length) {
            Object.assign(this.#state, { phase: 'complete', message: 'Finished: reached the beginning of this DM.' });
            break;
          }
          // Keep the original page cursor even after those messages are deleted.
          before = String(batch[batch.length - 1].id);
          for (const message of batch) {
            this.#check();
            if (handled.has(message.id)) continue;
            handled.add(message.id);
            this.#state.scanned++;
            if (String(message.author.id) !== this.#me.id || SYSTEM.has(message.type)) {
              this.#state.skipped++;
              continue;
            }
            if (lastDeleteAt !== null) await this.#wait(Math.max(0, delay * 1000 - (this.#now() - lastDeleteAt)));
            this.#check();
            this.#state.message = 'Deleting your messages…';
            const result = await this.#request(`/channels/${channelId}/messages/${message.id}`, { method: 'DELETE' });
            lastDeleteAt = this.#now();
            if (result.status === 204) this.#state.deleted++;
            else if (result.status === 404) this.#state.alreadyGone++;
            else if (result.data?.code === 50021) this.#state.skipped++;
            else throw new Error('Unexpected deletion response. Stopped.');
            this.#check();
            if (limit && this.#state.deleted >= limit) {
              Object.assign(this.#state, { phase: 'complete', message: 'Finished: message limit reached.' });
              break history;
            }
          }
        }
      } catch (error) { this.#error(error); }
      finally { this.#end(); }
      return this.snapshot();
    }
  };
})();
