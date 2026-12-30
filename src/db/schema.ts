// Keep the schema entrypoint present so models can define tables and run
// `npx drizzle-kit push` without bootstrapping Drizzle config first.
import { pgTable, serial, text, integer, timestamp, jsonb, index } from "drizzle-orm/pg-core";

export const analyses = pgTable("analyses", {
  id: serial("id").primaryKey(),
  mode: text("mode").notNull(),
  status: text("status").notNull(),
  summary: text("summary").notNull(),
  inputText: text("input_text").notNull(),
  sourceLabel: text("source_label"),
  recordCount: integer("record_count").default(0),
  exceptionCount: integer("exception_count").default(0),
  resultJson: jsonb("result_json").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("analyses_mode_idx").on(t.mode),
  index("analyses_status_idx").on(t.status),
  index("analyses_created_at_idx").on(t.createdAt),
]);

export type AnalysisRow = typeof analyses.$inferSelect;
export type NewAnalysis = typeof analyses.$inferInsert;
