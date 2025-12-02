// backend/index.js
import express from "express";
import dotenv from "dotenv";
dotenv.config();
import cors from "cors";

import { MongoClient } from "mongodb";

import { handleRuleBased } from "./components/handlers.js";
import { callResponses } from "./components/openAI.js";
import {
  classifierPrompt,
  promtToStore,
  extractorPrompt,
  systemPromptForChat,
} from "./components/utils.js";
import { callOllama } from "./components/ollama.js";

if (!process.env.OPENAI_API_KEY) {
  console.error("FATAL: OPENAI_API_KEY missing in backend/.env");
  process.exit(1);
}
if (!process.env.MONGODB_URI) {
  console.error("FATAL: MONGODB_URI missing in backend/.env");
  process.exit(1);
}

const PORT = process.env.PORT || 5000;

const app = express();
app.use(cors());
app.use(express.json());

// MongoDB setup
const mongoClient = new MongoClient(process.env.MONGODB_URI);
let db;
async function initDb() {
  await mongoClient.connect();
  db = mongoClient.db();
  await db.collection("ai_memories").createIndex({ userId: 1, key: 1 });
  console.log("MongoDB connected.");
}
initDb().catch((err) => {
  console.error("Mongo init failed:", err);
  process.exit(1);
});

// ephemeral conversation per-user
const convoMap = {};

// helper: memory injection
async function getMemoryInjection(userId) {
  const rows = await db.collection("ai_memories").find({ userId }).toArray();
  if (!rows.length) return "";
  return (
    "User Memory:\n" +
    rows.map((r) => `- ${r.key}: ${r.value}`).join("\n") +
    "\n---\n"
  );
}

// Detect if the user is asking for stored memory
async function checkDirectMemoryAnswer(userId, message) {
  const lower = message.toLowerCase();

  const mapping = {
    name: ["my name", "what is my name", "do you know my name"],
    age: ["my age", "how old am i"],
    location: ["where do i live", "my location", "my city"],
    job: ["my job", "what is my job", "my profession"],
    likes: ["what do i like", "my likes"],
    dislikes: ["what i dislike", "my dislikes"],
  };

  const coll = db.collection("ai_memories");

  for (const key in mapping) {
    if (mapping[key].some((phrase) => lower.includes(phrase))) {
      const row = await coll.findOne({ userId, key });
      if (row) {
        return {
          key,
          value: row.value,
          reply: `Your ${key} is ${row.value}.`,
        };
      }
    }
  }

  return null;
}

// =========================
// ROUTES
// =========================

// POST /api/chat
app.post("/api/chat", async (req, res) => {
  const { userId = "default", message } = req.body || {};
  if (!message) return res.status(400).json({ error: "message required" });
  const type = "llama"; // "openai" | "llama"
  let wantsExtract = false;

  try {
    if (!convoMap[userId]) convoMap[userId] = [];

    // -----------------------------------
    // 🚀 Step 1: ZERO-COST MEMORY ANSWER
    // -----------------------------------
    const direct = await checkDirectMemoryAnswer(userId, message);

    if (direct) {
      convoMap[userId].push({ role: "assistant", content: direct.reply });

      return res.json({
        reply: direct.reply,
        from: "memory",
      });
    }

    // Step 1b: RULE-BASED HANDLERS (math, conversions, date/time, recall, greetings)
    const ruleResult = await handleRuleBased(userId, message);
    if (ruleResult) {
      convoMap[userId].push({ role: "assistant", content: ruleResult.reply });
      return res.json({
        reply: ruleResult.reply,
        from: ruleResult.from || "rule",
      });
    }

    // -----------------------------------
    // Step 2: Classifier (cheap call)
    // -----------------------------------
    if (type === "openai") {
      const classifierResp = await callResponses({
        model: "gpt-4o-mini",
        input: [
          { role: "system", content: promtToStore() },
          { role: "user", content: classifierPrompt(message) },
        ],
        max_output_tokens: 32,
      });
      const classifierText =
        (classifierResp.output_text || "")
          .trim()
          .toLowerCase()
          .split(/\s+/)[0] || "";
      wantsExtract = classifierText === "yes";
    } else {
      const classifierPromptText =
        promtToStore() + "\n\nMessage: " + message + "\nAnswer only yes or no.";

      const classifierText = (await callOllama(classifierPromptText))
        .toLowerCase()
        .trim();

      wantsExtract = classifierText.startsWith("yes");
    }

    // -----------------------------------
    // Step 3: Extraction (only if needed)
    // -----------------------------------

    if (wantsExtract) {
      if (type === "openai") {
        try {
          const extractResp = await callResponses({
            model: "gpt-4o-mini",
            input: [
              { role: "system", content: "Extract a single JSON memory." },
              { role: "user", content: extractorPrompt(message) },
            ],
            max_output_tokens: 120,
          });

          let extractedJSON = (extractResp.output_text || "").trim();
          const firstJson = extractedJSON.match(/\{[\s\S]*\}/);
          if (firstJson) extractedJSON = firstJson[0];

          const parsed = JSON.parse(extractedJSON);
          const coll = db.collection("ai_memories");

          for (const [key, value] of Object.entries(parsed)) {
            if (!value) continue;
            await coll.updateOne(
              { userId, key },
              { $set: { userId, key, value, updatedAt: new Date() } },
              { upsert: true }
            );
          }
        } catch (e) {
          console.warn("Extraction failed:", e.message);
        }
      } else {
        const extractPromptText = extractorPrompt(message);

        const extractedText = await callOllama(extractPromptText);

        const jsonMatch = extractedText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);

          const coll = db.collection("ai_memories");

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

    // -----------------------------------
    // Step 4: Build memory injection
    // -----------------------------------
    const memoryInjection = await getMemoryInjection(userId);

    // -----------------------------------
    // Step 5: Build chat prompt
    // -----------------------------------
    const history = convoMap[userId].slice(-8);
    const inputs = [{ role: "system", content: systemPromptForChat }];
    if (memoryInjection) {
      inputs.push({ role: "system", content: memoryInjection });
    }
    for (const m of history) inputs.push(m);

    //chat call
    let assistantText = "";

    if (type === "openai") {
      const chatResp = await callResponses({
        model: "gpt-4o-mini",
        input: inputs,
        max_output_tokens: 400,
      });
      assistantText = (chatResp.output_text || "").trim();
    } else {
      let finalPrompt = systemPromptForChat + "\n";

      if (memoryInjection) finalPrompt += memoryInjection;

      finalPrompt += "\nConversation:\n";

      for (const m of history) {
        finalPrompt += `${m.role.toUpperCase()}: ${m.content}\n`;
      }

      finalPrompt += `USER: ${message}\nASSISTANT:`;

      assistantText = await callOllama(finalPrompt);
    }

    convoMap[userId].push({ role: "assistant", content: assistantText });

    res.json({ reply: assistantText, from: type });
  } catch (err) {
    console.error("CHAT ERROR:", err?.response?.data || err.message || err);
    res.status(500).json({ error: "chat_error", detail: err?.message || "" });
  }
});

// POST /api/reset { userId }
// Clears ONLY ephemeral conversation, keeps long-term DB memories
app.post("/api/reset", (req, res) => {
  const { userId = "default" } = req.body || {};
  convoMap[userId] = []; // clear in-memory convo
  res.json({ ok: true, message: "Conversation reset. Memories are intact." });
});

// POST /api/forget { userId, key }
// Deletes a single memory field (name / age / location etc)
app.post("/api/forget", async (req, res) => {
  const { userId = "default", key } = req.body || {};

  if (!key) {
    return res
      .status(400)
      .json({ error: "key required. Example: name, age, location" });
  }

  try {
    const result = await db
      .collection("ai_memories")
      .deleteOne({ userId, key });

    if (result.deletedCount === 0) {
      return res.json({ ok: false, message: "Memory not found." });
    }

    res.json({ ok: true, message: `Deleted memory key: ${key}` });
  } catch (e) {
    console.error("FORGET ERROR:", e);
    res.status(500).json({ error: "failed" });
  }
});

// POST /api/delete-account { userId }
// Deletes ALL persistent memories + ephemeral conversation
app.post("/api/delete-account", async (req, res) => {
  const { userId = "default" } = req.body || {};

  try {
    // delete all memories for the user
    await db.collection("ai_memories").deleteMany({ userId });

    // delete ephemeral memory
    delete convoMap[userId];

    res.json({ ok: true, message: "All user memories deleted." });
  } catch (e) {
    console.error("DELETE ACCOUNT ERROR:", e);
    res.status(500).json({ error: "failed" });
  }
});

// GET /api/memories?userId=...
// Returns all stored long-term memories (structured)
app.get("/api/memories", async (req, res) => {
  const userId = req.query.userId || "default";

  try {
    const rows = await db
      .collection("ai_memories")
      .find({ userId })
      .sort({ updatedAt: 1 })
      .toArray();

    res.json({ memories: rows });
  } catch (e) {
    console.error("MEMORY FETCH ERROR:", e);
    res.status(500).json({ error: "failed" });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
