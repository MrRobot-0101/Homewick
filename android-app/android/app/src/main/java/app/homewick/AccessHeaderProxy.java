package app.homewick;

import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.Logger;
import com.getcapacitor.WebViewLocalServer;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Sends the family's access headers (see AccessHeaders) on the requests the WebView makes to
 * their Homewick server, so the app works behind a reverse proxy that insists on them.
 *
 * A WebView cannot be told "add this header to everything", so the work is split in two:
 *
 * - Requests WITHOUT a body (GET/HEAD: the page itself, scripts, styles, images, fonts, the
 *   service worker and what it fetches, media) are answered here. shouldInterceptRequest() sees
 *   every one of them; this class makes the same request natively with the extra headers and the
 *   WebView's cookies, and hands the answer back as a stream.
 * - Requests WITH a body (POST/PUT/PATCH/DELETE) cannot be re-made here, because the WebView
 *   does not show their body. The Homewick web app adds the headers to those itself
 *   (web/src/native/accessHeaders.ts); it is given them through a document-start script that only
 *   documents of the server's own origin receive. Requests that already carry the headers are
 *   left to the WebView, so nothing is ever fetched twice.
 *
 * The headers are secrets. They only ever go to the saved server's origin: a redirect to anywhere
 * else is followed without them (or handed back to the WebView when it is a page), and requests
 * to other origins are not touched at all.
 */
final class AccessHeaderProxy {

    /** Why a page of the app could not be loaded; passed on to www/offline.html. */
    static final String FAILURE_PROTECTED = "protected";
    static final String FAILURE_UNREACHABLE = "unreachable";
    static final String FAILURE_ERROR = "error";

    interface PageFailureListener {
        void onPageFailure(String reason);
    }

    private static final String TAG = "HomewickAccess";
    private static final int MAX_REDIRECTS = 5;
    private static final int CONNECT_TIMEOUT_MS = 30_000;
    private static final int READ_TIMEOUT_MS = 60_000;

    /**
     * Request headers of the WebView that are not copied on to the native request: the transport
     * sets its own, the cookie comes from the cookie store, and cache validators would produce a
     * "304 Not Modified" that cannot be passed back to a WebView.
     */
    private static final Set<String> NOT_FORWARDED = new HashSet<>(
        Arrays.asList(
            "accept-encoding",
            "connection",
            "content-length",
            "cookie",
            "host",
            "if-modified-since",
            "if-none-match",
            "keep-alive",
            "proxy-connection",
            "te",
            "transfer-encoding",
            "upgrade"
        )
    );

    /** Response headers that describe the connection rather than the answer, or are handled separately. */
    private static final Set<String> NOT_RETURNED = new HashSet<>(
        Arrays.asList("connection", "keep-alive", "proxy-connection", "set-cookie", "set-cookie2", "transfer-encoding", "upgrade")
    );

    private static final Pattern HEAD_TAG = Pattern.compile("<head(\\s[^>]*)?>", Pattern.CASE_INSENSITIVE);
    private static final Pattern HTML_TAG = Pattern.compile("<html(\\s[^>]*)?>", Pattern.CASE_INSENSITIVE);
    private static final Pattern DOCTYPE_TAG = Pattern.compile("<!doctype[^>]*>", Pattern.CASE_INSENSITIVE);

    private final Bridge bridge;
    private final AccessHeaders access;
    private final String userAgent;
    /** True when the WebView gives the headers to the web app by itself (see install()). */
    private final boolean documentStartScript;

    private AccessHeaderProxy(Bridge bridge, AccessHeaders access, String userAgent, boolean documentStartScript) {
        this.bridge = bridge;
        this.access = access;
        this.userAgent = userAgent;
        this.documentStartScript = documentStartScript;
    }

    /**
     * Wires everything up. Must be called on the main thread, after the Bridge exists and before
     * the WebView starts loading the server (MainActivity delays that first load for this reason).
     */
    static void install(final Bridge bridge, AccessHeaders access) {
        WebView webView = bridge.getWebView();

        String userAgent = null;
        try {
            userAgent = webView.getSettings().getUserAgentString();
        } catch (Exception ex) {
            userAgent = null;
        }

        // 1. Hand the headers to the web app before any of its own code runs, and only on the
        //    server's origin. (Never addJavascriptInterface: that would offer them to every page.)
        //    WebViews too old for this get the same script written into the page instead — see
        //    respond() — exactly where Capacitor puts its own bridge on such WebViews.
        boolean scriptAdded = false;
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(webView, access.documentStartScript(), Collections.singleton(access.origin()));
                scriptAdded = true;
            }
        } catch (Exception ex) {
            scriptAdded = false;
        }

        final AccessHeaderProxy proxy = new AccessHeaderProxy(bridge, access, userAgent, scriptAdded);

        // 2. Requests made by pages.
        bridge.setWebViewClient(new HomewickWebViewClient(bridge, proxy));

        // 3. Requests made by the service worker (its own script, precaching, runtime caching)
        //    never reach a WebViewClient. This replaces the client Capacitor set a moment ago and
        //    still falls back to what that one did.
        try {
            ServiceWorkerController.getInstance().setServiceWorkerClient(
                new ServiceWorkerClient() {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                        WebResourceResponse response = proxy.intercept(request, null);
                        if (response != null) {
                            return response;
                        }
                        WebViewLocalServer localServer = bridge.getLocalServer();
                        return localServer == null ? null : localServer.shouldInterceptRequest(request);
                    }
                }
            );
        } catch (Exception ex) {
            Logger.warn(TAG, "Service workers are not available in this WebView");
        }
    }

    /**
     * Answers a request natively with the access headers added, or returns null when the request
     * is not this class's business (another origin, a request with a body, one that already has
     * the headers, one of Capacitor's internal routes) and must be handled the normal way.
     * Called on the WebView's background threads; it blocks until the response headers arrive.
     */
    WebResourceResponse intercept(WebResourceRequest request, PageFailureListener pageFailures) {
        boolean mainFrame = false;
        try {
            if (request == null) {
                return null;
            }
            Uri uri = request.getUrl();
            if (!access.matchesOrigin(uri)) {
                return null;
            }
            String method = request.getMethod();
            boolean head = "HEAD".equalsIgnoreCase(method);
            if (!head && !"GET".equalsIgnoreCase(method)) {
                return null;
            }
            String path = uri.getPath() == null ? "" : uri.getPath();
            if (
                path.startsWith(Bridge.CAPACITOR_FILE_START) ||
                path.startsWith(Bridge.CAPACITOR_CONTENT_START) ||
                path.startsWith(Bridge.CAPACITOR_HTTP_INTERCEPTOR_START)
            ) {
                return null;
            }
            Map<String, String> requestHeaders = request.getRequestHeaders();
            if (requestHeaders == null) {
                requestHeaders = Collections.emptyMap();
            }
            if (access.carriedBy(requestHeaders)) {
                return null;
            }
            if (isFromElsewhere(requestHeaders)) {
                return null;
            }

            mainFrame = request.isForMainFrame();
            // isForMainFrame() is false for an iframe and a fetch alike; only navigations send this header.
            boolean document = mainFrame || findHeader(requestHeaders, "Upgrade-Insecure-Requests") != null;
            return fetch(uri, path, head, requestHeaders, mainFrame, document, pageFailures);
        } catch (Exception ex) {
            // Unreachable, timed out, TLS failure… Never fall back to the WebView's own request:
            // it would go out without the headers and count as a failed attempt at the proxy.
            Logger.warn(TAG, "Request to the Homewick server failed (" + ex.getClass().getSimpleName() + ")");
            if (mainFrame && pageFailures != null) {
                pageFailures.onPageFailure(FAILURE_UNREACHABLE);
            }
            return synthetic(504, "Gateway Timeout");
        }
    }

    /**
     * True when the request says it was started by a page of some other site (say, an embedded
     * frame). Such a request is left alone — it goes out as the WebView would send it, without the
     * access headers — so that nothing but Homewick's own pages (and the app's bundled error page,
     * which checks whether the server is back) can make the app spend its credentials.
     */
    private boolean isFromElsewhere(Map<String, String> requestHeaders) {
        String initiator = findHeader(requestHeaders, "Origin");
        if (initiator == null || initiator.isEmpty() || initiator.equals("null")) {
            initiator = findHeader(requestHeaders, "Referer");
        }
        if (initiator == null || initiator.isEmpty() || initiator.equals("null")) {
            return false;
        }
        Uri from = Uri.parse(initiator);
        if (from.getScheme() == null || from.getHost() == null) {
            return false;
        }
        if (access.matchesOrigin(from)) {
            return false;
        }
        boolean bundled = from.getScheme().equalsIgnoreCase(bridge.getScheme()) && from.getHost().equalsIgnoreCase(bridge.getHost());
        return !bundled;
    }

    private WebResourceResponse fetch(
        Uri uri,
        String path,
        boolean head,
        Map<String, String> requestHeaders,
        boolean mainFrame,
        boolean document,
        PageFailureListener pageFailures
    ) throws IOException {
        String accept = findHeader(requestHeaders, "Accept");
        boolean eventStream = accept != null && accept.toLowerCase(Locale.ROOT).contains("text/event-stream");

        URL url = new URL(uri.toString());
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            // Decided afresh for every hop: the headers and the cookies only go to the server itself.
            boolean trusted = access.matchesOrigin(url);
            HttpURLConnection connection = open(url, head, requestHeaders, trusted, eventStream);
            int status;
            try {
                status = connection.getResponseCode();
            } catch (IOException | RuntimeException ex) {
                connection.disconnect();
                throw ex;
            }
            if (trusted) {
                storeCookies(url, connection);
            }

            String location = isRedirect(status) ? connection.getHeaderField("Location") : null;
            if (location == null || location.trim().isEmpty()) {
                return respond(connection, url, status, head, mainFrame, document && trusted, pageFailures);
            }

            // A WebResourceResponse cannot carry a 3xx status, so redirects are followed here.
            connection.disconnect();
            URL next = new URL(url, location.trim());
            String protocol = next.getProtocol() == null ? "" : next.getProtocol().toLowerCase(Locale.ROOT);
            if (!protocol.equals("http") && !protocol.equals("https")) {
                break;
            }
            if (document) {
                boolean nextTrusted = access.matchesOrigin(next);
                if (mainFrame && !nextTrusted && !path.startsWith("/api/")) {
                    // Homewick never sends its own pages to another site. This is the proxy in front
                    // of it bouncing the app to its sign-in page: the headers are missing or wrong.
                    if (pageFailures != null) {
                        pageFailures.onPageFailure(FAILURE_PROTECTED);
                    }
                    return synthetic(401, "Unauthorized");
                }
                // Let the WebView make the move itself, so the page ends up with its real address
                // (and so another site's page is never shown under the server's origin).
                return redirectPage(next, nextTrusted);
            }
            url = next;
        }

        if (mainFrame && pageFailures != null) {
            pageFailures.onPageFailure(FAILURE_UNREACHABLE);
        }
        return synthetic(502, "Bad Gateway");
    }

    private HttpURLConnection open(URL url, boolean head, Map<String, String> requestHeaders, boolean trusted, boolean eventStream)
        throws IOException {
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setRequestMethod(head ? "HEAD" : "GET");
        connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
        // An event stream stays open and quiet for as long as nothing changes.
        connection.setReadTimeout(eventStream ? 0 : READ_TIMEOUT_MS);
        connection.setUseCaches(false);

        boolean hasUserAgent = false;
        for (Map.Entry<String, String> entry : requestHeaders.entrySet()) {
            String name = entry.getKey();
            String value = entry.getValue();
            if (name == null || value == null) {
                continue;
            }
            String lower = name.toLowerCase(Locale.ROOT);
            if (NOT_FORWARDED.contains(lower)) {
                continue;
            }
            if (!trusted && (access.isConfiguredName(name) || lower.equals("authorization") || lower.equals("referer"))) {
                continue;
            }
            if (lower.equals("user-agent")) {
                hasUserAgent = true;
            }
            setHeader(connection, name, value);
        }
        if (!hasUserAgent && userAgent != null) {
            setHeader(connection, "User-Agent", userAgent);
        }

        if (trusted) {
            access.applyTo(connection);
            String cookies = CookieManager.getInstance().getCookie(url.toString());
            if (cookies != null && !cookies.isEmpty()) {
                setHeader(connection, "Cookie", cookies);
            }
        }
        return connection;
    }

    /** The platform refuses header values with unusual characters; such a header is simply left out. */
    private static void setHeader(HttpURLConnection connection, String name, String value) {
        try {
            connection.setRequestProperty(name, value);
        } catch (RuntimeException ex) {
            // Deliberately not logged: the value may be private.
        }
    }

    /** The WebView never sees the native response, so its cookie store is updated by hand. */
    private static void storeCookies(URL url, HttpURLConnection connection) {
        Map<String, List<String>> fields = connection.getHeaderFields();
        if (fields == null) {
            return;
        }
        CookieManager cookieManager = CookieManager.getInstance();
        String target = url.toString();
        for (Map.Entry<String, List<String>> entry : fields.entrySet()) {
            String name = entry.getKey();
            if (name == null || !name.equalsIgnoreCase("Set-Cookie") || entry.getValue() == null) {
                continue;
            }
            for (String cookie : entry.getValue()) {
                if (cookie != null && !cookie.isEmpty()) {
                    cookieManager.setCookie(target, cookie);
                }
            }
        }
    }

    private static boolean isRedirect(int status) {
        return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
    }

    private WebResourceResponse respond(
        HttpURLConnection connection,
        URL url,
        int status,
        boolean head,
        boolean mainFrame,
        boolean injectable,
        PageFailureListener pageFailures
    ) throws IOException {
        if (status < 100 || status > 599 || (status >= 300 && status <= 399)) {
            // Not something a WebResourceResponse may carry (it throws for these).
            connection.disconnect();
            if (mainFrame && pageFailures != null) {
                pageFailures.onPageFailure(FAILURE_ERROR);
            }
            return synthetic(502, "Bad Gateway");
        }
        if (mainFrame && status >= 400 && pageFailures != null) {
            pageFailures.onPageFailure(status == 401 || status == 403 || status == 407 ? FAILURE_PROTECTED : FAILURE_ERROR);
        }

        Map<String, String> headers = new LinkedHashMap<>();
        String contentType = null;
        Map<String, List<String>> fields = connection.getHeaderFields();
        if (fields != null) {
            for (Map.Entry<String, List<String>> entry : fields.entrySet()) {
                String name = entry.getKey();
                List<String> values = entry.getValue();
                if (name == null || values == null || values.isEmpty()) {
                    continue;
                }
                String lower = name.toLowerCase(Locale.ROOT);
                if (lower.equals("content-type")) {
                    // Given to the WebView as the MIME type and encoding below, not as a header.
                    contentType = values.get(0);
                    continue;
                }
                if (NOT_RETURNED.contains(lower) || lower.startsWith("x-android-")) {
                    continue;
                }
                StringBuilder joined = new StringBuilder();
                for (String value : values) {
                    if (value == null) {
                        continue;
                    }
                    if (joined.length() > 0) {
                        joined.append(", ");
                    }
                    joined.append(value);
                }
                headers.put(name, joined.toString());
            }
        }

        String mimeType = null;
        String charset = null;
        if (contentType != null) {
            String[] parts = contentType.split(";");
            mimeType = parts[0].trim().toLowerCase(Locale.ROOT);
            for (int i = 1; i < parts.length; i++) {
                String part = parts[i].trim();
                if (part.toLowerCase(Locale.ROOT).startsWith("charset=")) {
                    charset = part.substring("charset=".length()).trim().replace("\"", "");
                }
            }
            if (mimeType.isEmpty()) {
                mimeType = null;
            }
            if (charset != null && charset.isEmpty()) {
                charset = null;
            }
        }
        if (mimeType == null) {
            mimeType = guessMimeType(url.getPath());
        }

        // Streams: nothing is buffered here, so large photos and never-ending event streams are fine.
        InputStream body = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        if (body == null) {
            body = new ByteArrayInputStream(new byte[0]);
        }

        if (injectable && !head && "text/html".equals(mimeType)) {
            if (!documentStartScript) {
                body = injectIntoHtml(body, charset, "<script>" + access.documentStartScript() + "</script>");
                charset = "UTF-8";
                removeHeader(headers, "Content-Length");
            }
            // On WebViews without document-start scripts Capacitor writes its bridge into pages it
            // fetches itself. This page was fetched here instead, so ask Capacitor to do the same
            // to it; on every other WebView this returns the stream untouched.
            WebViewLocalServer localServer = bridge.getLocalServer();
            if (localServer != null) {
                InputStream injected = localServer.getJavaScriptInjectedStream(body);
                if (injected != body) {
                    body = injected;
                    charset = "UTF-8";
                    removeHeader(headers, "Content-Length");
                }
            }
        }

        return new WebResourceResponse(mimeType, charset, status, reasonPhrase(connection, status), headers, body);
    }

    private static String findHeader(Map<String, String> headers, String name) {
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (entry.getKey() != null && entry.getKey().equalsIgnoreCase(name)) {
                return entry.getValue() == null ? "" : entry.getValue();
            }
        }
        return null;
    }

    private static void removeHeader(Map<String, String> headers, String name) {
        String found = null;
        for (String key : headers.keySet()) {
            if (key.equalsIgnoreCase(name)) {
                found = key;
                break;
            }
        }
        if (found != null) {
            headers.remove(found);
        }
    }

    private static String guessMimeType(String path) {
        if (path == null) {
            return null;
        }
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
            return "text/javascript";
        }
        if (lower.endsWith(".wasm")) {
            return "application/wasm";
        }
        if (lower.endsWith(".webmanifest")) {
            return "application/manifest+json";
        }
        try {
            return URLConnection.guessContentTypeFromName(lower);
        } catch (Exception ex) {
            return null;
        }
    }

    /** The reason phrase must be present and plain ASCII, or WebResourceResponse throws. */
    private static String reasonPhrase(HttpURLConnection connection, int status) {
        String message = null;
        try {
            message = connection.getResponseMessage();
        } catch (IOException ex) {
            message = null;
        }
        if (message != null) {
            message = message.trim();
            boolean plain = !message.isEmpty();
            for (int i = 0; plain && i < message.length(); i++) {
                char c = message.charAt(i);
                plain = c >= 0x20 && c <= 0x7e;
            }
            if (plain) {
                return message;
            }
        }
        switch (status) {
            case 200:
                return "OK";
            case 201:
                return "Created";
            case 202:
                return "Accepted";
            case 204:
                return "No Content";
            case 206:
                return "Partial Content";
            case 400:
                return "Bad Request";
            case 401:
                return "Unauthorized";
            case 403:
                return "Forbidden";
            case 404:
                return "Not Found";
            case 405:
                return "Method Not Allowed";
            case 409:
                return "Conflict";
            case 413:
                return "Payload Too Large";
            case 416:
                return "Range Not Satisfiable";
            case 429:
                return "Too Many Requests";
            case 500:
                return "Internal Server Error";
            case 502:
                return "Bad Gateway";
            case 503:
                return "Service Unavailable";
            case 504:
                return "Gateway Timeout";
            default:
                if (status < 200) {
                    return "Informational";
                }
                if (status < 300) {
                    return "OK";
                }
                return status < 500 ? "Client Error" : "Server Error";
        }
    }

    /** Reads an HTML page and puts `snippet` first in its head. Only used on old WebViews. */
    private static InputStream injectIntoHtml(InputStream body, String charsetName, String snippet) throws IOException {
        Charset charset = StandardCharsets.UTF_8;
        if (charsetName != null) {
            try {
                charset = Charset.forName(charsetName);
            } catch (Exception ex) {
                charset = StandardCharsets.UTF_8;
            }
        }
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = body.read(buffer)) != -1) {
                bytes.write(buffer, 0, read);
            }
        } finally {
            body.close();
        }
        String html = new String(bytes.toByteArray(), charset);

        int at = 0;
        Matcher matcher = HEAD_TAG.matcher(html);
        if (matcher.find()) {
            at = matcher.end();
        } else {
            matcher = HTML_TAG.matcher(html);
            if (matcher.find()) {
                at = matcher.end();
            } else {
                matcher = DOCTYPE_TAG.matcher(html);
                if (matcher.find()) {
                    at = matcher.end();
                }
            }
        }
        String result = html.substring(0, at) + snippet + html.substring(at);
        return new ByteArrayInputStream(result.getBytes(StandardCharsets.UTF_8));
    }

    /** An empty answer made up here, for when the server's own cannot be passed on. */
    private static WebResourceResponse synthetic(int status, String reason) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "UTF-8", status, reason, headers, new ByteArrayInputStream(new byte[0]));
    }

    /**
     * A tiny page that sends the WebView on to where the server redirected a page request.
     * The WebView then treats it like any other navigation: a page on the server comes back
     * through intercept(); anything else goes through Capacitor's usual rules, which hand other
     * sites to the phone's browser. In that case this page steps back into Homewick by itself.
     */
    private static WebResourceResponse redirectPage(URL target, boolean sameOrigin) {
        String address = target.toString();
        String script = "location.replace(" + JSONObject.quote(address).replace("<", "\\u003c") + ");";
        if (!sameOrigin) {
            script += "setTimeout(function(){if(history.length>1){history.back();}else{location.replace('/');}},1500);";
        }
        String html =
            "<!doctype html><html><head><meta charset=\"utf-8\">" +
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
            "<meta name=\"color-scheme\" content=\"light dark\"><meta name=\"referrer\" content=\"no-referrer\">" +
            "<title>Homewick</title></head><body style=\"font-family:system-ui,sans-serif;padding:24px\">" +
            "<p>" +
            (sameOrigin ? "One moment…" : "Continuing in your browser…") +
            "</p><p><a href=\"" +
            escapeHtml(address) +
            "\">Continue</a> · <a href=\"/\">Back to Homewick</a></p><script>" +
            script +
            "</script></body></html>";
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Referrer-Policy", "no-referrer");
        return new WebResourceResponse("text/html", "UTF-8", 200, "OK", headers, new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
    }

    private static String escapeHtml(String text) {
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
    }
}
