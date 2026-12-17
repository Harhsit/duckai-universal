# DuckAI inside your APK (no server, no API key)

This kit plugs the wrapper **into an Android app**. The phone talks
directly to DuckDuckGo, so there is no server to host, no API key to
manage, and no proxy — requests come from the user's own IP.

## How it works

```
┌──────────────────────────── your APK ────────────────────────────┐
│  UI WebView (visible)          Engine WebView (hidden, 1×1)      │
│  assets/ui.html      ──JSON──► assets/engine.html + duckai.js    │
│  chat screen         ◄─JSON──  base URL: https://duckduckgo.com/ │
└──────────────────────────────────────────────┬───────────────────┘
                                               │ fetch() same-origin
                                               ▼
                                   duckduckgo.com/duckchat/v1/*
```

The trick: the engine page is loaded with
`loadDataWithBaseURL("https://duckduckgo.com/", …)`, so its origin **is**
duckduckgo.com. DuckDuckGo sends no CORS headers, which blocks normal
websites — but same-origin requests from this page are allowed, and the
challenge script runs in a real browser environment, exactly like a
visit to duck.ai.

## Add it to your app (5 minutes)

1. Copy `assets/duckai.js`, `assets/engine.html`, `assets/ui.html` into
   your app's `assets/` folder.
   (`assets/duckai.js` is an exact copy of the repo-root `duckai.js` —
   one file, used everywhere. If you update one, update the other.)
2. Copy `MainActivity.java` into your app (change the `package` line),
   or merge its two-WebView + bridge code into your existing Activity.
   It uses no AndroidX and no libraries — plain `android.webkit`.
3. Add to your `AndroidManifest.xml`:
   ```xml
   <uses-permission android:name="android.permission.INTERNET" />
   <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
   ```
   and declare the activity with
   `android:configChanges="orientation|screenSize|keyboardHidden"` and
   `android:windowSoftInputMode="adjustResize"` so rotation/keyboard
   don't reload the WebViews (see the included `AndroidManifest.xml`).
4. Build and run. That's it — pick a model and chat.

Want your own native UI instead of `ui.html`? Keep only the engine
WebView and bridge: send it
`window.__duckHandle('{"id":1,"type":"chat","message":"hello"}')` via
`evaluateJavascript`, and receive `chunk` / `done` / `error` JSON events
through the `AndroidBridge.post` JavascriptInterface. The message shapes
are documented at the top of `assets/engine.html`.

## React Native / Flutter

The same asset works in any WebView that lets you set the page origin:

- **React Native** (`react-native-webview`): render a hidden WebView with
  `source={{ html: engineHtml, baseUrl: 'https://duckduckgo.com/' }}`,
  `injectedJavaScript` or inline `duckai.js`, talk to it with
  `injectJavaScript` / `postMessage` (`onMessage` receives the events —
  adapt `AndroidBridge.post` in `engine.html` to
  `window.ReactNativeWebView.postMessage`).
- **Flutter** (`webview_flutter`): `loadHtmlString(engineHtml, baseUrl:
  'https://duckduckgo.com/')`, add a `JavaScriptChannel` named
  `AndroidBridge` (or adapt the name in `engine.html`), and call
  `runJavaScript("window.__duckHandle('…')")`.

In both cases inline `duckai.js` into `engine.html` at the
`<!--DUCKAI_JS-->` placeholder before loading, like `MainActivity` does.

## Notes & limits

- Needs internet; DuckDuckGo's per-IP rate limits still apply (they are
  generous for normal phone use, unlike datacenter IPs).
- Keep the engine WebView attached at 1×1, not `GONE` — a gone WebView
  can have its JS timers throttled.
- Keep the Android Chrome user-agent from `MainActivity` (the default
  WebView UA contains `; wv`, which looks bot-like to fingerprinting).
- This is an unofficial wrapper. If DuckDuckGo changes its challenge
  flow, chat can break until `duckai.js` is updated.
