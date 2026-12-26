"""Read-only public context for the fork. No account, GPS or dispatch data."""
import json
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen

from backend.raksh_path.core.travel_modes import TRAVEL_MODES, detect_travel_context
from backend.raksh_path.core.domain_modules import (
    COASTAL_ZONES, ESTABLISHED_TREKKING_TRAILS, MOUNTAIN_CORRIDORS,
    get_coastal_evacuation_guidance,
)


def data_for(kind, region, mode):
    if kind == "travel-modes":
        return {"modes": [m for m in TRAVEL_MODES if not m["restricted_roles"]],
                "context": detect_travel_context(selected_mode=mode, region_id=region)}
    if kind == "mountain":
        return {"corridors": MOUNTAIN_CORRIDORS, "trails": ESTABLISHED_TREKKING_TRAILS}
    if kind == "coastal":
        return {"coastal_zones": COASTAL_ZONES,
                "guidance": get_coastal_evacuation_guidance(region, [])}
    if kind == "health":
        with urlopen("https://rakshapath-backend-production.up.railway.app/ops/status", timeout=4) as r:
            status = json.load(r)
        fields = ("source_id", "status", "source_timestamp", "observations_count", "last_sync_at")
        return {"checked_at": status["checked_at"], "mode": status["operating_mode"]["mode"],
                "sources": [{k: a.get(k) for k in fields} for a in status["external_adapters"]],
                "sensors": status["sensors_summary"]}
    return None


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        params = parse_qs(urlparse(self.path).query)
        def arg(k, default=""):
            return params.get(k, [default])[0][:60]
        try:
            kind = arg("kind")
            result = data_for(kind, arg("region_id"), arg("selected_mode", "auto"))
            status = 200 if result else 404
            if result and kind != "health":
                result["coverage"] = "Reference only. No live road or trail clearance."
        except (OSError, ValueError, KeyError, TypeError):
            status, result = 503, {"detail": "Current provider status unavailable"}
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(json.dumps(result or {"detail": "Not found"}).encode())
