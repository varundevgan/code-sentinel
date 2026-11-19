import express from "express";
import { useState } from "react";
import fs from "node:fs";

/**
 * Hover `express`, `react`, or `fs` for a short description and a docs link.
 * @param {string} path
 */
function readConfig(path) {
  return fs.readFileSync(path, "utf8");
}

function mount(app) {
  app.use(express.json());
  const started = useState(0);
  return { started, readConfig };
}

mount({ use() {} });
