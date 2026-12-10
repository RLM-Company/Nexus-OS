ARG OCI_CLI_IMAGE
ARG NODE_IMAGE
FROM ${OCI_CLI_IMAGE} AS cli
FROM ${NODE_IMAGE}
COPY --from=cli /usr/local/bin/docker /usr/bin/docker
WORKDIR /app
COPY deploy/document-reader/runner.mjs deploy/document-reader/sidecar.mjs ./
CMD ["node", "sidecar.mjs"]
