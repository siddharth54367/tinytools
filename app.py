"""ASGI application import and local development launcher.

Run locally with ``.venv/bin/python app.py`` after installing requirements.
Production uses the Uvicorn Procfile and ``asgi:app`` entry point.
"""

import os

from main import app, create_app

__all__ = ["app", "create_app"]


if __name__ == "__main__":
    import uvicorn

    environment = os.environ.get("APP_ENV", "development").strip().lower()
    uvicorn.run(
        "app:app",
        host="127.0.0.1" if environment != "production" else "0.0.0.0",
        port=int(os.environ.get("PORT", "8000")),
        reload=environment == "development",
        log_level="info",
    )
