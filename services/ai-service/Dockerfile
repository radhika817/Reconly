FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY pyproject.toml README.md ./
COPY src ./src

RUN pip install --no-cache-dir . \
    && useradd --create-home --shell /bin/false reconly \
    && chown -R reconly:reconly /app

USER reconly

EXPOSE 8001

CMD ["uvicorn", "reconly_ai.main:app", "--host", "0.0.0.0", "--port", "8001"]

