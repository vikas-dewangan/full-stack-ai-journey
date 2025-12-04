// backend/index.js
import express from "express";
import dotenv from "dotenv";
dotenv.config();
import cors from "cors";
import { MongoClient } from "mongodb";

// helpers
import { handleRuleBased } from "./components/handlers.js";
import { callResponses } from "./components/openAI.js";
import {
  classifierPrompt,
  promtToStore,
  extractorPrompt,
  systemPromptForChat,
} from "./components/utils.js";
import { callOllama } from "./components/ollama.js";

const app = express();
const PORT = process.env.PORT || 5000;
app.use(cors());
app.use(express.json());

// MongoDB
if (!process.env.MONGODB_URI) {
  console.error("Missing MONGODB_URI");
  process.exit(1);
}

const mongoClient = new MongoClient(process.env.MONGODB_URI);
let db;

async function initDb() {
  await mongoClient.connect();
  db = mongoClient.db();
  await db.collection("ai_memories").createIndex({ userId: 1, key: 1 });
  console.log("MongoDB Connected");
}
initDb().catch((err) => {
  console.error("Mongo init error:", err);
  process.exit(1);
});

// short-term conversation memory
const convoMap = {};

// ----------------------------------------
// Memory Injection Builder
// ----------------------------------------
async function getMemoryInjection(userId) {
  const rows = await db.collection("ai_memories").find({ userId }).toArray();
  if (!rows.length) return "";
  return (
    "### USER MEMORY:\n" +
    rows.map((m) => `- ${m.key}: ${m.value}`).join("\n") +
    "\n### END MEMORY\n"
  );
}

// ----------------------------------------
// Direct Memory Queries (zero-cost)
// ----------------------------------------
async function checkDirectMemoryAnswer(userId, message) {
  const lower = message.toLowerCase();

  const mapping = {
    name: ["my name", "what is my name"],
    age: ["my age", "how old am i"],
    location: ["where do i live", "my location"],
    job: ["my job", "what is my job"],
    likes: ["my likes", "what do i like"],
    dislikes: ["what i dislike", "my dislikes"],
  };

  const coll = db.collection("ai_memories");

  for (let key in mapping) {
    if (mapping[key].some((p) => lower.includes(p))) {
      const row = await coll.findOne({ userId, key });
      if (row)
        return {
          reply: `Your ${key} is ${row.value}.`,
        };
    }
  }
  return null;
}

// ----------------------------------------
// CHAT ROUTE
// ----------------------------------------
app.post("/api/chat", async (req, res) => {
  const { userId = "default", message } = req.body;
  if (!message) return res.status(400).json({ error: "message required" });

  // (you can switch between "openai" and "llama")
  const type = "llama";
  let wantsExtract = false;

  try {
    // init short-term memory
    if (!convoMap[userId]) convoMap[userId] = [];

    // 1️ ZERO-COST DIRECT MEMORY REPLY
    const direct = await checkDirectMemoryAnswer(userId, message);
    if (direct) {
      convoMap[userId].push({ role: "assistant", content: direct.reply });
      return res.json({ reply: direct.reply, from: "memory" });
    }

    // 2️ RULE-BASED (math, dates, greetings)
    const rule = await handleRuleBased(userId, message);
    if (rule) {
      convoMap[userId].push({ role: "assistant", content: rule.reply });
      return res.json({ reply: rule.reply, from: "rule" });
    }

    // 3️ CLASSIFIER – Should we store memory?
    if (type === "openai") {
      const resp = await callResponses({
        model: "gpt-4o-mini",
        input: [
          { role: "system", content: promtToStore() },
          { role: "user", content: classifierPrompt(message) },
        ],
        max_output_tokens: 8,
      });

      wantsExtract = resp.output_text?.trim().toLowerCase().startsWith("yes");
    } else {
      // OLLAMA classifier
      const classifyPrompt =
        promtToStore() + "\nMessage: " + message + "\nAnswer yes or no.";
      const out = (await callOllama(classifyPrompt)).trim().toLowerCase();
      wantsExtract = out.startsWith("yes");
    }

    // 4️ EXTRACTION (Only if needed)
    if (wantsExtract) {
      const coll = db.collection("ai_memories");

      if (type === "openai") {
        try {
          const ext = await callResponses({
            model: "gpt-4o-mini",
            input: [
              { role: "system", content: "Extract a single JSON memory." },
              { role: "user", content: extractorPrompt(message) },
            ],
            max_output_tokens: 120,
          });

          let extractedText = (ext.output_text || "").trim();
          const jsonMatch = extractedText.match(/\{[\s\S]*?\}/);

          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            for (const [key, value] of Object.entries(parsed)) {
              if (!value) continue;
              await coll.updateOne(
                { userId, key },
                { $set: { userId, key, value, updatedAt: new Date() } },
                { upsert: true }
              );
            }
          }
        } catch {
          console.log("OpenAI extraction failed");
        }
      } else {
        // OLLAMA extraction
        const raw = await callOllama(extractorPrompt(message));
        const jsonMatch = raw.match(/\{[\s\S]*?\}/);

        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          for (const [key, value] of Object.entries(parsed)) {
            await coll.updateOne(
              { userId, key },
              { $set: { userId, key, value, updatedAt: new Date() } },
              { upsert: true }
            );
          }
        }
      }
    }

    // 5️ BUILD MEMORY INJECTION
    const memoryText = await getMemoryInjection(userId);

    // 6️ SHORT-TERM CONTEXT
    const history = convoMap[userId].slice(-10);

    // 7️ LLM CALL
    let reply = "";

    if (type === "openai") {
      const chatResp = await callResponses({
        model: "gpt-4o-mini",
        input: [
          { role: "system", content: systemPromptForChat },
          ...(memoryText ? [{ role: "system", content: memoryText }] : []),
          ...history,
          { role: "user", content: message },
        ],
      });

      reply = (chatResp.output_text || "").trim();
    } else {
      // OLLAMA
      let prompt = systemPromptForChat + "\n";
      if (memoryText) prompt += memoryText + "\n";

      prompt += "### Conversation:\n";
      for (const m of history) {
        prompt += `${m.role.toUpperCase()}: ${m.content}\n`;
      }
      prompt += `USER: ${message}\nASSISTANT:`;

      reply = await callOllama(prompt);
    }

    // 8️ SAVE SHORT-TERM MEMORY
    convoMap[userId].push({ role: "assistant", content: reply });
    if (convoMap[userId].length > 20)
      convoMap[userId] = convoMap[userId].slice(-20);

    res.json({ reply, from: type });
  } catch (err) {
    console.error("CHAT ERROR:", err);
    res.status(500).json({ error: "chat_error" });
  }
});

// ----------------------------------------
// RESET CONVERSATION
// ----------------------------------------
app.post("/api/reset", (req, res) => {
  const { userId = "default" } = req.body;
  convoMap[userId] = [];
  res.json({ ok: true });
});

// ----------------------------------------
// DELETE SPECIFIC MEMORY
// ----------------------------------------
app.post("/api/forget", async (req, res) => {
  const { userId = "default", key } = req.body;

  if (!key) return res.status(400).json({ error: "key required" });

  await db.collection("ai_memories").deleteOne({ userId, key });
  res.json({ ok: true });
});

// ----------------------------------------
// DELETE ACCOUNT (ALL MEMORIES)
// ----------------------------------------
app.post("/api/delete-account", async (req, res) => {
  const { userId = "default" } = req.body;
  await db.collection("ai_memories").deleteMany({ userId });
  delete convoMap[userId];
  res.json({ ok: true });
});

// ----------------------------------------
// MEMORY LIST
// ----------------------------------------
app.get("/api/memories", async (req, res) => {
  const userId = req.query.userId || "default";
  const rows = await db
    .collection("ai_memories")
    .find({ userId })
    .sort({ updatedAt: 1 })
    .toArray();
  res.json({ memories: rows });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
