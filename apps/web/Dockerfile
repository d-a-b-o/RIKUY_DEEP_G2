FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY --chown=node:node . .
RUN chown node:node /app
USER node
RUN npm ci
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_MODEL_MANIFEST_URL
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build
ENV NODE_ENV=production
EXPOSE 3000
CMD ["npm", "run", "start", "--", "--hostname", "0.0.0.0"]
