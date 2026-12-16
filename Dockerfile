FROM python:3.13-slim

ENV HOME=/home/user \
    PATH=/home/user/.local/bin:${PATH} \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    APP_ENV=production \
    PORT=7860 \
    JSON_DATA_PATH=/tmp/tinytools.json \
    ALLOWED_HOSTS=*.hf.space,localhost,127.0.0.1

RUN useradd --create-home --uid 1000 --shell /usr/sbin/nologin user
WORKDIR /home/user/app
USER user

COPY --chown=user requirements.txt ./requirements.txt
RUN python -m pip install --user --no-cache-dir -r requirements.txt

COPY --chown=user . .

EXPOSE 7860

CMD ["uvicorn", "asgi:app", "--host", "0.0.0.0", "--port", "7860", "--workers", "1", "--proxy-headers", "--no-server-header"]
