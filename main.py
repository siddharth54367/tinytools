import hmac
import io
import logging
import re
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

from alembic import command
from alembic.config import Config as AlembicConfig
from alembic.script import ScriptDirectory
from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import func, inspect, select, text
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.sessions import SessionMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from config import PROJECT_ROOT, Settings
from database import create_engine_for_url, create_session_factory, utc_now
from models import Feedback, Favorite, Tool, UsageLog
from schemas import FavoriteCreate, FeedbackCreate, ToolUpdate, UsageCreate


ALLOWED_IMAGE_FORMATS = {"JPEG", "PNG", "WEBP"}
MAX_IMAGE_DIMENSION = 6000
SLUG_PATTERN = re.compile(r"^[a-z0-9-]{1,60}$")
logger = logging.getLogger("tinytools")
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)


class _RequestBodyTooLarge(Exception):
    pass


class RequestSizeLimitMiddleware:
    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers", ()))
        content_length = headers.get(b"content-length", b"")
        if content_length.isdigit() and int(content_length) > self.max_bytes:
            await _json_error("The request exceeds the 10 MB limit.", 413)(scope, receive, send)
            return

        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise _RequestBodyTooLarge
            return message

        try:
            await self.app(scope, limited_receive, send)
        except _RequestBodyTooLarge:
            await _json_error("The request exceeds the 10 MB limit.", 413)(scope, receive, send)


def _migration_config(database_url: str) -> AlembicConfig:
    config = AlembicConfig(str(PROJECT_ROOT / "alembic.ini"))
    config.attributes["database_url"] = database_url
    return config


def _run_migrations(database_url: str) -> None:
    command.upgrade(_migration_config(database_url), "head")


def _tool_dict(tool: Tool) -> dict:
    return {
        "id": tool.id,
        "name": tool.name,
        "description": tool.description,
        "category": tool.category,
        "icon": tool.icon,
        "route": tool.route,
    }


def _json_error(message: str, status_code: int) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status_code)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    engine = create_engine_for_url(settings.database_url)
    session_factory = create_session_factory(engine)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        Path(settings.database_url.removeprefix("sqlite:///")).parent.mkdir(parents=True, exist_ok=True)
        if settings.environment != "production":
            _run_migrations(settings.database_url)
        else:
            with engine.connect() as connection:
                connection.execute(text("SELECT 1"))
                if not inspect(connection).has_table("alembic_version"):
                    raise RuntimeError("Run `alembic upgrade head` before starting the production server.")
                revision = connection.execute(
                    text("SELECT version_num FROM alembic_version LIMIT 1")
                ).scalar_one_or_none()
                if revision is None:
                    raise RuntimeError("Database migrations are incomplete; run `alembic upgrade head`.")
                current_head = ScriptDirectory.from_config(
                    _migration_config(settings.database_url)
                ).get_current_head()
                if revision != current_head:
                    raise RuntimeError("Database schema is outdated; run `alembic upgrade head`.")
        yield
        engine.dispose()

    app = FastAPI(
        title="TinyTools Pro API",
        description="A free collection of privacy-conscious everyday tools.",
        version="1.0.0",
        lifespan=lifespan,
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
    )
    app.state.settings = settings
    app.state.engine = engine
    app.state.session_factory = session_factory
    app.add_middleware(RequestSizeLimitMiddleware, max_bytes=settings.max_request_bytes)
    app.add_middleware(
        SessionMiddleware,
        secret_key=settings.secret_key,
        session_cookie="tinytools_session",
        max_age=12 * 60 * 60,
        same_site="lax",
        https_only=settings.environment == "production",
    )
    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(settings.cors_origins),
            allow_credentials=True,
            allow_methods=["GET", "POST", "DELETE"],
            allow_headers=["Content-Type", "X-CSRF-Token"],
            expose_headers=["X-Original-Size", "X-Processed-Size"],
        )
    if settings.allowed_hosts:
        app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(settings.allowed_hosts))
    app.mount("/static", StaticFiles(directory=PROJECT_ROOT / "static"), name="static")
    def template_context(request: Request):
        def template_url_for(endpoint: str, **values):
            if endpoint == "static" and "filename" in values:
                values["path"] = values.pop("filename")
            return request.url_for(endpoint, **values)

        return {"url_for": template_url_for, "session": request.session}

    templates = Jinja2Templates(
        directory=PROJECT_ROOT / "templates",
        context_processors=[template_context],
    )

    def get_db():
        db = session_factory()
        try:
            yield db
        finally:
            db.close()

    def require_admin(
        request: Request,
        json_request: bool = True,
        unauthenticated_status: int = 401,
    ):
        if not settings.admin_secret:
            raise HTTPException(status_code=404, detail="Not found.")
        if not request.session.get("is_admin"):
            if json_request:
                raise HTTPException(
                    status_code=unauthenticated_status,
                    detail="Admin session expired. Sign in again.",
                )
            return False
        return True

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        csp = (
            "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; "
            "object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; connect-src 'self'"
        )
        if request.url.path in {"/docs", "/redoc"}:
            csp = csp.replace("script-src 'self'", "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net")
            csp = csp.replace("style-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net")
        response.headers.setdefault("Content-Security-Policy", csp)
        response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        response.headers.setdefault("Cross-Origin-Resource-Policy", "same-origin")
        if request.url.scheme == "https":
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if request.url.path.startswith(("/api/", "/admin")):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.exception_handler(StarletteHTTPException)
    async def http_error_handler(request: Request, exc: StarletteHTTPException):
        detail = exc.detail if isinstance(exc.detail, str) else "Invalid request."
        if request.url.path.startswith("/api/"):
            if exc.status_code == 404:
                detail = "Endpoint not found."
            return _json_error(detail, exc.status_code)
        return Response(detail, status_code=exc.status_code, media_type="text/plain")

    @app.exception_handler(SQLAlchemyError)
    async def database_error_handler(request: Request, exc: SQLAlchemyError):
        logger.error("Database operation failed: %s", type(exc).__name__)
        message = "A database error occurred. Please try again."
        return _json_error(message, 500) if request.url.path.startswith("/api/") else Response(message, status_code=500)

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(request: Request, exc: RequestValidationError):
        issues = [
            {"field": ".".join(str(part) for part in error["loc"]), "message": error["msg"]}
            for error in exc.errors()
        ]
        if request.url.path.startswith("/api/") or request.url.path.startswith("/admin"):
            return JSONResponse({"error": "Invalid request.", "details": issues}, status_code=422)
        return Response("Invalid request.", status_code=422, media_type="text/plain")

    @app.exception_handler(Exception)
    async def internal_error_handler(request: Request, _exc: Exception):
        logger.exception("Unhandled server error for %s %s", request.method, request.url.path)
        message = "An internal server error occurred. Please try again."
        return _json_error(message, 500) if request.url.path.startswith("/api/") else Response(message, status_code=500)

    @app.get("/", name="home", response_class=HTMLResponse)
    async def home(request: Request):
        return templates.TemplateResponse(request=request, name="index.html")

    @app.get("/healthz", name="health_check")
    async def health_check():
        try:
            with engine.connect() as connection:
                connection.execute(text("SELECT 1"))
                version = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
        except SQLAlchemyError:
            logger.exception("Health check database query failed")
            return JSONResponse({"status": "unhealthy"}, status_code=503)
        return {"status": "ok", "schema_version": version}

    @app.get("/tools", name="tools_page", response_class=HTMLResponse)
    async def tools_page(request: Request):
        return templates.TemplateResponse(request=request, name="tools.html")

    @app.get("/tools/{slug}", name="tool_detail", response_class=HTMLResponse)
    async def tool_detail(request: Request, slug: str, db: Session = Depends(get_db)):
        if not SLUG_PATTERN.fullmatch(slug):
            raise HTTPException(status_code=404, detail="Page not found.")
        tool = db.scalar(select(Tool).where(Tool.route == f"/tools/{slug}"))
        if tool is None:
            raise HTTPException(status_code=404, detail="Page not found.")
        return templates.TemplateResponse(
            request=request,
            name="tool_detail.html",
            context={"tool": _tool_dict(tool)},
        )

    @app.get("/about", name="about", response_class=HTMLResponse)
    async def about(request: Request):
        return templates.TemplateResponse(request=request, name="about.html")

    @app.get("/contact", name="contact", response_class=HTMLResponse)
    async def contact_page(request: Request):
        return templates.TemplateResponse(request=request, name="contact.html")

    @app.post("/contact", name="contact_submit")
    async def contact_submit(payload: FeedbackCreate, db: Session = Depends(get_db)):
        db.add(Feedback(message=payload.message, rating=payload.rating, created_at=utc_now()))
        db.commit()
        return JSONResponse({"message": "Thanks for your feedback."}, status_code=201)

    @app.get("/api/tools")
    async def api_tools(category: str = Query(default="", max_length=60), db: Session = Depends(get_db)):
        query = select(Tool)
        if category.strip():
            query = query.where(Tool.category == category.strip()).order_by(Tool.name)
        else:
            query = query.order_by(Tool.category, Tool.name)
        return {"tools": [_tool_dict(tool) for tool in db.scalars(query).all()]}

    @app.get("/api/tools/search")
    async def search_tools(
        q: str = Query(default="", max_length=100),
        category: str = Query(default="", max_length=60),
        db: Session = Depends(get_db),
    ):
        query = select(Tool)
        if q.strip():
            pattern = f"%{q.strip()}%"
            query = query.where(
                Tool.name.ilike(pattern)
                | Tool.description.ilike(pattern)
                | Tool.category.ilike(pattern)
            )
        if category.strip():
            query = query.where(Tool.category == category.strip())
        query = query.order_by(Tool.name).limit(100)
        return {"tools": [_tool_dict(tool) for tool in db.scalars(query).all()]}

    @app.get("/api/tools/categories")
    async def api_categories(db: Session = Depends(get_db)):
        rows = db.execute(
            select(Tool.category, func.count(Tool.id).label("tool_count"))
            .group_by(Tool.category)
            .order_by(Tool.category)
        ).all()
        return {"categories": [{"category": row.category, "tool_count": row.tool_count} for row in rows]}

    @app.get("/api/favorites")
    async def get_favorites(browser_user_id: str = Query(), db: Session = Depends(get_db)):
        from uuid import UUID

        if len(browser_user_id) != 36:
            raise HTTPException(status_code=400, detail="A valid browser_user_id is required.")
        try:
            browser_id = str(UUID(browser_user_id))
        except ValueError:
            raise HTTPException(status_code=400, detail="A valid browser_user_id is required.")
        if browser_id != browser_user_id.lower():
            raise HTTPException(status_code=400, detail="A valid browser_user_id is required.")
        rows = db.scalars(
            select(Tool)
            .join(Favorite, Favorite.tool_id == Tool.id)
            .where(Favorite.browser_user_id == browser_id)
            .order_by(Favorite.created_at.desc())
        ).all()
        return {"favorites": [_tool_dict(tool) for tool in rows]}

    @app.post("/api/favorites", status_code=201)
    async def add_favorite(payload: FavoriteCreate, db: Session = Depends(get_db)):
        tool = db.get(Tool, payload.tool_id)
        if tool is None:
            raise HTTPException(status_code=404, detail="Tool not found.")
        db.execute(
            sqlite_insert(Favorite)
            .values(
                browser_user_id=str(payload.browser_user_id),
                tool_id=payload.tool_id,
                created_at=utc_now(),
            )
            .on_conflict_do_nothing(index_elements=["browser_user_id", "tool_id"])
        )
        db.commit()
        return {"message": "Favorite saved."}

    @app.delete("/api/favorites")
    async def remove_favorite(payload: FavoriteCreate, db: Session = Depends(get_db)):
        favorite = db.scalar(
            select(Favorite).where(
                Favorite.browser_user_id == str(payload.browser_user_id),
                Favorite.tool_id == payload.tool_id,
            )
        )
        if favorite is not None:
            db.delete(favorite)
            db.commit()
        return {"message": "Favorite removed."}

    @app.post("/api/usage")
    async def log_usage(payload: UsageCreate, db: Session = Depends(get_db)):
        tool = db.scalar(select(Tool).where(Tool.name == payload.tool_name))
        if tool is None:
            raise HTTPException(status_code=404, detail="Tool not found.")
        db.add(UsageLog(tool_name=tool.name, used_at=utc_now()))
        db.commit()
        return {"message": "Usage recorded."}

    @app.get("/api/statistics")
    async def statistics(request: Request, db: Session = Depends(get_db)):
        require_admin(request, unauthenticated_status=404)
        total = db.scalar(select(func.count(UsageLog.id))) or 0
        popular = db.execute(
            select(UsageLog.tool_name, func.count(UsageLog.id).label("uses"))
            .group_by(UsageLog.tool_name)
            .order_by(func.count(UsageLog.id).desc(), UsageLog.tool_name)
            .limit(5)
        ).all()
        return {
            "total_usage": total,
            "popular_tools": [{"tool_name": row.tool_name, "uses": row.uses} for row in popular],
        }

    @app.post("/api/feedback", status_code=201)
    async def feedback(payload: FeedbackCreate, db: Session = Depends(get_db)):
        db.add(Feedback(message=payload.message, rating=payload.rating, created_at=utc_now()))
        db.commit()
        return {"message": "Thanks for your feedback."}

    async def read_image(upload: UploadFile | None):
        if upload is None or not upload.filename:
            raise HTTPException(status_code=400, detail="Choose an image to upload.")
        if len(upload.filename) > 255:
            raise HTTPException(status_code=400, detail="Invalid filename.")
        raw = await upload.read(settings.max_upload_bytes + 1)
        if not raw:
            raise HTTPException(status_code=400, detail="Image must be between 1 byte and 10 MB.")
        if len(raw) > settings.max_upload_bytes:
            raise HTTPException(status_code=413, detail="The upload exceeds the 10 MB limit.")
        try:
            image = Image.open(io.BytesIO(raw))
            image.verify()
            image = Image.open(io.BytesIO(raw))
            if image.format not in ALLOWED_IMAGE_FORMATS:
                raise ValueError("Only JPEG, PNG and WebP images are supported.")
            image_format = image.format
            if image.width > MAX_IMAGE_DIMENSION or image.height > MAX_IMAGE_DIMENSION:
                raise ValueError("Image dimensions must not exceed 6000 × 6000 pixels.")
            image = ImageOps.exif_transpose(image)
            image.load()
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
            raise HTTPException(status_code=400, detail="The uploaded file is not a valid supported image.")
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error))
        finally:
            await upload.close()
        return image, raw, image_format

    def image_response(image: Image.Image, raw_size: int, output_format: str, quality: int | None = None):
        output = io.BytesIO()
        options = {}
        if output_format == "JPEG":
            image = image.convert("RGB")
            options.update(quality=quality or 85, optimize=True)
        elif output_format == "WEBP":
            has_alpha = image.mode in {"RGBA", "LA"} or (
                image.mode == "P" and "transparency" in image.info
            )
            image = image.convert("RGBA" if has_alpha else "RGB")
            options.update(quality=quality or 85, method=5)
        elif output_format == "PNG":
            options.update(optimize=True)
        image.save(output, format=output_format, **options)
        processed_size = output.tell()
        output.seek(0)
        filename = f"{secrets.token_hex(12)}.{output_format.lower().replace('jpeg', 'jpg')}"
        return StreamingResponse(
            output,
            media_type=f"image/{'jpeg' if output_format == 'JPEG' else output_format.lower()}",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "X-Original-Size": str(raw_size),
                "X-Processed-Size": str(processed_size),
                "Access-Control-Expose-Headers": "X-Original-Size, X-Processed-Size",
                "Cache-Control": "no-store",
            },
        )

    @app.post("/api/images/info")
    async def image_info(image: UploadFile | None = File(default=None)):
        img, raw, image_format = await read_image(image)
        return {"format": image_format, "width": img.width, "height": img.height, "original_size": len(raw)}

    @app.post("/api/images/resize")
    async def image_resize(
        image: UploadFile | None = File(default=None),
        width: str = Form(default=""),
        height: str = Form(default=""),
    ):
        img, raw, image_format = await read_image(image)
        try:
            out_width, out_height = int(width), int(height)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Enter valid width and height in pixels.")
        if not 1 <= out_width <= MAX_IMAGE_DIMENSION or not 1 <= out_height <= MAX_IMAGE_DIMENSION:
            raise HTTPException(status_code=400, detail="Width and height must be between 1 and 6000 pixels.")
        img = img.resize((out_width, out_height), Image.Resampling.LANCZOS)
        return image_response(img, len(raw), image_format)

    @app.post("/api/images/compress")
    async def image_compress(
        image: UploadFile | None = File(default=None),
        quality: str = Form(default="75"),
    ):
        img, raw, image_format = await read_image(image)
        try:
            quality_value = int(quality)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Quality must be a number from 20 to 95.")
        if not 20 <= quality_value <= 95:
            raise HTTPException(status_code=400, detail="Quality must be from 20 to 95.")
        output_format = "WEBP" if image_format == "PNG" else image_format
        return image_response(img, len(raw), output_format, quality_value)

    @app.post(
        "/admin",
        name="admin_login_submit",
        response_class=HTMLResponse,
        include_in_schema=False,
    )
    @app.get("/admin", name="admin_login", response_class=HTMLResponse)
    async def admin_login(request: Request):
        if not settings.admin_secret:
            raise HTTPException(status_code=404, detail="Page not found.")
        if request.session.get("is_admin") and request.method == "GET":
            return RedirectResponse(request.url_for("admin_dashboard"), status_code=303)
        if "csrf_token" not in request.session:
            request.session["csrf_token"] = secrets.token_urlsafe(32)
        login_error = None
        status_code = 200
        if request.method == "POST":
            form = await request.form()
            supplied_token = str(form.get("csrf_token", ""))
            expected_token = request.session.get("csrf_token", "")
            if not expected_token or not hmac.compare_digest(supplied_token, expected_token):
                login_error, status_code = "Your sign-in form expired. Refresh and try again.", 400
            elif not hmac.compare_digest(str(form.get("secret", "")).encode(), settings.admin_secret.encode()):
                login_error, status_code = "The admin secret is incorrect.", 401
            else:
                request.session.clear()
                request.session["is_admin"] = True
                request.session["csrf_token"] = secrets.token_urlsafe(32)
                return RedirectResponse(request.url_for("admin_dashboard"), status_code=303)
        return templates.TemplateResponse(
            request=request,
            name="admin.html",
            context={"login_error": login_error},
            status_code=status_code,
        )

    @app.get("/admin/dashboard", name="admin_dashboard", response_class=HTMLResponse)
    async def admin_dashboard(request: Request, db: Session = Depends(get_db)):
        if not require_admin(request, json_request=False):
            return RedirectResponse(request.url_for("admin_login"), status_code=303)
        total = db.scalar(select(func.count(UsageLog.id))) or 0
        popular_rows = db.execute(
            select(UsageLog.tool_name, func.count(UsageLog.id).label("uses"))
            .group_by(UsageLog.tool_name)
            .order_by(func.count(UsageLog.id).desc(), UsageLog.tool_name)
            .limit(10)
        ).all()
        recent_feedback = db.scalars(select(Feedback).order_by(Feedback.id.desc()).limit(10)).all()
        tools = db.scalars(select(Tool).order_by(Tool.category, Tool.name)).all()
        return templates.TemplateResponse(
            request=request,
            name="admin.html",
            context={
                "is_admin": True,
                "total_usage": total,
                "popular": [{"tool_name": row.tool_name, "uses": row.uses} for row in popular_rows],
                "recent_feedback": recent_feedback,
                "tools": [_tool_dict(tool) for tool in tools],
            },
        )

    @app.post("/admin/tools/update", name="update_tool")
    async def update_tool(
        request: Request,
        payload: ToolUpdate,
        db: Session = Depends(get_db),
    ):
        require_admin(request)
        supplied = request.headers.get("X-CSRF-Token", "")
        expected = request.session.get("csrf_token", "")
        if not expected or not hmac.compare_digest(supplied, expected):
            raise HTTPException(status_code=400, detail="Your session token is missing or expired. Refresh and try again.")
        tool = db.get(Tool, payload.id)
        if tool is None:
            raise HTTPException(status_code=404, detail="Tool not found.")
        tool.name = payload.name
        tool.description = payload.description
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(status_code=409, detail="A tool already uses that name.")
        return {"message": "Tool updated."}

    @app.post("/admin/logout", name="admin_logout")
    async def admin_logout(request: Request):
        if not require_admin(request, json_request=False):
            return RedirectResponse(request.url_for("admin_login"), status_code=303)
        form = await request.form()
        supplied = str(form.get("csrf_token", ""))
        expected = request.session.get("csrf_token", "")
        if not expected or not hmac.compare_digest(supplied, expected):
            raise HTTPException(status_code=400, detail="Your session token is missing or expired. Refresh and try again.")
        request.session.clear()
        return RedirectResponse(request.url_for("admin_login"), status_code=303)

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    run_environment = Settings.from_env()
    uvicorn.run(
        "main:app",
        host="0.0.0.0" if run_environment.environment == "production" else "127.0.0.1",
        port=int(__import__("os").environ.get("PORT", "8000")),
        reload=run_environment.environment == "development",
        log_level="info",
    )
