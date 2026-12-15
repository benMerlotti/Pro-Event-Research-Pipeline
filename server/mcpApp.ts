// Standalone Express app for the MCP endpoint. Like the extension API, it is its
// OWN Vercel function (api/mcp) so firebase-admin stays out of the core API bundle.
import express from "express";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import { registerMcpRoutes } from "./mcp.js";

dotenv.config();

export const app = express();
app.use(express.json({ limit: "1mb" }));

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { "User-Agent": "aistudio-build" } },
});

registerMcpRoutes(app, ai);
