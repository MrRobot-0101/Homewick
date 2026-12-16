/*
 * Homewick for Android — the bundled "connect" screen.
 *
 * Plain JavaScript, no build step. It runs from the app's own files
 * (https://localhost inside the WebView) and its one job is to find out which
 * Homewick server this phone belongs to:
 *
 *   1. ask for the address (or an invite link), 2. check it really is a Homewick
 *   server (GET <address>/api/health answers ok and its API name), 3. save
 *   it with the Preferences plugin, 4. restart the app's activity, which then
 *   loads that server directly (see MainActivity.java).
 *
 * Once an address is saved the app normally never shows this screen again —
 * it opens the server straight away and falls back to offline.html if it
 * cannot be reached. This screen comes back after "Change server".
 *
 * Servers behind a reverse proxy that wants an extra HTTP header on every
 * request (Pangolin, Cloudflare Access…): the "Advanced" part of the form
 * collects those headers. They are saved under "homewick.headers" as
 * [{"name":"…","value":"…"}], sent with the health check below, and from then
 * on added natively to every request the app makes to that server
 * (AccessHeaderProxy.java). They are secrets: never log them, never put them
 * in a URL, never send them anywhere but the address being connected to. They are saved
 * together with the address they were entered for ("homewick.headersOrigin"), and are
 * only ever sent to that address. A homewick:// link only fills in the address field.
 */
(function () {
  'use strict';

  var KEY_SERVER = 'homewick.serverUrl';
  var KEY_LAST = 'homewick.lastServerUrl';
  var KEY_PENDING = 'homewick.pendingConnect';
  var KEY_HEADERS = 'homewick.headers';
  var KEY_HEADERS_ORIGIN = 'homewick.headersOrigin';
  var HEALTH_TIMEOUT_MS = 8000;

  var cap = window.Capacitor;
  var plugins = (cap && cap.Plugins) || {};
  var isNative = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());

  var $ = function (id) {
    return document.getElementById(id);
  };
  var views = { checking: $('view-checking'), unreachable: $('view-unreachable'), connect: $('view-connect') };
  var form = $('connect-form');
  var input = $('address');
  var errorBox = $('address-error');
  var connectBtn = $('connect');
  var advanced = $('advanced');
  var headerRows = $('header-rows');
  var headerErrorBox = $('header-error');
  var busy = false;
  // The address the saved headers were entered for, and whether anything on the header form was changed by hand since.
  var headersOrigin = null;
  var headersTouched = false;

  /* ───────── Small helpers ───────── */

  function show(name) {
    Object.keys(views).forEach(function (key) {
      views[key].hidden = key !== name;
    });
  }

  function setError(message) {
    errorBox.textContent = message || '';
    errorBox.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function setBusy(on, label) {
    busy = on;
    connectBtn.disabled = on;
    input.disabled = on;
    Array.prototype.forEach.call(advanced.querySelectorAll('input, button'), function (el) {
      el.disabled = on;
    });
    connectBtn.textContent = on ? label || 'Checking…' : 'Connect';
  }

  /* Storage: the Preferences plugin inside the app; localStorage when previewing in a desktop browser. */
  function prefGet(key) {
    if (plugins.Preferences) {
      return plugins.Preferences.get({ key: key }).then(
        function (res) {
          return res && typeof res.value === 'string' ? res.value : null;
        },
        function () {
          return null;
        },
      );
    }
    try {
      return Promise.resolve(window.localStorage.getItem(key));
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function prefSet(key, value) {
    if (plugins.Preferences) return plugins.Preferences.set({ key: key, value: value });
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      /* ignore */
    }
    return Promise.resolve();
  }

  function prefRemove(key) {
    if (plugins.Preferences) {
      return plugins.Preferences.remove({ key: key }).catch(function () {});
    }
    try {
      window.localStorage.removeItem(key);
    } catch (e) {
      /* ignore */
    }
    return Promise.resolve();
  }

  /* ───────── Understanding what was typed ───────── */

  /** Addresses that are almost certainly plain http on the home network. */
  function looksLocal(host) {
    return (
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host === 'localhost' ||
      host.indexOf('.') === -1 ||
      /\.(local|lan|home|internal|home\.arpa)$/i.test(host) ||
      host.charAt(0) === '['
    );
  }

  /**
   * Turn user input into { origins: [candidates to try, in order], path }.
   * Accepts "homewick.example.ts.net", "192.168.1.20:4000", full URLs, invite
   * links (…/join?code=…) and homewick://connect?url=… links. Throws a
   * human-readable Error when it cannot be an address.
   */
  function parseAddress(raw) {
    var text = String(raw || '').trim();
    if (!text) throw new Error('Enter the address of your Homewick server.');

    var deep = /^homewick:\/\//i.test(text);
    if (deep) {
      var inner = null;
      try {
        inner = new URL(text).searchParams.get('url');
      } catch (e) {
        inner = null;
      }
      if (!inner) throw new Error("That link doesn't contain a Homewick address.");
      text = inner.trim();
    }

    if (/\s/.test(text)) throw new Error("That doesn't look like an address — it shouldn't contain spaces.");

    var hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
    var url;
    try {
      url = new URL(hasScheme ? text : 'https://' + text);
    } catch (e) {
      throw new Error("That doesn't look like an address. It should be something like https://homewick.example.ts.net");
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('The address should start with https:// or http://');
    }
    if (!url.hostname) throw new Error("That doesn't look like an address.");

    var hostPort = url.host;
    var origins;
    if (hasScheme) {
      origins = [url.protocol + '//' + hostPort];
    } else if (looksLocal(url.hostname)) {
      origins = ['http://' + hostPort, 'https://' + hostPort];
    } else {
      origins = ['https://' + hostPort, 'http://' + hostPort];
    }

    // Keep the path only for invite links; everything else opens Homewick's home screen.
    var path = '';
    if (/^\/join\/?$/.test(url.pathname) && url.searchParams.get('code')) {
      path = '/join?code=' + encodeURIComponent(url.searchParams.get('code'));
    }
    // "https://name:password@host" is how some proxies describe their header sign-in (HTTP Basic).
    var credentials = null;
    if (url.username) {
      try {
        credentials = { username: decodeURIComponent(url.username), password: decodeURIComponent(url.password || '') };
      } catch (e) {
        credentials = { username: url.username, password: url.password || '' };
      }
    }
    return { origins: origins, path: path, explicitScheme: hasScheme, credentials: credentials };
  }

  /* ───────── Extra request headers (for a reverse proxy in front of Homewick) ───────── */

  var MAX_HEADERS = 8;
  var MAX_NAME_LENGTH = 64;
  var MAX_VALUE_LENGTH = 4096;
  var TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  var VISIBLE_ASCII = /^[\x20-\x7E]+$/;
  /**
   * Names nobody may set: the ones browsers keep for themselves, and the ones that would change
   * what a request means. Keep in step with FORBIDDEN_NAMES in AccessHeaders.java.
   * "Authorization" is allowed on purpose (HTTP Basic sign-in at a proxy).
   */
  var FORBIDDEN_NAMES = [
    'accept', 'accept-charset', 'accept-encoding', 'accept-language', 'access-control-request-headers',
    'access-control-request-method', 'cache-control', 'connection', 'content-encoding', 'content-length',
    'content-type', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'if-match', 'if-modified-since',
    'if-none-match', 'if-range', 'if-unmodified-since', 'keep-alive', 'origin', 'pragma', 'range', 'referer',
    'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'user-agent', 'via', 'x-http-method',
    'x-http-method-override', 'x-method-override',
  ];

  /** Returns a sentence saying what is wrong with a header name, or '' when it is fine. */
  function headerNameProblem(name) {
    if (!name) return 'Give the header a name.';
    if (name.length > MAX_NAME_LENGTH) return 'That header name is too long.';
    if (!TOKEN.test(name)) {
      return '"' + name + '" can\'t be a header name. Names are single words such as X-Access-Token: letters, digits and dashes, no spaces or colons.';
    }
    var lower = name.toLowerCase();
    if (FORBIDDEN_NAMES.indexOf(lower) !== -1 || lower.indexOf('proxy-') === 0 || lower.indexOf('sec-') === 0) {
      return 'The app can\'t send a header called "' + name + '" — that one is set by the phone itself. Check the name in your proxy\'s settings.';
    }
    return '';
  }

  /** Returns a sentence saying what is wrong with a header value, or '' when it is fine. */
  function headerValueProblem(value, name) {
    var label = name ? 'The value for ' + name : 'The value';
    if (!value) return 'Give ' + (name || 'the header') + ' a value.';
    if (value.length > MAX_VALUE_LENGTH) return label + ' is too long.';
    if (/[\r\n]/.test(value)) return label + ' contains a line break. Paste it again as a single line.';
    if (!VISIBLE_ASCII.test(value)) {
      return label + ' contains characters that can\'t be sent in a header (accented letters, emoji or invisible characters). Copy it again from your proxy\'s settings.';
    }
    return '';
  }

  /** Checks a list of { name, value }. Returns { headers } or { error, index, field }. */
  function validateHeaders(list) {
    var headers = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var name = String(list[i].name || '').trim();
      var value = String(list[i].value || '').trim();
      if (!name && !value) continue; // an untouched row
      var problem = headerNameProblem(name);
      if (problem) return { error: problem, index: i, field: 'name' };
      problem = headerValueProblem(value, name);
      if (problem) return { error: problem, index: i, field: 'value' };
      var lower = name.toLowerCase();
      if (seen[lower]) return { error: 'There are two headers called ' + name + '. Remove one of them.', index: i, field: 'name' };
      seen[lower] = true;
      headers.push({ name: name, value: value });
    }
    if (headers.length > MAX_HEADERS) return { error: 'That is more headers than the app can send (' + MAX_HEADERS + ' at most).', index: MAX_HEADERS, field: 'name' };
    return { headers: headers };
  }

  /** What was saved earlier, as a clean list. Anything unreadable counts as "none". */
  function parseStoredHeaders(json) {
    if (!json) return [];
    try {
      var list = JSON.parse(json);
      if (!Array.isArray(list)) return [];
      var checked = validateHeaders(
        list.filter(function (h) {
          return h && typeof h.name === 'string' && typeof h.value === 'string';
        }),
      );
      return checked.headers || [];
    } catch (e) {
      return [];
    }
  }

  /** Saved together with the one address they may be sent to. */
  function saveHeaders(headers, origin) {
    if (!headers.length) return Promise.all([prefRemove(KEY_HEADERS), prefRemove(KEY_HEADERS_ORIGIN)]);
    return prefSet(KEY_HEADERS, JSON.stringify(headers)).then(function () {
      return prefSet(KEY_HEADERS_ORIGIN, origin);
    });
  }

  /** Forget the saved headers (and the address they belonged to) and empty the form. */
  function dropHeaders() {
    headersOrigin = null;
    headersTouched = false;
    headerRows.textContent = '';
    updateAdvancedTitle();
    return saveHeaders([], '');
  }

  /** "Basic …" for a username and password (HTTP Basic), with non-English letters encoded as UTF-8. */
  function basicValue(username, password) {
    return 'Basic ' + window.btoa(unescape(encodeURIComponent(username + ':' + password)));
  }

  /* The rows of the "Advanced" form. Values are masked until "Show" is pressed. */

  var rowCount = 0;

  function setHeaderError(message) {
    headerErrorBox.textContent = message || '';
    headerErrorBox.hidden = !message;
    if (!message) {
      Array.prototype.forEach.call(headerRows.querySelectorAll('[aria-invalid]'), function (el) {
        el.removeAttribute('aria-invalid');
      });
    }
  }

  function updateAdvancedTitle() {
    var count = headerRows.children.length;
    $('advanced-title').textContent = count ? 'Advanced: my server needs an extra header (' + count + ' set)' : 'Advanced: my server needs an extra header';
  }

  function plainInput(id, placeholder) {
    var el = document.createElement('input');
    el.className = 'input hrow__input';
    el.id = id;
    el.type = 'text';
    el.placeholder = placeholder;
    // No "helpful" keyboards: these are copied character for character from a settings page.
    el.setAttribute('autocomplete', 'off');
    el.setAttribute('autocapitalize', 'none');
    el.setAttribute('autocorrect', 'off');
    el.setAttribute('spellcheck', 'false');
    el.addEventListener('input', function () {
      headersTouched = true;
      if (!headerErrorBox.hidden) setHeaderError('');
      if (!errorBox.hidden) setError('');
    });
    return el;
  }

  function labelFor(id, text) {
    var el = document.createElement('label');
    el.className = 'hrow__label';
    el.setAttribute('for', id);
    el.textContent = text;
    return el;
  }

  /** A masked field with a Show/Hide button. */
  function secretField(id, placeholder, what) {
    var wrap = document.createElement('div');
    wrap.className = 'hrow__secret';
    var field = plainInput(id, placeholder);
    field.type = 'password';
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'hrow__toggle';
    toggle.textContent = 'Show';
    toggle.setAttribute('aria-pressed', 'false');
    toggle.setAttribute('aria-label', 'Show ' + what);
    toggle.addEventListener('click', function () {
      var reveal = field.type === 'password';
      field.type = reveal ? 'text' : 'password';
      toggle.textContent = reveal ? 'Hide' : 'Show';
      toggle.setAttribute('aria-pressed', reveal ? 'true' : 'false');
      toggle.setAttribute('aria-label', (reveal ? 'Hide ' : 'Show ') + what);
    });
    wrap.appendChild(field);
    wrap.appendChild(toggle);
    return { wrap: wrap, field: field };
  }

  /**
   * Adds a row. kind 'raw' is a name and a value; kind 'basic' asks for a username and a password
   * and becomes an "Authorization: Basic …" header.
   */
  function addHeaderRow(kind, name, value) {
    var n = ++rowCount;
    var row = document.createElement('div');
    row.className = 'hrow';
    row.setAttribute('role', 'group');
    row.setAttribute('data-kind', kind);

    var fields = document.createElement('div');
    fields.className = 'hrow__fields';
    var first;
    var second;
    if (kind === 'basic') {
      row.setAttribute('aria-label', 'Username and password');
      first = plainInput('hu-' + n, 'Username');
      first.setAttribute('data-field', 'name');
      second = secretField('hp-' + n, 'Password', 'the password');
      fields.appendChild(labelFor(first.id, 'Username'));
      fields.appendChild(first);
      fields.appendChild(labelFor(second.field.id, 'Password'));
      fields.appendChild(second.wrap);
      var note = document.createElement('p');
      note.className = 'hrow__note';
      note.textContent = 'Sent as an Authorization header (HTTP Basic).';
      fields.appendChild(note);
    } else {
      row.setAttribute('aria-label', 'Extra header');
      first = plainInput('hn-' + n, 'For example X-Access-Token');
      first.setAttribute('data-field', 'name');
      first.value = name || '';
      second = secretField('hv-' + n, 'Paste the value', 'the value');
      second.field.value = value || '';
      fields.appendChild(labelFor(first.id, 'Header name'));
      fields.appendChild(first);
      fields.appendChild(labelFor(second.field.id, 'Value'));
      fields.appendChild(second.wrap);
    }
    second.field.setAttribute('data-field', 'value');

    var remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'hrow__remove';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', kind === 'basic' ? 'Remove the username and password' : 'Remove this header');
    remove.addEventListener('click', function () {
      if (busy) return;
      row.parentNode.removeChild(row);
      headersTouched = true;
      setHeaderError('');
      updateAdvancedTitle();
    });

    row.appendChild(fields);
    row.appendChild(remove);
    headerRows.appendChild(row);
    updateAdvancedTitle();
    return { name: first, value: second.field };
  }

  /** Replace the rows with a saved list (names visible, values masked). */
  function showHeaders(headers) {
    headerRows.textContent = '';
    headers.forEach(function (h) {
      addHeaderRow('raw', h.name, h.value);
    });
    updateAdvancedTitle();
    if (headers.length) advanced.open = true;
  }

  /** Reads the form. Returns { headers } or { error } (and points at the field that is wrong). */
  function collectHeaders() {
    var rows = Array.prototype.slice.call(headerRows.children);
    var list = [];
    var early = null;
    rows.forEach(function (row, index) {
      var nameEl = row.querySelector('[data-field="name"]');
      var valueEl = row.querySelector('[data-field="value"]');
      if (row.getAttribute('data-kind') === 'basic') {
        var user = nameEl.value.trim();
        var pass = valueEl.value;
        if (!user && !pass) {
          list.push({ name: '', value: '' });
        } else if (!user || !pass) {
          early = early || { error: 'Enter both the username and the password.', index: index, field: user ? 'value' : 'name' };
          list.push({ name: '', value: '' });
        } else if (user.indexOf(':') !== -1) {
          early = early || { error: 'A username can\'t contain a colon (:).', index: index, field: 'name' };
          list.push({ name: '', value: '' });
        } else {
          list.push({ name: 'Authorization', value: basicValue(user, pass) });
        }
      } else {
        list.push({ name: nameEl.value, value: valueEl.value });
      }
    });
    var result = early || validateHeaders(list);
    if (result.error) {
      setHeaderError(result.error);
      advanced.open = true;
      var bad = rows[result.index] && rows[result.index].querySelector('[data-field="' + result.field + '"]');
      if (bad) {
        bad.setAttribute('aria-invalid', 'true');
        bad.focus();
      }
      return { error: result.error };
    }
    setHeaderError('');
    return { headers: result.headers };
  }

  function currentHeaderNames() {
    return Array.prototype.map.call(headerRows.querySelectorAll('[data-kind="raw"] [data-field="name"]'), function (el) {
      return el.value.trim().toLowerCase();
    });
  }

  /* ───────── Checking that a Homewick server answers ───────── */

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        reject(new Error('timeout'));
      }, ms);
      promise.then(
        function (value) {
          clearTimeout(timer);
          resolve(value);
        },
        function (err) {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  function isHomewick(body) {
    var data = body;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (e) {
        return false;
      }
    }
    // The server's API name: "homewick", or "hearth" on servers that have not switched yet.
    return !!data && data.ok === true && (data.name === 'homewick' || data.name === 'hearth');
  }

  function looksLikeHtml(body) {
    return typeof body === 'string' && /^\s*<(!doctype|html|head|body)/i.test(body);
  }

  function headerOf(headers, name) {
    if (!headers) return '';
    for (var key in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, key) && key.toLowerCase() === name) return String(headers[key] || '');
    }
    return '';
  }

  /** Turns an HTTP answer into a verdict. `location` is the Location header of a redirect, if any. */
  function judge(origin, status, body, contentType, location) {
    if (status === 200 && isHomewick(body)) return { result: 'ok' };
    // The proxy in front of Homewick wants a header (or a different one) before it lets anything through.
    if (status === 401 || status === 403 || status === 407) return { result: 'protected' };
    if (status >= 300 && status < 400) {
      var target = null;
      try {
        target = new URL(location, origin + '/');
      } catch (e) {
        target = null;
      }
      // Plain http answering "use https" is an address to correct, not a sign-in page.
      if (target && target.protocol === 'https:' && origin.indexOf('http://') === 0 && target.hostname === new URL(origin).hostname) {
        return { result: 'moved', to: target.origin };
      }
      return { result: 'signin' };
    }
    if (status === 200 && (looksLikeHtml(body) || /text\/html/i.test(contentType || ''))) return { result: 'signin' };
    return { result: 'not-homewick' };
  }

  /**
   * One request to <origin>/api/health, carrying `headers` (a list of { name, value }).
   * Resolves { result: 'ok' | 'not-homewick' | 'unreachable' | 'protected' | 'signin' | 'moved', to? }.
   *
   * Inside the app the request is made natively (CapacitorHttp), so it is not subject to CORS and
   * can reach a plain-http server from this https page. When there are headers it is also told not
   * to follow redirects: a proxy that bounces the app to its sign-in page on another site must not
   * be sent the headers there.
   */
  function checkHealth(origin, headers) {
    var request;
    try {
      request = startHealthRequest(origin, headers || []);
    } catch (e) {
      return Promise.resolve({ result: 'unreachable' });
    }
    return withTimeout(request, HEALTH_TIMEOUT_MS + 2000).catch(function () {
      return { result: 'unreachable' };
    });
  }

  function startHealthRequest(origin, headers) {
    var url = origin + '/api/health';
    var sent = { Accept: 'application/json' };
    headers.forEach(function (h) {
      sent[h.name] = h.value;
    });

    if (plugins.CapacitorHttp) {
      var options = { url: url, headers: sent, connectTimeout: HEALTH_TIMEOUT_MS, readTimeout: HEALTH_TIMEOUT_MS };
      if (headers.length) options.disableRedirects = true;
      return plugins.CapacitorHttp.get(options).then(function (res) {
        if (!res) return { result: 'not-homewick' };
        return judge(origin, res.status, res.data, headerOf(res.headers, 'content-type'), headerOf(res.headers, 'location'));
      });
    }

    // Not inside the app (a desktop browser preview). With extra headers the browser first asks the
    // server's permission (a CORS preflight), which a proxy may refuse — so this path is best effort.
    var init = { cache: 'no-store', headers: sent };
    if (headers.length) {
      init.redirect = 'manual';
      init.credentials = 'omit';
    }
    return fetch(url, init).then(function (res) {
      if (res.type === 'opaqueredirect') return { result: 'signin' };
      return res.text().then(function (text) {
        return judge(origin, res.status, text, res.headers.get('content-type'), res.headers.get('location'));
      });
    });
  }

  /**
   * Try each candidate origin in turn, one request each. Resolves { origin } or
   * { failure: 'not-homewick' | 'unreachable' | 'protected' | 'signin' | 'moved', at, to? }.
   * A "protected" or sign-in answer ends the search: asking again elsewhere would only add to the
   * proxy's count of refused attempts (some lock an address out for a while after too many).
   */
  function findServer(origins, headers) {
    var sawSomething = false;
    var index = 0;
    function next() {
      if (index >= origins.length) return Promise.resolve({ failure: sawSomething ? 'not-homewick' : 'unreachable', at: origins[0] });
      var origin = origins[index++];
      return checkHealth(origin, headers).then(function (verdict) {
        if (verdict.result === 'ok') return { origin: origin };
        if (verdict.result === 'protected' || verdict.result === 'signin' || verdict.result === 'moved') {
          return { failure: verdict.result, at: origin, to: verdict.to };
        }
        if (verdict.result === 'not-homewick') sawSomething = true;
        return next();
      });
    }
    return next();
  }

  /** The sentence shown when no Homewick server was found. */
  function failureMessage(found, sentHeaders) {
    var shown = String(found.at || '').replace(/^https?:\/\//, '');
    switch (found.failure) {
      case 'protected':
        return sentHeaders
          ? "This address is protected, and it didn't accept the header you entered. Check the name and the value under Advanced — both come from your proxy's settings. (After several wrong tries some proxies refuse everything for a few minutes.)"
          : 'This address is protected. Add the access header your proxy gave you under Advanced.';
      case 'signin':
        return sentHeaders
          ? 'Something answered at ' + shown + ", but with a sign-in page instead of Homewick — the proxy in front of it didn't accept the header you entered. Check the name and the value in your proxy's settings."
          : 'Something answered at ' + shown + ', but with a sign-in page instead of Homewick. If this address is protected by a proxy, add the access header it gave you under Advanced. Otherwise check the address.';
      case 'moved':
        return 'That address sends the app on to ' + found.to + '. Enter that address instead.';
      case 'not-homewick':
        return 'Something answered at ' + shown + ", but it isn't a Homewick server. Check the address (and the port, if it has one).";
      default:
        return "Couldn't reach " + shown + '. Check the address, and that this phone is on the same Wi-Fi or VPN as your Homewick server.';
    }
  }

  /* ───────── Opening the server ───────── */

  function openServer(origin, path) {
    if (plugins.HomewickShell) {
      return plugins.HomewickShell.restart(path ? { startPath: path } : {}).catch(function () {
        setBusy(false);
        show('connect');
        setError('The address is saved, but the app could not open it. Close Homewick and open it again.');
      });
    }
    // Not inside the app (a desktop browser preview): a plain redirect. The app itself never navigates to a server this way.
    if (!isNative) window.location.replace(origin + (path || '/'));
    return Promise.resolve();
  }

  /** Connect to what was typed — once the saved headers are on the form, so a link that opens the app cannot lose them. */
  function connect(raw) {
    return headersReady.then(function () {
      return connectNow(raw);
    });
  }

  function connectNow(raw) {
    if (busy) return Promise.resolve();
    setError('');
    var parsed;
    try {
      parsed = parseAddress(raw);
    } catch (err) {
      setError(err.message);
      return Promise.resolve();
    }
    if (parsed.credentials) {
      // Move a name and password typed into the address into the Advanced section, where they are
      // masked and sent as a header, and take them out of the visible address.
      var hasBasic = Array.prototype.some.call(headerRows.children, function (row) {
        var nameEl = row.querySelector('[data-field="name"]');
        return row.getAttribute('data-kind') === 'basic' || (nameEl && /^authorization$/i.test(nameEl.value.trim()));
      });
      if (!hasBasic) {
        headersTouched = true;
        var basicRow = addHeaderRow('basic');
        basicRow.name.value = parsed.credentials.username;
        basicRow.value.value = parsed.credentials.password;
      }
      advanced.open = true;
      input.value = input.value.replace(/^(\s*(?:[a-z][a-z0-9+.-]*:\/\/)?)[^\/@\s]*@/i, '$1');
    }
    var collected = collectHeaders();
    if (collected.error) return Promise.resolve();
    var headers = collected.headers;

    var origins = parsed.origins;
    // Saved headers belong to the address they were entered for. For any other address they are not sent:
    // they are taken off the form, and whoever is connecting is asked to add them again if that address needs them.
    if (headers.length && !headersTouched && headersOrigin && origins.indexOf(headersOrigin) === -1) {
      var entered = headersOrigin.replace(/^https?:\/\//, '');
      var wanted = origins[0].replace(/^https?:\/\//, '');
      return dropHeaders().then(function () {
        setError('The access header you saved was for ' + entered + ', so it was not sent to ' + wanted + '. If ' + wanted + ' also needs one, add it under Advanced. Then press Connect again.');
      });
    }
    var httpsOnly = headers.length > 0 && !parsed.explicitScheme;
    if (httpsOnly) {
      // Never guess at plain http with a secret on board: only an address typed with http:// gets it unencrypted.
      origins = origins.filter(function (origin) {
        return origin.indexOf('https://') === 0;
      });
    }

    setBusy(true, 'Checking…');
    // Kept even if the check fails, so a half-finished set-up is still there after leaving the app to copy a value.
    return saveHeaders(headers, origins[0])
      .then(function () {
        headersOrigin = headers.length ? origins[0] : null;
        headersTouched = false;
        return findServer(origins, headers);
      })
      .then(function (found) {
        if (!found.origin) {
          setBusy(false);
          var message = failureMessage(found, headers.length > 0);
          if (httpsOnly && found.failure === 'unreachable') {
            message += ' (Because of the extra header, only https:// was tried. If your server really is on plain http://, type the address with http:// in front — the header then travels unencrypted.)';
          }
          setError(message);
          if (found.failure === 'protected' || found.failure === 'signin') advanced.open = true;
          return undefined;
        }
        setBusy(true, 'Opening Homewick…');
        try {
          // offline.html has no plugin bridge; this lets it name the server it cannot reach.
          window.localStorage.setItem(KEY_LAST, found.origin);
        } catch (e) {
          /* ignore */
        }
        return prefSet(KEY_SERVER, found.origin)
          .then(function () {
            return prefSet(KEY_LAST, found.origin);
          })
          .then(function () {
            return openServer(found.origin, parsed.path);
          });
      })
      .catch(function () {
        setBusy(false);
        setError('Something went wrong saving that address. Please try again.');
      });
  }

  /* ───────── A saved server that needs checking (only reached if the restart could not happen) ───────── */

  function openSaved(saved, headers) {
    if (headersOrigin && headersOrigin !== saved) headers = [];
    $('checking-text').textContent = 'Opening Homewick…';
    show('checking');
    return checkHealth(saved, headers).then(function (verdict) {
      if (verdict.result === 'ok') return openServer(saved, '');
      if (verdict.result === 'protected' || verdict.result === 'signin') {
        // The server is there but the proxy in front of it turned the app away: the header needs attention.
        showConnectForm(saved);
        setError(failureMessage({ failure: verdict.result, at: saved }, headers.length > 0));
        advanced.open = true;
        return undefined;
      }
      $('unreachable-address').textContent = saved.replace(/^https?:\/\//, '');
      show('unreachable');
      return undefined;
    });
  }

  function showConnectForm(prefill) {
    show('connect');
    if (prefill && !input.value) input.value = prefill;
  }

  /** Back to the form, with the last address and any saved headers (values masked) ready to edit. */
  function changeServer() {
    return prefRemove(KEY_SERVER).then(function () {
      return Promise.all([prefGet(KEY_LAST), prefGet(KEY_HEADERS), prefGet(KEY_HEADERS_ORIGIN)]).then(function (values) {
        setBusy(false);
        setError('');
        setHeaderError('');
        var stored = parseStoredHeaders(values[1]);
        headersOrigin = stored.length ? values[2] || values[0] || null : null;
        headersTouched = false;
        showHeaders(stored);
        showConnectForm(values[0]);
        input.focus();
      });
    });
  }

  /* ───────── Wiring ───────── */

  /** Saved headers go on the form before anything else can read it. Resolves to the saved list. */
  var headersReady = Promise.all([prefGet(KEY_HEADERS), prefGet(KEY_HEADERS_ORIGIN), prefGet(KEY_SERVER), prefGet(KEY_LAST)]).then(function (values) {
    var headers = parseStoredHeaders(values[0]);
    // Headers saved by an older version have no address: they belong to the server the app was last using.
    headersOrigin = headers.length ? values[1] || values[2] || values[3] || null : null;
    showHeaders(headers);
    return headers;
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    connect(input.value);
  });

  input.addEventListener('input', function () {
    if (!errorBox.hidden) setError('');
  });

  Array.prototype.forEach.call(document.querySelectorAll('.example'), function (button) {
    button.addEventListener('click', function () {
      if (busy) return;
      input.value = button.getAttribute('data-example') || '';
      setError('');
      input.focus();
    });
  });

  $('retry').addEventListener('click', function () {
    Promise.all([prefGet(KEY_SERVER), prefGet(KEY_HEADERS)]).then(function (values) {
      if (values[0]) openSaved(values[0], parseStoredHeaders(values[1]));
      else showConnectForm('');
    });
  });

  $('add-header').addEventListener('click', function () {
    if (busy) return;
    setHeaderError('');
    headersTouched = true;
    addHeaderRow('raw', '', '').name.focus();
  });

  // Pangolin's access tokens travel in two headers. These are its default names; a server can be set up to use others.
  $('add-pangolin').addEventListener('click', function () {
    if (busy) return;
    setHeaderError('');
    headersTouched = true;
    var present = currentHeaderNames();
    var firstNew = null;
    ['P-Access-Token-Id', 'P-Access-Token'].forEach(function (name) {
      if (present.indexOf(name.toLowerCase()) !== -1) return;
      var row = addHeaderRow('raw', name, '');
      firstNew = firstNew || row;
    });
    if (firstNew) firstNew.value.focus();
  });

  $('add-basic').addEventListener('click', function () {
    if (busy) return;
    setHeaderError('');
    var existing = headerRows.querySelector('[data-kind="basic"] [data-field="name"]');
    if (existing) existing.focus();
    else {
      headersTouched = true;
      addHeaderRow('basic', '', '').name.focus();
    }
  });

  $('change-server').addEventListener('click', function () {
    changeServer();
  });

  /** homewick://connect?url=… from a QR code or a message: only fills in the address. Nothing is sent until Connect is pressed. */
  function handleDeepLink(url) {
    if (typeof url !== 'string' || !/^homewick:\/\//i.test(url) || busy) return;
    var inner = null;
    try {
      inner = new URL(url).searchParams.get('url');
    } catch (e) {
      inner = null;
    }
    if (!inner) return;
    show('connect');
    input.value = inner;
    setError('This address came from a link. Check that it is your Homewick, then press Connect.');
    input.focus();
  }

  if (isNative) {
    try {
      if (plugins.App) {
        // At the connect screen there is nowhere to go back to: put the app in the background.
        plugins.App.addListener('backButton', function () {
          plugins.App.minimizeApp();
        });
        // The link that launched the app is replayed to the first listener.
        plugins.App.addListener('appUrlOpen', function (event) {
          handleDeepLink(event && event.url);
        });
      }
      var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      var style = dark ? 'DARK' : 'LIGHT';
      if (plugins.SystemBars) plugins.SystemBars.setStyle({ style: style }).catch(function () {});
      if (plugins.StatusBar) {
        plugins.StatusBar.setStyle({ style: style }).catch(function () {});
        plugins.StatusBar.setBackgroundColor({ color: dark ? '#14161B' : '#F6F1E9' }).catch(function () {});
      }
      if (plugins.SplashScreen) plugins.SplashScreen.hide().catch(function () {});
    } catch (e) {
      /* cosmetic only */
    }
  }

  // Start: a saved server → open it; an address handed over by "switch Homewick" → try it; otherwise ask.
  Promise.all([prefGet(KEY_SERVER), prefGet(KEY_PENDING), prefGet(KEY_LAST), headersReady])
    .then(function (values) {
      var saved = values[0];
      var pending = values[1];
      var last = values[2];
      var headers = values[3];
      if (pending) prefRemove(KEY_PENDING);
      if (saved) return openSaved(saved, headers);
      // An address handed over by a link is only filled in. Pressing Connect is up to the person.
      showConnectForm(pending || last || '');
      if (pending) setError('This address came from a link. Check that it is your Homewick, then press Connect.');
      return undefined;
    })
    .catch(function () {
      showConnectForm('');
    });

  // For tests and for poking at it from the console.
  window.homewickConnect = { parseAddress: parseAddress, isHomewick: isHomewick, connect: connect, validateHeaders: validateHeaders, judge: judge };
})();
