# Runs once and exits. Schedule it daily. The Postgres version must not be older than the server's.
FROM postgres:18
RUN apt-get update && apt-get install -y --no-install-recommends age rclone ca-certificates && rm -rf /var/lib/apt/lists/*
COPY backup.sh restore.sh /usr/local/bin/
USER postgres
ENTRYPOINT ["backup.sh"]
