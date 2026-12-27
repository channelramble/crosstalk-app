"""External launch links are data. Opening one never accepts a pairing."""
import json
import re
import urllib.request
from urllib.parse import parse_qsl, urlsplit

from protocol import NoRedirect, on_hub, origin, pairing

LOCAL = "http://127.0.0.1:7420"


def local_hub():
    with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(
            LOCAL + "/api/health", timeout=1) as reply:
        data = json.loads(reply.read(8192))
        return isinstance(data, dict) and data.get("ok") is True and data.get("name") == "crosstalk"


def link(uri):
    if not isinstance(uri, str) or len(uri) > 8192 or re.search(r"[\s\\\x00-\x1f\x7f]", uri):
        raise ValueError("Invalid link")
    parts = urlsplit(uri)
    if parts.scheme in ("http", "https") and parts.fragment.startswith("pair="):
        return ("pair", *pairing(uri, ""))
    if parts.scheme != "crosstalk":
        raise ValueError("Unsupported link")
    fields = dict(parse_qsl(parts.query, keep_blank_values=True, max_num_fields=1, strict_parsing=True)) if parts.query else {}
    if parts.netloc == "pair" and parts.path in ("", "/") and set(fields) == {"url"} and parts.fragment.startswith("pair="):
        home = origin(fields["url"])
        if not on_hub(home, fields["url"]) or urlsplit(fields["url"]).fragment:
            raise ValueError("Invalid hub")
        return ("pair", *pairing(home + "/#" + parts.fragment, ""))
    if (parts.netloc == "room" and re.fullmatch("/[A-Za-z0-9_-]+", parts.path) and not parts.fragment
            and set(fields) <= {"machine"}):
        machine = fields.get("machine", "")
        if machine and origin(machine) != machine:
            raise ValueError("Invalid machine")
        return ("go", "#/room" + parts.path, machine)
    raise ValueError("Unknown link")
