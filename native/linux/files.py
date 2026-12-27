"""Native pickers and explicit, cancellable actions on resources from paired hubs."""
from pathlib import Path
import tempfile
import os
import fcntl
import shutil
from http.client import HTTPException
from urllib.error import HTTPError
from threading import Thread

from gi.repository import Adw, Gio, GLib, Gtk, WebKit

from protocol import PREVIEWS, hub_error, on_hub
from transfers import download, filename, pack_folder, resource


def question(window, title, body, choices, answer):
    dialog = Adw.AlertDialog.new("", "")
    dialog.set_heading_use_markup(False)
    dialog.set_body_use_markup(False)
    dialog.set_heading(title)
    dialog.set_body(body)
    dialog.add_response("cancel", "Cancel" if choices else "Close")
    dialog.set_close_response("cancel")
    for key, label in choices:
        dialog.add_response(key, label)
    dialog.connect("response", lambda _, key: answer(key))
    dialog.present(window)
    return dialog


def message(window, title, body):
    question(window, title, body, [], lambda _: None)


def permission(window, view, request):
    if view != window.view or not window.bridge or not on_hub(window.bridge.home, view.get_uri()):
        request.deny()
        return True
    if isinstance(request, WebKit.UserMediaPermissionRequest):
        devices = []
        if request.get_property("is-for-audio-device"):
            devices.append("microphone")
        if request.get_property("is-for-video-device"):
            devices.append("camera")
        if not devices:
            request.deny()
            return True
        purpose = "use your " + " and ".join(devices)
    elif isinstance(request, WebKit.ClipboardPermissionRequest):
        purpose = "read the clipboard"
    else:
        request.deny()
        return True
    home = window.bridge.home
    document = window.document

    def respond(key):
        if key == "allow" and document is window.document and window.view == view and window.bridge and on_hub(home, view.get_uri()):
            request.allow()
        else:
            request.deny()
    question(window, "Allow access?", f"Allow {home} to {purpose} for this request?",
             [("allow", "Allow")], respond)
    return True


def choose_files(window, view, request):
    if view != window.view or not window.bridge or not on_hub(window.bridge.home, view.get_uri()):
        request.cancel()
        return True
    folder = "application/vnd.crosstalk.folder" in (request.get_mime_types() or [])
    dialog = Gtk.FileDialog(title="Attach a folder" if folder else "Attach files")
    mime = request.get_mime_types_filter()
    if mime and not folder:
        filters = Gio.ListStore.new(Gtk.FileFilter)
        filters.append(mime)
        dialog.set_filters(filters)
    multiple = request.get_select_multiple()
    document, owner = window.document, window.files

    def chosen(dialog, result):
        if document is not window.document or owner is not window.files or owner.cancel.is_cancelled():
            request.cancel()
            return
        try:
            if folder:
                picked = dialog.select_folder_finish(result)
                if picked and picked.get_path() and view == window.view and window.bridge:
                    window.files.folder(Path(picked.get_path()), request)
                    return
                request.cancel()
                return
            if multiple:
                selected = dialog.open_multiple_finish(result)
            else:
                selected = [dialog.open_finish(result)]
            paths = [file.get_path() for file in selected if file]
            if paths and all(paths) and view == window.view and window.bridge:
                request.select_files(paths)
                return
        except GLib.Error:
            pass
        request.cancel()

    show = dialog.select_folder if folder else dialog.open_multiple if multiple else dialog.open
    show(window, window.files.cancel, chosen)
    return True


def folder_cache():
    root = Path(GLib.get_user_cache_dir()) / "crosstalk" / "attachments"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root


class StagingFolder:
    """Hold a process lock until WebKit is finished with the folder archive."""
    def __init__(self):
        self.directory = tempfile.TemporaryDirectory(prefix="folder-", dir=folder_cache())
        self.name = self.directory.name
        self.marker = (Path(self.name) / ".in-use").open("xb")
        fcntl.flock(self.marker, fcntl.LOCK_EX)

    def cleanup(self):
        try:
            self.directory.cleanup()
        finally:
            self.marker.close()

    def __enter__(self):
        return self.name

    def __exit__(self, *_):
        self.cleanup()


def sweep_folders():
    # Only our private, marked, unlocked staging directories are orphaned.
    try:
        for folder in folder_cache().glob("folder-*"):
            if folder.is_symlink():
                continue
            try:
                fd = os.open(folder / ".in-use", os.O_NOFOLLOW | os.O_RDWR)
                with os.fdopen(fd, "rb+") as marker:
                    fcntl.flock(marker, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    shutil.rmtree(folder)
            except OSError:
                continue
    except OSError:
        pass  # Cache cleanup must not block app startup.


def update_cache():
    root = Path(GLib.get_user_cache_dir()) / "crosstalk" / "updates"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root


def sweep_updates():
    # Run once in the primary process, never on window close or secondary launch.
    try:
        for folder in update_cache().glob("release-*"):
            if not folder.is_symlink() and (folder / ".installer").is_file():
                shutil.rmtree(folder, ignore_errors=True)
    except OSError:
        pass


def stage_update():
    folder = Path(tempfile.mkdtemp(prefix="release-", dir=update_cache()))
    (folder / ".installer").touch()
    return folder


def dismissed(error):
    return (error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.CANCELLED)
            or error.matches(Gtk.DialogError.quark(), Gtk.DialogError.DISMISSED)
            or error.matches(Gtk.DialogError.quark(), Gtk.DialogError.CANCELLED))


class Transfer:
    def __init__(self, owner, machine, title):
        self.owner, self.machine, self.title = owner, machine, title
        self.stop = Gio.Cancellable()
        self.amount = 0
        self.banner = None
        self.timer = GLib.timeout_add(1000, self.show)
        owner.running.append(self)

    def show(self):
        if self.cancelled():
            self.timer = None
            return False
        if not self.banner:
            self.banner = Adw.Banner(button_label="Cancel", revealed=True)
            self.banner.connect("button-clicked", lambda *_: self.stop.cancel())
            self.owner.window.right.add_top_bar(self.banner)
        amount = (" · " + GLib.format_size(self.amount)) if self.amount else "…"
        self.banner.set_title(GLib.markup_escape_text(self.title + amount))
        return True

    def progress(self, amount):
        self.amount = amount

    def cancelled(self):
        return self.owner.cancel.is_cancelled() or self.stop.is_cancelled()

    def finish(self):
        if self.timer:
            GLib.source_remove(self.timer)
        self.owner.running.remove(self)
        if self.banner and not self.owner.cancel.is_cancelled():
            self.owner.window.right.remove(self.banner)
        return self.cancelled()


class Files:
    def __init__(self, window):
        self.window = window
        self.cancel = Gio.Cancellable()
        self.pending = set()
        self.running = []

    def retain(self, machines):
        for transfer in self.running:
            if transfer.machine is not None and transfer.machine not in machines:
                transfer.stop.cancel()
                message(self.window, "Transfer stopped", "This computer is no longer paired.")

    def close(self):
        self.cancel.cancel()
        for job in self.running:
            job.stop.cancel()
        for folder in self.pending:
            folder.cleanup()
        self.pending.clear()

    def folder(self, directory, request):
        try:
            staging = StagingFolder()
        except OSError:
            request.cancel()
            message(self.window, "Couldn’t prepare this folder", "Check your free space and try again.")
            return
        document = self.window.document
        archive = Path(staging.name) / (filename(directory.name) + ".zip")

        job = Transfer(self, None, "Preparing folder")
        def prepare():
            try:
                pack_folder(directory, archive, job.cancelled)
                GLib.idle_add(finished, True)
            except (ValueError, OSError, RuntimeError):
                GLib.idle_add(finished, False)

        def finished(ok):
            cancelled = job.finish()
            if document is not self.window.document or cancelled or not ok:
                request.cancel()
                staging.cleanup()
                if document is self.window.document and not cancelled:
                    message(self.window, "Couldn’t attach this folder",
                            "Choose a readable folder with files and no links, then check your free space.")
                return
            self.pending.add(staging)
            request.select_files([str(archive)])

        Thread(target=prepare, daemon=True).start()

    def handle(self, data):
        name, address, action = filename(data["name"]), data["url"], data["t"]
        try:
            machine = resource(self.window.saved["machines"], address, allow_link=action == "share")
        except ValueError:
            message(self.window, "Can’t open this file", "Use a file or chat link from a paired machine.")
            return
        if not machine:
            def copy(key):
                if key == "copy" and not self.cancel.is_cancelled():
                    self.window.get_clipboard().set(address)
            question(self.window, "Share chat link", address, [("copy", "Copy link")], copy)
            return

        def confirmed(key):
            if key == "save":
                self.save_as(name, lambda target: self.fetch(name, machine, address, target))
            elif key == "open":
                self.fetch(name, machine, address, sharing=action == "share")
        if action == "save":
            confirmed("save")
        elif action == "preview" and Path(name).suffix.lower()[1:] in PREVIEWS:
            self.fetch(name, machine, address, preview=True)
        else:
            unsafe = Path(data["name"]).suffix.lower() in {".sh", ".bat", ".cmd", ".desktop", ".exe", ".com", ".js", ".py", ".lnk", ".url", ".command", ".appimage"}
            choices = [("save", "Save as…")]
            if action == "share" or not unsafe:
                choices.append(("open", "Share a copy…" if action == "share" else "Choose an app…"))
            title = "Share file" if action == "share" else "No built-in preview for this file type"
            question(self.window, title, name, choices, confirmed)

    def save_as(self, name, send):
        dialog = Gtk.FileDialog(title="Save a copy", initial_name=name)

        def chosen(dialog, result):
            try:
                target = dialog.save_finish(result)
            except GLib.Error:
                return
            if target and not self.cancel.is_cancelled():
                send(target)
        dialog.save(self.window, self.cancel, chosen)

    def fetch(self, name, machine, address, target=None, preview=False, sharing=False):
        if self.cancel.is_cancelled() or machine not in self.window.saved["machines"]:
            return
        flatpak = Path("/.flatpak-info").exists()
        dest = Path(target.get_path()) if target and target.get_path() and not flatpak else None
        folder = None
        job = Transfer(self, machine, "Downloading " + name)

        def transfer():
            nonlocal folder
            try:
                root = dest.parent if dest else Path(GLib.get_user_cache_dir())
                if not target and not preview and not flatpak:
                    downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)
                    root = Path(downloads) if downloads else Path.home() / "Downloads"
                    root.mkdir(mode=0o700, parents=True, exist_ok=True)
                folder = tempfile.TemporaryDirectory(prefix=".crosstalk-", dir=root)
                path = Path(folder.name) / name
                download(machine, address, path, job.cancelled, job.progress)
                if job.cancelled():
                    raise InterruptedError
                if dest:
                    os.replace(path, dest)
                elif target:
                    # Document-portal grants may be for exactly one filename.
                    # GFile.replace commits on close, unlike a plain copy.
                    output = target.replace(None, False, Gio.FileCreateFlags.PRIVATE, job.stop)
                    try:
                        with path.open("rb") as source:
                            while block := source.read(128 * 1024):
                                output.write_all(block, job.stop)
                        output.close(job.stop)
                    except Exception:
                        abort = Gio.Cancellable()
                        abort.cancel()
                        try:
                            output.close(abort)
                        except GLib.Error:
                            pass
                        raise
                elif not preview and not flatpak:
                    # Atomic no-clobber publication of a durable, editable copy.
                    for index in range(1000):
                        candidate = root / (name if not index else f"{path.stem} ({index}){path.suffix}")
                        try:
                            os.link(path, candidate)
                            path = candidate
                            break
                        except FileExistsError:
                            continue
                    else:
                        raise FileExistsError
                elif flatpak:
                    path.chmod(0o400)
                GLib.idle_add(finished, path, None)
            except HTTPError as error:
                detail = hub_error(error)
                if not detail and error.code in (401, 403, 404, 410):
                    detail = "This file isn’t on the computer any more, or can’t be opened."
                GLib.idle_add(finished, None, detail or f"The computer returned HTTP {error.code}. Try again from the chat.")
            except (OSError, HTTPException, ValueError, GLib.Error) as error:
                detail = ("Free up space on this computer, then try again." if "space" in str(error).lower()
                          else "Check the file, connection and free space, then try again.")
                GLib.idle_add(finished, None, detail)

        def finished(path, error):
            cancelled = job.finish()
            if folder and (cancelled or error or target or (not flatpak and not preview)):
                folder.cleanup()
            elif folder:
                self.pending.add(folder)
            if cancelled:
                return
            if error:
                title = ("Couldn’t preview the file" if preview else "Couldn’t save the file" if target
                         else "Couldn’t share the file" if sharing else "Couldn’t open the file")
                message(self.window, title, error)
                return
            if target:
                message(self.window, "File saved", target.get_basename() or name)
                return
            source = Gio.File.new_for_path(str(path))
            if preview:
                self.preview_picture(name, source, lambda: self.save_as(
                    name, lambda out: self.fetch(name, machine, address, out)))
                return
            def opened(launcher, task):
                try:
                    launcher.launch_finish(task)
                except GLib.Error as error:
                    if not self.cancel.is_cancelled() and not dismissed(error):
                        message(self.window, "Couldn’t share this file" if sharing else "Couldn’t open this file",
                                "Choose another app or save a copy first.")
            launch = Gtk.FileLauncher(file=source, always_ask=True)
            launch.launch(self.window, self.cancel, opened)
        Thread(target=transfer, daemon=True).start()

    def preview_picture(self, name, source, save):
        from gi.repository import Gdk
        try:
            picture = Gtk.Picture.new_for_paintable(Gdk.Texture.new_from_file(source))
        except GLib.Error:
            message(self.window, "Can’t display this picture", "The image is damaged or uses an unsupported format.")
            return
        picture.set_can_shrink(True)
        picture.set_content_fit(Gtk.ContentFit.CONTAIN)
        picture.set_alternative_text(name)
        dialog = Adw.Dialog(title=name, content_width=max(320, self.window.get_width() - 96),
                            content_height=max(320, self.window.get_height() - 96))
        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        button = Gtk.Button(label="Save as…")
        button.connect("clicked", lambda *_: save())
        header.pack_end(button)
        toolbar.add_top_bar(header)
        toolbar.set_content(picture)
        dialog.set_child(toolbar)
        dialog.present(self.window)
        return dialog

    def update(self, tag, version):
        """Ask once before downloading, then again before launching the verified file."""
        from updates import installer, newer_installed

        if newer_installed(version):
            question(self.window, "Restart Crosstalk?", "The update is installed. Restart to use it.",
                     [("restart", "Restart")], lambda key: self.window.desktop.quit(restart=True)
                     if key == "restart" and self.window.desktop else None)
            return

        if getattr(self, "updating", False):
            return
        self.updating = True

        def remove(folder):
            shutil.rmtree(folder, ignore_errors=True)

        def failed():
            self.updating = False
            if not self.cancel.is_cancelled():
                message(self.window, "Couldn’t verify the update",
                        "Check your connection and free space, then try again. "
                        "If this persists, check the latest release on Crosstalk’s GitHub page.")

        def start(choice):
            if choice != "download" or self.cancel.is_cancelled():
                self.updating = False
                return
            try:
                folder = stage_update()
            except OSError:
                failed()
                return
            stop = Gio.Cancellable()
            progress = question(self.window, "Checking the update…",
                                "Downloading the signed release and verifying the app.", [],
                                lambda _: stop.cancel())
            progress.set_response_label("cancel", "Cancel")

            def cancelled():
                return self.cancel.is_cancelled() or stop.is_cancelled()

            def transfer():
                try:
                    result = installer(tag, version, folder, cancelled)
                except Exception:
                    # Network, signature, metadata and disk errors all prevent launch.
                    result = None
                GLib.idle_add(finished, result)

            def finished(result):
                self.updating = False
                abandoned = cancelled()
                progress.close()
                if abandoned or not result:
                    remove(folder)
                    if not abandoned:
                        failed()
                    return
                path, latest = result
                # The software manager can still be reading this file after
                # the last window closes. Leave it in our private update cache.

                def launched(launcher, task):
                    try:
                        launcher.launch_finish(task)
                    except GLib.Error as error:
                        if not self.cancel.is_cancelled() and not dismissed(error):
                            message(self.window, "Couldn’t open the installer",
                                    "Install a software manager that opens this package type and try again.")

                def open_package(key):
                    if key != "open" or self.cancel.is_cancelled():
                        remove(folder)
                        return
                    launcher = Gtk.FileLauncher(file=Gio.File.new_for_path(str(path)), always_ask=True)
                    launcher.launch(self.window, self.cancel, launched)
                question(self.window, f"Open Crosstalk {latest}?",
                         "The signature and download are verified. Choose your software manager to finish installing. "
                         "Then quit Crosstalk and open it again.",
                         [("open", "Open installer")], open_package)

            Thread(target=transfer, daemon=True).start()

        question(self.window, "Download the Crosstalk update?",
                 f"Get the Linux app from Crosstalk’s GitHub release {tag}. You’re using version {version}.",
                 [("download", "Download")], start)
