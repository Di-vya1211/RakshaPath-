from fastapi.testclient import TestClient
from raksh_path.api.app import app, USER_STORE, hash_password
from api.preview import preview, EXAMPLES


def test_public_examples_never_grant_operational_sessions():
    for role, (prefix, *_) in EXAMPLES.items():
        data = {"role": role, "user_id": prefix + "-DEMO", "password": "Preview123"}
        status, response = preview(data)
        assert status == 200 and response["role"] == role and "access_token" not in response
        assert preview(dict(data, password="wrong"))[0] == 401
        assert preview(dict(data, role="commander" if role != "commander" else "dispatcher"))[0] == 401


def test_official_assignment(monkeypatch):
    client = TestClient(app, client=("role-tests", 50100))
    uid = "local-test-dispatcher"
    password = "test-only-example"
    monkeypatch.setitem(USER_STORE, uid, dict(user_id=uid, display_name="Test",
        roles=["dispatcher"], status="active", password_hash=hash_password(password)))
    data = dict(user_id=uid, password=password, role="dispatcher")
    assert client.post("/auth/login", json=dict(data, role="commander")).status_code == 403
    assert client.post("/auth/login", json=dict(data, password="wrong")).status_code == 401
    result = client.post("/auth/login", json=data)
    assert result.status_code == 200 and result.json()["user"]["role"] == "dispatcher"


def test_citizen_only_registration():
    client = TestClient(app, client=("role-tests", 50100))
    data = dict(user_id="tmp-register-cit", display_name="Test", password="test-only-example")
    try:
        assert client.post("/auth/register", json=dict(data, role="admin")).status_code == 422
        assert client.post("/auth/register", json=data).status_code == 201
        assert client.post("/auth/register", json=data).status_code == 409
        assert USER_STORE[data["user_id"]]["roles"] == ["citizen"]
    finally:
        USER_STORE.pop(data["user_id"], None)
