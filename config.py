import os
import secrets
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv


PROJECT_ROOT = Path(__file__).resolve().parent
load_dotenv(PROJECT_ROOT / ".env")


@dataclass(frozen=True)
class Settings:
    environment: str
    secret_key: str
    admin_secret: str
    database_url: str
    cors_origins: tuple[str, ...]
    allowed_hosts: tuple[str, ...]
    max_upload_bytes: int = 10 * 1024 * 1024
    max_request_bytes: int = 11 * 1024 * 1024

    @classmethod
    def from_env(cls, overrides=None):
        values = dict(os.environ)
        if overrides:
            values.update(overrides)
        environment = values.get("APP_ENV", "development").strip().lower()
        if environment not in {"development", "production", "test"}:
            raise RuntimeError("APP_ENV must be development, production, or test.")

        secret_key = values.get("SECRET_KEY", "").strip()
        if secret_key.startswith("replace-with-"):
            secret_key = ""
        if environment == "production" and len(secret_key) < 32:
            raise RuntimeError("Set a unique SECRET_KEY of at least 32 characters for production.")
        if not secret_key:
            secret_key = secrets.token_urlsafe(48)

        admin_secret = values.get("ADMIN_SECRET", "").strip()
        if admin_secret.startswith("replace-with-"):
            admin_secret = ""
        if admin_secret and len(admin_secret) < 32 and environment != "test":
            raise RuntimeError("Set ADMIN_SECRET to at least 32 characters or leave it unset.")

        database_url = values.get("DATABASE_URL", "").strip()
        database_path = values.get("DATABASE_PATH", "").strip()
        if not database_url:
            if database_path:
                path = Path(database_path)
                if environment == "production" and not path.is_absolute():
                    raise RuntimeError("DATABASE_PATH must be an absolute path on persistent storage.")
                if not path.is_absolute():
                    path = PROJECT_ROOT / path
                database_url = f"sqlite:///{path.as_posix()}"
            else:
                if environment == "production":
                    raise RuntimeError(
                        "Set DATABASE_PATH to a SQLite file on your host's persistent disk."
                    )
                database_url = f"sqlite:///{(PROJECT_ROOT / 'instance' / 'tinytools.db').as_posix()}"

        if not database_url.startswith("sqlite:///"):
            raise RuntimeError("This application currently supports SQLite database URLs only.")
        if environment == "production":
            sqlite_path = database_url.removeprefix("sqlite:///")
            if not sqlite_path.startswith("/") or sqlite_path == ":memory:":
                raise RuntimeError("Production SQLite must use an absolute DATABASE_PATH on persistent storage.")

        origins = tuple(
            origin.strip().rstrip("/")
            for origin in values.get("CORS_ORIGINS", "").split(",")
            if origin.strip()
        )
        for origin in origins:
            parsed_origin = urlsplit(origin)
            if (
                origin == "*"
                or parsed_origin.scheme not in {"http", "https"}
                or not parsed_origin.netloc
                or parsed_origin.path
                or parsed_origin.query
                or parsed_origin.fragment
                or parsed_origin.username
                or parsed_origin.password
            ):
                raise RuntimeError("CORS_ORIGINS must contain exact HTTP(S) origins without paths or wildcards.")
        hosts = tuple(
            host.strip()
            for host in values.get("ALLOWED_HOSTS", "").split(",")
            if host.strip()
        )
        if environment == "production" and not hosts:
            raise RuntimeError("Set ALLOWED_HOSTS to your production hostname(s).")
        if environment == "production" and "*" in hosts:
            raise RuntimeError("ALLOWED_HOSTS cannot use a wildcard in production.")
        return cls(
            environment=environment,
            secret_key=secret_key,
            admin_secret=admin_secret,
            database_url=database_url,
            cors_origins=origins,
            allowed_hosts=hosts,
        )
