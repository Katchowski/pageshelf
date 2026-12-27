FROM node:24-alpine
WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY server.mjs build.mjs ./
COPY src ./src
USER node
ENV HOST=0.0.0.0 DATA_DIR=/data PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=4s --start-period=5s --start-interval=1s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.mjs"]
