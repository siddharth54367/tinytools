import io
import json
import re
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from config import Settings
from data_store import JsonStore, JsonStoreError, TOOLS
from main import create_app


@pytest.fixture
def client(tmp_path):
    data_path = tmp_path / "test.json"
    settings = Settings(
        environment="test",
        secret_key="test-signing-key",
        admin_secret="test-admin-secret",
        data_path=data_path,
        cors_origins=(),
        allowed_hosts=(),
    )
    app = create_app(settings)
    with TestClient(app) as test_client:
        yield test_client
    app.state.store = None


def image_bytes(image_format="PNG", size=(24, 16), color=(100, 120, 140)):
    image = Image.new("RGB", size, color)
    output = io.BytesIO()
    image.save(output, format=image_format)
    return output.getvalue()


def test_startup_initializes_json_store_and_seeds_tools(client):
    assert client.get("/healthz").json()["status"] == "ok"
    tools = client.get("/api/tools").json()["tools"]
    assert len(tools) == 18
    assert {tool["name"] for tool in tools} == {item[1] for item in TOOLS}
    assert client.app.state.store.path.suffix == ".json"
    assert json.loads(client.app.state.store.path.read_text())["version"] == 1


def test_existing_sqlite_data_is_imported_without_modifying_source(tmp_path):
    db_path = tmp_path / "tinytools.db"
    json_path = tmp_path / "tinytools.json"
    connection = sqlite3.connect(db_path)
    connection.executescript(
        """
        CREATE TABLE tools (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL, category TEXT NOT NULL, icon TEXT NOT NULL,
          route TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
        CREATE TABLE favorites (id INTEGER PRIMARY KEY AUTOINCREMENT, browser_user_id TEXT NOT NULL,
          tool_id INTEGER NOT NULL REFERENCES tools(id), created_at TEXT NOT NULL,
          UNIQUE(browser_user_id, tool_id));
        CREATE TABLE usage_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, tool_name TEXT NOT NULL,
          used_at TEXT NOT NULL);
        CREATE TABLE feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, message TEXT NOT NULL,
          rating INTEGER NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE admin_settings (id INTEGER PRIMARY KEY AUTOINCREMENT, setting_name TEXT NOT NULL UNIQUE,
          setting_value TEXT NOT NULL);
        PRAGMA user_version=1;
        INSERT INTO tools VALUES (1, 'Word Counter', 'Original record', 'Text Tools', '📝',
          '/tools/word-counter', '2025-01-01T00:00:00+00:00');
        INSERT INTO usage_logs VALUES (1, 'Word Counter', '2025-01-02T00:00:00+00:00');
        INSERT INTO feedback VALUES (1, 'Keep this', 4, '2025-01-03T00:00:00+00:00');
        """
    )
    connection.commit()
    connection.close()

    settings = Settings(
        environment="test",
        secret_key="test-signing-key",
        admin_secret="",
        data_path=json_path,
        cors_origins=(),
        allowed_hosts=(),
    )
    app = create_app(settings)
    with TestClient(app) as test_client:
        tools = test_client.get("/api/tools").json()["tools"]
        word_counter = next(tool for tool in tools if tool["name"] == "Word Counter")
        assert word_counter["id"] == 1
        assert word_counter["description"] == "Original record"
        imported = app.state.store.snapshot()
        assert imported["usage_logs"][0]["tool_name"] == "Word Counter"
        assert imported["feedback"][0]["message"] == "Keep this"
        assert len(tools) == 18
    assert db_path.is_file()
    source = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    assert source.execute("SELECT COUNT(*) FROM tools").fetchone()[0] == 1
    assert source.execute("SELECT COUNT(*) FROM usage_logs").fetchone()[0] == 1
    source.close()
    assert json.loads(json_path.read_text())["feedback"][0]["message"] == "Keep this"


def test_json_store_persists_crud_and_rejects_corrupted_data(tmp_path):
    data_path = tmp_path / "store.json"
    store = JsonStore(data_path)
    tool = store.get_tool_by_name("Word Counter")
    assert tool is not None
    assert store.add_favorite("12345678-1234-5678-1234-567812345678", tool["id"])
    assert store.add_favorite("12345678-1234-5678-1234-567812345678", tool["id"])
    assert store.log_usage("Word Counter")
    store.add_feedback("Saved feedback", 5)

    reopened = JsonStore(data_path)
    snapshot = reopened.snapshot()
    assert len(snapshot["favorites"]) == 1
    assert len(snapshot["usage_logs"]) == 1
    assert snapshot["feedback"][0]["message"] == "Saved feedback"
    assert data_path.stat().st_mode & 0o777 == 0o600

    snapshot["tools"] = [row for row in snapshot["tools"] if row["name"] != "Task Planner"]
    data_path.write_text(json.dumps(snapshot), encoding="utf-8")
    reseeded = JsonStore(data_path)
    assert len(reseeded.list_tools()) == 18

    data_path.write_text("{invalid json", encoding="utf-8")
    with pytest.raises(JsonStoreError, match="Unable to read JSON data file"):
        JsonStore(data_path)


@pytest.mark.parametrize("path", ["/", "/tools", "/about", "/contact"])
def test_html_pages_render_with_static_assets(client, path):
    response = client.get(path)
    assert response.status_code == 200
    assert b"tinytools-mark.svg" in response.content


def test_all_tool_routes_and_static_files_render(client):
    for tool in TOOLS:
        response = client.get(tool[5])
        assert response.status_code == 200, tool[5]
    for path in ("/static/images/favicon.svg", "/static/images/tinytools-mark.svg"):
        response = client.get(path)
        assert response.status_code == 200
        assert b"<svg" in response.content
    assert client.get("/tools/unknown").status_code == 404
    assert client.get("/instance/tinytools.db").status_code == 404
    assert client.get("/.env").status_code == 404
    assert client.get("/api/unknown").json() == {"error": "Endpoint not found."}


def test_api_tool_catalog_categories_and_search(client):
    assert len(client.get("/api/tools").json()["tools"]) == 18
    assert len(client.get("/api/tools", params={"category": "Math Tools"}).json()["tools"]) == 2
    assert len(client.get("/api/tools/categories").json()["categories"]) == 6
    names = {tool["name"] for tool in client.get("/api/tools/search", params={"q": "base64"}).json()["tools"]}
    assert names == {"Base64 Encoder", "Base64 Decoder"}
    assert len(client.get(
        "/api/tools/search",
        params={"q": "image", "category": "Image Tools"},
    ).json()["tools"]) == 3
    assert client.get("/api/tools/search", params={"q": "x" * 101}).status_code == 422


def test_favorites_crud_and_validation(client):
    browser_id = "12345678-1234-5678-1234-567812345678"
    tool_id = client.get("/api/tools").json()["tools"][0]["id"]
    assert client.get("/api/favorites").status_code == 422
    payload = {"browser_user_id": browser_id, "tool_id": tool_id}
    assert client.post("/api/favorites", json=payload).status_code == 201
    assert client.post("/api/favorites", json=payload).status_code == 201
    favorites = client.get("/api/favorites", params={"browser_user_id": browser_id}).json()["favorites"]
    assert len(favorites) == 1
    assert client.request("DELETE", "/api/favorites", json=payload).status_code == 200
    assert client.post("/api/favorites", json={**payload, "tool_id": 999999}).status_code == 404
    assert client.post("/api/favorites", json={**payload, "tool_id": True}).status_code == 422
    assert client.get("/api/favorites", params={"browser_user_id": "not-a-uuid"}).status_code == 400


def test_usage_feedback_and_admin_statistics(client):
    assert client.post("/api/usage", json={"tool_name": "Word Counter"}).status_code == 200
    assert client.post("/api/usage", json={"tool_name": "missing"}).status_code == 404
    assert client.post("/api/usage", json={"tool_name": " "}).status_code == 422
    assert client.get("/api/statistics").status_code == 404
    assert client.post("/api/feedback", json={"message": "Nice tools", "rating": 5}).status_code == 201
    assert client.post("/api/feedback", json={"message": "bad", "rating": 6}).status_code == 422
    assert client.post("/api/feedback", json={"message": " "}).status_code == 422
    assert client.post("/contact", json={"message": "Contact endpoint", "rating": 4}).status_code == 201

    login_page = client.get("/admin")
    token = re.search(rb'name="csrf_token" value="([^"]+)"', login_page.content).group(1).decode()
    assert client.post("/admin", data={"secret": "wrong", "csrf_token": token}).status_code == 401
    token = re.search(rb'name="csrf_token" value="([^"]+)"', client.get("/admin").content).group(1).decode()
    assert client.post(
        "/admin",
        data={"secret": "test-admin-secret", "csrf_token": token},
        follow_redirects=False,
    ).status_code == 303
    stats = client.get("/api/statistics")
    assert stats.status_code == 200
    assert stats.json()["total_usage"] == 1
    assert stats.json()["popular_tools"][0]["tool_name"] == "Word Counter"
    dashboard = client.get("/admin/dashboard")
    assert dashboard.status_code == 200
    assert b"Tool management" in dashboard.content
    csrf_token = re.search(rb'name="csrf_token" value="([^"]+)"', dashboard.content).group(1).decode()
    tool_id = client.get("/api/tools").json()["tools"][0]["id"]
    update = client.post(
        "/admin/tools/update",
        json={"id": tool_id, "name": "Edited Tool", "description": "Updated description"},
        headers={"X-CSRF-Token": csrf_token},
    )
    assert update.status_code == 200
    assert client.post(
        "/admin/logout",
        data={"csrf_token": csrf_token},
        follow_redirects=False,
    ).status_code == 303
    assert client.get("/admin/dashboard", follow_redirects=False).status_code == 303

    feedback = client.app.state.store.snapshot()["feedback"]
    assert any(item["message"] == "Nice tools" for item in feedback)
    assert all(1 <= item["rating"] <= 5 for item in feedback)


def test_admin_is_disabled_without_secret(tmp_path):
    app = create_app(Settings(
        environment="test",
        secret_key="test-secret",
        admin_secret="",
        data_path=tmp_path / "no-admin.json",
        cors_origins=(),
        allowed_hosts=(),
    ))
    with TestClient(app) as client:
        assert client.get("/admin").status_code == 404
        assert client.get("/api/statistics").status_code == 404
    app.state.store = None


def test_admin_mutations_require_csrf(client):
    page = client.get("/admin")
    token = re.search(rb'name="csrf_token" value="([^"]+)"', page.content).group(1).decode()
    client.post("/admin", data={"secret": "test-admin-secret", "csrf_token": token})
    tool_id = client.get("/api/tools").json()["tools"][0]["id"]
    response = client.post(
        "/admin/tools/update",
        json={"id": tool_id, "name": "Edit", "description": "Description"},
    )
    assert response.status_code == 400


def test_image_info_resize_compression_and_formats(client):
    raw = image_bytes()
    info = client.post("/api/images/info", files={"image": ("source.png", raw, "image/png")})
    assert info.status_code == 200
    assert (info.json()["width"], info.json()["height"], info.json()["format"]) == (24, 16, "PNG")

    resized = client.post(
        "/api/images/resize",
        data={"width": "12", "height": "8"},
        files={"image": ("source.png", raw, "image/png")},
    )
    assert resized.status_code == 200
    with Image.open(io.BytesIO(resized.content)) as result:
        assert result.size == (12, 8)
    assert int(resized.headers["X-Original-Size"]) == len(raw)
    assert int(resized.headers["X-Processed-Size"]) == len(resized.content)

    compressed = client.post(
        "/api/images/compress",
        data={"quality": "60"},
        files={"image": ("source.png", raw, "image/png")},
    )
    with Image.open(io.BytesIO(compressed.content)) as result:
        assert result.format == "WEBP"

    for image_format in ("JPEG", "WEBP"):
        image_response = client.post(
            "/api/images/compress",
            data={"quality": "70"},
            files={"image": ("source", image_bytes(image_format), "application/octet-stream")},
        )
        assert image_response.status_code == 200
        with Image.open(io.BytesIO(image_response.content)) as result:
            assert result.format == image_format


def test_image_upload_errors_limits_and_transparency(client):
    assert client.post("/api/images/info").status_code == 400
    assert client.post(
        "/api/images/info", files={"image": ("bad.png", b"not an image", "image/png")}
    ).status_code == 400
    assert client.post(
        "/api/images/info",
        files={"image": ("fake.bmp", image_bytes("BMP"), "image/bmp")},
    ).status_code == 400
    assert client.post(
        "/api/images/info",
        files={"image": ("large.png", b"x" * (10 * 1024 * 1024 + 1), "image/png")},
    ).status_code == 413
    assert client.post(
        "/api/images/resize",
        data={"width": "0", "height": "9"},
        files={"image": ("source.png", image_bytes(), "image/png")},
    ).status_code == 400
    assert client.post(
        "/api/images/compress",
        data={"quality": "101"},
        files={"image": ("source.png", image_bytes(), "image/png")},
    ).status_code == 400

    transparent = io.BytesIO()
    Image.new("RGBA", (16, 16), (20, 100, 220, 80)).save(transparent, format="PNG")
    response = client.post(
        "/api/images/compress",
        data={"quality": "60"},
        files={"image": ("transparent.png", transparent.getvalue(), "image/png")},
    )
    with Image.open(io.BytesIO(response.content)) as result:
        assert result.format == "WEBP"
        assert result.convert("RGBA").getpixel((0, 0))[3] == 80


def test_health_headers_cors_and_docs(client):
    response = client.get("/healthz")
    assert response.status_code == 200
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert "frame-ancestors 'none'" in response.headers["Content-Security-Policy"]
    assert client.get("/docs").status_code == 200
    assert client.get("/redoc").status_code == 200
    assert client.get("/openapi.json").status_code == 200
    assert client.get("/api/tools", headers={"Origin": "https://not-allowed.test"}).headers.get("access-control-allow-origin") is None


def test_cors_allows_only_configured_origins(tmp_path):
    app = create_app(Settings(
        environment="test",
        secret_key="test-signing-key",
        admin_secret="",
        data_path=tmp_path / "cors.json",
        cors_origins=("https://allowed.example",),
        allowed_hosts=(),
    ))
    with TestClient(app) as client:
        allowed = client.get("/api/tools", headers={"Origin": "https://allowed.example"})
        denied = client.get("/api/tools", headers={"Origin": "https://other.example"})
        assert allowed.headers["access-control-allow-origin"] == "https://allowed.example"
        assert denied.headers.get("access-control-allow-origin") is None
    app.state.store = None


def test_environment_settings_require_production_secrets_and_json_path(tmp_path):
    with pytest.raises(RuntimeError, match="SECRET_KEY"):
        Settings.from_env({
            "APP_ENV": "production",
            "SECRET_KEY": "",
            "JSON_DATA_PATH": str(tmp_path / "production.json"),
        })
    with pytest.raises(RuntimeError, match="JSON_DATA_PATH"):
        Settings.from_env({
            "APP_ENV": "production",
            "SECRET_KEY": "s" * 40,
            "JSON_DATA_PATH": "",
        })
    with pytest.raises(RuntimeError, match="absolute path"):
        Settings.from_env({
            "APP_ENV": "production",
            "SECRET_KEY": "s" * 40,
            "JSON_DATA_PATH": "relative.json",
        })
    with pytest.raises(RuntimeError, match="ALLOWED_HOSTS"):
        Settings.from_env({
            "APP_ENV": "production",
            "SECRET_KEY": "s" * 40,
            "JSON_DATA_PATH": str(tmp_path / "production.json"),
        })
    with pytest.raises(RuntimeError, match="wildcards"):
        Settings.from_env({
            "APP_ENV": "test",
            "CORS_ORIGINS": "*",
        })
    with pytest.raises(RuntimeError, match="static directory"):
        Settings.from_env({
            "APP_ENV": "test",
            "JSON_DATA_PATH": str(Path(__file__).resolve().parents[1] / "static" / "data.json"),
        })
    with pytest.raises(RuntimeError, match=r"\.json file"):
        Settings.from_env({
            "APP_ENV": "test",
            "JSON_DATA_PATH": str(tmp_path / "not-json.db"),
        })
