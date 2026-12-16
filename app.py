"""Compatibility import for deployments that historically used ``app:app``."""

from main import app, create_app

__all__ = ["app", "create_app"]
