ARG READER_BASE_IMAGE
FROM ${READER_BASE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-rus tesseract-ocr-eng && rm -rf /var/lib/apt/lists/*
WORKDIR /reader
COPY deploy/document-reader/read.mjs deploy/document-reader/layout.mjs /reader/
COPY desktop/windows/workspace/office-text.cjs /reader/office-text.cjs
USER 65534:65534
ENTRYPOINT ["node", "/reader/read.mjs"]
