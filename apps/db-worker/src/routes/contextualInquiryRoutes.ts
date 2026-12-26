import express from "express";
import {
  getContextualInquiry,
  postContextualInquiry,
} from "@/apps/db-worker/src/controllers/index.ts";

const router = express.Router();

// GET routes
router.get("/", getContextualInquiry);

// POST routes
router.post("/", postContextualInquiry);

export default router;
