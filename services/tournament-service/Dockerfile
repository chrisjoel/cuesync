# Build context = repository root:  docker build -f services/tournament-service/Dockerfile .

# ---- build stage ----
FROM golang:1.24-alpine AS build
WORKDIR /src
COPY services/tournament-service/go.mod ./
RUN go mod download
COPY services/tournament-service/ ./
# CGO off + static binary => the final image needs nothing else
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/tournament-service .

# ---- runtime stage: distroless = no shell, no package manager, tiny attack surface ----
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/tournament-service /tournament-service
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/tournament-service"]
