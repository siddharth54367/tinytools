"use strict";

const { z } = require("zod");

const favoriteSchema = z.object({
  browser_user_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  tool_id: z.number().int().positive()
}).strict();

const usageSchema = z.object({
  tool_name: z.string().trim().min(1).max(80)
}).strict();

const feedbackSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  rating: z.number().int().min(1).max(5).default(5)
}).strict();

const toolUpdateSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(240)
}).strict();

const searchQuerySchema = z.object({
  q: z.string().max(100).default(""),
  category: z.string().max(60).default("")
}).strict();

module.exports = {
  favoriteSchema,
  feedbackSchema,
  searchQuerySchema,
  toolUpdateSchema,
  usageSchema
};
