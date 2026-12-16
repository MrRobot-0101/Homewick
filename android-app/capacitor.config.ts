import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Homewick for Android: a thin Capacitor shell around a family's own Homewick server.
 *
 * `webDir` (www/) only holds the bundled "connect" screen and the offline page. Once the
 * family's server address has been saved, MainActivity builds an equivalent configuration at
 * runtime with `server.url` set to that address, so the real Homewick web app is loaded straight
 * from the server and gets the native plugin bridge. (Capacitor only injects its bridge into
 * the page origin it was started with, which is why the address is not simply navigated to.)
 *
 * Keep plugin settings out of this file: the runtime configuration does not read it, so
 * anything set under `plugins` would apply on the connect screen but not in the app proper.
 */
const config: CapacitorConfig = {
  appId: 'app.homewick',
  appName: 'Homewick',
  webDir: 'www',
  backgroundColor: '#F5F1E8',
  // Capacitor's own logging prints every plugin call with its arguments to the system log
  // (logcat) in debug builds — and the APK most families install is a debug build. On the connect
  // screen those arguments include the access headers a family types in (saved with Preferences,
  // sent with CapacitorHttp), so the logging is switched off here. Do not turn it back on.
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
    // Families run Homewick on all sorts of addresses, often plain http on the home network.
    cleartext: true,
    // No allowNavigation: the connect screen never navigates to a server itself (the app restarts into it), so
    // no other site is ever given the app's native bridge from here.
  },
};

export default config;
