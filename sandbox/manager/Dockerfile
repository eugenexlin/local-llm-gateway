FROM node:24-trixie-slim

WORKDIR /app

COPY dockerClient.mjs server.mjs ./

EXPOSE 4100

CMD ["node", "server.mjs"]
