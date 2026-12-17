package com.example.duckai;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;

/**
 * Minimal DuckAI-in-an-APK example. No AndroidX, no dependencies.
 *
 * Two WebViews:
 *  - engineWebView (hidden, 1x1): loads assets/engine.html with base URL
 *    https://duckduckgo.com/ and duckai.js inlined. It runs the whole
 *    wrapper inside the phone — requests go from the user's IP straight
 *    to DuckDuckGo. No server, no API key, no proxy.
 *  - uiWebView (visible): loads assets/ui.html, the chat screen.
 *
 * This Activity only passes JSON messages between the two:
 *   UI  --AndroidBridge.send(json)-->  engine  window.__duckHandle(json)
 *   UI  <--window.__duckEvent(json)--  engine  AndroidBridge.post(json)
 *
 * To plug this into your own app, copy the assets + this file, or keep
 * your own UI and reuse only the engine WebView + bridge. See
 * README-android.md.
 */
public class MainActivity extends Activity {

    // Normal Android Chrome UA (the default WebView UA contains "; wv",
    // which looks like a bot to fingerprint checks).
    private static final String USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

    private static final int FILE_CHOOSER_REQUEST = 1001;

    private WebView engineWebView;
    private WebView uiWebView;
    private ValueCallback<Uri[]> filePathCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);

        uiWebView = new WebView(this);
        configure(uiWebView);
        uiWebView.addJavascriptInterface(new UiBridge(), "AndroidBridge");
        uiWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView webView,
                                             ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("image/*");
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });
        root.addView(uiWebView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Hidden but attached and laid out at 1x1: a GONE WebView can have
        // its JavaScript timers throttled, which would stall the engine.
        engineWebView = new WebView(this);
        configure(engineWebView);
        engineWebView.addJavascriptInterface(new EngineBridge(), "AndroidBridge");
        root.addView(engineWebView, new FrameLayout.LayoutParams(1, 1));

        setContentView(root);

        uiWebView.loadUrl("file:///android_asset/ui.html");
        loadEngine();
    }

    private void configure(WebView webView) {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUserAgentString(USER_AGENT);
        settings.setMediaPlaybackRequiresUserGesture(false);
        webView.setWebViewClient(new WebViewClient());
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
    }

    private void loadEngine() {
        try {
            String engineHtml = readAsset("engine.html");
            String duckaiJs = readAsset("duckai.js");
            String html = engineHtml.replace(
                    "<!--DUCKAI_JS-->",
                    "<script>\n" + duckaiJs + "\n</script>");
            // Base URL = duckduckgo.com makes the page same-origin with the
            // DuckDuckGo endpoints, so fetch() is not blocked by CORS.
            engineWebView.loadDataWithBaseURL(
                    "https://duckduckgo.com/", html, "text/html", "utf-8", null);
        } catch (Exception e) {
            // Assets missing: chat will report errors through the UI bridge.
        }
    }

    private String readAsset(String name) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (InputStream in = getAssets().open(name);
             BufferedReader reader = new BufferedReader(
                     new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line).append('\n');
            }
        }
        return sb.toString();
    }

    private void evalOnUi(String js) {
        runOnUiThread(() -> uiWebView.evaluateJavascript(js, null));
    }

    private void evalOnEngine(String js) {
        runOnUiThread(() -> engineWebView.evaluateJavascript(js, null));
    }

    /** UI page -> engine page. */
    private class UiBridge {
        @JavascriptInterface
        public void send(String json) {
            evalOnEngine("window.__duckHandle(" + JSONObject.quote(json) + ")");
        }
    }

    /** Engine page -> UI page. Only event posts; nothing sensitive. */
    private class EngineBridge {
        @JavascriptInterface
        public void post(String json) {
            evalOnUi("window.__duckEvent(" + JSONObject.quote(json) + ")");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    protected void onDestroy() {
        if (engineWebView != null) engineWebView.destroy();
        if (uiWebView != null) uiWebView.destroy();
        super.onDestroy();
    }
}
