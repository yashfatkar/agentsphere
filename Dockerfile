# One image: the website, the main app (Node) and the AI service (Python).
FROM node:22-bookworm-slim AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY web/package.json web/package-lock.json web/
RUN cd web && npm ci
COPY api/package.json api/package-lock.json api/
RUN cd api && npm ci
COPY web web
RUN cd web && npm run build
COPY api api
RUN cd api && npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY ai/requirements.txt ai/
RUN python3 -m venv /venv && /venv/bin/pip install --no-cache-dir -r ai/requirements.txt
COPY ai/main.py ai/
COPY --from=build /src/web/out web/out
COPY --from=build /src/api/node_modules api/node_modules
COPY --from=build /src/api/dist api/dist
COPY api/package.json api/openapi.json api/
COPY api/sql api/sql
ENV NODE_ENV=production PORT=4009
USER node
EXPOSE 4009
# The AI service listens only inside the container. Nobody outside can call it.
CMD ["sh", "-c", "/venv/bin/uvicorn main:app --app-dir /app/ai --host 127.0.0.1 --port 8000 --no-access-log & cd /app/api && exec node dist/server.js"]
