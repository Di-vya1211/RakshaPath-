"""
Real-Time WebSocket Connection Manager for RakshaPath 3.0 (Module 2).
Supports token authentication, role-based event permissions, heartbeat tracking,
event timestamps, and duplicate-safe event IDs.
"""
import asyncio
import uuid
import logging
from datetime import datetime, timezone
from dataclasses import dataclass, field
from typing import Dict, Any, List, Optional, Set
from fastapi import WebSocket

from raksh_path.core.security import normalize_role, verify_access_token

logger = logging.getLogger("raksh_path.ws")

ALL_13_ROLES: Set[str] = {
    "citizen", "driver", "field_crew", "dispatcher", "commander", "admin",
    "company_admin", "safety_officer", "fleet_manager",
    "transport_officer", "district_officer", "depot_manager", "gov_admin",
}

OPS_AND_GOV_ROLES: Set[str] = {
    "field_crew", "dispatcher", "commander", "admin",
    "transport_officer", "district_officer", "depot_manager", "gov_admin",
    "company_admin", "safety_officer", "fleet_manager",
}

PUBLIC_EVENTS: Set[str] = {
    "system.connected",
    "system.pong",
    "mode.changed",
    "road.closed",
    "flood.prediction_updated",
    "shelter.capacity_updated",
    "alert.created",
}

GLOBAL_MONITOR_ROLES: Set[str] = {"admin", "gov_admin"}

# Event-level RBAC matrix: which roles are allowed to receive each event stream.
# Private report, workflow, resolution, and notification events are NOT broadcast to ALL_13_ROLES.
EVENT_ROLE_MATRIX: Dict[str, Set[str]] = {
    "system.connected": ALL_13_ROLES,
    "system.pong": ALL_13_ROLES,
    "mode.changed": ALL_13_ROLES,
    "incident.created": OPS_AND_GOV_ROLES,
    "incident.claimed": {"dispatcher", "commander", "admin", "gov_admin", "district_officer"},
    "incident.released": {"dispatcher", "commander", "admin", "gov_admin", "district_officer"},
    "incident.priority_updated": OPS_AND_GOV_ROLES,
    "incident.resolved": OPS_AND_GOV_ROLES,
    "citizen.report": {"dispatcher", "commander", "admin", "field_crew", "district_officer"},
    "sos.created": {"dispatcher", "commander", "district_officer", "admin", "field_crew"},
    "mountain.need_help": {"dispatcher", "commander", "district_officer", "admin", "gov_admin"},
    "road.closed": ALL_13_ROLES,
    "flood.prediction_updated": ALL_13_ROLES,
    "crew.location_updated": OPS_AND_GOV_ROLES,
    "dispatch.assigned": {"field_crew", "dispatcher", "commander", "admin", "district_officer", "gov_admin"},
    "dispatch.reoptimized": {"field_crew", "dispatcher", "commander", "admin"},
    "dispatch.proposal_created": {"dispatcher", "commander", "admin"},
    "dispatch.proposal_decided": {"field_crew", "dispatcher", "commander", "admin"},
    "route.reliability_changed": OPS_AND_GOV_ROLES,
    "route.recalculation_alert": OPS_AND_GOV_ROLES,
    "shelter.capacity_updated": ALL_13_ROLES,
    "alert.created": ALL_13_ROLES,
    "sensor.observation": OPS_AND_GOV_ROLES,
    "report.submitted": OPS_AND_GOV_ROLES,
    "report.verified": OPS_AND_GOV_ROLES,
    "workflow.transitioned": OPS_AND_GOV_ROLES,
    "workflow.reassigned": OPS_AND_GOV_ROLES,
    "notification.created": set(),  # Strictly targeted by recipient_user_id / recipient_role
    "id_verification.updated": {"admin", "gov_admin", "company_admin"},
    "dispatcher.presence": {"dispatcher", "commander", "admin", "gov_admin"},
}


@dataclass
class WSConnection:
    connection_id: str
    websocket: WebSocket
    user_id: str
    role: str
    display_name: str
    region_id: Optional[str] = None
    authenticated: bool = False
    connected_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    last_heartbeat_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


class WebSocketManager:
    def __init__(self):
        self._connections: Dict[str, WSConnection] = {}
        self._recent_events: List[Dict[str, Any]] = []
        self._seen_event_ids: Set[str] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def authenticate_handshake(self, token: Optional[str]) -> Dict[str, Any]:
        """
        Validates token when provided. Unauthenticated connections are restricted
        strictly to public 'citizen' safety feed events (no private incidents/GPS).
        """
        if not token:
            return {
                "sub": f"public-{uuid.uuid4().hex[:6]}",
                "role": "citizen",
                "display_name": "Public Citizen Observer",
                "authenticated": False,
            }
        claims = verify_access_token(token)
        claims["authenticated"] = True
        return claims

    async def connect(
        self,
        websocket: WebSocket,
        token: Optional[str] = None,
        region_id: Optional[str] = None,
    ) -> WSConnection:
        self._loop = asyncio.get_running_loop()
        claims = self.authenticate_handshake(token)
        await websocket.accept()
        conn_id = f"WS-{uuid.uuid4().hex[:8].upper()}"
        conn_role = normalize_role(claims.get("role"))
        effective_region = claims.get("jurisdiction_id") or region_id
        if conn_role in ("citizen", "driver") or not claims.get("authenticated"):
            effective_region = region_id
        conn = WSConnection(
            connection_id=conn_id,
            websocket=websocket,
            user_id=claims["sub"],
            role=conn_role,
            display_name=claims.get("display_name", claims["sub"]),
            region_id=effective_region,
            authenticated=bool(claims.get("authenticated", False)),
        )
        self._connections[conn_id] = conn
        logger.info("WebSocket connected: %s (%s / %s)", conn_id, conn.user_id, conn.role)

        # Send welcome envelope directly to this socket
        welcome = self._build_event(
            event_type="system.connected",
            payload={
                "connection_id": conn_id,
                "user_id": conn.user_id,
                "role": conn.role,
                "authenticated": conn.authenticated,
                "active_dispatchers": self.get_online_dispatchers(),
            },
            region_id=region_id,
        )
        await websocket.send_json(welcome)

        # Notify command center dispatchers of presence change
        if conn.role in ("dispatcher", "commander", "admin"):
            await self.broadcast(
                event_type="dispatcher.presence",
                payload={"active_dispatchers": self.get_online_dispatchers()},
                region_id=region_id,
            )
        return conn

    def disconnect(self, connection_id: str) -> None:
        conn = self._connections.pop(connection_id, None)
        if conn:
            logger.info("WebSocket disconnected: %s (%s)", connection_id, conn.user_id)

    def record_heartbeat(self, connection_id: str) -> Optional[Dict[str, Any]]:
        conn = self._connections.get(connection_id)
        if not conn:
            return None
        conn.last_heartbeat_at = datetime.now(timezone.utc).isoformat()
        return self._build_event(
            event_type="system.pong",
            payload={"connection_id": connection_id, "server_time": conn.last_heartbeat_at},
            region_id=conn.region_id,
        )

    def get_online_dispatchers(self) -> List[Dict[str, Any]]:
        seen: Dict[str, Dict[str, Any]] = {}
        for c in self._connections.values():
            if c.role in ("dispatcher", "commander", "admin"):
                seen[c.user_id] = {
                    "user_id": c.user_id,
                    "role": c.role,
                    "display_name": c.display_name,
                    "region_id": c.region_id,
                    "connected_at": c.connected_at,
                }
        return list(seen.values())

    def get_status(self) -> Dict[str, Any]:
        return {
            "active_connections": len(self._connections),
            "online_dispatchers": self.get_online_dispatchers(),
            "recent_events_count": len(self._recent_events),
            "last_event_at": self._recent_events[0]["timestamp"] if self._recent_events else None,
        }

    def _build_event(
        self,
        event_type: str,
        payload: Dict[str, Any],
        region_id: Optional[str] = None,
        data_origin: str = "live",
        event_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        return {
            "event_id": event_id or f"EVT-{uuid.uuid4().hex[:12].upper()}",
            "event_type": event_type,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "region_id": region_id,
            "data_origin": data_origin,
            "payload": payload,
        }

    def _is_role_allowed(self, role: str, event_type: str) -> bool:
        allowed = EVENT_ROLE_MATRIX.get(event_type, {"dispatcher", "commander", "admin"})
        return role in allowed

    def _is_recipient_allowed(
        self,
        conn: WSConnection,
        event_type: str,
        region_id: Optional[str] = None,
        recipient_user_id: Optional[str] = None,
        recipient_role: Optional[str] = None,
        allowed_user_ids: Optional[Set[str]] = None,
    ) -> bool:
        if event_type in PUBLIC_EVENTS:
            if region_id and conn.region_id and conn.region_id != region_id and event_type not in ("mode.changed", "alert.created"):
                return False
            return True

        # Non-public events require an authenticated socket
        if not conn.authenticated:
            return False

        # Strictly targeted notifications never broadcast to unrelated users/roles
        if event_type == "notification.created":
            if recipient_user_id:
                return conn.user_id == recipient_user_id
            if recipient_role:
                if conn.role != normalize_role(recipient_role):
                    return False
                if region_id and conn.role not in GLOBAL_MONITOR_ROLES and conn.region_id != region_id:
                    return False
                return True
            return False

        # Explicitly permitted recipient (e.g. original citizen on their own report's resolution)
        if allowed_user_ids and conn.user_id in allowed_user_ids:
            return True

        # If strictly scoped to a specific user_id (e.g., private assignment), only allow that user or global monitor
        if recipient_user_id and event_type == "workflow.reassigned":
            return conn.user_id == recipient_user_id or conn.role in GLOBAL_MONITOR_ROLES

        if not self._is_role_allowed(conn.role, event_type):
            return False

        # Enforce region scope for non-global roles
        if region_id and conn.role not in GLOBAL_MONITOR_ROLES:
            if conn.region_id and conn.region_id != region_id:
                return False
            if conn.role == "field_crew" and not conn.region_id:
                return False
        return True

    async def broadcast(
        self,
        event_type: str,
        payload: Dict[str, Any],
        region_id: Optional[str] = None,
        data_origin: str = "live",
        event_id: Optional[str] = None,
        recipient_user_id: Optional[str] = None,
        recipient_role: Optional[str] = None,
        allowed_user_ids: Optional[Set[str]] = None,
    ) -> Optional[Dict[str, Any]]:
        if event_id and event_id in self._seen_event_ids:
            return None

        event = self._build_event(
            event_type=event_type,
            payload=payload,
            region_id=region_id,
            data_origin=data_origin,
            event_id=event_id,
        )
        self._seen_event_ids.add(event["event_id"])
        if len(self._seen_event_ids) > 2000:
            # Trim memory safely
            self._seen_event_ids = set(list(self._seen_event_ids)[-1000:])

        self._recent_events.insert(0, event)
        self._recent_events = self._recent_events[:100]

        eff_uid = recipient_user_id or (payload.get("recipient_user_id") if isinstance(payload, dict) else None)
        eff_role = recipient_role or (payload.get("recipient_role") if isinstance(payload, dict) else None)

        stale_ids: List[str] = []
        for conn_id, conn in list(self._connections.items()):
            if not self._is_recipient_allowed(
                conn=conn,
                event_type=event_type,
                region_id=region_id,
                recipient_user_id=eff_uid,
                recipient_role=eff_role,
                allowed_user_ids=allowed_user_ids,
            ):
                continue
            try:
                await conn.websocket.send_json(event)
            except Exception:
                stale_ids.append(conn_id)

        for cid in stale_ids:
            self.disconnect(cid)

        return event

    def broadcast_sync(
        self,
        event_type: str,
        payload: Dict[str, Any],
        region_id: Optional[str] = None,
        data_origin: str = "live",
        event_id: Optional[str] = None,
        recipient_user_id: Optional[str] = None,
        recipient_role: Optional[str] = None,
        allowed_user_ids: Optional[Set[str]] = None,
    ) -> None:
        """
        Thread-safe fire-and-forget helper usable from both async loop and sync FastAPI threadpool endpoints.
        """
        coro = self.broadcast(
            event_type=event_type,
            payload=payload,
            region_id=region_id,
            data_origin=data_origin,
            event_id=event_id,
            recipient_user_id=recipient_user_id,
            recipient_role=recipient_role,
            allowed_user_ids=allowed_user_ids,
        )
        try:
            loop = asyncio.get_running_loop()
            loop.create_task(coro)
            return
        except RuntimeError:
            pass

        if self._loop is not None and self._loop.is_running():
            asyncio.run_coroutine_threadsafe(coro, self._loop)
            return

        # Close unused coroutine cleanly and record event for non-loop unit tests
        coro.close()
        event = self._build_event(
            event_type=event_type,
            payload=payload,
            region_id=region_id,
            data_origin=data_origin,
            event_id=event_id,
        )
        self._recent_events.insert(0, event)
        self._recent_events = self._recent_events[:100]


ws_manager = WebSocketManager()
