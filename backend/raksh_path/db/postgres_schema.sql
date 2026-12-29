-- RakshaPath 3.0 — Neon PostgreSQL Schema (Project: rakshapath-db / icy-dust-79810636)
-- All 24 tables are already provisioned on the default branch of `rakshapath-db`.

CREATE TABLE IF NOT EXISTS incidents (
    id TEXT PRIMARY KEY,
    region_id TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    incident_type TEXT NOT NULL,
    severity INTEGER NOT NULL,
    required_specialty TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL,
    disaster_type TEXT DEFAULT 'flood',
    claimed_by TEXT,
    claimed_at TEXT,
    lock_expires_at TEXT,
    data_origin TEXT DEFAULT 'simulation',
    contact_phone TEXT,
    resolved_at TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dispatches (
    id TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL REFERENCES incidents(id),
    unit_id TEXT NOT NULL,
    hospital_id TEXT NOT NULL,
    eta_minutes DOUBLE PRECISION NOT NULL,
    reliability_pct DOUBLE PRECISION NOT NULL,
    explanation TEXT,
    primary_route_json TEXT,
    backup_route_json TEXT,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS crew_reports (
    id TEXT PRIMARY KEY,
    u_node TEXT NOT NULL,
    v_node TEXT NOT NULL,
    reason TEXT NOT NULL,
    reporter TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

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
);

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
);

CREATE TABLE IF NOT EXISTS assignment_history (
    id TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL,
    unit_id TEXT NOT NULL,
    hospital_id TEXT NOT NULL,
    assigned_by TEXT NOT NULL,
    action TEXT NOT NULL,
    eta_minutes DOUBLE PRECISION,
    reliability_pct DOUBLE PRECISION,
    reason TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reoptimization_proposals (
    id TEXT PRIMARY KEY,
    region_id TEXT NOT NULL,
    incident_id TEXT NOT NULL,
    original_unit_id TEXT NOT NULL,
    original_hospital_id TEXT NOT NULL,
    proposed_unit_id TEXT NOT NULL,
    proposed_hospital_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    original_eta_min DOUBLE PRECISION NOT NULL,
    proposed_eta_min DOUBLE PRECISION NOT NULL,
    eta_improvement_min DOUBLE PRECISION NOT NULL,
    reliability_gain_pct DOUBLE PRECISION NOT NULL,
    confirmation_status TEXT NOT NULL,
    decided_by TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT
);

CREATE TABLE IF NOT EXISTS crew_telemetry (
    id TEXT PRIMARY KEY,
    unit_id TEXT NOT NULL,
    region_id TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    speed_kph DOUBLE PRECISION DEFAULT 0.0,
    heading DOUBLE PRECISION DEFAULT 0.0,
    accuracy_m DOUBLE PRECISION,
    battery_pct DOUBLE PRECISION,
    connectivity TEXT DEFAULT '4G',
    crew_status TEXT DEFAULT 'available',
    assigned_incident_id TEXT,
    gps_source TEXT DEFAULT 'device_gps',
    recorded_at TEXT NOT NULL
);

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
    lat DOUBLE PRECISION,
    lon DOUBLE PRECISION,
    water_depth_cm DOUBLE PRECISION,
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
    workflow_stage TEXT DEFAULT 'Reported',
    track TEXT DEFAULT 'standard',
    assigned_to_user_id TEXT,
    assigned_to_role TEXT DEFAULT 'field_crew',
    created_at TEXT NOT NULL,
    updated_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_field_reports_reporter_client_id
    ON field_reports(reporter_id, client_report_id)
    WHERE reporter_id IS NOT NULL
      AND reporter_id NOT IN ('', 'guest-anon', 'citizen_public', 'anonymous')
      AND client_report_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ml_feedback_samples (
    id TEXT PRIMARY KEY,
    report_id TEXT NOT NULL REFERENCES field_reports(id),
    region_id TEXT NOT NULL,
    edge_id TEXT,
    predicted_depth_m DOUBLE PRECISION,
    observed_depth_m DOUBLE PRECISION,
    vehicle_accessibility TEXT,
    label_verified INTEGER DEFAULT 0,
    verified_by TEXT,
    verified_at TEXT,
    data_origin TEXT DEFAULT 'unknown',
    is_test INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sensor_nodes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sensor_type TEXT NOT NULL,
    region_id TEXT NOT NULL,
    basin_id TEXT,
    state TEXT,
    district TEXT,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    gateway_id TEXT,
    status TEXT NOT NULL DEFAULT 'offline',
    last_heartbeat_at TEXT,
    warning_threshold_m DOUBLE PRECISION,
    danger_threshold_m DOUBLE PRECISION,
    metadata_json TEXT
);

CREATE TABLE IF NOT EXISTS sensor_observations (
    id TEXT PRIMARY KEY,
    sensor_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    region_id TEXT NOT NULL,
    water_level_m DOUBLE PRECISION,
    water_depth_cm DOUBLE PRECISION,
    discharge_cumecs DOUBLE PRECISION,
    rainfall_mm_h DOUBLE PRECISION,
    abnormal_change INTEGER DEFAULT 0,
    change_rate_m_h DOUBLE PRECISION,
    source_timestamp TEXT NOT NULL,
    synced_at TEXT NOT NULL,
    quality_flag TEXT DEFAULT 'ok',
    is_synthetic INTEGER DEFAULT 0,
    raw_json TEXT
);

CREATE TABLE IF NOT EXISTS shelters (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    region_id TEXT NOT NULL,
    district TEXT,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    capacity_total INTEGER NOT NULL,
    capacity_used INTEGER NOT NULL DEFAULT 0,
    facilities_json TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    contact TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sos_requests (
    id TEXT PRIMARY KEY,
    region_id TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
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
);

CREATE TABLE IF NOT EXISTS location_shares (
    token TEXT PRIMARY KEY,
    sos_id TEXT,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    accuracy_m DOUBLE PRECISION,
    authorized_contacts_json TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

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
);

CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti TEXT PRIMARY KEY,
    user_id TEXT,
    revoked_at TEXT NOT NULL
);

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
);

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
);

CREATE TABLE IF NOT EXISTS org_vehicles (
    vehicle_id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    registration TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'delivery_van',
    assigned_driver_id TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    last_lat DOUBLE PRECISION,
    last_lon DOUBLE PRECISION,
    last_gps_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS org_delay_evidence (
    evidence_id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    journey_id TEXT NOT NULL,
    original_eta TEXT,
    estimated_delay_min DOUBLE PRECISION DEFAULT 0,
    hazard_category TEXT,
    hazard_location TEXT,
    source TEXT,
    verification_status TEXT,
    recorded_at TEXT NOT NULL
);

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
);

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
);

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
);

CREATE TABLE IF NOT EXISTS mountain_checkins (
    id TEXT PRIMARY KEY,
    client_event_id TEXT,
    user_id TEXT,
    user_role TEXT DEFAULT 'citizen',
    trail_id TEXT,
    region_id TEXT,
    traveller_name TEXT DEFAULT 'Traveller',
    safety_status TEXT NOT NULL DEFAULT 'SAFE'
        CHECK (safety_status IN ('SAFE', 'NEED_HELP', 'NO_RESPONSE')),
    note TEXT,
    lat DOUBLE PRECISION,
    lon DOUBLE PRECISION,
    recorded_at TEXT NOT NULL,
    expected_return_at TEXT,
    created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mountain_checkins_user_event
    ON mountain_checkins(user_id, client_event_id)
    WHERE user_id IS NOT NULL AND client_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mountain_checkins_user_id ON mountain_checkins(user_id);
CREATE INDEX IF NOT EXISTS idx_mountain_checkins_safety_status ON mountain_checkins(safety_status);
CREATE INDEX IF NOT EXISTS idx_mountain_checkins_region_id ON mountain_checkins(region_id);

CREATE TABLE IF NOT EXISTS road_segment_status_events (
    event_id TEXT PRIMARY KEY,
    segment_id TEXT NOT NULL,
    status TEXT NOT NULL
        CHECK (status IN ('OPEN', 'CAUTION', 'CLOSED', 'UNKNOWN')),
    evidence_source TEXT NOT NULL,
    note TEXT,
    verifier_id TEXT NOT NULL,
    verifier_role TEXT NOT NULL,
    verified_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    dataset_sha256 TEXT NOT NULL,
    report_id TEXT REFERENCES field_reports(id),
    resolved_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS road_segment_status_current (
    segment_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES road_segment_status_events(event_id),
    status TEXT NOT NULL DEFAULT 'UNKNOWN'
        CHECK (status IN ('OPEN', 'CAUTION', 'CLOSED', 'UNKNOWN')),
    evidence_source TEXT NOT NULL,
    note TEXT,
    verifier_id TEXT NOT NULL,
    verifier_role TEXT NOT NULL,
    verified_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    dataset_sha256 TEXT NOT NULL,
    report_id TEXT,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_road_status_events_seg ON road_segment_status_events(segment_id);
CREATE INDEX IF NOT EXISTS idx_road_status_events_unres ON road_segment_status_events(segment_id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_road_status_events_exp ON road_segment_status_events(expires_at);
