// ---------- RULE-BASED HANDLERS ----------

import { create, all } from "mathjs";

const math = create(all, { number: "number" }); // safe math
// Helper: normalize message
function normalize(msg) {
  return (msg || "").toLowerCase().trim();
}

// A) Math engine
async function tryMath(message) {
  // simple patterns: "what is 2+2", "calculate 25 * (3+2)"
  const m = message.match(
    /(?:what is|calculate|eval|compute)?\s*([0-9\.\s\+\-\*\/\^\(\)]+)$/i
  );
  if (!m) return null;
  const expr = m[1].trim();
  try {
    // evaluate using mathjs safely
    const result = math.evaluate(expr);
    if (typeof result === "number" && isFinite(result)) {
      return { reply: `Result: ${result}`, from: "math" };
    }
    return null;
  } catch (e) {
    console.warn("Math eval error:", e.message);
    return null;
  }
}

// B) Unit conversions (km<->mi, kg<->lb, c<->f, m<->ft)
async function tryUnitConversion(message) {
  // distance km -> miles or miles -> km
  // weight kg -> lb or lb -> kg
  // temp c -> f or f -> c
  const lower = normalize(message);

  // km to miles: "convert 5 km to miles"
  let match = lower.match(
    /convert\s*([0-9\.]+)\s*(km|kilometers?)\s*(to)?\s*(miles|mi)/i
  );
  if (match) {
    const v = parseFloat(match[1]);
    const miles = +(v * 0.621371).toFixed(4);
    return { reply: `${v} km = ${miles} miles`, from: "conversion" };
  }
  match = lower.match(
    /convert\s*([0-9\.]+)\s*(miles|mi)\s*(to)?\s*(km|kilometers?)/i
  );
  if (match) {
    const v = parseFloat(match[1]);
    const km = +(v / 0.621371).toFixed(4);
    return { reply: `${v} miles = ${km} km`, from: "conversion" };
  }

  // kg <-> lb
  match = lower.match(
    /convert\s*([0-9\.]+)\s*(kg|kilograms?)\s*(to)?\s*(lb|lbs|pounds?)/i
  );
  if (match) {
    const v = parseFloat(match[1]);
    const lb = +(v * 2.2046226218).toFixed(4);
    return { reply: `${v} kg = ${lb} lb`, from: "conversion" };
  }
  match = lower.match(
    /convert\s*([0-9\.]+)\s*(lb|lbs|pounds?)\s*(to)?\s*(kg|kilograms?)/i
  );
  if (match) {
    const v = parseFloat(match[1]);
    const kg = +(v / 2.2046226218).toFixed(4);
    return { reply: `${v} lb = ${kg} kg`, from: "conversion" };
  }

  // Celsius <-> Fahrenheit
  match = lower.match(
    /convert\s*([0-9\.\-]+)\s*(c|°c|celsius)\s*(to)?\s*(f|°f|fahrenheit)/i
  );
  if (match) {
    const v = parseFloat(match[1]);
    const f = +((v * 9) / 5 + 32).toFixed(2);
    return { reply: `${v}°C = ${f}°F`, from: "conversion" };
  }
  match = lower.match(
    /convert\s*([0-9\.\-]+)\s*(f|°f|fahrenheit)\s*(to)?\s*(c|°c|celsius)/i
  );
  if (match) {
    const v = parseFloat(match[1]);
    const c = +(((v - 32) * 5) / 9).toFixed(2);
    return { reply: `${v}°F = ${c}°C`, from: "conversion" };
  }

  // meters <-> feet
  match = lower.match(
    /convert\s*([0-9\.]+)\s*(m|meters?)\s*(to)?\s*(ft|feet)/i
  );
  if (match) {
    const v = parseFloat(match[1]);
    const ft = +(v * 3.280839895).toFixed(4);
    return { reply: `${v} m = ${ft} ft`, from: "conversion" };
  }
  match = lower.match(
    /convert\s*([0-9\.]+)\s*(ft|feet)\s*(to)?\s*(m|meters?)/i
  );
  if (match) {
    const v = parseFloat(match[1]);
    const mval = +(v / 3.280839895).toFixed(4);
    return { reply: `${v} ft = ${mval} m`, from: "conversion" };
  }

  return null;
}

// C) Date & Time helpers
async function tryDateTime(message) {
  const lower = normalize(message);
  if (
    /what day is (today|tomorrow)/i.test(lower) ||
    lower.includes("what is the date") ||
    lower.includes("current date") ||
    lower.includes("date today") ||
    lower.includes("what is today's date")
  ) {
    const now = new Date();
    if (lower.includes("tomorrow")) {
      const t = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      return {
        reply: `Tomorrow is ${t.toLocaleDateString()}`,
        from: "datetime",
      };
    }
    return { reply: `Today is ${now.toLocaleDateString()}`, from: "datetime" };
  }
  if (
    /what time is it|current time|time now/i.test(lower) ||
    lower.includes("what is the time") ||
    lower.includes("what time it is")
  ) {
    const now = new Date();
    return {
      reply: `Current time: ${now.toLocaleTimeString()}`,
      from: "datetime",
    };
  }
  return null;
}

// D) Last N messages / recall from convoMap
async function tryRecall(userId, message) {
  const lower = normalize(message);
  const m = lower.match(
    /(last|recent)\s*(\d{1,2})\s*(messages|things|lines)?/i
  );
  if (!m) return null;
  const n = Math.min(20, parseInt(m[2], 10) || 5); // limit to 20
  const history = convoMap[userId] || [];
  if (!history.length)
    return { reply: "No recent messages found.", from: "recall" };
  const items = history
    .slice(-n)
    .map((m, i) => `${i + 1}. ${m.role}: ${m.content}`);
  return {
    reply: `Last ${items.length} messages:\n` + items.join("\n"),
    from: "recall",
  };
}

// E) Greetings / small talk quick replies
async function tryGreetings(message) {
  const lower = normalize(message);
  if (
    /^(hi|hello|hey|yo|good morning|good evening|good night)\b/i.test(lower)
  ) {
    return { reply: "Hello! How can I help you today?", from: "greeting" };
  }
  if (/(thank you|thanks)/i.test(lower)) {
    return { reply: "You're welcome.", from: "greeting" };
  }
  if (/bye|goodbye|see you|talk later/i.test(lower)) {
    return { reply: "Goodbye! Talk to you later.", from: "greeting" };
  }
  return null;
}

// Central handler that tries each rule in order
export async function handleRuleBased(userId, message) {
  // order matters: exact math -> conversion -> datetime -> recall -> greetings
  let r;

  r = await tryMath(message);
  if (r) return r;

  r = await tryUnitConversion(message);
  if (r) return r;

  r = await tryDateTime(message);
  if (r) return r;

  r = await tryRecall(userId, message);
  if (r) return r;

  r = await tryGreetings(message);
  if (r) return r;

  return null;
}