# DM Sweep

A minimal, open-source Chrome / Edge / Helium extension to delete your own Discord DM messages.

## Install or update

1. Extract the ZIP to a permanent folder.
2. Open `chrome://extensions` (Helium/Chrome) or `edge://extensions` (Edge).
3. Enable **Developer mode** → **Load unpacked** → select the folder containing `manifest.json`.
4. If replacing an older DM Sweep, reload the extension and any Discord tabs so its old script stops.
5. Open **https://discord.com/app** in the same browser and open DM Sweep from the extension toolbar. It connects to the account in that tab.

## Use

1. In Discord, enable **Settings → Advanced → Developer Mode**.
2. Right-click the other person's name → **Copy User ID**.
3. Paste their ID in DM Sweep → **Find DM**. Check the displayed name and user ID.
4. Click **Delete my messages**. Click **Stop** to cancel.

The recipient's messages are skipped. Group DMs are rejected. Messages are fetched newest to oldest, including unloaded history; you do not need to scroll or reveal the recipient's avatar. Files, embeds, and replies belonging to your account are included when deletable. System messages such as calls are skipped.

Finding a DM first checks the account's DM list. If absent, it asks Discord to open/resolve the personal DM using the recipient ID. **This does not send a message.** No messages are deleted until you click **Delete my messages**.

The popup shows only the recipient, the controls you need, and a deleted-message count. Delay, pagination, and cooldowns are handled automatically. All your deletable messages in the selected DM are processed, newest first.

## Running and stopping

- Keep the Discord tab open. Closing the extension popup does not stop the run; reopen it to see progress.
- Navigating to another Discord page stops the run. Reloading or closing the tab also stops it.
- Stop cancels pending work and aborts an in-flight request where possible. A deletion already accepted by Discord may still finish.
- Cooldowns follow `retry_after`, `Retry-After`, and rate limit reset headers. Stop remains available during a cooldown.
- Network uncertainty during deletion stops the run; a request whose response was lost may already have deleted the message. Restarting fetches the remaining history.
- If the session cannot be read, reload Discord, then click **Reconnect**. If Discord prevents the session read entirely, the extension stops rather than claiming it connected.

**Deleted messages cannot be restored.**

## Implementation and privacy

- The session is read from the Discord tab into the extension's isolated in-memory engine. It is never saved to disk or extension storage, rendered, or logged.
- The only network destination is that tab's Discord origin under `/api/v9/`.
- No developer backend, telemetry, analytics, payment service, or external login is included. The supplied installed extension is left unchanged.
- Only `activeTab` and `scripting` permissions are requested. No browser history, clipboard, all-sites access, or persistent background service is used.
- The engine rechecks the account and channel before deleting. Every page's channel ID and cursor are validated, and other authors are filtered before a DELETE can be sent.
- API and session-read behavior can change. This is an unofficial extension.

## Verification

Local syntax, manifest, packaging, and mocked API integration tests are used. No actual Discord messages were deleted during development; signed-in live behavior is not verified.

## Development

Node.js 22 or newer is sufficient; no packages need installing.

```sh
npm test
npm run check
```

See `IMPLEMENTATION.md` for the engine's architecture. No actual Discord messages are deleted by the automated tests.

## License

MIT — see [LICENSE](LICENSE).
