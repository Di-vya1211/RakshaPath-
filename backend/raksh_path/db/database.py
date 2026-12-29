"""
SQLite Database Connection and Persistence Layer for RakshaPath 3.0.
Structured with standard SQL tables for seamless migration to PostgreSQL / PostGIS.
"""
import os
import re
import sqlite3
import json
import uuid
import logging
from datetime import datetime, timezone
from typing import List, Dict, Any, Optional, Tuple
from raksh_path.config import DB_PATH

logger = logging.getLogger("raksh_path.database")

_SCHEMA_INITIALIZED = False


def get_database_url() -> str:
    return (os.environ.get("DATABASE_URL") or "").strip()


def is_postgres_enabled() -> bool:
    url = get_database_url()
    return url.startswith("postgres://") or url.startswith("postgresql://")


def get_database_backend() -> str:
    return "neon_postgresql" if is_postgres_enabled() else "sqlite"


def _translate_sql_for_postgres(sql: str) -> str:
    """Translates simple SQLite queries/placeholders into PostgreSQL syntax."""
    translated = sql.replace("?", "%s")
    if re.search(r"INSERT\s+OR\s+IGNORE\s+INTO", translated, flags=re.IGNORECASE):
        translated = re.sub(r"INSERT\s+OR\s+IGNORE\s+INTO", "INSERT INTO", translated, flags=re.IGNORECASE)
        if "ON CONFLICT" not in translated.upper():
            translated = translated.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"
    return translated


class _PgCursorAdapter:
    def __init__(self, cursor):
        self._cursor = cursor

    def execute(self, sql: str, params=None):
        pg_sql = _translate_sql_for_postgres(sql)
        if params is None:
            return self._cursor.execute(pg_sql)
        return self._cursor.execute(pg_sql, tuple(params))

    def fetchone(self):
        return self._cursor.fetchone()

    def fetchall(self):
        return self._cursor.fetchall()

    @property
    def rowcount(self):
        return self._cursor.rowcount


class _PgConnectionAdapter:
    def __init__(self, conn):
        self._conn = conn

    def cursor(self):
        return _PgCursorAdapter(self._conn.cursor())

    def execute(self, sql: str, params=None):
        cur = self.cursor()
        cur.execute(sql, params)
        return cur

    def commit(self):
        self._conn.commit()

    def close(self):
        self._conn.close()


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _raw_connection():
    if is_postgres_enabled():
        import psycopg
        from psycopg.rows import dict_row
        conn = psycopg.connect(get_database_url(), row_factory=dict_row, connect_timeout=15)
        return _PgConnectionAdapter(conn)
    conn = sqlite3.connect(str(DB_PATH), timeout=15.0)
    conn.row_factory = sqlite3.Row
    return conn


def get_db_connection():
    global _SCHEMA_INITIALIZED
    if not _SCHEMA_INITIALIZED:
        init_db()
    return _raw_connection()


def _ensure_column(cursor, table: str, column: str, definition: str) -> None:
    if is_postgres_enabled():
        return
    cursor.execute(f"PRAGMA table_info({table})")
    existing = {row["name"] for row in cursor.fetchall()}
    if column not in existing:
        cursor.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db() -> None:
    global _SCHEMA_INITIALIZED
    if is_postgres_enabled():
        # Schema is provisioned in Neon Postgres (see postgres_schema.sql)
        _SCHEMA_INITIALIZED = True
        logger.info("Using Neon PostgreSQL database backend.")
        return
    conn = _raw_connection()
    cursor = conn.cursor()

    # 1. Incidents table (extended for collaborative command & multi-disaster)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS incidents (
            id TEXT PRIMARY KEY,
            region_id TEXT NOT NULL,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            incident_type TEXT NOT NULL,
            severity INTEGER NOT NULL,
            required_specialty TEXT NOT NULL,
            description TEXT,
            status TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    _ensure_column(cursor, "incidents", "disaster_type", "TEXT DEFAULT 'flood'")
    _ensure_column(cursor, "incidents", "claimed_by", "TEXT")
    _ensure_column(cursor, "incidents", "claimed_at", "TEXT")
    _ensure_column(cursor, "incidents", "lock_expires_at", "TEXT")
    _ensure_column(cursor, "incidents", "data_origin", "TEXT DEFAULT 'simulation'")
    _ensure_column(cursor, "incidents", "contact_phone", "TEXT")
    _ensure_column(cursor, "incidents", "resolved_at", "TEXT")

    # 2. Dispatches table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS dispatches (
            id TEXT PRIMARY KEY,
            incident_id TEXT NOT NULL,
            unit_id TEXT NOT NULL,
            hospital_id TEXT NOT NULL,
            eta_minutes REAL NOT NULL,
            reliability_pct REAL NOT NULL,
            explanation TEXT,
            primary_route_json TEXT,
            backup_route_json TEXT,
            status TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (incident_id) REFERENCES incidents (id)
        )
    """)

    # 3. Legacy Crew Blockage Reports table (preserved for compatibility)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS crew_reports (
            id TEXT PRIMARY KEY,
            u_node TEXT NOT NULL,
            v_node TEXT NOT NULL,
            reason TEXT NOT NULL,
            reporter TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # 4. Audit Logs (Module 13)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS audit_logs (
            id TEXT PRIMARY KEY,
            actor_id TEXT NOT NULL,
            actor_role TEXT NOT NULL,
            action TEXT NOT NULL,
            target_type TEXT,
            target_id TEXT,
            details_json TEXT,
            ip_address TEXT,
            created_at TEXT NOT NULL
        )
    """)

    # 5. Live Activity Feed (Module 4)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS activity_feed (
            id TEXT PRIMARY KEY,
            event_type TEXT NOT NULL,
            actor_id TEXT NOT NULL,
            actor_role TEXT NOT NULL,
            region_id TEXT,
            incident_id TEXT,
            summary TEXT NOT NULL,
            payload_json TEXT,
            data_origin TEXT DEFAULT 'live',
            created_at TEXT NOT NULL
        )
    """)

    # 6. Assignment History (Module 4 & 6)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS assignment_history (
            id TEXT PRIMARY KEY,
            incident_id TEXT NOT NULL,
            unit_id TEXT NOT NULL,
            hospital_id TEXT NOT NULL,
            assigned_by TEXT NOT NULL,
            action TEXT NOT NULL,
            eta_minutes REAL,
            reliability_pct REAL,
            reason TEXT,
            created_at TEXT NOT NULL
        )
    """)

    # 7. Dynamic Dispatch Re-optimization Proposals (Module 6)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS reoptimization_proposals (
            id TEXT PRIMARY KEY,
            region_id TEXT NOT NULL,
            incident_id TEXT NOT NULL,
            original_unit_id TEXT NOT NULL,
            original_hospital_id TEXT NOT NULL,
            proposed_unit_id TEXT NOT NULL,
            proposed_hospital_id TEXT NOT NULL,
            reason TEXT NOT NULL,
            original_eta_min REAL NOT NULL,
            proposed_eta_min REAL NOT NULL,
            eta_improvement_min REAL NOT NULL,
            reliability_gain_pct REAL NOT NULL,
            confirmation_status TEXT NOT NULL,
            decided_by TEXT,
            created_at TEXT NOT NULL,
            decided_at TEXT
        )
    """)

    # 8. Crew GPS Telemetry (Module 3)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS crew_telemetry (
            id TEXT PRIMARY KEY,
            unit_id TEXT NOT NULL,
            region_id TEXT NOT NULL,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            speed_kph REAL DEFAULT 0.0,
            heading REAL DEFAULT 0.0,
            accuracy_m REAL,
            battery_pct REAL,
            connectivity TEXT DEFAULT '4G',
            crew_status TEXT DEFAULT 'available',
            assigned_incident_id TEXT,
            gps_source TEXT DEFAULT 'device_gps',
            recorded_at TEXT NOT NULL
        )
    """)

    # 9. Advanced Field Crew Reports with Verification & Media (Module 5)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS field_reports (
            id TEXT PRIMARY KEY,
            client_report_id TEXT,
            region_id TEXT NOT NULL,
            reporter_id TEXT NOT NULL,
            reporter_callsign TEXT NOT NULL,
            reporter_role TEXT NOT NULL,
            report_type TEXT NOT NULL,
            hazard_type TEXT NOT NULL,
            u_node TEXT,
            v_node TEXT,
            lat REAL,
            lon REAL,
            water_depth_cm REAL,
            vehicle_accessibility TEXT,
            severity INTEGER DEFAULT 3,
            description TEXT,
            photo_path TEXT,
            voice_note_path TEXT,
            verification_status TEXT NOT NULL DEFAULT 'pending',
            verified_by TEXT,
            verified_at TEXT,
            verification_notes TEXT,
            data_origin TEXT DEFAULT 'live',
            created_at TEXT NOT NULL
        )
    """)
    _ensure_column(cursor, "field_reports", "workflow_stage", "TEXT DEFAULT 'Reported'")
    _ensure_column(cursor, "field_reports", "track", "TEXT DEFAULT 'standard'")
    _ensure_column(cursor, "field_reports", "assigned_to_user_id", "TEXT")
    cursor.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS idx_field_reports_reporter_client_id
        ON field_reports(reporter_id, client_report_id)
        WHERE reporter_id IS NOT NULL
          AND reporter_id NOT IN ('', 'guest-anon', 'citizen_public', 'anonymous')
          AND client_report_id IS NOT NULL
    """)
    _ensure_column(cursor, "field_reports", "assigned_to_role", "TEXT DEFAULT 'field_crew'")
    _ensure_column(cursor, "field_reports", "updated_at", "TEXT")

    # 10. ML Feedback Samples from Verified Reports (Module 5)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS ml_feedback_samples (
            id TEXT PRIMARY KEY,
            report_id TEXT NOT NULL,
            region_id TEXT NOT NULL,
            edge_id TEXT,
            predicted_depth_m REAL,
            observed_depth_m REAL,
            vehicle_accessibility TEXT,
            label_verified INTEGER DEFAULT 0,
            verified_by TEXT,
            verified_at TEXT,
            data_origin TEXT DEFAULT 'unknown',
            is_test INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            FOREIGN KEY (report_id) REFERENCES field_reports (id)
        )
    """)
    _ensure_column(cursor, "ml_feedback_samples", "verified_by", "TEXT")
    _ensure_column(cursor, "ml_feedback_samples", "verified_at", "TEXT")
    _ensure_column(cursor, "ml_feedback_samples", "data_origin", "TEXT DEFAULT 'unknown'")
    _ensure_column(cursor, "ml_feedback_samples", "is_test", "INTEGER DEFAULT 0")

    # 11. IoT & Field Sensor Nodes (Module 1)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS sensor_nodes (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            sensor_type TEXT NOT NULL,
            region_id TEXT NOT NULL,
            basin_id TEXT,
            state TEXT,
            district TEXT,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            gateway_id TEXT,
            status TEXT NOT NULL DEFAULT 'offline',
            last_heartbeat_at TEXT,
            warning_threshold_m REAL,
            danger_threshold_m REAL,
            metadata_json TEXT
        )
    """)

    # 12. Historical Sensor & Weather Observations (Module 1)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS sensor_observations (
            id TEXT PRIMARY KEY,
            sensor_id TEXT NOT NULL,
            source_id TEXT NOT NULL,
            region_id TEXT NOT NULL,
            water_level_m REAL,
            water_depth_cm REAL,
            discharge_cumecs REAL,
            rainfall_mm_h REAL,
            abnormal_change INTEGER DEFAULT 0,
            change_rate_m_h REAL,
            source_timestamp TEXT NOT NULL,
            synced_at TEXT NOT NULL,
            quality_flag TEXT DEFAULT 'ok',
            is_synthetic INTEGER DEFAULT 0,
            raw_json TEXT
        )
    """)

    # 13. Emergency Shelters (Module 9 & 10)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS shelters (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            region_id TEXT NOT NULL,
            district TEXT,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            capacity_total INTEGER NOT NULL,
            capacity_used INTEGER NOT NULL DEFAULT 0,
            facilities_json TEXT,
            status TEXT NOT NULL DEFAULT 'open',
            contact TEXT,
            updated_at TEXT NOT NULL
        )
    """)

    # 14. Civilian SOS & Live Location Sharing (Module 9)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS sos_requests (
            id TEXT PRIMARY KEY,
            region_id TEXT NOT NULL,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            hazard_type TEXT NOT NULL,
            description TEXT,
            contact_phone TEXT,
            emergency_contacts_json TEXT,
            user_confirmed INTEGER NOT NULL DEFAULT 1,
            gps_permission TEXT DEFAULT 'granted',
            delivery_status TEXT NOT NULL DEFAULT 'delivered',
            share_token TEXT,
            data_origin TEXT DEFAULT 'live',
            created_at TEXT NOT NULL
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS location_shares (
            token TEXT PRIMARY KEY,
            sos_id TEXT,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            accuracy_m REAL,
            authorized_contacts_json TEXT,
            active INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL,
            expires_at TEXT NOT NULL
        )
    """)

    # 15. Users & Official ID Verification (Member 3)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS users (
            user_id TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            roles_json TEXT NOT NULL,
            unit_id TEXT,
            organization_id TEXT,
            jurisdiction_id TEXT,
            facility_id TEXT,
            official_id TEXT,
            issuing_authority TEXT,
            id_verification_status TEXT NOT NULL DEFAULT 'unverified',
            id_verification_note TEXT,
            verified_by TEXT,
            verified_at TEXT,
            status TEXT NOT NULL DEFAULT 'active',
            is_demo INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """)

    # 16. Revoked JWT JTIs (Member 3)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS revoked_tokens (
            jti TEXT PRIMARY KEY,
            user_id TEXT,
            revoked_at TEXT NOT NULL
        )
    """)

    # 17. Enterprise Organizations, Employees, Vehicles, Delay Evidence & API Keys (Member 3)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS organizations (
            organization_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            registration_number TEXT,
            contact_email TEXT,
            plan TEXT NOT NULL DEFAULT 'pilot',
            vehicle_limit INTEGER NOT NULL DEFAULT 50,
            monthly_api_quota INTEGER NOT NULL DEFAULT 50000,
            api_calls_this_month INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS org_employees (
            employee_id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            user_id TEXT,
            full_name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'driver',
            official_id TEXT,
            duty_status TEXT NOT NULL DEFAULT 'on_duty',
            assigned_vehicle_id TEXT,
            verification_status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS org_vehicles (
            vehicle_id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            registration TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'delivery_van',
            assigned_driver_id TEXT,
            status TEXT NOT NULL DEFAULT 'active',
            last_lat REAL,
            last_lon REAL,
            last_gps_at TEXT,
            created_at TEXT NOT NULL
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS org_delay_evidence (
            evidence_id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            journey_id TEXT NOT NULL,
            original_eta TEXT,
            estimated_delay_min REAL DEFAULT 0,
            hazard_category TEXT,
            hazard_location TEXT,
            source TEXT,
            verification_status TEXT,
            recorded_at TEXT NOT NULL
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS org_api_keys (
            key_hash TEXT PRIMARY KEY,
            key_id TEXT NOT NULL,
            organization_id TEXT NOT NULL,
            label TEXT NOT NULL,
            scopes_json TEXT NOT NULL,
            prefix TEXT NOT NULL,
            revoked INTEGER NOT NULL DEFAULT 0,
            usage_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
    """)

    # 18. Notifications (Member 3)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS notifications (
            id TEXT PRIMARY KEY,
            recipient_user_id TEXT,
            recipient_role TEXT,
            region_id TEXT,
            organization_id TEXT,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            event_type TEXT NOT NULL,
            target_type TEXT,
            target_id TEXT,
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            read_at TEXT
        )
    """)

    # 19. Report Workflow History (Member 3)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS report_workflow_history (
            id TEXT PRIMARY KEY,
            report_id TEXT NOT NULL,
            from_status TEXT,
            to_status TEXT NOT NULL,
            actor_id TEXT NOT NULL,
            actor_role TEXT NOT NULL,
            assigned_to_user_id TEXT,
            assigned_to_role TEXT,
            note TEXT,
            track TEXT DEFAULT 'standard',
            created_at TEXT NOT NULL
        )
    """)

    # 20. Mountain Traveller Check-ins (SAFE / NEED_HELP / NO_RESPONSE)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS mountain_checkins (
            id TEXT PRIMARY KEY,
            client_event_id TEXT,
            user_id TEXT,
            user_role TEXT DEFAULT 'citizen',
            trail_id TEXT,
            region_id TEXT,
            traveller_name TEXT DEFAULT 'Traveller',
            safety_status TEXT NOT NULL DEFAULT 'SAFE',
            note TEXT,
            lat REAL,
            lon REAL,
            recorded_at TEXT NOT NULL,
            expected_return_at TEXT,
            created_at TEXT NOT NULL
        )
    """)
    cursor.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS idx_mountain_checkins_user_event
        ON mountain_checkins(user_id, client_event_id)
        WHERE user_id IS NOT NULL AND client_event_id IS NOT NULL
    """)

    # 21. NH107 Road Status Events (append-only ledger) & Current Pointer (edge_id kept separate)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS road_segment_status_events (
            event_id TEXT PRIMARY KEY,
            segment_id TEXT NOT NULL,
            status TEXT NOT NULL,
            evidence_source TEXT NOT NULL,
            note TEXT,
            verifier_id TEXT NOT NULL,
            verifier_role TEXT NOT NULL,
            verified_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            dataset_sha256 TEXT NOT NULL,
            report_id TEXT,
            resolved_at TEXT,
            created_at TEXT NOT NULL
        )
    """)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS road_segment_status_current (
            segment_id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'UNKNOWN',
            evidence_source TEXT NOT NULL,
            note TEXT,
            verifier_id TEXT NOT NULL,
            verifier_role TEXT NOT NULL,
            verified_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            dataset_sha256 TEXT NOT NULL,
            report_id TEXT,
            updated_at TEXT NOT NULL
        )
    """)

    conn.commit()
    conn.close()
    _SCHEMA_INITIALIZED = True
    logger.info("Initialized SQLite database schema (RakshaPath 3.0) successfully.")


# ----------------- INCIDENTS -----------------

def save_incident(incident: Dict[str, Any]) -> None:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO incidents (
            id, region_id, lat, lon, incident_type, severity,
            required_specialty, description, status, disaster_type,
            claimed_by, claimed_at, lock_expires_at, data_origin,
            contact_phone, resolved_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            region_id = excluded.region_id,
            lat = excluded.lat,
            lon = excluded.lon,
            incident_type = excluded.incident_type,
            severity = excluded.severity,
            required_specialty = excluded.required_specialty,
            description = excluded.description,
            status = excluded.status,
            disaster_type = excluded.disaster_type,
            claimed_by = excluded.claimed_by,
            claimed_at = excluded.claimed_at,
            lock_expires_at = excluded.lock_expires_at,
            data_origin = excluded.data_origin,
            contact_phone = excluded.contact_phone,
            resolved_at = excluded.resolved_at
    """, (
        incident["id"],
        incident.get("region_id", "prayagraj"),
        incident["lat"],
        incident["lon"],
        incident["incident_type"],
        incident["severity"],
        incident.get("required_specialty", "general"),
        incident.get("description", ""),
        incident.get("status", "pending"),
        incident.get("disaster_type", "flood"),
        incident.get("claimed_by"),
        incident.get("claimed_at"),
        incident.get("lock_expires_at"),
        incident.get("data_origin", "simulation"),
        incident.get("contact_phone"),
        incident.get("resolved_at"),
    ))
    conn.commit()
    conn.close()


def get_all_incidents() -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM incidents ORDER BY created_at DESC")
    rows = cursor.fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_incident_by_id(incident_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM incidents WHERE id = ?", (incident_id,))
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


def update_incident_fields(incident_id: str, **fields: Any) -> Optional[Dict[str, Any]]:
    if not fields:
        return get_incident_by_id(incident_id)
    allowed = {
        "severity", "status", "claimed_by", "claimed_at", "lock_expires_at",
        "description", "disaster_type", "resolved_at"
    }
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return get_incident_by_id(incident_id)
    set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
    values = list(updates.values()) + [incident_id]
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(f"UPDATE incidents SET {set_clause} WHERE id = ?", values)
    conn.commit()
    conn.close()
    return get_incident_by_id(incident_id)


# ----------------- AUDIT & ACTIVITY -----------------

def write_audit_log(
    actor_id: str,
    actor_role: str,
    action: str,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    entry = {
        "id": f"AUD-{uuid.uuid4().hex[:10].upper()}",
        "actor_id": actor_id,
        "actor_role": actor_role,
        "action": action,
        "target_type": target_type,
        "target_id": target_id,
        "details_json": json.dumps(details or {}),
        "ip_address": ip_address,
        "created_at": _utc_now(),
    }
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO audit_logs (id, actor_id, actor_role, action, target_type, target_id, details_json, ip_address, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        entry["id"], entry["actor_id"], entry["actor_role"], entry["action"],
        entry["target_type"], entry["target_id"], entry["details_json"],
        entry["ip_address"], entry["created_at"],
    ))
    conn.commit()
    conn.close()
    entry["details"] = details or {}
    return entry


def get_audit_logs(limit: int = 100) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?", (limit,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    for r in rows:
        try:
            r["details"] = json.loads(r.get("details_json") or "{}")
        except Exception:
            r["details"] = {}
    return rows


def add_activity_event(
    event_type: str,
    actor_id: str,
    actor_role: str,
    summary: str,
    region_id: Optional[str] = None,
    incident_id: Optional[str] = None,
    payload: Optional[Dict[str, Any]] = None,
    data_origin: str = "live",
) -> Dict[str, Any]:
    entry = {
        "id": f"ACT-{uuid.uuid4().hex[:10].upper()}",
        "event_type": event_type,
        "actor_id": actor_id,
        "actor_role": actor_role,
        "region_id": region_id,
        "incident_id": incident_id,
        "summary": summary,
        "payload_json": json.dumps(payload or {}),
        "data_origin": data_origin,
        "created_at": _utc_now(),
    }
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO activity_feed (id, event_type, actor_id, actor_role, region_id, incident_id, summary, payload_json, data_origin, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        entry["id"], entry["event_type"], entry["actor_id"], entry["actor_role"],
        entry["region_id"], entry["incident_id"], entry["summary"],
        entry["payload_json"], entry["data_origin"], entry["created_at"],
    ))
    conn.commit()
    conn.close()
    entry["payload"] = payload or {}
    return entry


def get_activity_feed(region_id: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    if region_id:
        cursor.execute(
            "SELECT * FROM activity_feed WHERE region_id = ? OR region_id IS NULL ORDER BY created_at DESC LIMIT ?",
            (region_id, limit),
        )
    else:
        cursor.execute("SELECT * FROM activity_feed ORDER BY created_at DESC LIMIT ?", (limit,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    for r in rows:
        try:
            r["payload"] = json.loads(r.get("payload_json") or "{}")
        except Exception:
            r["payload"] = {}
    return rows


# ----------------- ASSIGNMENT HISTORY & PROPOSALS -----------------

def record_assignment_history(
    incident_id: str,
    unit_id: str,
    hospital_id: str,
    assigned_by: str,
    action: str,
    eta_minutes: Optional[float] = None,
    reliability_pct: Optional[float] = None,
    reason: Optional[str] = None,
) -> Dict[str, Any]:
    entry = {
        "id": f"ASN-{uuid.uuid4().hex[:10].upper()}",
        "incident_id": incident_id,
        "unit_id": unit_id,
        "hospital_id": hospital_id,
        "assigned_by": assigned_by,
        "action": action,
        "eta_minutes": eta_minutes,
        "reliability_pct": reliability_pct,
        "reason": reason,
        "created_at": _utc_now(),
    }
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO assignment_history (id, incident_id, unit_id, hospital_id, assigned_by, action, eta_minutes, reliability_pct, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        entry["id"], entry["incident_id"], entry["unit_id"], entry["hospital_id"],
        entry["assigned_by"], entry["action"], entry["eta_minutes"],
        entry["reliability_pct"], entry["reason"], entry["created_at"],
    ))
    conn.commit()
    conn.close()
    return entry


def get_assignment_history(incident_id: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    if incident_id:
        cursor.execute(
            "SELECT * FROM assignment_history WHERE incident_id = ? ORDER BY created_at DESC LIMIT ?",
            (incident_id, limit),
        )
    else:
        cursor.execute("SELECT * FROM assignment_history ORDER BY created_at DESC LIMIT ?", (limit,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


def save_reoptimization_proposal(proposal: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO reoptimization_proposals (
            id, region_id, incident_id, original_unit_id, original_hospital_id,
            proposed_unit_id, proposed_hospital_id, reason, original_eta_min,
            proposed_eta_min, eta_improvement_min, reliability_gain_pct,
            confirmation_status, decided_by, created_at, decided_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            region_id = excluded.region_id,
            incident_id = excluded.incident_id,
            original_unit_id = excluded.original_unit_id,
            original_hospital_id = excluded.original_hospital_id,
            proposed_unit_id = excluded.proposed_unit_id,
            proposed_hospital_id = excluded.proposed_hospital_id,
            reason = excluded.reason,
            original_eta_min = excluded.original_eta_min,
            proposed_eta_min = excluded.proposed_eta_min,
            eta_improvement_min = excluded.eta_improvement_min,
            reliability_gain_pct = excluded.reliability_gain_pct,
            confirmation_status = excluded.confirmation_status,
            decided_by = excluded.decided_by,
            decided_at = excluded.decided_at
    """, (
        proposal["id"], proposal["region_id"], proposal["incident_id"],
        proposal["original_unit_id"], proposal["original_hospital_id"],
        proposal["proposed_unit_id"], proposal["proposed_hospital_id"],
        proposal["reason"], proposal["original_eta_min"], proposal["proposed_eta_min"],
        proposal["eta_improvement_min"], proposal["reliability_gain_pct"],
        proposal.get("confirmation_status", "pending"), proposal.get("decided_by"),
        proposal.get("created_at", _utc_now()), proposal.get("decided_at"),
    ))
    conn.commit()
    conn.close()
    return proposal


def get_reoptimization_proposals(status_filter: Optional[str] = None, limit: int = 50) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    if status_filter:
        cursor.execute(
            "SELECT * FROM reoptimization_proposals WHERE confirmation_status = ? ORDER BY created_at DESC LIMIT ?",
            (status_filter, limit),
        )
    else:
        cursor.execute("SELECT * FROM reoptimization_proposals ORDER BY created_at DESC LIMIT ?", (limit,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


def get_reoptimization_proposal_by_id(proposal_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM reoptimization_proposals WHERE id = ?", (proposal_id,))
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


# ----------------- CREW TELEMETRY -----------------

def save_crew_telemetry(sample: Dict[str, Any]) -> None:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO crew_telemetry (
            id, unit_id, region_id, lat, lon, speed_kph, heading, accuracy_m,
            battery_pct, connectivity, crew_status, assigned_incident_id, gps_source, recorded_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        sample.get("id") or f"TEL-{uuid.uuid4().hex[:10].upper()}",
        sample["unit_id"],
        sample["region_id"],
        sample["lat"],
        sample["lon"],
        sample.get("speed_kph", 0.0),
        sample.get("heading", 0.0),
        sample.get("accuracy_m"),
        sample.get("battery_pct"),
        sample.get("connectivity", "4G"),
        sample.get("crew_status", "available"),
        sample.get("assigned_incident_id"),
        sample.get("gps_source", "device_gps"),
        sample.get("recorded_at", _utc_now()),
    ))
    conn.commit()
    conn.close()


def get_crew_telemetry_history(unit_id: str, limit: int = 50) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT * FROM crew_telemetry WHERE unit_id = ? ORDER BY recorded_at DESC LIMIT ?",
        (unit_id, limit),
    )
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


# ----------------- FIELD REPORTS & ML FEEDBACK -----------------

_ANONYMOUS_REPORTER_IDS = {"", "guest-anon", "citizen_public", "anonymous"}


def save_field_report(report: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        client_id = report.get("client_report_id")
        reporter_id = str(report.get("reporter_id") or "").strip()
        is_authenticated_reporter = bool(reporter_id and reporter_id not in _ANONYMOUS_REPORTER_IDS)

        # Deduplicate client_report_id ONLY for the same authenticated reporter.
        # Anonymous callers are never deduplicated against existing rows to prevent cross-user leakage.
        if client_id and is_authenticated_reporter:
            cursor.execute(
                "SELECT * FROM field_reports WHERE client_report_id = ? AND reporter_id = ?",
                (client_id, reporter_id),
            )
            existing = cursor.fetchone()
            if existing:
                return dict(existing)

        cursor.execute("""
            INSERT INTO field_reports (
                id, client_report_id, region_id, reporter_id, reporter_callsign, reporter_role,
                report_type, hazard_type, u_node, v_node, lat, lon, water_depth_cm,
                vehicle_accessibility, severity, description, photo_path, voice_note_path,
                verification_status, verified_by, verified_at, verification_notes, data_origin, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            report["id"], client_id, report["region_id"], report["reporter_id"],
            report["reporter_callsign"], report["reporter_role"], report["report_type"],
            report["hazard_type"], report.get("u_node"), report.get("v_node"),
            report.get("lat"), report.get("lon"), report.get("water_depth_cm"),
            report.get("vehicle_accessibility"), report.get("severity", 3),
            report.get("description"), report.get("photo_path"), report.get("voice_note_path"),
            report.get("verification_status", "pending"), report.get("verified_by"),
            report.get("verified_at"), report.get("verification_notes"),
            report.get("data_origin", "live"), report.get("created_at", _utc_now()),
        ))
        conn.commit()
        return report
    finally:
        conn.close()


def delete_field_report(report_id: str) -> None:
    """Removes a newly inserted report row when atomic workflow initialization fails."""
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        cursor.execute("DELETE FROM report_workflow_history WHERE report_id = ?", (report_id,))
        cursor.execute("DELETE FROM field_reports WHERE id = ?", (report_id,))
        conn.commit()
    finally:
        conn.close()


def get_field_reports(
    region_id: Optional[str] = None,
    status_filter: Optional[str] = None,
    limit: int = 100,
) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    clauses = []
    params: List[Any] = []
    if region_id:
        clauses.append("region_id = ?")
        params.append(region_id)
    if status_filter:
        clauses.append("verification_status = ?")
        params.append(status_filter)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(limit)
    cursor.execute(f"SELECT * FROM field_reports {where} ORDER BY created_at DESC LIMIT ?", params)
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


def get_field_report_by_id(report_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM field_reports WHERE id = ?", (report_id,))
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


def update_field_report_verification(
    report_id: str,
    verification_status: str,
    verified_by: str,
    notes: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    now = _utc_now()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE field_reports
        SET verification_status = ?, verified_by = ?, verified_at = ?, verification_notes = ?
        WHERE id = ?
    """, (verification_status, verified_by, now, notes, report_id))
    conn.commit()
    conn.close()
    return get_field_report_by_id(report_id)


def save_ml_feedback_sample(sample: Dict[str, Any]) -> None:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO ml_feedback_samples (
            id, report_id, region_id, edge_id, predicted_depth_m,
            observed_depth_m, vehicle_accessibility, label_verified,
            verified_by, verified_at, data_origin, is_test, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        sample.get("id") or f"MLF-{uuid.uuid4().hex[:10].upper()}",
        sample["report_id"],
        sample["region_id"],
        sample.get("edge_id"),
        sample.get("predicted_depth_m"),
        sample.get("observed_depth_m"),
        sample.get("vehicle_accessibility"),
        1 if sample.get("label_verified", False) else 0,
        sample.get("verified_by"),
        sample.get("verified_at"),
        sample.get("data_origin") or "unknown",
        1 if sample.get("is_test") else 0,
        sample.get("created_at", _utc_now()),
    ))
    conn.commit()
    conn.close()


def get_ml_feedback_samples(limit: int = 200) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM ml_feedback_samples ORDER BY created_at DESC LIMIT ?", (limit,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


# ----------------- SENSORS & OBSERVATIONS -----------------

def upsert_sensor_node(node: Dict[str, Any]) -> None:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO sensor_nodes (
            id, name, sensor_type, region_id, basin_id, state, district,
            lat, lon, gateway_id, status, last_heartbeat_at,
            warning_threshold_m, danger_threshold_m, metadata_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            sensor_type = excluded.sensor_type,
            region_id = excluded.region_id,
            basin_id = excluded.basin_id,
            state = excluded.state,
            district = excluded.district,
            lat = excluded.lat,
            lon = excluded.lon,
            gateway_id = excluded.gateway_id,
            status = excluded.status,
            last_heartbeat_at = excluded.last_heartbeat_at,
            warning_threshold_m = excluded.warning_threshold_m,
            danger_threshold_m = excluded.danger_threshold_m,
            metadata_json = excluded.metadata_json
    """, (
        node["id"], node["name"], node["sensor_type"], node["region_id"],
        node.get("basin_id"), node.get("state"), node.get("district"),
        node["lat"], node["lon"], node.get("gateway_id"),
        node.get("status", "offline"), node.get("last_heartbeat_at"),
        node.get("warning_threshold_m"), node.get("danger_threshold_m"),
        json.dumps(node.get("metadata") or {}),
    ))
    conn.commit()
    conn.close()


def get_sensor_nodes(region_id: Optional[str] = None) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    if region_id:
        cursor.execute("SELECT * FROM sensor_nodes WHERE region_id = ? ORDER BY name", (region_id,))
    else:
        cursor.execute("SELECT * FROM sensor_nodes ORDER BY region_id, name")
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    for r in rows:
        try:
            r["metadata"] = json.loads(r.get("metadata_json") or "{}")
        except Exception:
            r["metadata"] = {}
    return rows


def save_sensor_observation(obs: Dict[str, Any]) -> Dict[str, Any]:
    obs_id = obs.get("id") or f"OBS-{uuid.uuid4().hex[:10].upper()}"
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO sensor_observations (
            id, sensor_id, source_id, region_id, water_level_m, water_depth_cm,
            discharge_cumecs, rainfall_mm_h, abnormal_change, change_rate_m_h,
            source_timestamp, synced_at, quality_flag, is_synthetic, raw_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        obs_id, obs["sensor_id"], obs["source_id"], obs["region_id"],
        obs.get("water_level_m"), obs.get("water_depth_cm"),
        obs.get("discharge_cumecs"), obs.get("rainfall_mm_h"),
        1 if obs.get("abnormal_change") else 0, obs.get("change_rate_m_h"),
        obs["source_timestamp"], obs.get("synced_at", _utc_now()),
        obs.get("quality_flag", "ok"), 1 if obs.get("is_synthetic") else 0,
        json.dumps(obs.get("raw") or {}),
    ))
    conn.commit()
    conn.close()
    obs["id"] = obs_id
    return obs


def get_sensor_observations(
    sensor_id: Optional[str] = None,
    region_id: Optional[str] = None,
    include_synthetic: bool = True,
    limit: int = 100,
) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    clauses = []
    params: List[Any] = []
    if sensor_id:
        clauses.append("sensor_id = ?")
        params.append(sensor_id)
    if region_id:
        clauses.append("region_id = ?")
        params.append(region_id)
    if not include_synthetic:
        clauses.append("is_synthetic = 0")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(limit)
    cursor.execute(f"SELECT * FROM sensor_observations {where} ORDER BY synced_at DESC LIMIT ?", params)
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


# ----------------- SHELTERS & SOS -----------------

def upsert_shelter(shelter: Dict[str, Any]) -> Dict[str, Any]:
    now = _utc_now()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO shelters (
            id, name, region_id, district, lat, lon,
            capacity_total, capacity_used, facilities_json, status, contact, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            region_id = excluded.region_id,
            district = excluded.district,
            lat = excluded.lat,
            lon = excluded.lon,
            capacity_total = excluded.capacity_total,
            capacity_used = excluded.capacity_used,
            facilities_json = excluded.facilities_json,
            status = excluded.status,
            contact = excluded.contact,
            updated_at = excluded.updated_at
    """, (
        shelter["id"], shelter["name"], shelter["region_id"], shelter.get("district"),
        shelter["lat"], shelter["lon"], shelter["capacity_total"],
        shelter.get("capacity_used", 0), json.dumps(shelter.get("facilities") or []),
        shelter.get("status", "open"), shelter.get("contact"), now,
    ))
    conn.commit()
    conn.close()
    shelter["updated_at"] = now
    return shelter


def get_shelters(region_id: Optional[str] = None) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    if region_id:
        cursor.execute("SELECT * FROM shelters WHERE region_id = ? ORDER BY name", (region_id,))
    else:
        cursor.execute("SELECT * FROM shelters ORDER BY region_id, name")
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    for r in rows:
        try:
            r["facilities"] = json.loads(r.get("facilities_json") or "[]")
        except Exception:
            r["facilities"] = []
        r["capacity_available"] = max(0, r["capacity_total"] - r["capacity_used"])
    return rows


def save_sos_request(sos: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO sos_requests (
            id, region_id, lat, lon, hazard_type, description, contact_phone,
            emergency_contacts_json, user_confirmed, gps_permission, delivery_status,
            share_token, data_origin, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        sos["id"], sos["region_id"], sos["lat"], sos["lon"], sos["hazard_type"],
        sos.get("description"), sos.get("contact_phone"),
        json.dumps(sos.get("emergency_contacts") or []),
        1 if sos.get("user_confirmed", True) else 0,
        sos.get("gps_permission", "granted"),
        sos.get("delivery_status", "delivered"),
        sos.get("share_token"),
        sos.get("data_origin", "live"),
        sos.get("created_at", _utc_now()),
    ))
    conn.commit()
    conn.close()
    return sos


def upsert_location_share(share: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO location_shares (
            token, sos_id, lat, lon, accuracy_m, authorized_contacts_json,
            active, updated_at, expires_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(token) DO UPDATE SET
            sos_id = excluded.sos_id,
            lat = excluded.lat,
            lon = excluded.lon,
            accuracy_m = excluded.accuracy_m,
            authorized_contacts_json = excluded.authorized_contacts_json,
            active = excluded.active,
            updated_at = excluded.updated_at,
            expires_at = excluded.expires_at
    """, (
        share["token"], share.get("sos_id"), share["lat"], share["lon"],
        share.get("accuracy_m"), json.dumps(share.get("authorized_contacts") or []),
        1 if share.get("active", True) else 0,
        share["updated_at"], share["expires_at"],
    ))
    conn.commit()
    conn.close()
    return share


def get_location_share(token: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM location_shares WHERE token = ?", (token,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    try:
        d["authorized_contacts"] = json.loads(d.get("authorized_contacts_json") or "[]")
    except Exception:
        d["authorized_contacts"] = []
    return d


# ----------------- USERS & REVOKED TOKENS (MEMBER 3) -----------------

def _row_to_user(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    try:
        d["roles"] = json.loads(d.get("roles_json") or '["citizen"]')
    except Exception:
        d["roles"] = ["citizen"]
    d["is_demo"] = bool(d.get("is_demo", 0))
    return d


def upsert_user(user: Dict[str, Any]) -> Dict[str, Any]:
    now = _utc_now()
    roles = user.get("roles") or ["citizen"]
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO users (
            user_id, display_name, password_hash, roles_json, unit_id,
            organization_id, jurisdiction_id, facility_id, official_id,
            issuing_authority, id_verification_status, id_verification_note,
            verified_by, verified_at, status, is_demo, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
            display_name = excluded.display_name,
            password_hash = excluded.password_hash,
            roles_json = excluded.roles_json,
            unit_id = excluded.unit_id,
            organization_id = excluded.organization_id,
            jurisdiction_id = excluded.jurisdiction_id,
            facility_id = excluded.facility_id,
            official_id = excluded.official_id,
            issuing_authority = excluded.issuing_authority,
            id_verification_status = excluded.id_verification_status,
            id_verification_note = excluded.id_verification_note,
            verified_by = excluded.verified_by,
            verified_at = excluded.verified_at,
            status = excluded.status,
            is_demo = excluded.is_demo,
            updated_at = excluded.updated_at
    """, (
        user["user_id"],
        user.get("display_name") or user["user_id"],
        user["password_hash"],
        json.dumps(roles),
        user.get("unit_id"),
        user.get("organization_id"),
        user.get("jurisdiction_id"),
        user.get("facility_id"),
        user.get("official_id"),
        user.get("issuing_authority"),
        user.get("id_verification_status", "unverified"),
        user.get("id_verification_note"),
        user.get("verified_by"),
        user.get("verified_at"),
        user.get("status", "active"),
        1 if user.get("is_demo") else 0,
        user.get("created_at") or now,
        now,
    ))
    conn.commit()
    conn.close()
    return get_user_by_id(user["user_id"]) or user


def get_user_by_id(user_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE user_id = ?", (user_id,))
    row = cursor.fetchone()
    conn.close()
    return _row_to_user(row) if row else None


def get_all_users() -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users ORDER BY created_at DESC")
    rows = [_row_to_user(r) for r in cursor.fetchall()]
    conn.close()
    return rows


def delete_user_record(user_id: str) -> None:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM users WHERE user_id = ?", (user_id,))
    conn.commit()
    conn.close()


def persist_revoked_jti(jti: str, user_id: Optional[str] = None) -> None:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "INSERT OR IGNORE INTO revoked_tokens (jti, user_id, revoked_at) VALUES (?, ?, ?)",
        (jti, user_id, _utc_now()),
    )
    conn.commit()
    conn.close()


def is_jti_revoked_in_db(jti: str) -> bool:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT 1 FROM revoked_tokens WHERE jti = ?", (jti,))
    row = cursor.fetchone()
    conn.close()
    return row is not None


# ----------------- ORGANIZATIONS, EMPLOYEES, FLEET & KEYS (MEMBER 3) -----------------

def upsert_organization(org: Dict[str, Any]) -> Dict[str, Any]:
    now = _utc_now()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO organizations (
            organization_id, name, registration_number, contact_email, plan,
            vehicle_limit, monthly_api_quota, api_calls_this_month, status, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(organization_id) DO UPDATE SET
            name = excluded.name,
            registration_number = excluded.registration_number,
            contact_email = excluded.contact_email,
            plan = excluded.plan,
            vehicle_limit = excluded.vehicle_limit,
            monthly_api_quota = excluded.monthly_api_quota,
            api_calls_this_month = excluded.api_calls_this_month,
            status = excluded.status
    """, (
        org["organization_id"],
        org["name"],
        org.get("registration_number"),
        org.get("contact_email"),
        org.get("plan", "pilot"),
        int(org.get("vehicle_limit", 50)),
        int(org.get("monthly_api_quota", 50000)),
        int(org.get("api_calls_this_month", 0)),
        org.get("status", "active"),
        org.get("created_at") or now,
    ))
    conn.commit()
    conn.close()
    return get_organization(org["organization_id"]) or org


def get_organization(org_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM organizations WHERE organization_id = ?", (org_id,))
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


def increment_org_api_calls(org_id: str) -> None:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "UPDATE organizations SET api_calls_this_month = api_calls_this_month + 1 WHERE organization_id = ?",
        (org_id,),
    )
    conn.commit()
    conn.close()


def upsert_org_employee(emp: Dict[str, Any]) -> Dict[str, Any]:
    now = _utc_now()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO org_employees (
            employee_id, organization_id, user_id, full_name, role,
            official_id, duty_status, assigned_vehicle_id, verification_status, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(employee_id) DO UPDATE SET
            full_name = excluded.full_name,
            role = excluded.role,
            official_id = excluded.official_id,
            duty_status = excluded.duty_status,
            assigned_vehicle_id = excluded.assigned_vehicle_id,
            verification_status = excluded.verification_status
    """, (
        emp["employee_id"],
        emp["organization_id"],
        emp.get("user_id"),
        emp.get("full_name") or emp.get("name") or emp["employee_id"],
        emp.get("role", "driver"),
        emp.get("official_id"),
        emp.get("duty_status", "on_duty"),
        emp.get("assigned_vehicle_id"),
        emp.get("verification_status", "pending"),
        emp.get("created_at") or now,
    ))
    conn.commit()
    conn.close()
    return get_org_employee(emp["organization_id"], emp["employee_id"]) or emp


def get_org_employees(org_id: str) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM org_employees WHERE organization_id = ? ORDER BY created_at DESC", (org_id,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    for r in rows:
        r["driver_id"] = r["employee_id"]
        r["name"] = r["full_name"]
    return rows


def get_org_employee(org_id: str, employee_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT * FROM org_employees WHERE organization_id = ? AND employee_id = ?",
        (org_id, employee_id),
    )
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    d["driver_id"] = d["employee_id"]
    d["name"] = d["full_name"]
    return d


def delete_org_employee(org_id: str, employee_id: str) -> bool:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "DELETE FROM org_employees WHERE organization_id = ? AND employee_id = ?",
        (org_id, employee_id),
    )
    deleted = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return deleted


def upsert_org_vehicle(veh: Dict[str, Any]) -> Dict[str, Any]:
    now = _utc_now()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO org_vehicles (
            vehicle_id, organization_id, registration, category, assigned_driver_id,
            status, last_lat, last_lon, last_gps_at, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(vehicle_id) DO UPDATE SET
            registration = excluded.registration,
            category = excluded.category,
            assigned_driver_id = excluded.assigned_driver_id,
            status = excluded.status,
            last_lat = excluded.last_lat,
            last_lon = excluded.last_lon,
            last_gps_at = excluded.last_gps_at
    """, (
        veh["vehicle_id"],
        veh["organization_id"],
        veh.get("registration") or "UNREGISTERED",
        veh.get("category") or "delivery_van",
        veh.get("assigned_driver_id"),
        veh.get("status") or "active",
        veh.get("last_lat"),
        veh.get("last_lon"),
        veh.get("last_gps_at"),
        veh.get("created_at") or now,
    ))
    conn.commit()
    conn.close()
    return get_org_vehicle(veh["organization_id"], veh["vehicle_id"]) or veh


def get_org_vehicles(org_id: str) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM org_vehicles WHERE organization_id = ? ORDER BY created_at DESC", (org_id,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


def get_org_vehicle(org_id: str, vehicle_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT * FROM org_vehicles WHERE organization_id = ? AND vehicle_id = ?",
        (org_id, vehicle_id),
    )
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


def delete_org_vehicle(org_id: str, vehicle_id: str) -> bool:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "DELETE FROM org_vehicles WHERE organization_id = ? AND vehicle_id = ?",
        (org_id, vehicle_id),
    )
    deleted = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return deleted


def save_org_delay_evidence(ev: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO org_delay_evidence (
            evidence_id, organization_id, journey_id, original_eta, estimated_delay_min,
            hazard_category, hazard_location, source, verification_status, recorded_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        ev["evidence_id"],
        ev["organization_id"],
        ev["journey_id"],
        ev.get("original_eta"),
        ev.get("estimated_delay_min", 0),
        ev.get("hazard_category"),
        ev.get("hazard_location"),
        ev.get("source"),
        ev.get("verification_status"),
        ev.get("recorded_at") or _utc_now(),
    ))
    conn.commit()
    conn.close()
    return ev


def get_org_delay_evidence(org_id: str) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM org_delay_evidence WHERE organization_id = ? ORDER BY recorded_at DESC", (org_id,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


def save_org_api_key(rec: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO org_api_keys (
            key_hash, key_id, organization_id, label, scopes_json,
            prefix, revoked, usage_count, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        rec["key_hash"],
        rec["key_id"],
        rec["organization_id"],
        rec["label"],
        json.dumps(rec.get("scopes") or []),
        rec["prefix"],
        1 if rec.get("revoked") else 0,
        int(rec.get("usage_count", 0)),
        rec.get("created_at") or _utc_now(),
    ))
    conn.commit()
    conn.close()
    return rec


def get_org_api_key_by_hash(key_hash: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM org_api_keys WHERE key_hash = ?", (key_hash,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    d["revoked"] = bool(d.get("revoked", 0))
    try:
        d["scopes"] = json.loads(d.get("scopes_json") or "[]")
    except Exception:
        d["scopes"] = []
    return d


def increment_api_key_usage(key_hash: str) -> None:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("UPDATE org_api_keys SET usage_count = usage_count + 1 WHERE key_hash = ?", (key_hash,))
    conn.commit()
    conn.close()


def list_org_api_keys(org_id: str) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT key_id, organization_id, label, scopes_json, prefix, revoked, usage_count, created_at FROM org_api_keys WHERE organization_id = ? ORDER BY created_at DESC", (org_id,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    for r in rows:
        r["revoked"] = bool(r.get("revoked", 0))
        try:
            r["scopes"] = json.loads(r.get("scopes_json") or "[]")
        except Exception:
            r["scopes"] = []
    return rows


def revoke_org_api_key(org_id: str, key_id: str) -> bool:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "UPDATE org_api_keys SET revoked = 1 WHERE organization_id = ? AND key_id = ?",
        (org_id, key_id),
    )
    updated = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return updated


# ----------------- NOTIFICATIONS & WORKFLOW HISTORY (MEMBER 3) -----------------

def create_notification(
    title: str,
    message: str,
    event_type: str,
    recipient_user_id: Optional[str] = None,
    recipient_role: Optional[str] = None,
    region_id: Optional[str] = None,
    organization_id: Optional[str] = None,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
) -> Dict[str, Any]:
    notif = {
        "id": f"NTF-{uuid.uuid4().hex[:10].upper()}",
        "recipient_user_id": recipient_user_id,
        "recipient_role": recipient_role,
        "region_id": region_id,
        "organization_id": organization_id,
        "title": title,
        "message": message,
        "event_type": event_type,
        "target_type": target_type,
        "target_id": target_id,
        "is_read": 0,
        "created_at": _utc_now(),
        "read_at": None,
    }
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO notifications (
            id, recipient_user_id, recipient_role, region_id, organization_id,
            title, message, event_type, target_type, target_id, is_read, created_at, read_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        notif["id"], notif["recipient_user_id"], notif["recipient_role"],
        notif["region_id"], notif["organization_id"], notif["title"],
        notif["message"], notif["event_type"], notif["target_type"],
        notif["target_id"], notif["is_read"], notif["created_at"], notif["read_at"],
    ))
    conn.commit()
    conn.close()
    notif["is_read"] = False
    return notif


def get_notifications_for_user(
    user_id: str,
    role: str,
    organization_id: Optional[str] = None,
    unread_only: bool = False,
    limit: int = 50,
) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    clauses = ["(recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?) OR (recipient_user_id IS NULL AND recipient_role IS NULL))"]
    params: List[Any] = [user_id, role]
    if organization_id:
        clauses.append("(organization_id IS NULL OR organization_id = ?)")
        params.append(organization_id)
    if unread_only:
        clauses.append("is_read = 0")
    params.append(limit)
    sql = f"SELECT * FROM notifications WHERE {' AND '.join(clauses)} ORDER BY created_at DESC LIMIT ?"
    cursor.execute(sql, params)
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    for r in rows:
        r["is_read"] = bool(r.get("is_read", 0))
    return rows


def mark_notification_read(notification_id: str, user_id: str, role: str) -> Optional[Dict[str, Any]]:
    now = _utc_now()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        """
        UPDATE notifications SET is_read = 1, read_at = ?
        WHERE id = ? AND (recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?))
        """,
        (now, notification_id, user_id, role),
    )
    updated_rows = cursor.rowcount
    conn.commit()
    if updated_rows == 0:
        conn.close()
        return None
    cursor.execute("SELECT * FROM notifications WHERE id = ?", (notification_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    d["is_read"] = bool(d.get("is_read", 0))
    return d


def mark_all_notifications_read(user_id: str, role: str) -> int:
    now = _utc_now()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        """
        UPDATE notifications SET is_read = 1, read_at = ?
        WHERE is_read = 0 AND (recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?))
        """,
        (now, user_id, role),
    )
    count = cursor.rowcount
    conn.commit()
    conn.close()
    return count


def update_field_report_workflow(
    report_id: str,
    workflow_stage: str,
    assigned_to_user_id: Optional[str] = None,
    assigned_to_role: Optional[str] = None,
    track: Optional[str] = None,
    verification_status: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    now = _utc_now()
    conn = get_db_connection()
    cursor = conn.cursor()
    fields = ["workflow_stage = ?", "updated_at = ?"]
    params: List[Any] = [workflow_stage, now]
    if assigned_to_user_id is not None:
        fields.append("assigned_to_user_id = ?")
        params.append(assigned_to_user_id)
    if assigned_to_role is not None:
        fields.append("assigned_to_role = ?")
        params.append(assigned_to_role)
    if track is not None:
        fields.append("track = ?")
        params.append(track)
    if verification_status is not None:
        fields.append("verification_status = ?")
        params.append(verification_status)
    params.append(report_id)
    cursor.execute(f"UPDATE field_reports SET {', '.join(fields)} WHERE id = ?", params)
    conn.commit()
    conn.close()
    return get_field_report_by_id(report_id)


def record_workflow_history(
    report_id: str,
    from_status: Optional[str],
    to_status: str,
    actor_id: str,
    actor_role: str,
    assigned_to_user_id: Optional[str] = None,
    assigned_to_role: Optional[str] = None,
    note: Optional[str] = None,
    track: str = "standard",
) -> Dict[str, Any]:
    entry = {
        "id": f"WFH-{uuid.uuid4().hex[:10].upper()}",
        "report_id": report_id,
        "from_status": from_status,
        "to_status": to_status,
        "actor_id": actor_id,
        "actor_role": actor_role,
        "assigned_to_user_id": assigned_to_user_id,
        "assigned_to_role": assigned_to_role,
        "note": note,
        "track": track,
        "created_at": _utc_now(),
    }
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO report_workflow_history (
            id, report_id, from_status, to_status, actor_id, actor_role,
            assigned_to_user_id, assigned_to_role, note, track, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        entry["id"], entry["report_id"], entry["from_status"], entry["to_status"],
        entry["actor_id"], entry["actor_role"], entry["assigned_to_user_id"],
        entry["assigned_to_role"], entry["note"], entry["track"], entry["created_at"],
    ))
    conn.commit()
    conn.close()
    return entry


def get_workflow_history(report_id: str) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT * FROM report_workflow_history WHERE report_id = ? ORDER BY created_at ASC",
        (report_id,),
    )
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


# ----------------- MOUNTAIN CHECK-INS -----------------

def save_mountain_checkin(rec: Dict[str, Any]) -> Tuple[Dict[str, Any], bool]:
    """
    Persists a mountain traveller check-in idempotently on (user_id, client_event_id).
    Never returns another user's record; anonymous submissions (user_id is None) are never deduplicated.
    Returns (record, is_duplicate).
    """
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        ceid = rec.get("client_event_id")
        uid = rec.get("user_id")
        if uid and ceid:
            cursor.execute(
                "SELECT * FROM mountain_checkins WHERE user_id = ? AND client_event_id = ?",
                (uid, ceid),
            )
            existing = cursor.fetchone()
            if existing:
                return dict(existing), True

        cursor.execute("""
            INSERT INTO mountain_checkins (
                id, client_event_id, user_id, user_role, trail_id, region_id,
                traveller_name, safety_status, note, lat, lon,
                recorded_at, expected_return_at, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            rec["id"], ceid, uid, rec.get("user_role") or "citizen",
            rec.get("trail_id"), rec.get("region_id"),
            rec.get("traveller_name") or "Traveller",
            rec["safety_status"], rec.get("note"),
            rec.get("lat"), rec.get("lon"),
            rec["recorded_at"], rec.get("expected_return_at"), rec["created_at"],
        ))
        conn.commit()
        return rec, False
    finally:
        conn.close()


def list_mountain_checkins(
    user_id: Optional[str] = None,
    safety_status: Optional[str] = None,
    trail_id: Optional[str] = None,
    region_id: Optional[str] = None,
    limit: int = 100,
) -> List[Dict[str, Any]]:
    clauses: List[str] = []
    params: List[Any] = []
    if user_id:
        clauses.append("user_id = ?")
        params.append(user_id)
    if safety_status:
        clauses.append("safety_status = ?")
        params.append(safety_status.upper())
    if trail_id:
        clauses.append("trail_id = ?")
        params.append(trail_id)
    if region_id:
        clauses.append("region_id = ?")
        params.append(region_id)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(limit)
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute(f"SELECT * FROM mountain_checkins {where} ORDER BY recorded_at DESC LIMIT ?", params)
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


# ----------------- NH107 ROAD STATUS LEDGER (pilot_status.py) -----------------

def record_road_status_event(entry: Dict[str, Any]) -> Dict[str, Any]:
    """
    Appends a new road_segment_status_events row and updates road_segment_status_current.
    Does NOT resolve conflicting existing records silently (complete snapshot preserved).
    """
    now = _utc_now()
    event_id = entry.get("event_id") or f"RSE-{uuid.uuid4().hex[:10].upper()}"
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO road_segment_status_events (
                event_id, segment_id, status, evidence_source, note,
                verifier_id, verifier_role, verified_at, expires_at,
                dataset_sha256, report_id, resolved_at, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            event_id, entry["segment_id"], entry["status"], entry["evidence_source"],
            entry.get("note"), entry["verifier_id"], entry["verifier_role"],
            entry["verified_at"], entry["expires_at"], entry["dataset_sha256"],
            entry.get("report_id"), entry.get("resolved_at"), now,
        ))
        cursor.execute("""
            INSERT INTO road_segment_status_current (
                segment_id, event_id, status, evidence_source, note,
                verifier_id, verifier_role, verified_at, expires_at,
                dataset_sha256, report_id, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (segment_id) DO UPDATE SET
                event_id = excluded.event_id,
                status = excluded.status,
                evidence_source = excluded.evidence_source,
                note = excluded.note,
                verifier_id = excluded.verifier_id,
                verifier_role = excluded.verifier_role,
                verified_at = excluded.verified_at,
                expires_at = excluded.expires_at,
                dataset_sha256 = excluded.dataset_sha256,
                report_id = excluded.report_id,
                updated_at = excluded.updated_at
        """, (
            entry["segment_id"], event_id, entry["status"], entry["evidence_source"],
            entry.get("note"), entry["verifier_id"], entry["verifier_role"],
            entry["verified_at"], entry["expires_at"], entry["dataset_sha256"],
            entry.get("report_id"), now,
        ))
        conn.commit()
        return {**entry, "event_id": event_id, "created_at": now}
    finally:
        conn.close()


def get_unresolved_road_status_events(segment_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Returns unresolved road status decision rows (including expired ones for strict assess)."""
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        if segment_id:
            cursor.execute(
                "SELECT * FROM road_segment_status_events WHERE segment_id = ? AND resolved_at IS NULL ORDER BY created_at DESC",
                (segment_id,),
            )
        else:
            cursor.execute(
                "SELECT * FROM road_segment_status_events WHERE resolved_at IS NULL ORDER BY created_at DESC"
            )
        return [dict(r) for r in cursor.fetchall()]
    finally:
        conn.close()


def get_road_status_history(segment_id: str, limit: int = 100) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM road_segment_status_events WHERE segment_id = ? ORDER BY created_at DESC LIMIT ?",
            (segment_id, limit),
        )
        return [dict(r) for r in cursor.fetchall()]
    finally:
        conn.close()
