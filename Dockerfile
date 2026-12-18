FROM python:3.15-slim

LABEL org.opencontainers.image.title="Couchwand" \
      org.opencontainers.image.description="Self-hosted web remote for Apple TV, built on pyatv" \
      org.opencontainers.image.source="https://github.com/bhandarisaurav/couchwand" \
      org.opencontainers.image.licenses="MIT"

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HOME=/data PUID=1000 PGID=1000

COPY requirements.txt /app/requirements.txt
RUN pip install -r /app/requirements.txt && command -v setpriv

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY app/ /app/
RUN chmod 0755 /usr/local/bin/entrypoint.sh
WORKDIR /app

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD python -c "import os,urllib.request;urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8095\")}/healthz',timeout=4)"

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["python", "/app/server.py"]
