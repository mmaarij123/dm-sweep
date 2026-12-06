# What the supplied extension does

Source reviewed: installed extension `gkifnediclnjlbaekhnkcnefhppcjepa`, version `2.1.11`. This describes the local JavaScript, not the inaccessible server-side source.

## Observed architecture

| File | Observed responsibility |
| --- | --- |
| `token_retriever.js` | Reads the Discord session token from page localStorage and saves it in the extension's local storage. |
| `background.js` | Coordinates the popup, retrieves account/DM data, injects the deletion engine, and talks to the developer's backend for account, quota, checkout, and telemetry features. |
| `popup.js` | Presents targeting/settings and sends commands to the background worker. |
| `content.js` | Runs the deletion loop against Discord's API. |
| `username_fetcher.js` | Fetches the latest 100 channel messages to build a list of message authors. |

The developer backend base is a Firebase/Cloud Functions service under `us-central1-cws-apps-502616.cloudfunctions.net/api`. The local code calls routes such as `/account/me`, `/quota/check`, `/quota/consume`, `/log`, and `/checkout`. Those services support the installed product's features; the actual message deletion happens through Discord API calls in the browser. The remote server's implementation was not available in the supplied folder.

## Relevant Discord API workflow

1. `GET /api/v9/users/@me` identifies the authorized account.
2. `GET /api/v9/users/@me/channels` lists accessible personal/group DMs.
3. `GET /api/v9/channels/{channelId}/messages?limit=100` fetches the latest page.
4. `before={oldestMessageId}` pages backwards through history.
5. The engine filters DM messages so only `message.author.id === currentUserId` is eligible.
6. `DELETE /api/v9/channels/{channelId}/messages/{messageId}` deletes eligible messages individually.
7. HTTP 429 responses supply a cooldown through `retry_after`. Rate limit headers can defer the next request before a 429 occurs.

The installed engine also has server-wide deletion, search, quotas, subscriptions, filtering, and queue features. DM Sweep implements the requested one-to-one recipient-ID workflow independently. It does not modify the installed extension or contact its developer's services.

## DM Sweep v2 changes

- Replaces v1 DOM menu clicking with an API engine, avoiding dependence on rendered avatars, loaded messages, and Discord language.
- Resolves an exact one-to-one DM from the recipient user ID; group channels are rejected. If necessary, `POST /users/@me/channels` resolves/opens the DM without sending a message.
- Previews the recipient and latest-page own-message count before the deletion button becomes available.
- Keeps the session in memory rather than extension storage.
- Maintains Stop/progress when the popup closes, provided the host Discord tab remains open.
- Preserves message IDs as strings, uses the original fetched page's oldest ID as its cursor, and validates channel/author data before any deletion.
- Stops on authentication failures, denied access, invalid pagination, navigation, and ambiguous network failures during DELETE.
- Does not include or bypass the installed product's commercial services.

## Minimal UI in v2.1

The popup retains only the recipient ID lookup, recipient name, Delete, Stop, a short status, and the number deleted. Reconnect appears only when needed. The message limit and delay inputs, account metadata, latest-page statistics, version label, and technical counters were removed from the UI. The engine uses all messages and a 2.5-second interval by default, and still respects server cooldowns. Detailed API failures are translated into plain recovery instructions in the popup.
