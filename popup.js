const $ = id => document.getElementById(id);
let tabId;
let poll;
let latest = null;
let localBusy = false;
let uiError = '';

function friendlyError(message = '') {
  if (/user ID|other person|your own/i.test(message)) return 'Paste the other person’s user ID.';
  if (/group DM|Recipient mismatch|verify this recipient/i.test(message)) return 'Find the person again before deleting.';
  if (/session|token|account|identify|Unauthorized|401/i.test(message)) return 'Reload Discord, then reconnect.';
  if (/denied|403/i.test(message)) return 'This conversation is unavailable.';
  if (/DM not found|404/i.test(message)) return 'Could not find this person’s DM.';
  if (/network|Connection|reach Discord|temporarily unavailable/i.test(message)) return 'Connection lost. Check Discord and try again.';
  if (/rate limit/i.test(message)) return 'Discord needs a break. Try again later.';
  if (/page reloaded|could not reach|receiving end|context invalidated/i.test(message)) return 'Close and reopen this popup.';
  if (/open discord|unsupported|not discord/i.test(message)) return 'Open Discord in this browser first.';
  return 'Could not continue. Reload Discord and try again.';
}
function statusText(state) {
  if (state.phase === 'error') return friendlyError(state.message);
  if (state.phase === 'stopped') return /navigated/i.test(state.message) ? 'Stopped after leaving the page.' : 'Stopped.';
  if (state.phase === 'complete') return 'Done.';
  if (state.phase === 'connecting') return 'Connecting…';
  if (state.phase === 'resolving') return 'Finding person…';
  if (state.phase === 'running') {
    if (/Stopping/.test(state.message)) return 'Stopping…';
    if (/cooldown|waiting|retrying/i.test(state.message)) return 'Waiting a moment…';
    return 'Deleting your messages…';
  }
  if (state.preview?.targetId === $('target').value.trim()) return 'Ready.';
  return 'Enter a user ID to begin.';
}
function buttons() {
  const busy = localBusy || !!latest?.busy;
  $('connect').hidden = !tabId || !!latest?.connected || busy;
  $('connect').disabled = busy;
  $('find').disabled = busy || !latest?.connected;
  $('target').disabled = busy;
  $('start').disabled = busy || !latest?.connected || !latest?.preview || latest.preview.targetId !== $('target').value.trim();
  $('stop').hidden = !latest?.busy;
  $('stop').disabled = !latest?.busy;
}
function render(state) {
  latest = state;
  if (state.preview && !$('target').value) $('target').value = state.preview.targetId;
  const matched = !!state.preview && state.preview.targetId === $('target').value.trim();
  $('preview').hidden = !matched;
  if (matched) $('preview').textContent = state.preview.name;
  $('status').textContent = uiError || statusText(state);
  $('count').hidden = !matched || !['running', 'complete', 'stopped', 'error'].includes(state.phase);
  $('count').textContent = `${state.deleted.toLocaleString()} ${state.deleted === 1 ? 'message' : 'messages'} deleted`;
  buttons();
}
async function send(message) {
  const result = await chrome.tabs.sendMessage(tabId, { ...message, scope: 'dm-sweep-v2' });
  if (!result?.ok) throw new Error(result?.error || 'Extension could not reach Discord.');
  return result.state;
}
async function connect() {
  localBusy = true;
  buttons();
  try {
    // Read this tab's session only. Never persist, render, or log its value.
    const [result] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN',
      func: () => {
        const clean = raw => {
          if (typeof raw !== 'string') return null;
          try { const value = JSON.parse(raw); return typeof value === 'string' ? value : null; }
          catch { return raw.replace(/^"|"$/g, ''); }
        };
        try { const token = clean(window.localStorage?.getItem('token')); if (token) return token; } catch {}
        const frame = document.createElement('iframe');
        frame.hidden = true;
        try {
          (document.body || document.documentElement).appendChild(frame);
          return clean(frame.contentWindow.localStorage.getItem('token'));
        } catch { return null; }
        finally { frame.remove(); }
      }
    });
    if (!result?.result) throw new Error('Session unavailable.');
    render(await send({ action: 'connect', token: result.result }));
  } finally { localBusy = false; buttons(); }
}
async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https:\/\/(?:canary\.|ptb\.)?discord\.com\//.test(tab.url || '')) throw new Error('Open Discord first.');
  tabId = tab.id;
  await chrome.scripting.executeScript({ target: { tabId }, files: ['engine.js', 'content.js'] });
  const state = await send({ action: 'status' });
  render(state);
  poll = setInterval(async () => {
    try { render(await send({ action: 'status' })); }
    catch {
      clearInterval(poll); uiError = 'Close and reopen this popup.';
      $('status').textContent = uiError; latest = null; tabId = null; buttons();
    }
  }, 700);
  if (!state.connected && !state.busy) await connect();
}
async function handle(task) {
  uiError = '';
  try { await task(); }
  catch (error) { uiError = friendlyError(error.message); $('status').textContent = uiError; }
}
$('connect').addEventListener('click', () => handle(connect));
$('lookup').addEventListener('submit', event => {
  event.preventDefault();
  return handle(async () => {
    const target = $('target').value.trim();
    if (!/^\d{17,20}$/.test(target)) throw new Error('Invalid user ID.');
    localBusy = true; buttons();
    try { render(await send({ action: 'prepare', target })); }
    finally { localBusy = false; buttons(); }
  });
});
$('start').addEventListener('click', () => handle(async () => {
  localBusy = true; buttons();
  try { render(await send({ action: 'start', target: $('target').value.trim(), limit: 0, delay: 2.5 })); }
  finally { localBusy = false; buttons(); }
}));
$('stop').addEventListener('click', () => handle(async () => render(await send({ action: 'stop' }))));
$('target').addEventListener('input', () => { uiError = ''; if (latest) render(latest); });
window.addEventListener('unload', () => clearInterval(poll));
init().catch(error => { uiError = friendlyError(error.message); $('status').textContent = uiError; buttons(); });
