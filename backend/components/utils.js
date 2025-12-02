// === Prompts (token-efficient) ===
export const classifierPrompt = (message) =>
  `
Decide if this message contains a long-term user fact worth saving (yes/no).
Only answer: "yes" or "no".
Message: "${message.replace(/"/g, '\\"')}"
`.trim();

export const extractorPrompt = (message) =>
  `
Extract structured long-term user facts from this message.
Return ONLY a JSON object.
Possible keys: "name", "age", "dob", "location", "likes", "dislikes", "job".
If a field is not present, do not include it.

Message: "${message.replace(/"/g, '\\"')}"
`.trim();

export const promtToStore = () =>
  `
You are a strict memory classifier.
Return ONLY "yes" or "no".

Return "YES" if the message contains **stable personal info** such as:
- name
- age
- birthday
- job / career
- long-term preferences (likes, dislikes)
- goals
- relationship status
- city or home location
- education
- long-term plans

Return "NO" for:
- greetings
- short-term states: moods, current feelings
- temporary context
- questions without personal facts
- random chat

Do NOT add any extra words.
`.trim();

export const systemPromptForChat = `You are an assistant. Use the "User Memory" lines to personalize responses.`;