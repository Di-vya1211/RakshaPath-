"""Public example accounts. Never issues an access token or queries operational data."""
import json
from http.server import BaseHTTPRequestHandler

EXAMPLES = {
    "citizen": ("CIT", "Journey planner", "View routes and report a hazard"),
    "field_crew": ("CREW", "Field assignments", "Verify waterlogging at Gate 2"),
    "dispatcher": ("DSP", "Incident queue", "Review report RP-102 and available crews"),
    "commander": ("CMD", "Command centre", "Review two districts and a pending closure"),
    "admin": ("ADM", "System overview", "Review access requests and sensor status"),
    "transport_officer": ("TRN", "Bus operations", "Review a diversion for route 14"),
    "depot_manager": ("DEP", "Depot overview", "Check three vehicles awaiting departure"),
    "district_officer": ("DST", "District overview", "Review two district advisories"),
    "gov_admin": ("GOV", "Government transport", "Review disruptions across depots"),
    "company_admin": ("ORG", "Company fleet", "Review two open safety reports"),
    "fleet_manager": ("FLT", "Fleet operations", "Check three delayed trips"),
    "safety_officer": ("SAF", "Safety review", "Review a driver's road hazard report"),
}


def preview(data):
    role = data.get("role")
    row = EXAMPLES.get(role) if isinstance(role, str) else None
    if not row or data.get("user_id") != row[0] + "-DEMO" or data.get("password") != "Preview123":
        return 401, {"detail": "Use the sample ID and password for the selected role."}
    return 200, {"preview": True, "role": role, "title": row[1], "example": row[2]}


class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 1024:
                raise ValueError
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError
            status, result = preview(data)
        except ValueError:
            status, result = 400, {"detail": "Invalid request"}
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())
