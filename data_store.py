import copy
import json
import logging
import os
import sqlite3
import tempfile
import threading
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote


logger = logging.getLogger("tinytools")

TOOLS = [
    ("word-counter", "Word Counter", "Count words, characters, sentences and reading time.", "Text Tools", "📝", "/tools/word-counter"),
    ("character-counter", "Character Counter", "Count characters with or without spaces.", "Text Tools", "🔢", "/tools/character-counter"),
    ("case-converter", "Uppercase & Lowercase", "Switch text between upper, lower and title case.", "Text Tools", "Aa", "/tools/case-converter"),
    ("duplicate-line-remover", "Duplicate Line Remover", "Remove repeated lines while preserving their order.", "Text Tools", "☷", "/tools/duplicate-line-remover"),
    ("text-cleaner", "Text Cleaner", "Remove non-printing characters and tidy pasted text.", "Text Tools", "🧹", "/tools/text-cleaner"),
    ("extra-spaces", "Remove Extra Spaces", "Normalize whitespace and trim every line.", "Text Tools", "↔", "/tools/extra-spaces"),
    ("image-resizer", "Image Resizer", "Resize JPG, PNG and WebP images in your browser session.", "Image Tools", "▧", "/tools/image-resizer"),
    ("image-compressor", "Image Compressor", "Compress images and compare the resulting file size.", "Image Tools", "◩", "/tools/image-compressor"),
    ("image-info", "Image Format Information", "Inspect an image's format, dimensions and file size.", "Image Tools", "ⓘ", "/tools/image-info"),
    ("json-formatter", "JSON Formatter & Validator", "Validate JSON and format it with readable indentation.", "Developer Tools", "{ }", "/tools/json-formatter"),
    ("base64-encoder", "Base64 Encoder", "Encode plain text into Base64.", "Developer Tools", "64", "/tools/base64-encoder"),
    ("base64-decoder", "Base64 Decoder", "Decode Base64 into readable UTF-8 text.", "Developer Tools", "↧", "/tools/base64-decoder"),
    ("pomodoro-timer", "Pomodoro Timer", "Focus in timed sessions with custom work and break lengths.", "Productivity Tools", "◷", "/tools/pomodoro-timer"),
    ("task-planner", "Task Planner", "Plan, edit and track tasks saved on this device.", "Productivity Tools", "✓", "/tools/task-planner"),
    ("percentage-calculator", "Percentage Calculator", "Calculate a percentage of a value or percentage change.", "Math Tools", "%", "/tools/percentage-calculator"),
    ("unit-converter", "Unit Converter", "Convert common length, weight and temperature units.", "Math Tools", "⇄", "/tools/unit-converter"),
    ("colour-palette", "Colour Palette Generator", "Create and copy a fresh five-colour palette.", "Design Tools", "◉", "/tools/colour-palette"),
    ("css-gradient", "CSS Gradient Generator", "Design a live gradient and copy its CSS.", "Design Tools", "◒", "/tools/css-gradient"),
]


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _empty_document():
    return {
        "version": 1,
        "tools": [],
        "favorites": [],
        "usage_logs": [],
        "feedback": [],
        "admin_settings": [],
        "next_ids": {"tools": 1, "favorites": 1, "usage_logs": 1, "feedback": 1, "admin_settings": 1},
    }


class JsonStoreError(RuntimeError):
    """Raised when the JSON persistence file cannot be safely read or written."""


class JsonStore:
    """Small, single-process JSON store; run the app with one worker."""

    def __init__(self, path: Path | str, legacy_sqlite_path: Path | str | None = None):
        self.path = Path(path).expanduser().resolve()
        self.legacy_sqlite_path = (
            Path(legacy_sqlite_path).expanduser().resolve()
            if legacy_sqlite_path is not None
            else self.path.with_name("tinytools.db")
        )
        self._lock = threading.RLock()
        self._data = _empty_document()
        self.initialize()

    def initialize(self):
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            if self.path.exists():
                self._data = self._read_document()
                old_tool_count = len(self._data["tools"])
                self._seed_tools(self._data)
                if len(self._data["tools"]) != old_tool_count:
                    self._write_document(self._data)
            elif self.legacy_sqlite_path.is_file():
                self._data = self._import_legacy_sqlite()
                self._seed_tools(self._data)
                self._write_document(self._data)
                logger.info("Imported legacy SQLite records into JSON data file %s", self.path.name)
            else:
                self._data = _empty_document()
                self._seed_tools(self._data)
                self._write_document(self._data)

    def _read_document(self):
        try:
            with self.path.open("r", encoding="utf-8") as file:
                data = json.load(file)
        except (OSError, json.JSONDecodeError) as error:
            raise JsonStoreError(f"Unable to read JSON data file {self.path}: {error}") from error
        if not isinstance(data, dict) or data.get("version") != 1:
            raise JsonStoreError("JSON data file has an unsupported or invalid format.")
        expected = ("tools", "favorites", "usage_logs", "feedback", "admin_settings", "next_ids")
        if any(not isinstance(data.get(key), list) for key in expected[:-1]) or not isinstance(data.get("next_ids"), dict):
            raise JsonStoreError("JSON data file is missing required collection data.")
        required_fields = {
            "tools": {"id", "name", "description", "category", "icon", "route", "created_at"},
            "favorites": {"id", "browser_user_id", "tool_id", "created_at"},
            "usage_logs": {"id", "tool_name", "used_at"},
            "feedback": {"id", "message", "rating", "created_at"},
            "admin_settings": {"id", "setting_name", "setting_value"},
        }
        string_fields = {
            "tools": {"name", "description", "category", "icon", "route", "created_at"},
            "favorites": {"browser_user_id", "created_at"},
            "usage_logs": {"tool_name", "used_at"},
            "feedback": {"message", "created_at"},
            "admin_settings": {"setting_name", "setting_value"},
        }
        for collection in expected[:-1]:
            if any(
                not isinstance(row, dict)
                or not required_fields[collection].issubset(row)
                or not isinstance(row.get("id"), int)
                or isinstance(row.get("id"), bool)
                or row["id"] < 1
                or any(not isinstance(row.get(field), str) for field in string_fields[collection])
                for row in data[collection]
            ):
                raise JsonStoreError(f"JSON data file contains an invalid {collection} record.")
        if any(
            not isinstance(row.get("tool_id"), int) or isinstance(row.get("tool_id"), bool)
            for row in data["favorites"]
        ) or any(
            not isinstance(row.get("rating"), int)
            or isinstance(row.get("rating"), bool)
            or not 1 <= row["rating"] <= 5
            for row in data["feedback"]
        ):
            raise JsonStoreError("JSON data file contains invalid numeric record values.")
        if any(
            not isinstance(data["next_ids"].get(collection), int)
            or data["next_ids"][collection] < 1
            for collection in expected[:-1]
        ):
            raise JsonStoreError("JSON data file contains invalid record counters.")
        return data

    def _write_document(self, data):
        temp_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=self.path.parent,
                prefix=f".{self.path.name}.",
                suffix=".tmp",
                delete=False,
            ) as file:
                temp_path = Path(file.name)
                os.chmod(temp_path, 0o600)
                json.dump(data, file, ensure_ascii=False, indent=2)
                file.write("\n")
                file.flush()
                os.fsync(file.fileno())
            os.replace(temp_path, self.path)
            os.chmod(self.path, 0o600)
        except OSError as error:
            if temp_path is not None:
                try:
                    temp_path.unlink(missing_ok=True)
                except OSError:
                    logger.exception("Could not clean up temporary JSON data file")
            raise JsonStoreError(f"Unable to write JSON data file {self.path}: {error}") from error

    def _mutate(self, callback):
        with self._lock:
            updated = copy.deepcopy(self._data)
            result = callback(updated)
            self._write_document(updated)
            self._data = updated
            return copy.deepcopy(result)

    def _seed_tools(self, data):
        existing_routes = {tool.get("route") for tool in data["tools"]}
        for _slug, name, description, category, icon, route in TOOLS:
            if route in existing_routes:
                continue
            next_id = data["next_ids"].get("tools", 1)
            data["tools"].append({
                "id": next_id,
                "name": name,
                "description": description,
                "category": category,
                "icon": icon,
                "route": route,
                "created_at": utc_now(),
            })
            data["next_ids"]["tools"] = next_id + 1
            existing_routes.add(route)
        self._refresh_next_ids(data)

    @staticmethod
    def _refresh_next_ids(data):
        for collection in ("tools", "favorites", "usage_logs", "feedback", "admin_settings"):
            maximum = max((row.get("id", 0) for row in data[collection]), default=0)
            data["next_ids"][collection] = max(data["next_ids"].get(collection, 1), maximum + 1)

    def _import_legacy_sqlite(self):
        source = None
        try:
            quoted_path = quote(self.legacy_sqlite_path.as_posix(), safe="/:")
            source = sqlite3.connect(f"file:{quoted_path}?mode=ro", uri=True)
            source.row_factory = sqlite3.Row
            data = _empty_document()
            expected_tables = ("tools", "favorites", "usage_logs", "feedback", "admin_settings")
            available = {
                row["name"]
                for row in source.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
            }
            for table in expected_tables:
                if table not in available:
                    continue
                data[table] = [dict(row) for row in source.execute(f'SELECT * FROM "{table}" ORDER BY id')]
        except (sqlite3.Error, OSError) as error:
            raise JsonStoreError(f"Unable to import legacy SQLite data: {error}") from error
        finally:
            if source is not None:
                source.close()
        self._refresh_next_ids(data)
        return data

    def health_check(self):
        with self._lock:
            self._read_document()
        return True

    def list_tools(self, category=""):
        with self._lock:
            tools = self._data["tools"]
            if category:
                tools = [tool for tool in tools if tool["category"] == category]
            return copy.deepcopy(sorted(tools, key=lambda tool: (tool["category"], tool["name"])))

    def search_tools(self, query="", category=""):
        query = query.casefold()
        with self._lock:
            matches = [
                tool for tool in self._data["tools"]
                if (not category or tool["category"] == category)
                and (
                    not query
                    or query in tool["name"].casefold()
                    or query in tool["description"].casefold()
                    or query in tool["category"].casefold()
                )
            ]
            return copy.deepcopy(sorted(matches, key=lambda tool: tool["name"])[:100])

    def categories(self):
        with self._lock:
            counts = Counter(tool["category"] for tool in self._data["tools"])
            return [{"category": key, "tool_count": counts[key]} for key in sorted(counts)]

    def get_tool_by_route(self, route):
        with self._lock:
            for tool in self._data["tools"]:
                if tool["route"] == route:
                    return copy.deepcopy(tool)
        return None

    def get_tool_by_id(self, tool_id):
        with self._lock:
            for tool in self._data["tools"]:
                if tool["id"] == tool_id:
                    return copy.deepcopy(tool)
        return None

    def get_tool_by_name(self, name):
        with self._lock:
            for tool in self._data["tools"]:
                if tool["name"] == name:
                    return copy.deepcopy(tool)
        return None

    def favorites_for(self, browser_user_id):
        with self._lock:
            tools_by_id = {tool["id"]: tool for tool in self._data["tools"]}
            favorites = [
                (favorite, tools_by_id.get(favorite["tool_id"]))
                for favorite in self._data["favorites"]
                if favorite["browser_user_id"] == browser_user_id
            ]
            favorites.sort(key=lambda pair: pair[0]["created_at"], reverse=True)
            return [copy.deepcopy(tool) for _favorite, tool in favorites if tool is not None]

    def add_favorite(self, browser_user_id, tool_id):
        def add(data):
            if not any(tool["id"] == tool_id for tool in data["tools"]):
                return False
            if any(
                row["browser_user_id"] == browser_user_id and row["tool_id"] == tool_id
                for row in data["favorites"]
            ):
                return True
            next_id = data["next_ids"]["favorites"]
            data["favorites"].append({
                "id": next_id,
                "browser_user_id": browser_user_id,
                "tool_id": tool_id,
                "created_at": utc_now(),
            })
            data["next_ids"]["favorites"] = next_id + 1
            return True

        return self._mutate(add)

    def remove_favorite(self, browser_user_id, tool_id):
        def remove(data):
            data["favorites"] = [
                row for row in data["favorites"]
                if not (row["browser_user_id"] == browser_user_id and row["tool_id"] == tool_id)
            ]
            return True

        return self._mutate(remove)

    def log_usage(self, tool_name):
        def add(data):
            if not any(tool["name"] == tool_name for tool in data["tools"]):
                return False
            next_id = data["next_ids"]["usage_logs"]
            data["usage_logs"].append({
                "id": next_id,
                "tool_name": tool_name,
                "used_at": utc_now(),
            })
            data["next_ids"]["usage_logs"] = next_id + 1
            return True

        return self._mutate(add)

    def add_feedback(self, message, rating):
        def add(data):
            next_id = data["next_ids"]["feedback"]
            data["feedback"].append({
                "id": next_id,
                "message": message,
                "rating": rating,
                "created_at": utc_now(),
            })
            data["next_ids"]["feedback"] = next_id + 1
            return True

        return self._mutate(add)

    def statistics(self):
        with self._lock:
            usage = Counter(row["tool_name"] for row in self._data["usage_logs"])
            popular = sorted(usage.items(), key=lambda item: (-item[1], item[0]))[:5]
            return {
                "total_usage": len(self._data["usage_logs"]),
                "popular_tools": [{"tool_name": name, "uses": count} for name, count in popular],
            }

    def admin_dashboard_data(self):
        with self._lock:
            usage = Counter(row["tool_name"] for row in self._data["usage_logs"])
            popular = sorted(usage.items(), key=lambda item: (-item[1], item[0]))[:10]
            feedback = sorted(self._data["feedback"], key=lambda row: row["id"], reverse=True)[:10]
            tools = sorted(self._data["tools"], key=lambda tool: (tool["category"], tool["name"]))
            return {
                "total_usage": len(self._data["usage_logs"]),
                "popular": [{"tool_name": name, "uses": count} for name, count in popular],
                "recent_feedback": copy.deepcopy(feedback),
                "tools": copy.deepcopy(tools),
            }

    def update_tool(self, tool_id, name, description):
        def update(data):
            if any(tool["id"] != tool_id and tool["name"] == name for tool in data["tools"]):
                return "duplicate"
            for tool in data["tools"]:
                if tool["id"] == tool_id:
                    tool["name"] = name
                    tool["description"] = description
                    return "updated"
            return "missing"

        return self._mutate(update)

    def snapshot(self):
        with self._lock:
            return copy.deepcopy(self._data)
