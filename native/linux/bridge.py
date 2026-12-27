"""Trusted bootstrap and persistence. The page has no API for reading secrets."""
from __future__ import annotations

import json
import secrets
from threading import Lock
from pathlib import Path

from protocol import DEVICE, MAX_FRAME, PREVIEWS, decode, on_hub, session


class SecretService:
    """One item containing the whole session. No fallback to a plain file."""

    def __init__(self):
        import gi
        gi.require_version("Secret", "1")
        from gi.repository import Secret

        self.lib = Secret
        self.schema = Secret.Schema.new("app.crosstalk.Linux", Secret.SchemaFlags.NONE, {
            "slot": Secret.SchemaAttributeType.STRING,
        })
        self.attrs = {"slot": "paired-machines"}

    def read(self):
        return self.lib.password_lookup_sync(self.schema, self.attrs, None)

    def write(self, value):
        if value is None:
            self.lib.password_clear_sync(self.schema, self.attrs, None)
        elif not self.lib.password_store_sync(self.schema, self.attrs, self.lib.COLLECTION_DEFAULT,
                                               "Crosstalk", value, None):
            raise RuntimeError("Unlock the keyring and try again.")


class SessionStore:
    # Windows may share the same system secret. Serialize read/modify/write
    # across all handles so saving a reply cannot restore a signed-out account.
    lock = Lock()

    def __init__(self, secrets):
        self.secrets = secrets

    def load(self):
        raw = self.secrets.read()
        if not raw:
            return None
        value = session(json.loads(raw))
        return value if value["machines"] else None

    def save(self, data, home=None, *, repairing=None):
        value = session(data, home)
        if "ended" in value:
            return
        with self.lock:
            if not value["machines"]:
                self.secrets.write(None)
                return
            stored = json.loads(self.secrets.read() or "{}")
            # Pairing a different account on the same host must not carry
            # the previous account's drafts into the new session.
            prior = {(m["url"], m["token"]) for m in stored.get("machines", [])}
            allowed = {m["url"] for m in value["machines"] if (m["url"], m["token"]) in prior}
            if repairing:
                # Only an explicit repair of the same home can retain its private
                # recovery copies across token rotation. Never move them to a new URL.
                if session(stored) != repairing:
                    raise RuntimeError("This sign-in changed. Open Crosstalk again.")
                allowed.update(m["url"] for m in value["machines"] if m["home"] and
                               any(old["home"] and old["url"] == m["url"] for old in repairing["machines"]))
            copies = [r for r in stored.get("unsent", []) if r["origin"] in allowed]
            if copies:
                value["unsent"] = copies
            self.secrets.write(json.dumps(value))

    def replies(self, *, add=None, remove=None, expected=None):
        # Private recovery copies never enter the page's session object.
        with self.lock:
            stored = json.loads(self.secrets.read() or "{}")
            if not stored:
                return []
            value = session(stored)
            if expected is not None and expected not in value["machines"]:
                return []
            allowed = {m["url"] for m in value["machines"]}
            copies = [r for r in stored.get("unsent", []) if r["origin"] in allowed and r["id"] != remove]
            if add and add["origin"] in allowed and not any(r["id"] == add["id"] for r in copies):
                copies.append(add)
            if add or remove:
                if copies:
                    value["unsent"] = copies
                self.secrets.write(json.dumps(value))
            return copies


class Bridge:
    def __init__(self, saved, version, appearance):
        self.saved = session(saved)
        self.home = next(m["url"] for m in self.saved["machines"] if m["home"])
        self.ready = self.legacy = False
        # WebKitGTK's script-message-received has no frame parameter. Only the
        # exact main page's document-start closure gets the channel capability.
        self._prefix = secrets.token_hex(32) + ":"
        counter = Path(__file__).resolve().parents[1] / "BUILD"
        build = counter.read_text().strip() if counter.is_file() else "1"
        self.host = dict(protocol=1, platform="linux", app=dict(version=version, build=build),
                         device=dict(name=DEVICE, os="Linux"), draws=["list", "bar", "menus", "alerts"],
                         can=["listOutlines", "share", "save", "preview"], previews=list(PREVIEWS), look=appearance)

    def retire_document(self):
        # A sibling window just changed our session. Ignore queued messages carrying
        # the old session even if they arrive during the next navigation.
        self.ready = self.legacy = False
        self._prefix = secrets.token_hex(32) + ":"

    def script(self):
        return """
        (() => {
          'use strict';
          const here = () => window === window.top && location.origin === %s &&
            location.pathname === '/' && location.search === '';
          if (!here()) return;
          const channel = window.webkit.messageHandlers.crosstalk;
          const send = channel.postMessage.bind(channel);
          const host = %s;
          host.post = value => {
            if (here() && typeof value === 'string' && value.length <= %d) send(%s + value);
          };
          for (const value of Object.values(host))
            if (typeof value === 'object') Object.freeze(value);
          Object.defineProperty(window, 'crosstalkNative', {value:Object.freeze(host)});
          Object.defineProperty(window, 'crosstalkNativeSession', {value:%s, configurable:true});
        })();
        """ % (json.dumps(self.home), json.dumps(self.host), MAX_FRAME,
               json.dumps(self._prefix), json.dumps(self.saved))

    def receive(self, uri, text):
        if not on_hub(self.home, uri) or not isinstance(text, str) or not text.startswith(self._prefix):
            return None
        message = decode(text[len(self._prefix):])
        if not message:
            return None
        if message["t"] == "ready":
            self.ready = True
            self.legacy = False
        if not self.ready and not (self.legacy and message["t"] == "session"):
            return None
        if message["t"] == "session":
            try:
                return session(message, self.home)
            except ValueError:
                return None
        return message

    def send(self, uri, message):
        if self.ready and on_hub(self.home, uri):
            return ("if (window === window.top && location.origin === %s && location.pathname === '/'"
                    " && !location.search) window.crosstalkNativeReceive?.(%s);"
                    % (json.dumps(self.home), json.dumps(json.dumps(message))))
        return None
