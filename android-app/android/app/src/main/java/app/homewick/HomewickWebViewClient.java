package app.homewick;

import android.os.Handler;
import android.os.Looper;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/**
 * Capacitor's own WebViewClient, plus the family's access headers on page requests to their
 * Homewick server (see AccessHeaderProxy). Only installed when such headers have been saved.
 *
 * Everything this class does not answer itself goes to Capacitor unchanged: the bundled
 * offline.html, the /__homewick/* links, Capacitor's internal routes, other sites, requests with
 * a body, and requests the web app already put the headers on.
 */
final class HomewickWebViewClient extends BridgeWebViewClient {

    private final Bridge bridge;
    private final AccessHeaderProxy proxy;
    private final Handler mainThread = new Handler(Looper.getMainLooper());
    /** Why the last page of the app failed to load, for offline.html. */
    private volatile String pageFailure = null;

    HomewickWebViewClient(Bridge bridge, AccessHeaderProxy proxy) {
        super(bridge);
        this.bridge = bridge;
        this.proxy = proxy;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(final WebView view, WebResourceRequest request) {
        WebResourceResponse response = proxy.intercept(request, reason -> showErrorPage(view, reason));
        if (response != null) {
            return response;
        }
        return super.shouldInterceptRequest(view, request);
    }

    /**
     * A page of the app could not be loaded (called on a background thread). Capacitor shows the
     * error page when the WebView reports a failed page load; doing it here as well means the
     * family is never left looking at a proxy's bare "401 Unauthorized".
     */
    private void showErrorPage(final WebView view, String reason) {
        pageFailure = reason;
        final String errorUrl = bridge.getErrorUrl();
        if (errorUrl == null) {
            return;
        }
        mainThread.post(() -> {
            try {
                view.loadUrl(errorUrl);
            } catch (Exception ex) {
                // The WebView is gone; nothing to show the page in.
            }
        });
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        super.onPageFinished(view, url);
        try {
            // offline.html has no plugin bridge, so it is told this way that access headers are
            // in use and whether the server (or the proxy in front of it) turned the app away.
            if (url != null && url.equals(bridge.getErrorUrl())) {
                boolean turnedAway = AccessHeaderProxy.FAILURE_PROTECTED.equals(pageFailure);
                view.evaluateJavascript("window.homewickOffline&&window.homewickOffline({headers:true,turnedAway:" + turnedAway + "});", null);
            }
        } catch (Exception ex) {
            // Cosmetic only.
        }
    }
}
