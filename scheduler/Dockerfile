# Clevermate scheduling engine — private API service (Render). No frontend, no disk: data lives in
# the Clevermate Postgres (schema "scheduler"), reached through SCHEDULER_DB_URL.
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONPATH=/app PORT=8000 MK_BACKGROUND_PLANS=1
COPY requirements.txt ./
# Test-only packages (pytest, httpx, hypothesis) stay out of the server image: smaller image, faster start
RUN grep -viE '^(pytest|httpx|hypothesis)[=<>~ ]' requirements.txt > /tmp/requirements-server.txt && pip install --no-cache-dir -r /tmp/requirements-server.txt
COPY app/ ./app/
COPY sample_data/ ./sample_data/
# Compile once at build time, so a wake-up from sleep does not compile the app again
RUN python -m compileall -q app
RUN useradd --create-home --uid 10001 engine && chown -R engine /app
USER engine
EXPOSE 8000
CMD ["sh", "-c", "python -m uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers"]
