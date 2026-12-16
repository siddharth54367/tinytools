from datetime import datetime, timezone

from sqlalchemy import create_engine, event, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from models import Tool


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


def create_engine_for_url(database_url: str) -> Engine:
    connect_args = {"check_same_thread": False, "timeout": 10} if database_url.startswith("sqlite") else {}
    engine = create_engine(database_url, connect_args=connect_args, pool_pre_ping=True)
    if database_url.startswith("sqlite"):
        @event.listens_for(engine, "connect")
        def set_sqlite_pragmas(connection, _record):
            cursor = connection.cursor()
            cursor.execute("PRAGMA foreign_keys = ON")
            cursor.execute("PRAGMA busy_timeout = 10000")
            cursor.close()
    return engine


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def seed_tools(db: Session) -> None:
    existing_routes = set(db.scalars(select(Tool.route)).all())
    for _slug, name, description, category, icon, route in TOOLS:
        if route not in existing_routes:
            db.add(Tool(
                name=name,
                description=description,
                category=category,
                icon=icon,
                route=route,
                created_at=utc_now(),
            ))
    db.commit()
