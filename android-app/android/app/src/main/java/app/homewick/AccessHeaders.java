package app.homewick;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The extra HTTP request headers a family has asked the app to send to their Homewick server —
 * for example the access token of a reverse proxy (Pangolin, Cloudflare Access…) that sits in
 * front of it and turns away any request that does not carry them.
 *
 * They are typed on the connect screen (www/connect.js) and stored by the Preferences plugin
 * under "homewick.headers" as JSON: [{"name":"…","value":"…"}]. An instance of this class pairs
 * them with the one origin they may be sent to: the saved server's. Nothing here ever logs a
 * value or puts one in a URL.
 */
final class AccessHeaders {

    /** The SharedPreferences file used by the @capacitor/preferences plugin. */
    static final String PREFS_GROUP = "CapacitorStorage";
    static final String KEY_HEADERS = "homewick.headers";
    /** The address the saved headers were entered for. They are only ever sent to that address. */
    static final String KEY_HEADERS_ORIGIN = "homewick.headersOrigin";

    private static final int MAX_HEADERS = 8;
    private static final int MAX_NAME_LENGTH = 64;
    private static final int MAX_VALUE_LENGTH = 4096;

    /**
     * Names the app must not let anyone set: the ones browsers reserve for themselves (the page's
     * own fetch() could not send them anyway) and the ones that would change what a request means.
     * Keep in step with FORBIDDEN_NAMES in www/connect.js. "Authorization" is deliberately allowed.
     */
    private static final Set<String> FORBIDDEN_NAMES = new HashSet<>(
        Arrays.asList(
            "accept",
            "accept-charset",
            "accept-encoding",
            "accept-language",
            "access-control-request-headers",
            "access-control-request-method",
            "cache-control",
            "connection",
            "content-encoding",
            "content-length",
            "content-type",
            "cookie",
            "cookie2",
            "date",
            "dnt",
            "expect",
            "host",
            "if-match",
            "if-modified-since",
            "if-none-match",
            "if-range",
            "if-unmodified-since",
            "keep-alive",
            "origin",
            "pragma",
            "range",
            "referer",
            "set-cookie",
            "te",
            "trailer",
            "transfer-encoding",
            "upgrade",
            "user-agent",
            "via",
            "x-http-method",
            "x-http-method-override",
            "x-method-override"
        )
    );

    static final class Header {

        final String name;
        final String lowerName;
        final String value;

        Header(String name, String value) {
            this.name = name;
            this.lowerName = name.toLowerCase(Locale.ROOT);
            this.value = value;
        }
    }

    private final String scheme;
    private final String host;
    private final int port;
    private final String origin;
    private final List<Header> headers;

    private AccessHeaders(String scheme, String host, int port, String origin, List<Header> headers) {
        this.scheme = scheme;
        this.host = host;
        this.port = port;
        this.origin = origin;
        this.headers = Collections.unmodifiableList(headers);
    }

    /** The saved headers for the saved server, or null when there are none (the usual case). */
    static AccessHeaders load(Context context, String serverUrl) {
        try {
            if (serverUrl == null) {
                return null;
            }
            URL parsed = new URL(serverUrl);
            String scheme = parsed.getProtocol() == null ? "" : parsed.getProtocol().toLowerCase(Locale.ROOT);
            if (!scheme.equals("http") && !scheme.equals("https")) {
                return null;
            }
            String host = normaliseHost(parsed.getHost());
            if (host.isEmpty()) {
                return null;
            }
            int defaultPort = defaultPort(scheme);
            int port = parsed.getPort() == -1 ? defaultPort : parsed.getPort();

            SharedPreferences prefs = context.getSharedPreferences(PREFS_GROUP, Context.MODE_PRIVATE);
            List<Header> headers = parse(prefs.getString(KEY_HEADERS, null));
            if (headers.isEmpty()) {
                return null;
            }

            String originHost = host.indexOf(':') >= 0 ? "[" + host + "]" : host;
            String origin = scheme + "://" + originHost + (port == defaultPort ? "" : ":" + port);

            String enteredFor = prefs.getString(KEY_HEADERS_ORIGIN, null);
            if (enteredFor == null || enteredFor.isEmpty()) {
                // Headers saved by an older version were paired with the server saved at the time: keep that pairing.
                prefs.edit().putString(KEY_HEADERS_ORIGIN, origin).apply();
            } else if (!sameOrigin(enteredFor, origin)) {
                // They were typed for another address: never hand them to this one.
                return null;
            }
            return new AccessHeaders(scheme, host, port, origin, headers);
        } catch (Exception ex) {
            return null;
        }
    }

    /** Whether two origins ("https://host", "http://host:4000") are the same one, ignoring case and a default port. */
    static boolean sameOrigin(String a, String b) {
        try {
            URL first = new URL(a);
            URL second = new URL(b);
            String scheme = first.getProtocol().toLowerCase(Locale.ROOT);
            if (!scheme.equals(second.getProtocol().toLowerCase(Locale.ROOT))) {
                return false;
            }
            int port1 = first.getPort() == -1 ? defaultPort(scheme) : first.getPort();
            int port2 = second.getPort() == -1 ? defaultPort(scheme) : second.getPort();
            return port1 == port2 && normaliseHost(first.getHost()).equals(normaliseHost(second.getHost()));
        } catch (Exception ex) {
            return false;
        }
    }

    /** Reads the stored JSON, keeping only entries that are safe to put on the wire. */
    static List<Header> parse(String json) {
        List<Header> result = new ArrayList<>();
        if (json == null || json.trim().isEmpty()) {
            return result;
        }
        try {
            JSONArray array = new JSONArray(json);
            Set<String> seen = new HashSet<>();
            for (int i = 0; i < array.length() && result.size() < MAX_HEADERS; i++) {
                JSONObject entry = array.optJSONObject(i);
                if (entry == null) {
                    continue;
                }
                String name = entry.optString("name", "").trim();
                String value = entry.optString("value", "").trim();
                if (!isValidName(name) || !isValidValue(value)) {
                    continue;
                }
                if (!seen.add(name.toLowerCase(Locale.ROOT))) {
                    continue;
                }
                result.add(new Header(name, value));
            }
        } catch (Exception ex) {
            result.clear();
        }
        return result;
    }

    /** An HTTP token (RFC 9110) that is not on the forbidden list. */
    static boolean isValidName(String name) {
        if (name == null || name.isEmpty() || name.length() > MAX_NAME_LENGTH) {
            return false;
        }
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            boolean alphanumeric = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
            if (!alphanumeric && "!#$%&'*+-.^_`|~".indexOf(c) < 0) {
                return false;
            }
        }
        String lower = name.toLowerCase(Locale.ROOT);
        return !FORBIDDEN_NAMES.contains(lower) && !lower.startsWith("proxy-") && !lower.startsWith("sec-");
    }

    /** Visible ASCII (spaces allowed inside): no control characters, so no CR/LF header injection. */
    static boolean isValidValue(String value) {
        if (value == null || value.isEmpty() || value.length() > MAX_VALUE_LENGTH) {
            return false;
        }
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c > 0x7e) {
                return false;
            }
        }
        return true;
    }

    private static int defaultPort(String scheme) {
        return "https".equalsIgnoreCase(scheme) ? 443 : 80;
    }

    private static String normaliseHost(String host) {
        if (host == null) {
            return "";
        }
        String value = host.trim().toLowerCase(Locale.ROOT);
        if (value.startsWith("[") && value.endsWith("]")) {
            value = value.substring(1, value.length() - 1);
        }
        return value;
    }

    private boolean matches(String otherScheme, String otherHost, int otherPort) {
        if (otherScheme == null || otherHost == null) {
            return false;
        }
        String lowerScheme = otherScheme.toLowerCase(Locale.ROOT);
        if (!scheme.equals(lowerScheme) || !host.equals(normaliseHost(otherHost))) {
            return false;
        }
        return port == (otherPort == -1 ? defaultPort(lowerScheme) : otherPort);
    }

    /** True only for URLs on the saved server's own origin — the only place the headers may go. */
    boolean matchesOrigin(Uri uri) {
        return uri != null && matches(uri.getScheme(), uri.getHost(), uri.getPort());
    }

    boolean matchesOrigin(URL url) {
        return url != null && matches(url.getProtocol(), url.getHost(), url.getPort());
    }

    /** For example "https://homewick.example.com" or "http://192.168.1.20:4000". */
    String origin() {
        return origin;
    }

    /** True when a request already carries every configured header (the web app added them itself). */
    boolean carriedBy(Map<String, String> requestHeaders) {
        if (requestHeaders == null || requestHeaders.isEmpty()) {
            return false;
        }
        for (Header header : headers) {
            boolean found = false;
            for (String key : requestHeaders.keySet()) {
                if (key != null && key.equalsIgnoreCase(header.name)) {
                    found = true;
                    break;
                }
            }
            if (!found) {
                return false;
            }
        }
        return true;
    }

    /** True when the given request header name is one of the configured ones. */
    boolean isConfiguredName(String name) {
        if (name == null) {
            return false;
        }
        String lower = name.toLowerCase(Locale.ROOT);
        for (Header header : headers) {
            if (header.lowerName.equals(lower)) {
                return true;
            }
        }
        return false;
    }

    /** Adds the headers to a native request. Callers must have checked matchesOrigin() first. */
    void applyTo(HttpURLConnection connection) {
        for (Header header : headers) {
            connection.setRequestProperty(header.name, header.value);
        }
    }

    /**
     * JavaScript that hands the headers to the Homewick web app (web/src/native/accessHeaders.ts),
     * which adds them to its own fetch()/XMLHttpRequest calls — the requests with a body, which
     * the native side cannot re-send. It is only ever given to documents of the server's origin,
     * and checks that again itself. The web app deletes the property as soon as it has read it.
     */
    String documentStartScript() {
        JSONArray array = new JSONArray();
        try {
            for (Header header : headers) {
                JSONObject entry = new JSONObject();
                entry.put("name", header.name);
                entry.put("value", header.value);
                array.put(entry);
            }
        } catch (Exception ex) {
            array = new JSONArray();
        }
        // "<" is escaped so the text is also safe inside an inline <script> element.
        String json = array.toString().replace("<", "\\u003c");
        String originJson = JSONObject.quote(origin).replace("<", "\\u003c");
        return (
            "(function(){try{if(window.location.origin!==" +
            originJson +
            ")return;Object.defineProperty(window,'__homewickAccessHeaders',{value:" +
            json +
            ",configurable:true,enumerable:false,writable:false});}catch(e){}})();"
        );
    }
}
