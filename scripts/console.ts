import repl from "node:repl";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

import { query, getDbPool, closeDbPool } from "../lib/db/client";
import * as sessionQueries from "../lib/db/queries/sessions";
import * as messageQueries from "../lib/db/queries/messages";
import * as memoryQueries from "../lib/db/queries/memories";
import { searchUserHistory } from "../lib/retrieval/history-search";

// Rails-style Model Abstraction
function createModel(tableName: string, defaultOrderCol: string = "created_at") {
  return {
    all: async (limit: number = 20) => {
      const res = await query(`SELECT * FROM ${tableName} ORDER BY ${defaultOrderCol} DESC LIMIT $1`, [limit]);
      return res.rows;
    },
    first: async () => {
      const res = await query(`SELECT * FROM ${tableName} ORDER BY ${defaultOrderCol} ASC LIMIT 1`);
      return res.rows[0] || null;
    },
    last: async () => {
      const res = await query(`SELECT * FROM ${tableName} ORDER BY ${defaultOrderCol} DESC LIMIT 1`);
      return res.rows[0] || null;
    },
    count: async () => {
      const res = await query(`SELECT count(*)::int as count FROM ${tableName}`);
      return res.rows[0]?.count ?? 0;
    },
    find: async (id: string) => {
      const res = await query(`SELECT * FROM ${tableName} WHERE id = $1`, [id]);
      return res.rows[0] || null;
    },
    where: async (clause: string, params: unknown[] = []) => {
      const res = await query(`SELECT * FROM ${tableName} WHERE ${clause}`, params);
      return res.rows;
    },
  };
}

const User = createModel("public.users");
const Session = createModel("public.sessions", "updated_at");
const Message = createModel("public.messages", "created_at");
const Memory = createModel("public.memories", "updated_at");
const Turn = createModel("public.conversation_turns", "created_at");

function printTable(data: unknown): void {
  console.table(data);
}

console.log("\n🚀 Welcome to Conversation AI Console (Next.js 'rails c' equivalent)");
console.log("------------------------------------------------------------------");
console.log("ActiveRecord-style Models:");
console.log("  • User    (all, first, last, count, find, where)");
console.log("  • Session (all, first, last, count, find, where)");
console.log("  • Message (all, first, last, count, find, where)");
console.log("  • Memory  (all, first, last, count, find, where)");
console.log("\nUtility Helpers:");
console.log("  • table(data)                      - Print formatted ASCII table");
console.log("  • query(sql, params)               - Raw parameterized SQL query");
console.log("  • sessions                         - Session domain query helpers");
console.log("  • messages                         - Message domain query helpers");
console.log("  • memories                         - Memory domain query helpers");
console.log("  • searchUserHistory(userId, query) - Cross-session history search");
console.log("\nQuick Examples (top-level await is enabled!):");
console.log("  await User.count()");
console.log("  await Session.all()");
console.log("  await Message.where(\"role = $1\", ['assistant'])");
console.log("  table(await Memory.all())");
console.log("  await query('SELECT title, created_at FROM public.sessions')");
console.log("------------------------------------------------------------------\n");

const r = repl.start({
  prompt: "conversation-ai > ",
  useGlobal: true,
});

r.context.query = query;
r.context.getDbPool = getDbPool;
r.context.closeDbPool = closeDbPool;
r.context.table = printTable;

// Models
r.context.User = User;
r.context.Session = Session;
r.context.Message = Message;
r.context.Memory = Memory;
r.context.Turn = Turn;

// Domain queries
r.context.sessions = sessionQueries;
r.context.messages = messageQueries;
r.context.memories = memoryQueries;
r.context.searchUserHistory = searchUserHistory;

r.on("exit", async () => {
  await closeDbPool();
  process.exit(0);
});
