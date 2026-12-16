import hmac
import io
import logging
import re
import secrets
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.sessions import SessionMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from config import PROJECT_ROOT, Settings
from data_store import JsonStore, JsonStoreError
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


def _json_error(message: str, status_code: int) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status_code)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        _app.state.store = JsonStore(settings.data_path)
        yield
        _app.state.store = None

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
    app.state.store = None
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

    def get_store(request: Request) -> JsonStore:
        store = request.app.state.store
        if store is None:
            raise HTTPException(status_code=503, detail="Data store is not ready.")
        return store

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

    @app.exception_handler(JsonStoreError)
    async def data_store_error_handler(request: Request, exc: JsonStoreError):
        logger.error("JSON data operation failed: %s", exc)
        message = "Stored data is temporarily unavailable. Please try again."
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
            store = app.state.store
            if store is None:
                raise JsonStoreError("JSON store has not initialized.")
            store.health_check()
        except JsonStoreError:
            logger.exception("Health check JSON store read failed")
            return JSONResponse({"status": "unhealthy"}, status_code=503)
        return {"status": "ok", "schema_version": "json-v1"}

    @app.get("/tools", name="tools_page", response_class=HTMLResponse)
    async def tools_page(request: Request):
        return templates.TemplateResponse(request=request, name="tools.html")

    @app.get("/tools/{slug}", name="tool_detail", response_class=HTMLResponse)
    async def tool_detail(request: Request, slug: str, store: JsonStore = Depends(get_store)):
        if not SLUG_PATTERN.fullmatch(slug):
            raise HTTPException(status_code=404, detail="Page not found.")
        tool = store.get_tool_by_route(f"/tools/{slug}")
        if tool is None:
            raise HTTPException(status_code=404, detail="Page not found.")
        return templates.TemplateResponse(
            request=request,
            name="tool_detail.html",
            context={"tool": tool},
        )

    @app.get("/about", name="about", response_class=HTMLResponse)
    async def about(request: Request):
        return templates.TemplateResponse(request=request, name="about.html")

    @app.get("/contact", name="contact", response_class=HTMLResponse)
    async def contact_page(request: Request):
        return templates.TemplateResponse(request=request, name="contact.html")

    @app.post("/contact", name="contact_submit")
    async def contact_submit(payload: FeedbackCreate, store: JsonStore = Depends(get_store)):
        store.add_feedback(payload.message, payload.rating)
        return JSONResponse({"message": "Thanks for your feedback."}, status_code=201)

    @app.get("/api/tools")
    async def api_tools(
        category: str = Query(default="", max_length=60),
        store: JsonStore = Depends(get_store),
    ):
        return {"tools": store.list_tools(category.strip())}

    @app.get("/api/tools/search")
    async def search_tools(
        q: str = Query(default="", max_length=100),
        category: str = Query(default="", max_length=60),
        store: JsonStore = Depends(get_store),
    ):
        return {"tools": store.search_tools(q.strip(), category.strip())}

    @app.get("/api/tools/categories")
    async def api_categories(store: JsonStore = Depends(get_store)):
        return {"categories": store.categories()}

    @app.get("/api/favorites")
    async def get_favorites(
        browser_user_id: str = Query(),
        store: JsonStore = Depends(get_store),
    ):
        from uuid import UUID

        if len(browser_user_id) != 36:
            raise HTTPException(status_code=400, detail="A valid browser_user_id is required.")
        try:
            browser_id = str(UUID(browser_user_id))
        except ValueError:
            raise HTTPException(status_code=400, detail="A valid browser_user_id is required.")
        if browser_id != browser_user_id.lower():
            raise HTTPException(status_code=400, detail="A valid browser_user_id is required.")
        return {"favorites": store.favorites_for(browser_id)}

    @app.post("/api/favorites", status_code=201)
    async def add_favorite(
        payload: FavoriteCreate,
        store: JsonStore = Depends(get_store),
    ):
        if store.get_tool_by_id(payload.tool_id) is None:
            raise HTTPException(status_code=404, detail="Tool not found.")
        store.add_favorite(str(payload.browser_user_id), payload.tool_id)
        return {"message": "Favorite saved."}

    @app.delete("/api/favorites")
    async def remove_favorite(
        payload: FavoriteCreate,
        store: JsonStore = Depends(get_store),
    ):
        store.remove_favorite(str(payload.browser_user_id), payload.tool_id)
        return {"message": "Favorite removed."}

    @app.post("/api/usage")
    async def log_usage(payload: UsageCreate, store: JsonStore = Depends(get_store)):
        if not store.log_usage(payload.tool_name):
            raise HTTPException(status_code=404, detail="Tool not found.")
        return {"message": "Usage recorded."}

    @app.get("/api/statistics")
    async def statistics(request: Request, store: JsonStore = Depends(get_store)):
        require_admin(request, unauthenticated_status=404)
        return store.statistics()

    @app.post("/api/feedback", status_code=201)
    async def feedback(payload: FeedbackCreate, store: JsonStore = Depends(get_store)):
        store.add_feedback(payload.message, payload.rating)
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
    async def admin_dashboard(request: Request, store: JsonStore = Depends(get_store)):
        if not require_admin(request, json_request=False):
            return RedirectResponse(request.url_for("admin_login"), status_code=303)
        dashboard_data = store.admin_dashboard_data()
        return templates.TemplateResponse(
            request=request,
            name="admin.html",
            context={
                "is_admin": True,
                **dashboard_data,
            },
        )

    @app.post("/admin/tools/update", name="update_tool")
    async def update_tool(
        request: Request,
        payload: ToolUpdate,
        store: JsonStore = Depends(get_store),
    ):
        require_admin(request)
        supplied = request.headers.get("X-CSRF-Token", "")
        expected = request.session.get("csrf_token", "")
        if not expected or not hmac.compare_digest(supplied, expected):
            raise HTTPException(status_code=400, detail="Your session token is missing or expired. Refresh and try again.")
        result = store.update_tool(payload.id, payload.name, payload.description)
        if result == "missing":
            raise HTTPException(status_code=404, detail="Tool not found.")
        if result == "duplicate":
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
