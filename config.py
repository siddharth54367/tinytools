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
    data_path: Path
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

        data_path_value = values.get("JSON_DATA_PATH", "").strip()
        if not data_path_value:
            if environment == "production":
                raise RuntimeError("Set JSON_DATA_PATH to a file on persistent storage in production.")
            data_path = PROJECT_ROOT / "instance" / "tinytools.json"
        else:
            data_path = Path(data_path_value).expanduser()
            if environment == "production" and not data_path.is_absolute():
                raise RuntimeError("JSON_DATA_PATH must be an absolute path on persistent storage.")
            if not data_path.is_absolute():
                data_path = PROJECT_ROOT / data_path
        data_path = data_path.resolve()
        if data_path.suffix.lower() != ".json":
            raise RuntimeError("JSON_DATA_PATH must point to a .json file.")

        static_path = (PROJECT_ROOT / "static").resolve()
        if data_path == static_path or static_path in data_path.parents:
            raise RuntimeError("JSON_DATA_PATH must not be inside the public static directory.")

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
            data_path=data_path,
            cors_origins=origins,
            allowed_hosts=hosts,
        )
