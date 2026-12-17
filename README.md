# duckai-universal 🦆

**One file. Use DuckAI anywhere. No API key, no account, no dependencies.**

`duckai.js` is a universal wrapper for DuckDuckGo's free AI chat
(duck.ai). Take it from this repo and implement it wherever you want:

- run it **on your local computer** (CLI or library),
- run it **as a server for your website**,
- plug it **into an APK / app** you are building.

It is not just an app — the same single file works in Node.js, in a
browser, and inside Android / React Native / Flutter WebViews.

```js
const DuckAI = require('./duckai.js');

const duck = DuckAI.create();
const { reply } = await duck.chat('Hello! Who are you?');
console.log(reply);
```

That's the whole setup. No key to create, nothing to install
(`package.json` has zero dependencies; Node ≥ 18 for the Node paths).

## Kahan kya use karo — which path for what

| You want to… | Use | How |
|---|---|---|
| Chat from your **local computer** | `cli.js` or the library | `node cli.js "hello"` |
| Add AI chat to your **website** | `server.js` + demo page | `node server.js`, call `POST /chat` from your site |
| Add AI chat inside your **APK / app** | `examples/android/` kit | Copy assets + Activity, done — no server at all |
| Use it in **React Native / Flutter** | same `duckai.js` in a WebView | See `examples/android/README-android.md` |
| Call it **directly from a browser page** | `duckai.js` script tag | Only same-origin / app WebView — see CORS note below |

## Quickstart

### 1. Local computer (CLI)

```bash
node cli.js "explain gravity in simple words"
node cli.js "hello" --model claude-haiku-5-5
node cli.js "what is in this picture?" --image photo.png
node cli.js "draw a red cat" --generate-image
node cli.js --models
```

Replies stream as they arrive. Generated images are saved as
`duckai-image-<timestamp>.jpg` in the current folder.

### 2. Local computer / your own code (library)

```js
const DuckAI = require('./duckai.js');
const duck = DuckAI.create({ model: 'gpt-5.4-mini' }); // model optional

// Simple chat
const { reply, images, model } = await duck.chat('Hello!');

// Streaming
await duck.chat('Write a haiku about rain', {
  onChunk: (text) => process.stdout.write(text)
});

// Conversation history (send the whole history each turn)
const { reply: r2 } = await duck.chat([
  { role: 'user', content: 'My name is Harshit.' },
  { role: 'assistant', content: 'Nice to meet you, Harshit!' },
  { role: 'user', content: 'What is my name?' }
]);

// Image input (vision models) — data URL string
const fs = require('fs');
const dataUrl = 'data:image/png;base64,' + fs.readFileSync('photo.png', 'base64');
const { reply: r3 } = await duck.chat('Describe this image', { image: dataUrl });

// Image generation (GPT models) — images come back as data URLs
const { images: pics } = await duck.chat('Draw a red cat', { generateImage: true });
console.log(pics[0].data_url); // ready for <img src> or saving to a file

// Model list (live from DuckAI, static fallback if offline)
const models = await duck.models();
console.log(models.source); // 'live' or 'static-fallback'
```

In a browser/WebView the same API is a global:

```html
<script src="duckai.js"></script>
<script>
  const duck = DuckAI.create();
  const { reply } = await duck.chat('Hello!');
</script>
```

### 3. Website (server)

```bash
node server.js          # PORT env var, default 3000
```

Then open `http://localhost:3000` for the demo chat page, or call it
from your own site/app:

```bash
curl -X POST http://localhost:3000/chat \
  -H 'Content-Type: application/json' \
  -d '{"message": "Hello!", "model": "gpt-5.4-mini"}'
# -> {"reply":"...","images":[],"model_used":"gpt-5.4-mini"}

curl http://localhost:3000/models
# -> {"models":[...],"default_model":"gpt-5.4-mini","source":"live"}
```

`POST /chat` accepts `{message}` or `{messages: [{role, content}, …]}`,
plus optional `model`, `image` (data URL) and `generateImage: true`.
CORS is open (`*`), so your website's frontend can call it directly.
Deploy it anywhere Node runs — a VPS, Render, Railway, your own
machine. **Read the limits below before deploying publicly** (no auth
is built in, and datacenter IPs can be limited by DuckDuckGo).

### 4. APK / app (no server at all)

Copy the kit in [`examples/android/`](examples/android/README-android.md):
assets + one plain-Java Activity (no AndroidX). The wrapper runs inside
a hidden WebView in your app and talks straight to DuckDuckGo from the
user's phone. React Native and Flutter notes are in the same README.

## Models

Free models (no account needed). `duck.models()` returns the live list
including subscription-only models marked `available: false`.

| Model id | Name | Image input | Image creation |
|---|---|---|---|
| `gpt-5.4-mini` *(default)* | OpenAI GPT-5.4 Mini | ✅ | ✅ |
| `gpt-6-luna` | OpenAI GPT-6 Luna | ✅ | ✅ |
| `claude-haiku-5-5` | Anthropic Claude Haiku 5.5 | ✅ | — |
| `tinfoil/gemma4-31b` | Google Gemma 4 31B | ✅ | — |
| `tinfoil/gpt-oss-120b` | OpenAI OSS 120B | — | — |
| `mistral-small-2603` | Mistral Small 2603 | — | — |

Image creation is tested end-to-end on the two GPT models. The live
model list reports capabilities from DuckAI itself, so it stays current
when models change.

### Paid (limited) models — not usable through this wrapper

DuckAI also lists stronger models behind a DuckDuckGo subscription.
`duck.models()` returns them with `available: false`:

| Model id | Plan needed | Image input | Image creation |
|---|---|---|---|
| `gpt-6.1-terra` | Plus / Pro | ✅ | ✅ |
| `claude-sonnet-5-5` | Plus / Pro | ✅ | ✅ |
| `gpt-6.2-sol` | Pro | ✅ | ✅ |
| `claude-opus-5-5` | Pro | ✅ | ✅ |

These do **not** run through this wrapper: it is anonymous (no account,
no login), and DuckDuckGo only unlocks them for a signed-in subscriber.
Selecting one returns an error. There is no free way around that — use
the six free models above, or subscribe and use duck.ai directly.

### Is anything unlimited?

No. Free use has a **daily limit** (DuckDuckGo does not publish the
number; it resets at midnight UTC). Every message spends part of it,
and models spend it at different rates:

- **Extra low cost** (limit lasts longest): `gpt-6-luna`,
  `mistral-small-2603`, `tinfoil/gpt-oss-120b`, `tinfoil/gemma4-31b`
- **Low:** `gpt-5.4-mini` · **Medium:** `claude-haiku-5-5`
  (these two are labelled "uses limits faster" by DuckAI)

Image creation has its own daily limit too. To stretch the limit:
prefer an extra-low model for everyday questions, keep chats short and
start a new chat for a new topic, and avoid VPN/datacenter IPs, which
can trigger the limit immediately.

## API reference

```js
const DuckAI = require('./duckai.js');   // or window.DuckAI in browser

const duck = DuckAI.create({ model });   // both optional; or new DuckAI()
await duck.chat(messageOrMessages, {
  model,          // override model for this call
  image,          // data URL string, or {base64, mimeType}; or images: [...]
  generateImage,  // true = ask DuckAI to generate an image
  onChunk         // (textChunk, fullReplySoFar) => {} for streaming
});
// -> { reply: string, images: [{type, data_url|url, alt, ...}], model: string }

await duck.models();
// -> [{id, name, provider, available, supports_image_upload, image_creation}]
//    with .source = 'live' | 'static-fallback'

DuckAI.MODELS         // static free-model list
DuckAI.DEFAULT_MODEL  // 'gpt-5.4-mini'
DuckAI.chat('hi')     // one-shot without creating a client
```

Errors are thrown as `DuckAIError` with `.status` and `.code` when
known (`ERR_BN_LIMIT`, `ERR_CHALLENGE`, `ERR_RATE_LIMIT`,
`ERR_CORS_OR_NETWORK`, …) and a human-readable explanation.

## Extracting the text and images

Every path returns the same shape — text in `reply`, pictures in
`images` — so extracting them is identical everywhere:

```js
const result = await duck.chat('Draw a red cat', { generateImage: true });

const text = result.reply;          // string: the model's text answer
const pics = result.images;         // array, empty if no image came back
const modelUsed = result.model;     // e.g. 'gpt-5.4-mini'
```

Each generated image in `images` looks like:

```js
{
  type: 'generated',
  format: 'jpeg',                   // or 'png', ...
  width: 1024, height: 1024,
  alt: 'Drawing a red cat...',      // title, may be null
  b64_image: '<base64 bytes>',      // raw base64, no prefix
  data_url: 'data:image/jpeg;base64,...'  // ready to use as-is
}
```

(Images that arrive as links instead have `type: 'url'` and a `url`
field.) Use them like this:

```js
// Browser / WebView / website: show it
imgElement.src = pics[0].data_url || pics[0].url;

// Node: save it to a file
const fs = require('fs');
fs.writeFileSync('cat.jpg', Buffer.from(pics[0].b64_image, 'base64'));

// Streaming text, piece by piece, instead of waiting for the end
await duck.chat('Write a poem', {
  onChunk: (piece, fullTextSoFar) => process.stdout.write(piece)
});
```

**Through `server.js`** the same fields come back as JSON —
`{reply, images, model_used}`:

```js
const res = await fetch('http://localhost:3000/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ message: 'Draw a red cat', generateImage: true })
});
const data = await res.json();
console.log(data.reply);                    // text
document.querySelector('img').src =
  data.images[0].data_url || data.images[0].url;   // image
```

**In the Android kit** the UI page receives events: streaming text as
`{type:'chunk', text}`, then one final
`{type:'done', reply, images, model}` — extract `ev.reply` and
`ev.images[i].data_url` exactly as above (the bundled `ui.html`
already does this). The CLI prints the text and auto-saves generated
images as `duckai-image-<timestamp>.jpg`.

## How it works

DuckDuckGo's free AI chat needs no account or key, but every request
must solve a small JavaScript challenge:

1. `GET duckduckgo.com/duckchat/v1/status` returns a base64-encoded
   async JS function in the `x-vqd-hash-1` header. It fingerprints the
   environment (navigator, DOM, …).
2. `duckai.js` runs it — in a real page when in a browser/WebView, in a
   stubbed-DOM `vm` sandbox when in Node — hashes the returned
   `client_hashes` with SHA-256, and base64-encodes the result as the
   token.
3. `POST duckduckgo.com/duckchat/v1/chat` with that token; the reply
   streams back as Server-Sent Events. Rejected challenges (HTTP 418)
   are re-solved and retried automatically.

## Honest limits — read this

- **CORS:** DuckDuckGo sends **no CORS headers** (verified: no
  `Access-Control-Allow-Origin` on status/models/chat, preflight
  rejected). So a normal website on another origin **cannot** call
  DuckDuckGo directly from the browser — use `server.js` for websites.
  Direct browser use works only same-origin or inside an app WebView
  whose page origin you control (the Android kit does exactly that).
- **IP rate limits:** DuckDuckGo limits some IPs, especially
  **datacenter/server IPs** (Render, Vercel, VPS): chat can fail there
  with `ERR_BN_LIMIT` or repeated `ERR_CHALLENGE` even though the same
  code works from a home/mobile connection or inside a user's app,
  where requests come from a residential/mobile IP. If your server
  deployment gets limited, the app/WebView path avoids the problem
  entirely because each user brings their own IP.
- **No auth on `server.js`:** anyone who can reach it can use it. Add
  your own auth/rate limiting before exposing it publicly.
- **Unofficial:** this is not affiliated with DuckDuckGo. If they
  change the challenge flow, chat can break until `duckai.js` is
  updated. Respect DuckDuckGo's terms and rate limits; don't spam.

## File map

```
duckai.js                        THE universal file (Node + browser + WebView)
server.js                        zero-dependency server for websites
cli.js                           local-computer CLI
examples/website/index.html      demo chat page (served by server.js)
examples/android/                plug-into-APK kit (assets + MainActivity.java)
  assets/duckai.js               exact copy of the root duckai.js
  assets/engine.html             hidden engine page (duckduckgo.com origin)
  assets/ui.html                 chat UI page
  MainActivity.java              two-WebView bridge, no AndroidX
  AndroidManifest.xml
  README-android.md              step-by-step + React Native / Flutter notes
test/duckai.test.js              mocked-fetch tests (npm test)
package.json                     zero dependencies, Node >= 18
```

## Tests

```bash
npm test   # node --test, mocked fetch, no network needed
```

## License

MIT — free to use anywhere. Made by Bhai Dev.
