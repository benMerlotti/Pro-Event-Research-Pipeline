// Standalone Express app for admin-only API routes. Like api/extension, this is
// its own Vercel function so firebase-admin stays out of the core API bundle.
import express from "express";
import dotenv from "dotenv";
import { registerWebsiteTrafficRoutes } from "./websiteTraffic.js";

dotenv.config();

export const app = express();
app.use(express.json());

registerWebsiteTrafficRoutes(app);
