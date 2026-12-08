package app.homewick;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URL;

/**
 * The only hand-written native piece of the Homewick shell.
 *
 * JavaScript:  Capacitor.Plugins.HomewickShell.restart({ startPath?: string })
 *   Restarts the activity so MainActivity re-reads the saved server address. Call it after
 *   saving or removing the "homewick.serverUrl" key with the Preferences plugin.
 *
 * Links (used by www/offline.html, which has no JavaScript bridge):
 *   https://localhost/__homewick/retry          restart and try the saved server again
 *   https://localhost/__homewick/change-server  forget the saved server and show the connect screen
 *
 * Forgetting the server keeps any saved access headers ("homewick.headers", see AccessHeaders): the
 * connect screen shows them again so they can be kept, corrected or removed.
 */
@CapacitorPlugin(name = "HomewickShell")
public class HomewickShellPlugin extends Plugin {

    /** The SharedPreferences file used by the @capacitor/preferences plugin. */
    private static final String PREFS_GROUP = AccessHeaders.PREFS_GROUP;
    private static final String KEY_SERVER_URL = "homewick.serverUrl";

    private static final String HOOK_HOST = "localhost";
    private static final String HOOK_RETRY = "/__homewick/retry";
    private static final String HOOK_CHANGE_SERVER = "/__homewick/change-server";

    /** A path to open once, straight after the next restart (for example "/join?code=abc"). */
    private static String pendingStartPath = null;

    /** The saved server address (for example "https://homewick.example.ts.net"), or null. */
    static String savedServerUrl(Context context) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_GROUP, Context.MODE_PRIVATE);
            String value = prefs.getString(KEY_SERVER_URL, null);
            if (value == null) {
                return null;
            }
            value = value.trim();
            if (!value.startsWith("http://") && !value.startsWith("https://")) {
                return null;
            }
            URL parsed = new URL(value);
            if (parsed.getHost() == null || parsed.getHost().isEmpty()) {
                return null;
            }
            return value;
        } catch (Exception ex) {
            return null;
        }
    }

    static synchronized String takeStartPath() {
        String path = pendingStartPath;
        pendingStartPath = null;
        return path;
    }

    private static synchronized void setStartPath(String path) {
        pendingStartPath = path;
    }

    @PluginMethod
    public void restart(PluginCall call) {
        String startPath = call.getString("startPath");
        if (startPath != null && startPath.startsWith("/") && !startPath.startsWith("//")) {
            setStartPath(startPath);
        } else {
            setStartPath(null);
        }
        call.resolve();
        restartActivity();
    }

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (url == null || !HOOK_HOST.equals(url.getHost())) {
            return null;
        }
        String path = url.getPath();
        if (HOOK_RETRY.equals(path)) {
            restartActivity();
            return true;
        }
        if (HOOK_CHANGE_SERVER.equals(path)) {
            forgetServer();
            restartActivity();
            return true;
        }
        return null;
    }

    private void forgetServer() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_GROUP, Context.MODE_PRIVATE);
            prefs.edit().remove(KEY_SERVER_URL).commit();
        } catch (Exception ex) {
            // Nothing useful to do: the connect screen simply will not appear.
        }
    }

    private void restartActivity() {
        final Activity activity = getActivity();
        if (activity == null) {
            return;
        }
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                Intent intent = new Intent(activity, MainActivity.class);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
                activity.startActivity(intent);
                activity.finish();
            } catch (Exception ex) {
                activity.recreate();
            }
        });
    }
}
