import { OpenAI } from "openai";

let openai = null;

function getClient() {
  if (!openai) {
    openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY
    });
  }
  return openai;
}

export async function callResponses(payload, retries = 2) {
  let lastErr;
  const client = getClient();

  for (let i = 0; i <= retries; i++) {
    try {
      return await client.responses.create(payload);
    } catch (e) {
      lastErr = e;
      const status = e?.response?.status;

      if (status === 429 || status >= 500) {
        await new Promise((r) => setTimeout(r, 300 * (i + 1)));
        continue;
      }

      throw e;
    }
  }
  throw lastErr;
}
