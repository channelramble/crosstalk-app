"""GNOME controls for the page's list and commands. No embedded markup in labels."""
from __future__ import annotations

import gi
from functools import lru_cache

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gdk, Gio, GLib, Gtk, Pango, GObject

from protocol import ICONS, HEX, shape, shortcut

gi.require_version("Rsvg", "2.0")
from gi.repository import Rsvg


@lru_cache(maxsize=64)
def texture(svg):
    try:
        image = Rsvg.Handle.new_from_data(svg).get_pixbuf()
        return Gdk.Texture.new_for_pixbuf(image) if image else None
    except GLib.Error:
        return None


def outline(item):
    icon = item.get("icon") or {}
    ink = item.get("_ink") or ("#fafafa" if Adw.StyleManager.get_default().get_dark() else "#222222")
    return shape(icon.get("path"), stroke=True, color=ink)


def art(svg, pixels):
    if svg and (paint := texture(svg)):
        image = Gtk.Image.new_from_paintable(paint)
        image.set_pixel_size(pixels)
        return image
    return None


def box(vertical=False, gap=0):
    return Gtk.Box(orientation=Gtk.Orientation.VERTICAL if vertical else Gtk.Orientation.HORIZONTAL, spacing=gap)


def clear(container):
    while (widget := container.get_first_child()) is not None:
        container.remove(widget)


def label(text, *classes, expand=False):
    widget = Gtk.Label(label=text, xalign=0, hexpand=expand, ellipsize=Pango.EllipsizeMode.END)
    for cls in classes:
        widget.add_css_class(cls)
    return widget


def keyboard_header():
    """Keep GTK's own title buttons and include them in the header's Tab order."""
    header = Adw.HeaderBar()

    def buttons_changed(model, position, removed, added):
        for index in range(position, position + added):
            button = model.get_item(index)
            if isinstance(button, Gtk.Button):
                button.set_can_focus(True)

    def enable_controls(parent):
        child = parent.get_first_child()
        while child:
            if isinstance(child, Gtk.WindowControls):
                # GTK disables focus on the group and on its individual buttons.
                # Maximizing a window can replace those buttons after mapping.
                child.set_can_focus(True)
                if child not in observed:
                    model = child.observe_children()
                    model.connect("items-changed", buttons_changed)
                    buttons_changed(model, 0, 0, model.get_n_items())
                    observed[child] = model
            else:
                enable_controls(child)
            child = child.get_next_sibling()

    observed = {}
    header.connect("map", enable_controls)
    return header


def button(title, action, icon=None):
    widget = Gtk.Button(tooltip_text=title)
    if icon:
        widget.set_icon_name(icon)
        widget.update_property([Gtk.AccessibleProperty.LABEL], [title])
    else:
        widget.set_label(title)
    widget.connect("clicked", lambda _: action())
    return widget


def icon_for(item):
    icon = item.get("icon")
    key = icon.get("name") if isinstance(icon, dict) else None
    name = ICONS.get(key) if isinstance(key, str) else None
    return name if name and Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).has_icon(name) else None


def item_button(item, act):
    name = icon_for(item)
    widget = button(item["label"], lambda: act(item["act"]), name)
    if not name and (image := art(outline(item), 18)):
        widget.set_child(image)
        widget.add_css_class("image-button")
        widget.update_property([Gtk.AccessibleProperty.LABEL], [item["label"]])
    widget.set_sensitive(not item.get("off"))
    if item.get("role") == "main":
        widget.add_css_class("suggested-action")
    elif item.get("role") == "danger":
        widget.add_css_class("destructive-action")
    return widget


def foot_button(item, act):
    """A place to go at the foot of the list: its symbol over its name."""
    widget = item_button(item, act)
    name = widget.get_icon_name()
    symbol = Gtk.Image(icon_name=name, pixel_size=16) if name else art(outline(item), 18)
    lines = box(True, 2)
    if symbol:
        lines.append(symbol)
    words = label(item["label"], "caption")
    words.set_xalign(.5)
    lines.append(words)
    widget.set_child(lines)
    for cls in ("flat", "foot-button"):
        widget.add_css_class(cls)
    widget.remove_css_class("image-button")
    widget.update_property([Gtk.AccessibleProperty.LABEL], [item["label"]])
    return widget


def menu(groups, act, local=()):
    """Generate local action names, so the page cannot invoke a Gio action by name."""
    handlers = Gio.SimpleActionGroup()

    def entries(items):
        model = Gio.Menu()
        for item in items:
            title = ("✓ " if item.get("on") else "") + item["label"].replace("_", "__")
            if item.get("items"):
                model.append_submenu(title, entries(item["items"]))
                continue
            name = "pick" + str(len(handlers.list_actions()))
            action = Gio.SimpleAction.new(name, None)
            action.set_enabled(not item.get("off"))
            action.connect("activate", lambda *_, key=item["act"]: act(key))
            handlers.add_action(action)
            line = Gio.MenuItem.new(title, "choice." + name)
            if icon := icon_for(item):
                line.set_icon(Gio.ThemedIcon.new(icon))
            elif svg := outline(item):
                line.set_icon(Gio.BytesIcon.new(GLib.Bytes.new(svg)))
            if accel := shortcut(item.get("key")):
                line.set_attribute_value("accel", GLib.Variant.new_string(accel))
            model.append_item(line)
        return model

    main = Gio.Menu()
    for group in groups:
        if group["items"]:
            main.append_section(group.get("label"), entries(group["items"]))
    if local:
        actions = Gio.Menu()
        for name, title, _, _ in local:
            actions.append(title, "app." + name)
        main.append_section(None, actions)
    popup = Gtk.PopoverMenu.new_from_model(main)
    popup.insert_action_group("choice", handlers)
    return popup


def menu_button(title, icon, groups, act, local=()):
    widget = Gtk.MenuButton(icon_name=icon, tooltip_text=title)
    widget.update_property([Gtk.AccessibleProperty.LABEL], [title])
    widget.set_popover(menu(groups, act, local))
    return widget


def popup(parent, point, groups, act, close=None):
    pop = menu(groups, act)
    rect = Gdk.Rectangle()
    rect.x, rect.y, rect.width, rect.height = (int(value) for value in point)
    pop.set_pointing_to(rect)
    pop.set_parent(parent)

    def dismissed(*_):
        pop.unparent()
        if close:
            GLib.idle_add(close)
    pop.connect("closed", dismissed)
    pop.popup()


def alert(parent, message, respond):
    dialog = Adw.AlertDialog.new("", "")
    dialog.set_heading_use_markup(False)
    dialog.set_body_use_markup(False)
    dialog.set_heading(message["title"])
    dialog.set_body(message["body"])
    field = None
    if spec := message.get("field"):
        field = Gtk.Entry(text=spec["value"], placeholder_text=spec["label"], activates_default=True)
        field.update_property([Gtk.AccessibleProperty.LABEL], [spec["label"]])
        dialog.set_extra_child(field)
    responses = {}
    for i, choice in enumerate(message["buttons"]):
        name = f"choice{i}"
        responses[name] = choice["id"]
        dialog.add_response(name, choice["label"].replace("_", "__"))
        if choice["role"] == "main":
            dialog.set_response_appearance(name, Adw.ResponseAppearance.SUGGESTED)
            dialog.set_default_response(name)
        elif choice["role"] == "danger":
            dialog.set_response_appearance(name, Adw.ResponseAppearance.DESTRUCTIVE)
        elif choice["role"] == "cancel":
            dialog.set_close_response(name)

    def answered(_, name):
        result = {"button": responses[name]} if name in responses else None
        if field and result:
            result["text"] = field.get_text()
        respond(result)
    dialog.connect("response", answered)
    dialog.present(parent)


def optional_state(widget, state, enabled):
    # EXPANDED and SELECTED accept an additional 'undefined' value. GTK
    # reads them with g_value_get_int, so a boolean GValue loses the state.
    value = GObject.Value()
    value.init(GObject.TYPE_INT)
    value.set_int(int(bool(enabled)))
    widget.update_state([state], [value])


def dot(*classes):
    widget = Gtk.Box(valign=Gtk.Align.CENTER, halign=Gtk.Align.CENTER)
    for cls in classes:
        widget.add_css_class(cls)
    return widget


def marks_of(entry):
    """The agents of a chat, for its picture: two of them for a group."""
    marks = [m for m in entry.get("marks") or [] if isinstance(m, dict)]
    one = entry.get("mark")
    return marks[:2] if len(marks) > 1 else marks or [one if isinstance(one, dict) else {}]


def colors_of(mark):
    """The mark's colour, its tile's and the line's round it, as the page draws them in the look that's on."""
    base = mark.get("color")
    base = base if isinstance(base, str) and HEX.fullmatch(base) else "#3584e4"
    tile = mark.get("tile")
    tile = tile if isinstance(tile, dict) else {}
    plain = {"ink": base, "fill": f"alpha({base}, .12)", "edge": f"alpha({base}, .56)"}
    return {key: tile[key] if isinstance(tile.get(key), str) and HEX.fullmatch(tile[key]) else value
            for key, value in plain.items()}


def tile(mark, pixels, text=""):
    """An agent's picture as the web app has it: its mark on a rounded tile with a trace of its colour."""
    paint = colors_of(mark)
    symbol = art(shape(mark.get("path"), mark.get("box"), color=paint["ink"] if HEX.fullmatch(paint["ink"]) else "#3584e4"),
                 round(pixels * .56))
    if not symbol and mark.get("name") == "group":
        symbol = Gtk.Image(icon_name="system-users-symbolic", pixel_size=round(pixels * .5))
    if not symbol:
        words = mark.get("label") if isinstance(mark.get("label"), str) else text
        symbol = Gtk.Label(label="".join(s[0] for s in words.replace("@", "").split()[:2]).upper() or "•")
        symbol.add_css_class("heading" if pixels > 28 else "caption-heading")
    symbol.set_halign(Gtk.Align.CENTER)
    symbol.set_valign(Gtk.Align.CENTER)
    symbol.set_hexpand(True)
    widget = Gtk.Box(valign=Gtk.Align.CENTER, halign=Gtk.Align.CENTER, hexpand=False)
    widget.set_size_request(pixels, pixels)
    widget.append(symbol)
    provider = Gtk.CssProvider()
    provider.load_from_data(("* {{ color: {ink}; background: {fill}; box-shadow: inset 0 0 0 1px {edge}; border-radius: %dpx; }}"
                             % round(pixels * .3)).format(**paint).encode())
    widget.get_style_context().add_provider(provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    return widget


def picture(entry, pixels, state=None):
    """A chat's agent, or two of them one over the other for a group. `state`: a dot of its colour in the corner."""
    marks = marks_of(entry)
    name = entry.get("title") or ""
    if len(marks) == 1:
        body = tile(marks[0], pixels, name)
    else:
        small = round(pixels * .68)
        body = Gtk.Fixed(valign=Gtk.Align.CENTER)
        body.set_size_request(pixels, pixels)
        body.put(tile(marks[0], small, name), 0, 0)
        front = Gtk.Box()
        front.add_css_class("tile-front")
        front.append(tile(marks[1], small, name))
        body.put(front, pixels - small, pixels - small)
    if state is None:
        return body
    holder = Gtk.Overlay(child=body, valign=Gtk.Align.CENTER)
    corner = dot("tile-state", "state-" + state)
    corner.set_halign(Gtk.Align.END)
    corner.set_valign(Gtk.Align.END)
    holder.add_overlay(corner)
    return holder


class Heading(Gtk.Box):
    """The name over a chat, with its agent and how it's doing, as over every Crosstalk."""

    def __init__(self, title):
        super().__init__(spacing=10, valign=Gtk.Align.CENTER)
        self.art = box()
        self.append(self.art)
        lines = box(True)
        lines.set_valign(Gtk.Align.CENTER)
        self.name = label(title, "heading")
        self.line = label("", "caption", "dim-label")
        self.line.set_visible(False)
        lines.append(self.name)
        lines.append(self.line)
        self.append(lines)
        self.lines = lines
        self.drawn = None
        self.show_mark(None)

    def get_title(self):
        return self.name.get_label()

    def set_title(self, title):
        self.name.set_label(title)

    def set_subtitle(self, words):
        self.line.set_label(words)
        self.line.set_visible(bool(words))

    def show_mark(self, entry, state=None):
        if (entry, state) == self.drawn:
            return
        self.drawn = entry, state
        clear(self.art)
        self.art.set_visible(bool(entry))
        for line in (self.name, self.line):
            line.set_xalign(0 if entry else .5)
        if entry:
            self.art.append(picture(entry, 30, state))


class Chats(Gtk.Box):
    def __init__(self, act, open_chat):
        super().__init__()
        toolbar = Adw.ToolbarView(hexpand=True, vexpand=True)
        self.append(toolbar)
        self.act = act
        self.open_chat = open_chat
        self.header = keyboard_header()
        self.heading = Adw.WindowTitle(title="Chats")
        self.header.set_title_widget(self.heading)
        toolbar.add_top_bar(self.header)
        self.start = box()
        self.primary = box()
        self.header.pack_start(self.start)
        self.header.pack_end(self.primary)
        self.query = Gtk.SearchEntry(margin_top=5, margin_bottom=7, margin_start=14, margin_end=14)
        self.query.connect("search-changed", self.search)
        toolbar.add_top_bar(self.query)
        self.content = box(True)
        self.scroller = Gtk.ScrolledWindow(child=self.content, hscrollbar_policy=Gtk.PolicyType.NEVER, vexpand=True)
        toolbar.set_content(self.scroller)
        self.foot = box(gap=5)
        self.foot.add_css_class("toolbar")
        self.foot.set_homogeneous(True)
        toolbar.add_bottom_bar(self.foot)
        self.data = None
        self.rows = {}
        self.groups = {}
        self.empty = None

    def search(self, entry):
        if not self.data or entry.get_text() == self.data["search"]["value"]:
            return
        self.act(self.data["search"]["act"], entry.get_text())

    def enable(self, enabled):
        for widget in (self.start, self.query, self.scroller, self.foot):
            widget.set_sensitive(enabled)

    def offline(self, names):
        self.enable(False)
        clear(self.content)
        self.rows.clear()
        self.groups.clear()
        self.empty = None
        for name in names:
            if isinstance(name, str):
                self.content.append(label(name, "heading", "section"))

    def draw(self, data):
        before, self.data = self.data, data
        if not self.groups and not self.empty:
            clear(self.content)  # A restored, grey list is not a set of live rows.
        if not before or before["new"] != data["new"]:
            clear(self.start)
            new = data["new"]
            if len(new) == 1 and not new[0].get("items"):
                self.start.append(item_button(new[0], self.open_chat))
            elif new:
                self.start.append(menu_button("New chat", "list-add-symbolic", [{"items": new}], self.open_chat))

        self.query.set_property("placeholder-text", data["search"]["label"])
        self.query.update_property([Gtk.AccessibleProperty.LABEL], [data["search"]["label"]])
        if not self.query.has_focus() and not self.query.get_focus_child() and data["search"]["value"] != self.query.get_text():
            self.query.set_text(data["search"]["value"])
        prior, self.rows = self.rows, {}
        current = {row["id"] for section in data["sections"] if not section["folded"] for row in section["rows"]}
        for key, (_, row) in prior.items():
            if key not in current and (parent := row.get_parent()):
                parent.remove(row)
        sections = {section["id"] for section in data["sections"]}
        for key in list(self.groups):
            if key not in sections:
                header, group, _ = self.groups.pop(key)
                self.content.remove(header)
                self.content.remove(group)
        if not sections:
            if not self.empty:
                self.empty = label(data["empty"], "dim-label", "empty")
                self.content.append(self.empty)
            self.empty.set_label(data["empty"])
        elif self.empty:
            self.content.remove(self.empty)
            self.empty = None

        previous = None
        for section in data["sections"]:
            signature = (section["title"], section.get("count", len(section["rows"])), section["act"], section["folded"])
            heading, group, old = self.groups.get(section["id"], (None, None, None))
            if old != signature:
                if heading:
                    self.content.remove(heading)
                heading = self.heading_for(section)
                self.content.insert_child_after(heading, previous)
            if not group:
                group = Gtk.ListBox(selection_mode=Gtk.SelectionMode.SINGLE, activate_on_single_click=True)
                group.add_css_class("navigation-sidebar")
                group.connect("row-activated", lambda _, row: self.open_chat(row.key))
                self.content.insert_child_after(group, heading)
            self.groups[section["id"]] = heading, group, signature
            for widget in (heading, group):
                if widget.get_prev_sibling() != previous:
                    self.content.reorder_child_after(widget, previous)
                previous = widget
            group.set_visible(not section["folded"])
            if section["folded"]:
                continue
            selected = None
            for index, info in enumerate(section["rows"]):
                info = self.with_outlines(info)
                cached = prior.get(info["id"])
                row = cached[1] if cached else None
                if not cached or cached[0] != info:
                    row = self.make_row(info, row)
                if row.get_parent() != group or row.get_index() != index:
                    focused = row.has_focus()
                    if parent := row.get_parent():
                        parent.remove(row)
                    group.insert(row, index)
                    if focused:
                        row.grab_focus()
                if info.get("selected"):
                    selected = row
                self.rows[info["id"]] = (info, row)
            if group.get_selected_row() != selected:
                group.select_row(selected)

        if not before or before["foot"] != data["foot"]:
            clear(self.foot)
            for item in data["foot"]:
                if item["act"] == "view.rooms":
                    continue  # The chats themselves are right above.
                tab = foot_button(item, self.open_chat)
                if item.get("on"):
                    tab.add_css_class("active-tab")
                optional_state(tab, Gtk.AccessibleState.SELECTED, item.get("on"))
                self.foot.append(tab)

    def with_outlines(self, entry):
        """The shapes come once for the whole list, not with every row."""
        outlines = (self.data or {}).get("outlines")

        def shaped(mark):
            if not isinstance(mark, dict) or "path" in mark or not isinstance(outlines, dict):
                return mark
            icon = outlines.get(mark["name"]) if isinstance(mark.get("name"), str) else None
            return dict(mark, path=icon.get("path"), box=icon.get("box")) if isinstance(icon, dict) else mark
        entry = dict(entry, mark=shaped(entry.get("mark")))
        if isinstance(entry.get("marks"), list):
            entry["marks"] = [shaped(mark) for mark in entry["marks"]]
        return entry

    def heading_for(self, section):
        """The section's name and how many chats it holds. Needs you is the one in colour, as its chats' words are."""
        count = section.get("count")
        count = count if type(count) is int else len(section["rows"])
        line = box(gap=6)
        if section["id"] == "pinned":
            line.append(Gtk.Image(icon_name="view-pin-symbolic", pixel_size=13))
        line.append(label(section["title"], "section-name"))
        line.append(label(str(count), "section-count", expand=True))
        if section["id"] == "needs":
            line.add_css_class("state-waiting")
        else:
            line.add_css_class("dim-label")
        spoken = f"{section['title']}, {count} {'chat' if count == 1 else 'chats'}"
        if not section["act"]:
            line.add_css_class("section")
            line.update_property([Gtk.AccessibleProperty.LABEL], [spoken])
            return line
        heading = Gtk.Button()
        heading.update_property([Gtk.AccessibleProperty.LABEL], [spoken])
        optional_state(heading, Gtk.AccessibleState.EXPANDED, not section["folded"])
        heading.add_css_class("flat")
        heading.add_css_class("group-title")
        line.append(Gtk.Image.new_from_icon_name("go-next-symbolic" if section["folded"] else "go-down-symbolic"))
        heading.set_child(line)
        heading.connect("clicked", lambda _, key=section["act"]: self.act(key))
        return heading

    def make_row(self, entry, row=None):
        """A chat: its agent's picture, its name (bold with a reply no one has read), its state in words and colour."""
        new = row is None
        if new:
            row = Gtk.ListBoxRow()
            row.tint = Gtk.CssProvider()
            row.get_style_context().add_provider(row.tint, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        row.actions = entry["menu"]
        row.key = entry["act"]
        row.set_tooltip_text(entry["title"] + "\n" + entry["line"])
        row.update_property([Gtk.AccessibleProperty.LABEL],
                            [", ".join(dict.fromkeys(filter(None, (entry["title"], "Unread" if entry.get("unread") else "", entry["stateWords"], entry["time"]))))])
        line = box(gap=11)
        line.add_css_class("chat-line")
        row.set_child(line)
        line.append(picture(entry, 36))
        ink = colors_of(marks_of(entry)[0])["edge"]
        row.tint.load_from_data(f"row:selected {{ background-image: linear-gradient(to right, alpha({ink}, .34), alpha({ink}, .12)); }}".encode())
        lines = box(True, 2)
        lines.set_valign(Gtk.Align.CENTER)
        lines.append(label(entry["title"], "heading" if entry.get("unread") else "body", expand=True))
        second = box(gap=6)
        state = entry["state"]
        if state == "working":
            second.append(Gtk.Spinner(spinning=True))
        elif state in ("error", "queued", "waiting"):
            second.append(dot("state-dot", "state-" + state))
        second.append(label(entry["line"], "caption", "state-" + state if state in ("error", "waiting") else "dim-label", expand=True))
        lines.append(second)
        line.append(lines)
        if entry.get("unread"):
            line.append(dot("unread-dot"))
        if new:
            def show(x, y):
                if row.actions:
                    popup(row, (x, y, 1, 1), [{"items": row.actions}], self.act)

            right = Gtk.GestureClick(button=Gdk.BUTTON_SECONDARY)
            right.connect("pressed", lambda _, n, x, y: show(x, y))
            row.add_controller(right)
            keys = Gtk.EventControllerKey()

            def pressed(_, key, code, state):
                if key == Gdk.KEY_Menu or (key == Gdk.KEY_F10 and state & Gdk.ModifierType.SHIFT_MASK):
                    show(row.get_width() // 2, row.get_height() // 2)
                    return True
                return False
            keys.connect("key-pressed", pressed)
            row.add_controller(keys)
        return row
