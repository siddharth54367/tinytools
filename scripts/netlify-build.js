"use strict";

const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "..");
const outputDirectory = path.join(projectRoot, "dist");

fs.rmSync(outputDirectory, { recursive: true, force: true });
fs.mkdirSync(outputDirectory, { recursive: true });
fs.cpSync(path.join(projectRoot, "static"), path.join(outputDirectory, "static"), { recursive: true });
fs.copyFileSync(
  path.join(projectRoot, "google4215b90d7e175b31.html"),
  path.join(outputDirectory, "google4215b90d7e175b31.html")
);

console.info("Prepared Netlify static assets and Google site verification file.");
