FROM quay.io/containers/kubernetes_mcp_server:v0.1.3@sha256:6347155616c49c78512114500688b50d275ddde7597b6a38cefe6f40a8c42c16 AS upstream
FROM alpine:3.23
RUN apk add --no-cache ca-certificates su-exec
COPY --from=upstream /app/kubernetes-mcp-server /usr/local/bin/kubernetes-mcp-server
COPY entrypoint.sh /usr/local/bin/k8s-entrypoint
RUN chmod 755 /usr/local/bin/k8s-entrypoint
ENTRYPOINT ["/usr/local/bin/k8s-entrypoint"]
