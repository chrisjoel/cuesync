# Build context = repository root:  docker build -f services/ranking-service/Dockerfile .

# ---- build stage ----
FROM golang:1.24-alpine AS build
WORKDIR /src
COPY services/ranking-service/go.mod ./
RUN go mod download
COPY services/ranking-service/ ./
# CGO off + static binary => the final image needs nothing else
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ranking-service .

# ---- runtime stage: distroless = no shell, no package manager, tiny attack surface ----
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/ranking-service /ranking-service
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/ranking-service"]
