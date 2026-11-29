# Offline, explicit native tool closure prepared by build-local.py.
# No credentials, repository, database signatures, or host service state in image.
FROM node:26.13.1-bookworm-slim
COPY root/ /
COPY clamd.conf /etc/clamav/clamd.conf
COPY clamdscan /usr/local/bin/clamdscan
USER 1000:1000
ENV TMPDIR=/scratch
HEALTHCHECK --interval=10s --timeout=5s --start-period=90s --retries=3 CMD ["/usr/local/bin/clamdscan", "--ping=1"]
ENTRYPOINT ["/usr/sbin/clamd", "--config-file=/etc/clamav/clamd.conf"]
