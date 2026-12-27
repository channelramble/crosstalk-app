"""Pure bridge rules. Nothing here depends on a display or an unlocked keyring."""
from __future__ import annotations

import ipaddress
import json
import re
import socket
import urllib.request
from urllib.parse import urlsplit

MAX_FRAME = 4 * 1024 * 1024
PREVIEWS = ("png", "jpg", "jpeg", "gif", "webp", "bmp")
DEVICE = socket.gethostname()[:96] or "Linux computer"
HEX = re.compile(r"#[0-9a-fA-F]{6}\Z")
ROUTE = re.compile(r"#/(?:room/[a-zA-Z0-9_-]+(?:/home)?|settings(?:/[\w-]+)?|rooms|bookmarks|terminal|screen)\Z")
ICONS = {
    "archive": "folder-symbolic", "back": "go-previous-symbolic",
    "bookmark": "user-bookmarks-symbolic", "check": "object-select-symbolic",
    "close": "window-close-symbolic", "computer": "computer-symbolic",
    "down": "go-down-symbolic", "edit": "document-edit-symbolic",
    "group": "system-users-symbolic", "list": "view-list-symbolic",
    "pin": "view-pin-symbolic", "plus": "list-add-symbolic",
    "screen": "video-display-symbolic", "search": "system-search-symbolic",
    "settings": "preferences-system-symbolic", "share": "send-to-symbolic",
    "sliders": "emblem-system-symbolic", "terminal": "utilities-terminal-symbolic",
    "up": "go-up-symbolic",
}
LAN = tuple(ipaddress.ip_network(n) for n in (
    "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
    "169.254.0.0/16", "100.64.0.0/10", "::1/128", "fe80::/10", "fc00::/7",
))


def origin(address: str) -> str:
    """Canonical scheme + host + port. Reject ambiguous forms before handing off to WebKit."""
    if not isinstance(address, str) or not address.isascii() or re.search(r"[\s\\\x00-\x1f\x7f]", address):
        raise ValueError("Invalid address")
    url = urlsplit(address)
    host, port = url.hostname, url.port
    if url.scheme not in ("https", "http") or not host or "@" in url.netloc or "%" in host or port == 0:
        raise ValueError("Invalid address")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        # Browser URL parsing accepts shortened, octal and hexadecimal IPv4. Do not
        # treat them as single-label local names and accidentally allow cleartext.
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", host) or re.fullmatch(r"(?:0x[\da-f]+|\d+)", host.rstrip(".").split(".")[-1]):
            raise ValueError("Invalid address") from None
        local = "." not in host or host.endswith((".local", ".lan", ".home", ".internal", ".home.arpa"))
    else:
        local = any(ip in network for network in LAN)
        host = f"[{ip}]" if ip.version == 6 else str(ip)
    if url.scheme == "http" and not local:
        raise ValueError("Use HTTPS outside your own network")
    suffix = f":{port}" if port and port != {"http": 80, "https": 443}[url.scheme] else ""
    return f"{url.scheme}://{host}{suffix}"


def peer_label(value):
    value = value.strip()
    if not value or any(c in value for c in "[]:/") or not value.isprintable():
        return None
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return value[:96]
    return None


def computer_name(home):
    host = urlsplit(home).hostname or ""
    try:
        ipaddress.ip_address(host)
    except ValueError:
        label = host.split(".")[0]
        if label and label != "localhost":
            return label[:96]
    return "your computer"


def on_hub(home: str, address: str) -> bool:
    try:
        return origin(address) == home and urlsplit(address).path in ("", "/") and not urlsplit(address).query
    except ValueError:
        return False


def external(address: str) -> bool:
    """Only use the system handler for web, email and telephone links."""
    if not isinstance(address, str) or re.search(r"[\s\\\x00-\x1f\x7f]", address):
        return False
    try:
        url = urlsplit(address)
        if url.scheme in ("mailto", "tel"):
            return bool(url.path) and not url.netloc
        return url.scheme in ("https", "http") and bool(url.hostname) and "@" not in url.netloc
    except ValueError:
        return False


def pairing(address: str, code: str) -> tuple[str, str]:
    address = address.strip()
    if "://" not in address:
        # Only default an address to HTTP when it is a local literal.
        raw = urlsplit("//" + address).hostname or ""
        try:
            local = any(ipaddress.ip_address(raw) in net for net in LAN)
        except ValueError:
            local = "." not in raw or raw.endswith((".local", ".lan", ".home", ".internal", ".home.arpa"))
        address = ("http://" if local else "https://") + address
    base = origin(address)
    url = urlsplit(address)
    if not on_hub(base, address) or (url.fragment and not url.fragment.startswith(("pair=", "/"))):
        raise ValueError("Paste the pairing link, or enter the machine’s address and a code.")
    value = (url.fragment[5:] if url.fragment.startswith("pair=") else code).replace("-", "").strip().upper()
    if not re.fullmatch("[A-Z0-9]{8}", value):
        raise ValueError("Enter the eight characters of the pairing code.")
    return base, value[:4] + "-" + value[4:]


def hub_error(reply):
    try:
        body = reply.read(65536).decode("utf-8").strip()
        try:
            data = json.loads(body)
        except ValueError:
            # The unknown-host response is text/plain before routing to /api/pair.
            if reply.code == 421 and 0 < len(body) <= 1024 and body.isprintable() and "<" not in body:
                return body
            data = None
        reason = data.get("error") if isinstance(data, dict) else None
        if not isinstance(reason, str) or not reason.strip() or "\0" in reason:
            reason = None
        elif reason:
            reason.encode("utf-8")
    except Exception:
        reason = None
    if not reason and reply.code in (502, 503):
        return "Crosstalk isn’t running on this computer."
    return reason


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def pair(address: str, code: str) -> dict:
    home, code = pairing(address, code)
    body = json.dumps({"code": code, "name": DEVICE, "platform": "Linux app"}).encode()
    request = urllib.request.Request(home + "/api/pair", body, {"Content-Type": "application/json"})
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=12) as reply:
        token = json.loads(reply.read(65536))["token"]
    return session({"t": "session", "machines": [
        {"key": "", "name": DEVICE, "url": home, "token": token, "home": True},
    ]}, home)


def session(data: dict, home: str | None = None) -> dict:
    """Return a fresh allowlisted object so no extra page-supplied fields persist."""
    if not isinstance(data, dict) or data.get("t") != "session" or not isinstance(data.get("machines"), list) or len(data["machines"]) > 100:
        raise ValueError("Invalid session")
    hubs, seen = [], set()
    for machine in data["machines"]:
        if not strings(machine, "key", "name", "url", "token") or not isinstance(machine.get("home"), bool):
            raise ValueError("Invalid machine")
        base = origin(machine["url"])
        if (machine["url"] != base or base in seen or not re.fullmatch(r"[!-~]{1,4096}", machine["token"])
                or machine["key"] != ("" if machine["home"] else base)):
            raise ValueError("Invalid machine")
        seen.add(base)
        hubs.append({k: machine[k] for k in ("key", "name", "url", "token", "home")})
    roots = [h["url"] for h in hubs if h["home"]]
    if hubs and (len(roots) != 1 or (home and roots[0] != home)):
        raise ValueError("Unexpected home machine")
    if "ended" in data:
        if hubs or not strings(data, "ended") or not data["ended"].strip() or "\0" in data["ended"]:
            raise ValueError("Invalid sign-out notice")
        return {"t": "session", "machines": [], "ended": data["ended"]}
    return {"t": "session", "machines": hubs}


def replace_home(previous, paired):
    new = paired["machines"][0]
    others = [m for m in previous["machines"] if not m["home"] and m["url"] != new["url"]]
    return session({"t": "session", "machines": [new, *others]})


def strings(obj, *keys):
    return isinstance(obj, dict) and all(isinstance(obj.get(k), str) for k in keys)


def items(values, depth=0):
    return depth < 10 and isinstance(values, list) and all(
        strings(item, "act", "label") and items(item.get("items", []), depth + 1)
        and isinstance(item.get("icon", {}), dict) for item in values
    )


def _object(pairs):
    # Python's default parser silently keeps the last occurrence of a repeated field.
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Ambiguous bridge frame")
    for value in result.values():
        # GTK takes UTF-8 strings. An escaped lone surrogate survives json.loads.
        if isinstance(value, str):
            value.encode("utf-8")
    return result


def _invalid_number(_):
    raise ValueError("Not a JSON number")


def _size(value):
    return type(value) in (float, int) and 0 <= value < 100000


def _count(value):
    return type(value) is int and 0 <= value <= 2147483647


def decode(raw: str) -> dict | None:
    if not isinstance(raw, str) or len(raw) > MAX_FRAME:
        return None
    try:
        if len(raw.encode("utf-8")) > MAX_FRAME:
            return None
        data = json.loads(raw, object_pairs_hook=_object, parse_constant=_invalid_number)
        if not strings(data, "t"):
            return None
        tag = data["t"]
        ok = False
        if tag in ("chrome", "list"):
            if type(data["rev"]) is not int or not 0 <= data["rev"] <= 2**53 - 1:
                return None
        if tag == "chrome":
            ok = (strings(data["screen"], "title", "id") and type(data["screen"]["modal"]) is bool
                  and isinstance(data["commands"], list)
                  and (data["back"] is None or items([data["back"]]))
                  and all(items(data[k]) for k in ("leading", "trailing", "more", "segments", "tabs"))
                  and all(strings(group, "label", "id") and items(group["items"]) for group in data["commands"]))
        elif tag == "list":
            ok = (strings(data["search"], "act", "label", "value") and strings(data, "empty")
                  and all(items(data[k]) for k in ("new", "machines", "foot"))
                  and isinstance(data["sections"], list)
                  and all(strings(section, "title", "act", "id") and type(section["folded"]) is bool and isinstance(section["rows"], list)
                          and all(strings(row, "id", "act", "title", "time", "line", "state", "stateWords")
                                  and items(row["menu"]) and isinstance(row.get("marks", []), list)
                                  and _count(row.get("count", 0))
                                  and all(isinstance(row.get(k, ""), str) for k in ("room", "machine"))
                                  and all(type(row.get(k, False)) is bool for k in ("unread", "selected", "pinned"))
                                  for row in section["rows"]) for section in data["sections"]))
        elif tag == "session":
            return session(data)
        elif tag == "look":
            ok = data["scheme"] in ("light", "dark") and ("mode" not in data or (
                data["mode"] in ("platform", "web", "theme") and isinstance(data["colors"], dict)))
        elif tag == "menu":
            ok = strings(data, "id") and items(data["items"]) and all(
                type(data["at"][k]) in (float, int) and abs(data["at"][k]) < 100000 for k in ("x", "y", "w", "h"))
        elif tag == "alert":
            ok = (strings(data, "id", "title", "body") and isinstance(data["buttons"], list) and 0 < len(data["buttons"]) <= 16
                  and all(strings(b, "id", "label", "role") for b in data["buttons"])
                  and len({button["id"] for button in data["buttons"]}) == len(data["buttons"])
                  and ("field" not in data or strings(data["field"], "label", "value")))
        elif tag in ("open", "go", "window", "save", "share", "preview"):
            ok = (strings(data, "url") and isinstance(data.get("machine", ""), str)
                  and (external(data["url"]) if tag == "open" else ROUTE.fullmatch(data["url"])
                       if tag in ("go", "window") else strings(data, "name")))
        elif tag == "reply":
            ok = strings(data, "id") and (("value" in data) != ("error" in data)) and isinstance(data.get("error", ""), str)
        elif tag == "state":
            ok = (isinstance(data["active"], bool) and _size(data["width"]) and isinstance(data["insets"], dict)
                  and all(_size(data["insets"][k]) for k in ("top", "bottom", "left", "right")))
        elif tag == "settings":
            ok = items(data["items"]) and all(
                type(entry.get("on", False)) is bool and isinstance(entry.get("hint", ""), str)
                and isinstance(entry.get("about", ""), str) for entry in data["items"])
        elif tag == "composed":
            ok = strings(data, "id") and type(data.get("ok")) is bool
        elif tag == "compose":
            ok = (strings(data, "text") and len(data["text"]) <= 100000 and isinstance(data["attachments"], list)
                  and isinstance(data.get("id", ""), str)
                  and len(data["attachments"]) <= 100 and all(strings(a, "name", "url") for a in data["attachments"]))
        elif tag == "connection":
            ok = (strings(data, "machine", "name", "state") and type(data.get("active")) is bool
                  and isinstance(data.get("room", ""), str)
                  and data["state"] in ("connecting", "open", "closed"))
        elif tag == "badge":
            ok = _count(data["count"])
        elif tag == "seen":
            ok = strings(data, "tag") and isinstance(data.get("machine", ""), str)
        elif tag in ("act", "setting"):
            ok = strings(data, "act") and isinstance(data.get("value", ""), (str, bool))
        elif tag in ("ready", "haptic"):
            ok = strings(data, "web" if tag == "ready" else "kind")
        return data if ok else None
    except (TypeError, ValueError, KeyError, RecursionError):
        return None


def notification_actions(note: dict) -> dict:
    """Choices must be reviewed in the chat. Never invent an 'always' decision."""
    if not strings(note, "room") or not re.fullmatch("[A-Za-z0-9_-]+", note["room"]):
        return {}
    route = "#/room/" + note["room"]
    if note.get("url") in (route + "/home", "./" + route + "/home"):
        route += "/home"
    actions = {"Open": route}
    if note.get("question") is True:
        return actions
    approval = note.get("approval")
    if note.get("reply") is True and approval is None and not note.get("request"):
        actions["Reply"] = "reply"
    if (strings(approval, "kind", "id") and approval["kind"] in ("command", "file_change", "tool", "permission")
            and re.fullmatch("[A-Za-z0-9_-]+", approval["id"])):
        actions.update({"Approve": "approve", "Deny": "deny"})
    return actions


def shape(path, bounds=None, *, stroke=False, color="#ffffff"):
    """Only path data and a numeric view box, never an SVG or URL from the page."""
    import math
    if (not isinstance(path, str) or not 2 <= len(path) <= 32768
            or not re.fullmatch(r"[Mm][MmZzLlHhVvCcSsQqTtAa0-9 +,.\teE\n-]+", path)
            or not isinstance(color, str) or not HEX.fullmatch(color)):
        return None
    if bounds is None:
        bounds = "0 0 24 24"
    if not isinstance(bounds, str) or len(bounds) > 128:
        return None
    try:
        values = [float(n) for n in bounds.replace(",", " ").split()]
    except ValueError:
        return None
    if len(values) != 4 or min(values[2:]) < .01 or any(not math.isfinite(n) or abs(n) > 65536 for n in values):
        return None
    view_box = " ".join(map(str, values))
    paint = (f'fill="none" stroke="{color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"'
             if stroke else f'fill="{color}" fill-rule="evenodd"')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view_box}" width="72" height="72">'
            f'<path d="{path}" {paint}/></svg>').encode("ascii")


def shortcut(key):
    """Map the bridge's portable key names to GTK accelerators without accepting arbitrary actions."""
    if not isinstance(key, str) or not key.startswith("mod+"):
        return None
    key = {"mod+.": "mod+shift+.", "mod+shift+u": "mod+shift+i"}.get(key, key)
    prefixes = {"mod": "<Control>", "shift": "<Shift>", "alt": "<Alt>"}
    keys = {",": "comma", ".": "period", "+": "plus", "-": "minus", "=": "equal", "[": "bracketleft",
            "]": "bracketright", "/": "slash", "enter": "Return", "up": "Up", "down": "Down",
            "left": "Left", "right": "Right", "escape": "Escape", "tab": "Tab"}
    parts = key.lower().replace("++", "+plus").split("+")
    final = parts.pop()
    if not re.fullmatch(r"[a-z0-9]|plus", final):
        final = keys.get(final)
    if not final or len(set(parts)) != len(parts) or any(p not in prefixes for p in parts):
        return None
    return "".join(prefixes[p] for p in parts) + final
