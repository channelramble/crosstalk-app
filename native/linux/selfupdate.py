"""Puts a newer Crosstalk in place of the running one.

`updates` gets its package and checks it against Crosstalk's own key. The app's code in it then runs from the person's own
data folder: `start` picks the newest version at each start, checks it again and goes back to the one before if it
doesn't come up. So no password is asked for and the installed package stays as it is. Only a version that needs more
from the package around it, such as another system library, goes through the software manager.
"""
from pathlib import Path
import shutil
import sys
import tempfile
from threading import Thread
import time

from gi.repository import GLib

from updates import KEYS, installer, valid_tag, version

# Out of the way: nobody has looked at the window for this long.
QUIET = 5 * 60


class Problem(Exception):
    """Words for the person."""


def able():
    """Whether this copy came up through the installed launcher, which is what picks the version."""
    launcher = sys.modules.get("start")
    return launcher is not None and Path(sys.argv[0]).name == "crosstalk-desktop"


class SelfUpdate:
    def __init__(self, desktop, running, folder=None, keys=KEYS, opener=None):
        import start
        self.start, self.desktop, self.running, self.keys, self.opener = start, desktop, running, keys, opener
        self.folder = folder or start.versions()
        self.step, self.why = "none", None
        self.version = self.tag = self.percent = self.noticed = None
        self.wanted = self.closing = self.by_package = False
        self.quiet_timer = None

    @property
    def automatic(self):
        return not self.start.read_state(self.folder).get("manual")

    def message(self):
        """How it stands, as the page hears it."""
        words = {"t": "update", "step": self.step, "auto": self.automatic}
        if self.version:
            words["version"] = self.version
        if self.step == "getting" and self.percent is not None:
            words["percent"] = self.percent
        if self.step == "failed" and self.why:
            words["why"] = self.why
        return words

    def say(self, step, why=None):
        self.step, self.why = step, why
        if step != "getting":
            self.percent = None
        self.desktop.tell_update(self.message())

    # Getting it

    def offered(self, tag, now, window=None):
        """A release has a newer app. `now`: the person asked for it, so it goes in as soon as it's here."""
        if not valid_tag(tag):
            return
        self.noticed = tag
        if now and self.by_package and self.tag == tag and window:
            # The page's Try again, after it said why the software manager has to do this one.
            window.files.update(tag, self.running)
            return
        self.wanted = self.wanted or now
        if self.step in ("getting", "installing"):
            return
        if self.step == "ready" and self.tag == tag:
            if now:
                self.install()
            return
        # One that didn't start isn't fetched again and again by itself.
        if not now and (not self.automatic or self.start.read_state(self.folder).get("failed") == tag):
            return
        self.tag, self.version, self.by_package = tag, None, False
        self.say("getting")

        def progress(percent):
            GLib.idle_add(self.progress, min(99, percent))

        def work():
            try:
                result, error = self.fetch(tag, progress), None
            except Problem as problem:
                result, error = None, str(problem)
            except Exception:
                # Network, signature, metadata and disk errors all end here, before anything is put in place.
                result, error = None, "Couldn’t get a verified update. Check your connection and free space, then try again."
            GLib.idle_add(self.fetched, result, error)
        Thread(target=work, daemon=True).start()

    def progress(self, percent):
        if self.step == "getting" and percent != self.percent:
            self.percent = percent
            self.desktop.tell_update(self.message())
        return False

    def fetch(self, tag, progress):
        """The checked version, in a folder of its own beside the others."""
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="new-", dir=self.folder) as scratch:
            place = Path(scratch) / "files"
            place.mkdir(mode=0o700)
            # The Debian package has the app's code for every Linux. A Flatpak brings its own libraries.
            _, number = installer(tag, self.running, place, lambda: False, kind="deb", keys=self.keys,
                                  opener=self.opener, progress=progress)
            files = self.start.signed(place, number, self.keys)
            if self.start.needs(files["NEEDS"]) > self.start.needs((self.start.BASE / "NEEDS").read_bytes()):
                self.by_package = True
                raise Problem("This version brings new system parts. Try again opens it in your software manager.")
            target = self.folder / number
            shutil.rmtree(target, ignore_errors=True)
            place.rename(target)
        return number

    def fetched(self, number, error):
        if error:
            self.wanted = False
            self.say("failed", error)
        else:
            self.version = number
            self.say("ready")
            if self.wanted:
                self.install()
            else:
                self.wait()
        return False

    # Putting it in

    def switch(self, on):
        """The person switched updating by itself on or off."""
        self.start.write_state(self.folder, manual=None if on else True)
        self.desktop.tell_update(self.message())
        if not on:
            return
        if self.step == "ready":
            self.wait()
        elif self.step == "none" and self.noticed:
            self.offered(self.noticed, now=False)

    def wait(self):
        """Looks every minute whether anyone would notice."""
        if not self.quiet_timer:
            self.quiet_timer = GLib.timeout_add_seconds(60, self.look)

    def look(self):
        if self.step != "ready" or not self.automatic:
            self.quiet_timer = None
            return False
        if self.desktop.out_of_use(QUIET):
            self.desktop.busy(lambda busy: self.install() if not busy and self.step == "ready"
                              and self.desktop.out_of_use(QUIET) else None)
        return True

    def install(self):
        """Quits and comes back as the new version. Unsaved work can still keep the app open."""
        if self.step != "ready":
            return
        try:
            self.start.signed(self.folder / self.version, self.version, self.keys)
        except Exception:
            self.wanted = False
            self.say("failed", "The update was damaged, so nothing was installed. Try again.")
            return
        self.closing = True
        self.say("installing")
        self.desktop.quit(restart=True)

    def kept_open(self):
        """The person chose to stay: everything as it was, until the next quiet moment."""
        if self.closing:
            self.closing = self.wanted = False
            self.say("ready")
            self.wait()

    def ended(self):
        """The app ends. A version that waits takes this one's place now, and is what opens next."""
        if self.closing or (self.step == "ready" and self.automatic):
            running = self.running if version(self.running) > version(
                (self.start.BASE / "VERSION").read_text().strip()) else None
            self.start.write_state(self.folder, use=self.version, before=running, trying=self.version, tag=self.tag,
                                   failed=None, broke=None)

    # After it

    def launched(self):
        """The app is up. A version that was tried and didn't start is told about once, and isn't tried again by itself."""
        state = self.start.read_state(self.folder)
        if state.get("broke"):
            self.version, self.step = state["broke"], "failed"
            self.why = "It didn’t start on this computer, so the version before it is back."
            self.start.write_state(self.folder, broke=None)
        GLib.timeout_add_seconds(3, self.up)

    def up(self):
        state = self.start.read_state(self.folder)
        if state.get("trying") == self.running:
            state = self.start.write_state(self.folder, trying=None, before=None, tag=None)
        elif not state.get("trying") and state.get("use") not in (None, self.running):
            # The installed package has caught up with it, or it was damaged.
            state = self.start.write_state(self.folder, use=None, before=None)
        if self.step in ("none", "failed") and self.folder.is_dir():
            # What an update left: older versions, and one that was fetched and never went in.
            for item in self.folder.iterdir():
                if item.is_dir() and not item.is_symlink() and item.name not in (state.get("use"), state.get("before")):
                    shutil.rmtree(item, ignore_errors=True)
        return False
