"""Create the ORM schema without replacing existing TinyTools tables.

Revision ID: 0001_existing_sqlite_baseline
Revises:
"""
from datetime import datetime, timezone

from alembic import op
from sqlalchemy import inspect
from sqlalchemy.dialects.sqlite import insert

from database import TOOLS
from models import Base, Tool


revision = "0001_existing_sqlite_baseline"
down_revision = None
branch_labels = None
depends_on = None


LEGACY_COLUMNS = {
    "tools": {"id", "name", "description", "category", "icon", "route", "created_at"},
    "favorites": {"id", "browser_user_id", "tool_id", "created_at"},
    "usage_logs": {"id", "tool_name", "used_at"},
    "feedback": {"id", "message", "rating", "created_at"},
    "admin_settings": {"id", "setting_name", "setting_value"},
}


def upgrade():
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_tables = set(inspector.get_table_names())
    for table_name, required_columns in LEGACY_COLUMNS.items():
        if table_name in existing_tables:
            found = {column["name"] for column in inspector.get_columns(table_name)}
            missing = required_columns - found
            if missing:
                raise RuntimeError(
                    f"Existing {table_name} table is missing required columns: {', '.join(sorted(missing))}. "
                    "No existing data was modified."
                )

    Base.metadata.create_all(bind=bind, checkfirst=True)
    for table in Base.metadata.sorted_tables:
        for index in table.indexes:
            index.create(bind=bind, checkfirst=True)

    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    seed_rows = [
        {
            "name": name,
            "description": description,
            "category": category,
            "icon": icon,
            "route": route,
            "created_at": now,
        }
        for _slug, name, description, category, icon, route in TOOLS
    ]
    op.get_bind().execute(
        insert(Tool.__table__).values(seed_rows).on_conflict_do_nothing()
    )


def downgrade():
    raise RuntimeError(
        "The baseline migration is intentionally irreversible to protect existing SQLite data. "
        "Restore a verified database backup to roll back."
    )
