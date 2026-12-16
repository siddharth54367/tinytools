"use strict";

const { createApp } = require("./app");
const { readConfig } = require("./config");

const config = readConfig();
const app = createApp({ config });
const server = app.listen(config.port, "0.0.0.0", () => {
  console.info(`TinyTools Pro listening on 0.0.0.0:${config.port} (${config.environment})`);
});

function shutdown(signal) {
  console.info(`Received ${signal}; shutting down gracefully.`);
  server.close((error) => {
    if (error) {
      console.error("Server shutdown failed:", error);
      process.exitCode = 1;
    }
  });
  const timeout = setTimeout(() => {
    console.error("Graceful shutdown timed out.");
    process.exit(1);
  }, 10_000);
  timeout.unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
