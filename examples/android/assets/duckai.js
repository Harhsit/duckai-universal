/*!
 * duckai.js — universal DuckAI wrapper (zero dependencies, no API key)
 *
 * ONE file, use it anywhere:
 *   - Node.js (local computer / server):  const DuckAI = require('./duckai.js');
 *   - Browser / WebView (script tag):     load duckai.js via a script tag -> window.DuckAI
 *   - Android / React Native / Flutter WebView: copy this file into assets,
 *     load it in a WebView page whose base URL is https://duckduckgo.com/
 *     (see examples/android in the repo).
 *
 * How it works: DuckDuckGo's free AI chat (duck.ai) needs no account and no
 * key. It does require solving a small JavaScript "challenge" per request:
 *   1. GET  https://duckduckgo.com/duckchat/v1/status   (header x-vqd-accept: 1)
 *      -> response header x-vqd-hash-1 = base64 of an async JS function
 *   2. Run that function (it fingerprints the environment), hash its
 *      client_hashes with SHA-256, base64 the result -> the token.
 *   3. POST https://duckduckgo.com/duckchat/v1/chat with header
 *      x-vqd-hash-1: <token>. Reply streams back as Server-Sent Events.
 * In a browser/WebView the challenge runs in the real page. In Node it runs
 * in a vm sandbox with a stubbed browser environment (ported from the
 * original server version of this wrapper).
 *
 * IMPORTANT browser note: DuckDuckGo sends NO CORS headers, so calling this
 * directly from a normal website on another origin is blocked by the
 * browser. For websites, run the included server.js and call that instead.
 * In an app WebView you control the page origin (use base URL
 * https://duckduckgo.com/), so direct use works there.
 *
 * License: MIT. Unofficial wrapper — not affiliated with DuckDuckGo.
 */
(function (global) {
  'use strict';

  var ORIGIN = 'https://duckduckgo.com';
  var STATUS_URL = ORIGIN + '/duckchat/v1/status';
  var CHAT_URL = ORIGIN + '/duckchat/v1/chat';
  var MODELS_URL = ORIGIN + '/duckchat/v1/models';
  var DEFAULT_MODEL = 'gpt-5.4-mini';
  var USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

  // Static free lineup (verified live Nov 2026). Used as fallback when the
  // live models endpoint cannot be reached. image_creation here is from
  // end-to-end tests; the live list reports it from DuckAI's tool list.
  var MODELS = [
    { id: 'gpt-5.4-mini', name: 'OpenAI GPT-5.4 Mini', provider: 'openai', available: true, supports_image_upload: true, image_creation: true },
    { id: 'gpt-6-luna', name: 'OpenAI GPT-6 Luna', provider: 'openai', available: true, supports_image_upload: true, image_creation: true },
    { id: 'claude-haiku-5-5', name: 'Anthropic Claude Haiku 5.5', provider: 'anthropic', available: true, supports_image_upload: true, image_creation: false },
    { id: 'tinfoil/gemma4-31b', name: 'Google Gemma 4 31B (Tinfoil)', provider: 'tinfoil', available: true, supports_image_upload: true, image_creation: false },
    { id: 'tinfoil/gpt-oss-120b', name: 'OpenAI OSS 120B (Tinfoil)', provider: 'tinfoil', available: true, supports_image_upload: false, image_creation: false },
    { id: 'mistral-small-2603', name: 'Mistral Small 2603', provider: 'mistral', available: true, supports_image_upload: false, image_creation: false }
  ];

  function DuckAIError(message, opts) {
    var err = new Error(message);
    err.name = 'DuckAIError';
    if (opts) {
      if (opts.status != null) err.status = opts.status;
      if (opts.code != null) err.code = opts.code;
      if (opts.cause != null) err.cause = opts.cause;
    }
    return err;
  }

  // ---------------------------------------------------------------- env ---
  function detectEnv() {
    if (typeof window !== 'undefined' && typeof document !== 'undefined') return 'browser';
    if (typeof process !== 'undefined' && process.versions && process.versions.node) return 'node';
    return 'browser';
  }

  function nodeRequire(name) {
    // Only ever called in Node. Guarded so browsers/WebViews never touch it.
    if (typeof require === 'function') return require(name);
    throw DuckAIError('Node built-in "' + name + '" is not available in this environment.');
  }

  // ------------------------------------------------------------ encoding ---
  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str));
    var unescaped = unescape(encodeURIComponent(String(str)));
    var bytes = new Uint8Array(unescaped.length);
    for (var i = 0; i < unescaped.length; i++) bytes[i] = unescaped.charCodeAt(i);
    return bytes;
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    if (typeof Buffer !== 'undefined') return Buffer.from(String(b64), 'base64').toString('utf8');
    var bin = atob(String(b64));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
    return decodeURIComponent(escape(bin));
  }

  function utf8ToBase64(str) {
    return bytesToBase64(utf8Bytes(str));
  }

  // ------------------------------------------- pure-JS SHA-256 (fallback) --
  // Compact standard implementation, used only when neither Node crypto nor
  // crypto.subtle is available (e.g. a WebView on a non-secure origin).
  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256BytesPure(input) {
    var bytes = utf8Bytes(input);
    var bitLenHi = Math.floor(bytes.length / 0x20000000);
    var bitLenLo = bytes.length * 8;
    var paddedLen = (((bytes.length + 9 + 63) >> 6) << 6);
    var msg = new Uint8Array(paddedLen);
    msg.set(bytes);
    msg[bytes.length] = 0x80;
    var view = new DataView(msg.buffer);
    view.setUint32(paddedLen - 4, bitLenLo >>> 0);
    view.setUint32(paddedLen - 8, bitLenHi >>> 0);

    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Uint32Array(64);
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

    for (var block = 0; block < paddedLen; block += 64) {
      var t;
      for (t = 0; t < 16; t++) w[t] = view.getUint32(block + t * 4);
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (h + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = new Uint8Array(32);
    var outView = new DataView(out.buffer);
    for (var i = 0; i < 8; i++) outView.setUint32(i * 4, H[i]);
    return out;
  }

  function sha256Base64Pure(text) {
    return bytesToBase64(sha256BytesPure(String(text)));
  }

  function sha256Base64(text, env) {
    text = String(text);
    if (env === 'node') {
      try {
        return Promise.resolve(
          nodeRequire('crypto').createHash('sha256').update(text).digest('base64')
        );
      } catch (e) { /* fall through */ }
    }
    if (typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest) {
      return crypto.subtle.digest('SHA-256', utf8Bytes(text)).then(function (buf) {
        return bytesToBase64(new Uint8Array(buf));
      }).catch(function () { return sha256Base64Pure(text); });
    }
    return Promise.resolve(sha256Base64Pure(text));
  }

  // ------------------------------------------------------- token building --
  function buildToken(result, startedAt, env) {
    if (!result || !Array.isArray(result.client_hashes)) {
      return Promise.reject(DuckAIError(
        'DuckDuckGo challenge script did not return client_hashes — the challenge flow may have changed.',
        { code: 'ERR_CHALLENGE_FORMAT' }
      ));
    }
    var hashes = result.client_hashes.map(function (v) { return sha256Base64(String(v), env); });
    return Promise.all(hashes).then(function (hashed) {
      var out = {};
      Object.keys(result).forEach(function (k) {
        if (k !== 'client_hashes' && k !== 'meta') out[k] = result[k];
      });
      out.client_hashes = hashed;
      var meta = {};
      if (result.meta) Object.keys(result.meta).forEach(function (k) { meta[k] = result.meta[k]; });
      meta.origin = ORIGIN;
      meta.stack = 'Error\n    at l (https://duck.ai/dist/duckai-dist/entry.duckai.js:2:1)';
      meta.duration = String(Math.max(Date.now() - startedAt, 4));
      out.meta = meta;
      return utf8ToBase64(JSON.stringify(out));
    });
  }

  // ------------------------------------------- Node stubbed-DOM sandbox ----
  // Ported from the original server wrapper's challenge.js. Some challenge
  // "flavors" still produce fingerprints DuckDuckGo rejects (418
  // ERR_CHALLENGE) — chat() re-solves and retries, like the server did.
  function runChallengeInNode(jsCode) {
    var vm = nodeRequire('vm');

    class NodeList {
      constructor(items) {
        var vals = (items || []).slice();
        for (var i = 0; i < vals.length; i++) this[i] = vals[i];
        this.length = vals.length;
      }
      item(i) { return this[i] != null ? this[i] : null; }
      forEach(fn) { for (var i = 0; i < this.length; i++) fn(this[i], i, this); }
      *[Symbol.iterator]() { for (var i = 0; i < this.length; i++) yield this[i]; }
    }

    class Element {
      constructor(tag) {
        this.tagName = String(tag || 'div').toUpperCase();
        this.nodeName = this.tagName;
        this.nodeType = 1;
        this._kids = [];
        this.attributes = {};
        this.style = { cssText: '', display: 'block', getPropertyValue: function () { return ''; } };
        this.srcdoc = '';
        this.src = '';
        this.textContent = '';
        this._innerHTML = '';
        this.offsetWidth = 100; this.offsetHeight = 100;
        this.clientWidth = 100; this.clientHeight = 100;
        this.scrollWidth = 100; this.scrollHeight = 100;
        this.parentNode = null;
        this.ownerDocument = null;
        if (this.tagName === 'IFRAME') this.sandbox = 'allow-scripts allow-same-origin';
      }
      get children() {
        var self = this;
        return {
          get length() { return self._kids.length; },
          item: function (i) { return self._kids[i] != null ? self._kids[i] : null; }
        };
      }
      get innerHTML() { return this._innerHTML; }
      set innerHTML(v) { this._innerHTML = String(v); this._kids = []; }
      getAttribute(name) {
        if (name === 'sandbox' && this.tagName === 'IFRAME') return 'allow-scripts allow-same-origin';
        if (name === 'content') return "default-src 'none'; script-src 'unsafe-inline';";
        return this.attributes[name] != null ? this.attributes[name] : null;
      }
      setAttribute(name, v) { this.attributes[name] = String(v); }
      hasAttribute(name) { return name in this.attributes; }
      appendChild(child) { this._kids.push(child); if (child) child.parentNode = this; return child; }
      removeChild(child) {
        var i = this._kids.indexOf(child);
        if (i >= 0) this._kids.splice(i, 1);
        return child;
      }
      querySelector(sel) { var r = walkTree(this, sel); return r[0] != null ? r[0] : null; }
      querySelectorAll(sel) { return new NodeList(walkTree(this, sel)); }
      getBoundingClientRect() {
        return { width: 100, height: 100, top: 0, left: 0, right: 100, bottom: 100, x: 0, y: 0, toJSON: function () { return {}; } };
      }
      addEventListener() {}
      removeEventListener() {}
      focus() {}
      blur() {}
      cloneNode() { return new Element(this.tagName.toLowerCase()); }
    }
    class HTMLElement extends Element {}
    class HTMLDivElement extends HTMLElement { constructor() { super('div'); } }
    class HTMLIFrameElement extends HTMLElement { constructor() { super('iframe'); } }
    class HTMLScriptElement extends HTMLElement { constructor() { super('script'); } }
    class HTMLMetaElement extends HTMLElement { constructor() { super('meta'); } }

    function matchesSelector(el, sel) {
      var s = String(sel).trim();
      if (s === '*') return true;
      if (s.charAt(0) === '#') return !!(el.attributes && el.attributes.id === s.slice(1));
      if (s.indexOf('meta') === 0) return el.tagName === 'META';
      return !!(el.tagName && el.tagName.toLowerCase() === s.toLowerCase());
    }
    function walkTree(root, sel, out) {
      out = out || [];
      var kids = (root && root._kids) || [];
      for (var i = 0; i < kids.length; i++) {
        var child = kids[i];
        if (!child || !child.tagName) continue;
        if (matchesSelector(child, sel)) out.push(child);
        walkTree(child, sel, out);
      }
      return out;
    }

    var STANDARD_GLOBALS = {
      Object: Object, Array: Array, Promise: Promise, JSON: JSON, Math: Math,
      Date: Date, String: String, Number: Number, Boolean: Boolean, RegExp: RegExp,
      Map: Map, Set: Set, WeakMap: WeakMap, WeakSet: WeakSet, Proxy: Proxy,
      Symbol: Symbol, Error: Error, TypeError: TypeError, RangeError: RangeError,
      ReferenceError: ReferenceError, SyntaxError: SyntaxError, EvalError: EvalError,
      URIError: URIError, AggregateError: AggregateError,
      parseInt: parseInt, parseFloat: parseFloat, isNaN: isNaN, isFinite: isFinite,
      encodeURIComponent: encodeURIComponent, decodeURIComponent: decodeURIComponent,
      encodeURI: encodeURI, decodeURI: decodeURI,
      BigInt: BigInt, ArrayBuffer: ArrayBuffer, DataView: DataView,
      Int8Array: Int8Array, Uint8Array: Uint8Array, Uint8ClampedArray: Uint8ClampedArray,
      Int16Array: Int16Array, Uint16Array: Uint16Array, Int32Array: Int32Array,
      Uint32Array: Uint32Array, Float32Array: Float32Array, Float64Array: Float64Array
    };

    function elementFor(tag, doc, navigatorObj) {
      var t = String(tag || 'div').toLowerCase();
      var el;
      if (t === 'div') el = new HTMLDivElement();
      else if (t === 'iframe') el = new HTMLIFrameElement();
      else if (t === 'script') el = new HTMLScriptElement();
      else if (t === 'meta') el = new HTMLMetaElement();
      else el = new Element(t);
      el.ownerDocument = doc || null;
      if (t === 'iframe') {
        var cw = makeWindow(false, navigatorObj);
        el.contentWindow = cw;
        el.contentDocument = cw.document;
      }
      return el;
    }

    function makeDocument(navigatorObj) {
      var doc = {
        createElement: function (tag) { return elementFor(tag, doc, navigatorObj); },
        createTextNode: function (t) { return { text: String(t), nodeType: 3 }; },
        createComment: function () { return { nodeType: 8 }; },
        addEventListener: function () {},
        removeEventListener: function () {},
        querySelector: function (sel) {
          if (String(sel).trim() === '#jsa') {
            var el = elementFor('iframe', doc, navigatorObj);
            el.attributes.id = 'jsa';
            return el;
          }
          var found = walkTree(doc.documentElement, sel);
          if (found.length) return found[0];
          if (String(sel).indexOf('meta') === 0) return elementFor('meta', doc, navigatorObj);
          return null;
        },
        querySelectorAll: function (sel) { return new NodeList(walkTree(doc.documentElement, sel)); },
        getElementById: function (id) {
          var found = walkTree(doc.documentElement, '#' + id);
          return found[0] != null ? found[0] : null;
        },
        cookie: '', title: '', referrer: '',
        URL: 'https://duckduckgo.com/', domain: 'duckduckgo.com',
        readyState: 'complete', visibilityState: 'visible', hidden: false,
        location: null, defaultView: null
      };
      var html = new Element('html');
      var head = new Element('head');
      var body = new Element('body');
      html._kids.push(head, body);
      head.parentNode = html; body.parentNode = html;
      doc.documentElement = html; doc.head = head; doc.body = body;
      doc.all = new NodeList([html, head, body]);
      return doc;
    }

    function makeWindow(isTop, sharedNavigator) {
      var navigatorObj = sharedNavigator || {
        userAgent: USER_AGENT, webdriver: false,
        language: 'en-US', languages: ['en-US', 'en'], platform: 'Win32',
        vendor: 'Google Inc.', vendorSub: '', productSub: '20030107',
        appCodeName: 'Mozilla', appName: 'Netscape', appVersion: USER_AGENT,
        product: 'Gecko', hardwareConcurrency: 8, maxTouchPoints: 0,
        cookieEnabled: true, onLine: true, doNotTrack: null,
        javaEnabled: function () { return false; },
        mimeTypes: { length: 0 }, plugins: { length: 0 }
      };
      var win = {};
      Object.keys(STANDARD_GLOBALS).forEach(function (k) { win[k] = STANDARD_GLOBALS[k]; });
      win.navigator = navigatorObj;
      win.location = {
        href: isTop ? 'https://duckduckgo.com/' : 'about:srcdoc',
        origin: isTop ? 'https://duckduckgo.com' : 'null',
        protocol: isTop ? 'https:' : 'about:',
        host: isTop ? 'duckduckgo.com' : '', hostname: isTop ? 'duckduckgo.com' : '',
        pathname: isTop ? '/' : 'srcdoc', search: '', hash: ''
      };
      win.document = makeDocument(navigatorObj);
      win.document.location = win.location;
      win.document.defaultView = win;
      win.getComputedStyle = function () {
        return {
          getPropertyValue: function (n) { return n === 'display' ? 'block' : ''; },
          display: 'block', width: '100px', height: '100px', cssText: '', length: 0
        };
      };
      win.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24, pixelDepth: 24 };
      win.performance = {
        now: function () { return (Date.now() % 100000) + Math.random(); },
        timing: { navigationStart: Date.now() - 1000 },
        timeOrigin: Date.now() - 1000
      };
      win.innerWidth = 1920; win.innerHeight = 1080;
      win.outerWidth = 1920; win.outerHeight = 1080; win.devicePixelRatio = 1;
      win.Element = Element; win.HTMLElement = HTMLElement;
      win.HTMLDivElement = HTMLDivElement; win.HTMLIFrameElement = HTMLIFrameElement;
      win.HTMLScriptElement = HTMLScriptElement; win.NodeList = NodeList;
      win.btoa = function (s) { return Buffer.from(String(s), 'binary').toString('base64'); };
      win.atob = function (s) { return Buffer.from(String(s), 'base64').toString('binary'); };
      win.setTimeout = setTimeout; win.clearTimeout = clearTimeout;
      win.setInterval = setInterval; win.clearInterval = clearInterval;
      win.requestAnimationFrame = function (fn) { if (fn) fn(0); return 0; };
      win.cancelAnimationFrame = function () {};
      win.matchMedia = function () {
        return { matches: false, addListener: function () {}, removeListener: function () {},
                 addEventListener: function () {}, removeEventListener: function () {} };
      };
      win.console = console;
      win.__DDG_BE_VERSION__ = 'x';
      win.__DDG_FE_CHAT_HASH__ = 'x';
      win.Window = function Window() {};
      try { win[Symbol.toStringTag] = 'Window'; } catch (e) {}
      // Browsers expose self/window/top/parent as accessor properties; at
      // least one challenge flavor reads the `self` getter on an iframe.
      ['self', 'window', 'top', 'parent'].forEach(function (name) {
        Object.defineProperty(win, name, {
          get: function () { return win; }, enumerable: true, configurable: true
        });
      });
      return win;
    }

    var topWin = makeWindow(true, null);
    var sandbox = {};
    Object.keys(STANDARD_GLOBALS).forEach(function (k) { sandbox[k] = STANDARD_GLOBALS[k]; });
    sandbox.window = topWin;
    sandbox.document = topWin.document;
    sandbox.navigator = topWin.navigator;
    sandbox.location = topWin.location;
    sandbox.Element = Element; sandbox.HTMLElement = HTMLElement;
    sandbox.HTMLDivElement = HTMLDivElement; sandbox.HTMLIFrameElement = HTMLIFrameElement;
    sandbox.HTMLScriptElement = HTMLScriptElement; sandbox.NodeList = NodeList;
    sandbox.getComputedStyle = topWin.getComputedStyle;
    sandbox.screen = topWin.screen;
    sandbox.performance = topWin.performance;
    sandbox.matchMedia = topWin.matchMedia;
    sandbox.requestAnimationFrame = topWin.requestAnimationFrame;
    sandbox.btoa = topWin.btoa; sandbox.atob = topWin.atob;
    sandbox.setTimeout = setTimeout; sandbox.clearTimeout = clearTimeout;
    sandbox.setInterval = setInterval; sandbox.clearInterval = clearInterval;
    sandbox.console = console;
    sandbox.__DDG_BE_VERSION__ = 'x';
    sandbox.__DDG_FE_CHAT_HASH__ = 'x';
    Object.defineProperty(sandbox, 'self', { get: function () { return topWin; } });
    Object.defineProperty(sandbox, 'top', { get: function () { return topWin; } });
    vm.createContext(sandbox);
    return vm.runInContext(jsCode, sandbox, { timeout: 5000 });
  }

  function runChallengeInBrowser(jsCode) {
    // The decoded challenge is an async IIFE: "(async function(){...})()".
    // Global eval runs it against the real page (real DOM/navigator), which
    // is exactly the environment it fingerprints. A strict CSP on the host
    // page can block eval — that surfaces as an error to the caller.
    var indirectEval = eval;
    return indirectEval(jsCode);
  }

  // ------------------------------------------------------------ SSE parse --
  function createSSEParser(onChunk) {
    var state = { reply: '', images: [], titles: {}, seen: {} };
    function pushImage(img) {
      var key = img.url || (img.b64_image ? img.b64_image.slice(0, 64) + ':' + img.b64_image.length : null);
      if (!key || state.seen[key]) return;
      state.seen[key] = true;
      state.images.push(img);
    }
    function feedLine(line) {
      var trimmed = String(line).trim();
      if (trimmed.indexOf('data:') !== 0) return;
      var chunkText = trimmed.slice(5).trim();
      if (!chunkText || chunkText === '[DONE]') return;
      var chunk;
      try { chunk = JSON.parse(chunkText); } catch (e) { return; }
      if (chunk.message) {
        state.reply += chunk.message;
        if (onChunk) { try { onChunk(chunk.message, state.reply); } catch (e) {} }
      }
      var d = chunk.data;
      if (d && typeof d === 'object') {
        if (d.type === 'image-title' && d.title && chunk.id) state.titles[chunk.id] = d.title;
        if (typeof d.b64Image === 'string' && d.b64Image.length > 100) {
          var format = String(d.format || 'jpeg').toLowerCase();
          pushImage({
            type: 'generated',
            format: format,
            width: d.width || null,
            height: d.height || null,
            alt: (chunk.id && state.titles[chunk.id]) || null,
            image_model: d.imageModelDisplayName || null,
            b64_image: d.b64Image,
            data_url: 'data:image/' + format + ';base64,' + d.b64Image
          });
        }
        ['url', 'image', 'imageUrl', 'image_url', 'src'].forEach(function (f) {
          if (typeof d[f] === 'string' && /\.(png|jpe?g|webp|gif)(\?|$)/i.test(d[f])) {
            pushImage({ type: 'url', url: d[f], alt: d.alt || d.title || null });
          }
        });
      }
    }
    function feedText(text) {
      String(text).split('\n').forEach(feedLine);
    }
    function finish() {
      // Markdown images embedded in the assembled reply text.
      var re = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;
      var m;
      while ((m = re.exec(state.reply)) !== null) {
        pushImage({ type: 'url', url: m[2], alt: m[1] || null });
      }
      return { reply: state.reply.trim(), images: state.images };
    }
    return { feedLine: feedLine, feedText: feedText, finish: finish, state: state };
  }

  function parseSSE(text) {
    var parser = createSSEParser(null);
    parser.feedText(text);
    return parser.finish();
  }

  // -------------------------------------------------------- input shaping --
  function normalizeImagePart(image) {
    if (!image) return null;
    if (typeof image === 'string') {
      var m = image.match(/^data:([^;,]+);base64,/);
      if (!m) {
        throw DuckAIError('Image string must be a data URL: "data:image/png;base64,....".', { code: 'ERR_BAD_IMAGE' });
      }
      return { type: 'image', mimeType: m[1].toLowerCase(), image: image };
    }
    if (typeof image === 'object') {
      var dataUrl = image.data_url || image.dataUrl || (typeof image.image === 'string' ? image.image : null);
      if (dataUrl) return normalizeImagePart(dataUrl);
      if (typeof image.base64 === 'string') {
        var mime = image.mimeType || image.mime_type || 'image/png';
        return { type: 'image', mimeType: mime, image: 'data:' + mime + ';base64,' + image.base64 };
      }
    }
    throw DuckAIError('Image must be a data URL string or {base64, mimeType}.', { code: 'ERR_BAD_IMAGE' });
  }

  function normalizeMessages(input, opts) {
    var messages;
    if (typeof input === 'string') {
      messages = [{ role: 'user', content: input }];
    } else if (Array.isArray(input)) {
      messages = input.map(function (m) {
        if (typeof m === 'string') return { role: 'user', content: m };
        return { role: m.role || 'user', content: m.content };
      });
    } else {
      throw DuckAIError('chat() needs a message string or an array of {role, content}.', { code: 'ERR_BAD_INPUT' });
    }
    if (!messages.length) {
      throw DuckAIError('chat() needs at least one message.', { code: 'ERR_BAD_INPUT' });
    }

    var imageInput = opts.image != null ? opts.image : opts.images;
    if (imageInput != null) {
      var list = Array.isArray(imageInput) ? imageInput : [imageInput];
      var parts = list.map(normalizeImagePart).filter(Boolean);
      if (parts.length) {
        // Attach to the last user message, in the parts-array shape the
        // Duck AI web app itself sends (verified live).
        for (var i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === 'user') {
            var text = typeof messages[i].content === 'string'
              ? messages[i].content
              : 'Describe this image.';
            messages[i] = {
              role: 'user',
              content: [{ type: 'text', text: text }].concat(parts)
            };
            break;
          }
        }
      }
    }
    return messages;
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function explainHttpError(status, bodyText) {
    var snippet = String(bodyText || '').slice(0, 300);
    if (/ERR_BN_LIMIT/.test(snippet)) {
      return DuckAIError(
        'DuckDuckGo is rate-limiting this IP address (HTTP ' + status + ' ERR_BN_LIMIT). ' +
        'This happens especially from datacenter/server IPs (Render, Vercel, VPS). ' +
        'Try again later, run it from a home/mobile connection, or run it inside ' +
        'the user\'s app/browser so requests come from their IP. Upstream said: ' + snippet,
        { status: status, code: 'ERR_BN_LIMIT' }
      );
    }
    if (/ERR_CHALLENGE/.test(snippet)) {
      return DuckAIError(
        'DuckDuckGo rejected the challenge answer (HTTP ' + status + ' ERR_CHALLENGE) ' +
        'after all retries. The challenge flow may have changed. Upstream said: ' + snippet,
        { status: status, code: 'ERR_CHALLENGE' }
      );
    }
    if (status === 429) {
      return DuckAIError(
        'DuckDuckGo rate limit (HTTP 429) after all retries. Wait a bit and try again. Upstream said: ' + snippet,
        { status: status, code: 'ERR_RATE_LIMIT' }
      );
    }
    return DuckAIError('DuckDuckGo chat error HTTP ' + status + ': ' + snippet,
      { status: status, code: 'ERR_UPSTREAM' });
  }

  // -------------------------------------------------------------- client ---
  function DuckAI(options) {
    if (!(this instanceof DuckAI)) return new DuckAI(options);
    options = options || {};
    this.model = options.model || DEFAULT_MODEL;
    this.env = options.env || detectEnv();
    this.fetch = options.fetch || (typeof fetch !== 'undefined' ? fetch : null);
    this.maxAttempts = options.maxAttempts || 8;
    this.retryDelayMs = options.retryDelayMs != null ? options.retryDelayMs : 600;
    if (!this.fetch) {
      throw DuckAIError('No fetch() available. Use Node >= 18, a modern browser/WebView, or pass {fetch} in options.');
    }
  }

  DuckAI.create = function (options) { return new DuckAI(options); };
  DuckAI.MODELS = MODELS;
  DuckAI.DEFAULT_MODEL = DEFAULT_MODEL;
  DuckAI.DuckAIError = DuckAIError;

  DuckAI.prototype._headers = function (extra) {
    var headers = {};
    if (this.env === 'node') {
      headers['User-Agent'] = USER_AGENT;
      headers['Origin'] = ORIGIN;
      headers['Referer'] = ORIGIN + '/';
      headers['Accept-Language'] = 'en-US,en;q=0.9';
    }
    // Browsers/WebViews forbid setting User-Agent/Origin/Referer — the
    // browser sends its own, which is what a real duck.ai visit sends.
    Object.keys(extra || {}).forEach(function (k) { headers[k] = extra[k]; });
    return headers;
  };

  DuckAI.prototype._fetch = function (url, init) {
    var self = this;
    return Promise.resolve()
      .then(function () { return self.fetch(url, init); })
      .catch(function (err) {
        if (self.env === 'browser') {
          throw DuckAIError(
            'Request to DuckDuckGo was blocked by the browser (network/CORS error: ' +
            (err && err.message ? err.message : err) + '). DuckDuckGo sends no CORS ' +
            'headers, so a normal website on another origin cannot call it directly. ' +
            'For a website, run the included server.js and call your server instead. ' +
            'Direct browser use only works same-origin or inside an app WebView whose ' +
            'page base URL is https://duckduckgo.com/ (see examples/android).',
            { code: 'ERR_CORS_OR_NETWORK', cause: err }
          );
        }
        throw DuckAIError(
          'Network error talking to DuckDuckGo: ' + (err && err.message ? err.message : err),
          { code: 'ERR_NETWORK', cause: err }
        );
      });
  };

  DuckAI.prototype._solveChallenge = function () {
    var self = this;
    return this._fetch(STATUS_URL, {
      method: 'GET',
      headers: this._headers({ 'x-vqd-accept': '1', Accept: '*/*' })
    }).then(function (res) {
      if (res.status !== 200) {
        return Promise.resolve(res.text ? res.text() : '').then(function (t) {
          throw explainHttpError(res.status, t || 'status endpoint failed');
        });
      }
      var challengeB64 = res.headers && res.headers.get
        ? res.headers.get('x-vqd-hash-1')
        : null;
      if (!challengeB64) {
        throw DuckAIError(
          'Status endpoint returned no x-vqd-hash-1 challenge header — the flow may have changed.',
          { code: 'ERR_CHALLENGE_FORMAT' }
        );
      }
      var jsCode = base64ToUtf8(challengeB64);
      var startedAt = Date.now();
      var run = self.env === 'node'
        ? Promise.resolve().then(function () { return runChallengeInNode(jsCode); })
        : Promise.resolve().then(function () { return runChallengeInBrowser(jsCode); });
      return run.then(function (result) {
        return buildToken(result, startedAt, self.env);
      });
    });
  };

  /**
   * Chat with DuckAI.
   * @param {string|Array<{role:string,content:string}>} input
   * @param {object} [opts] {model, image, images, generateImage, onChunk(text, fullSoFar)}
   * @returns {Promise<{reply:string, images:Array, model:string}>}
   */
  DuckAI.prototype.chat = function (input, opts) {
    opts = opts || {};
    var self = this;
    var model = opts.model || this.model;
    var messages = normalizeMessages(input, opts);
    var hasImage = messages.some(function (m) { return Array.isArray(m.content); });

    var body = {
      model: model,
      messages: messages,
      canUseTools: false,
      reasoningEffort: 'none'
    };
    if (hasImage) body.canUploadFiles = true;
    if (opts.generateImage) {
      body.canDelegateImageGeneration = true;
      body.metadata = { toolChoice: { GenerateImage: true } };
    }
    var bodyJson = JSON.stringify(body);

    var attempt = 0;
    function tryOnce() {
      attempt++;
      return self._solveChallenge().then(function (token) {
        return self._fetch(CHAT_URL, {
          method: 'POST',
          headers: self._headers({
            'Content-Type': 'application/json',
            'x-vqd-hash-1': token,
            Accept: 'text/event-stream'
          }),
          body: bodyJson
        });
      }).then(function (res) {
        if (!res.ok) {
          return Promise.resolve(res.text ? res.text() : '').then(function (errText) {
            var retryable = res.status === 418 || res.status === 429;
            // ERR_BN_LIMIT is an IP limit, not a bad challenge answer:
            // re-solving will not help, fail fast with the explanation.
            if (/ERR_BN_LIMIT/.test(errText || '')) retryable = false;
            if (retryable && attempt < self.maxAttempts) {
              return sleep(self.retryDelayMs * attempt).then(tryOnce);
            }
            throw explainHttpError(res.status, errText);
          });
        }
        var parser = createSSEParser(opts.onChunk || null);
        if (res.body && typeof res.body.getReader === 'function') {
          var reader = res.body.getReader();
          var decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
          var buffer = '';
          function pump() {
            return reader.read().then(function (chunk) {
              if (chunk.done) {
                if (buffer) parser.feedLine(buffer);
                return finish();
              }
              buffer += decoder
                ? decoder.decode(chunk.value, { stream: true })
                : String(chunk.value);
              var lines = buffer.split('\n');
              buffer = lines.pop();
              lines.forEach(function (line) { parser.feedLine(line); });
              return pump();
            });
          }
          return pump();
        }
        return Promise.resolve(res.text()).then(function (text) {
          parser.feedText(text);
          return finish();
        });
        function finish() {
          var parsed = parser.finish();
          return { reply: parsed.reply, images: parsed.images, model: model };
        }
      }).catch(function (err) {
        // Transient network errors in Node: retry with a fresh challenge.
        if (self.env === 'node' && err && err.code === 'ERR_NETWORK' && attempt < self.maxAttempts) {
          return sleep(self.retryDelayMs * attempt).then(tryOnce);
        }
        throw err;
      });
    }
    return tryOnce();
  };

  /**
   * Live model list from DuckAI, with static fallback.
   * Returns an array of {id, name, provider, available,
   * supports_image_upload, image_creation}; the array has a `.source`
   * property: 'live' or 'static-fallback'. available=false means the model
   * needs a Duck AI subscription and cannot chat on the free tier.
   */
  DuckAI.prototype.models = function () {
    return this._fetch(MODELS_URL, {
      method: 'GET',
      headers: this._headers({ Accept: 'application/json' })
    }).then(function (res) {
      if (!res.ok) throw DuckAIError('Models endpoint HTTP ' + res.status, { status: res.status });
      return res.json();
    }).then(function (data) {
      if (!data || !Array.isArray(data.models) || !data.models.length) {
        throw DuckAIError('Models endpoint returned no models.');
      }
      var models = data.models.map(function (m) {
        return {
          id: m.id,
          name: m.name || m.id,
          provider: m.provider || null,
          available: m.entityHasAccess !== false,
          supports_image_upload: !!m.supportsImageUpload,
          image_creation: Array.isArray(m.supportedTools) &&
            m.supportedTools.indexOf('GenerateImage') !== -1
        };
      });
      models.source = 'live';
      return models;
    }).catch(function () {
      var fallback = MODELS.slice();
      fallback.source = 'static-fallback';
      return fallback;
    });
  };

  // Convenience one-shots: DuckAI.chat('hello'), DuckAI.models()
  DuckAI.chat = function (input, opts) { return new DuckAI(opts).chat(input, opts); };
  DuckAI.models = function (opts) { return new DuckAI(opts).models(); };

  // Internals, exposed for tests/debugging (not part of the stable API).
  DuckAI._internals = {
    buildToken: buildToken,
    parseSSE: parseSSE,
    normalizeMessages: normalizeMessages,
    sha256Base64Pure: sha256Base64Pure,
    base64ToUtf8: base64ToUtf8,
    utf8ToBase64: utf8ToBase64
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DuckAI;
  } else {
    global.DuckAI = DuckAI;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
