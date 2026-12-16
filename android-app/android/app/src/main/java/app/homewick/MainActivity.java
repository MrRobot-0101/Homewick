package app.homewick;

import android.content.res.Configuration;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import com.getcapacitor.ServerPath;

/**
 * Homewick is self-hosted, so the app has two modes:
 *
 * - No server saved yet: Capacitor loads the bundled "connect" screen (www/index.html).
 * - A server is saved (Preferences key "homewick.serverUrl"): Capacitor loads that server
 *   directly, exactly as if it had been set as `server.url` in capacitor.config.ts, so the
 *   family's own Homewick web app gets the native bridge. If it cannot be reached the bundled
 *   www/offline.html is shown instead.
 *
 * Switching between the two is done by HomewickShellPlugin, which restarts this activity.
 *
 * A family whose server sits behind a reverse proxy that wants an extra HTTP header on every
 * request (Preferences key "homewick.headers", typed on the connect screen) gets one more step:
 * AccessHeaderProxy is installed so those headers go out on every request to the server.
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(HomewickShellPlugin.class);

        String serverUrl = HomewickShellPlugin.savedServerUrl(this);
        AccessHeaders accessHeaders = null;
        if (serverUrl != null) {
            int nightMode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
            boolean dark = nightMode == Configuration.UI_MODE_NIGHT_YES;

            CapConfig.Builder builder = new CapConfig.Builder(this)
                .setServerUrl(serverUrl)
                .setErrorPath("offline.html")
                .setBackgroundColor(dark ? "#14161B" : "#F6F1E9")
                .setInitialFocus(true)
                // Capacitor logs every plugin call with its arguments (reminder text, feed addresses, invite
                // links) to the system log, and opens the web view to remote debugging in a debuggable build.
                // Neither is wanted with a family's own server loaded.
                .setLoggingEnabled(false)
                .setWebContentsDebuggingEnabled(false);

            String startPath = HomewickShellPlugin.takeStartPath();
            if (startPath != null) {
                builder.setStartPath(startPath);
            }

            config = builder.create();

            accessHeaders = AccessHeaders.load(this, serverUrl);
            if (accessHeaders != null) {
                // Capacitor normally starts loading the server while the Bridge is being built, before
                // anything can be attached to it. Giving it a "server path" (the default one, so nothing
                // else changes) makes it post that first load instead, so it runs after onCreate() — by
                // which time the header-aware WebViewClient below is in place. Without this the very
                // first request could leave without the headers and be turned away by the proxy.
                bridgeBuilder.setServerPath(new ServerPath(ServerPath.PathType.ASSET_PATH, Bridge.DEFAULT_WEB_ASSET_DIR));
            }
        }

        super.onCreate(savedInstanceState);
        if (accessHeaders != null && bridge != null) {
            AccessHeaderProxy.install(bridge, accessHeaders);
        }
        EdgeToEdge.enable(this);
    }
}
