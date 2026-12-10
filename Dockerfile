FROM denoland/deno:2.9.8

WORKDIR /app

# Copy dependency manifests first for better cache reuse.
COPY deno.json deno.lock* ./
COPY src ./src

RUN deno cache --unstable-cron src/main.ts

COPY . .

RUN mkdir -p /app/data /app/db

ENV DB_PATH=/app/db/find-job-vdanviel.db \
    CV_MD_PATH=/app/data/cv.md \
    CV_PDF_PATH=/app/data/cv.pdf \
    CV_PDF_PATH_PTBR=/app/data/cv/CV_PTBR.pdf \
    CV_PDF_PATH_EN=/app/data/cv/CV_EN.pdf

VOLUME ["/app/data", "/app/db"]

CMD ["deno", "task", "start"]
