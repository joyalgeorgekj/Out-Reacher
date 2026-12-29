const MODEL_CHAIN = process.env.GEMINI_MODEL
  ? [process.env.GEMINI_MODEL]
  : ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'];

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function generateJSON({ systemInstruction, prompt, schema, temperature = 0.2 }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('Missing GEMINI_API_KEY environment variable.');
  }

  const body = JSON.stringify({
    system_instruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature,
      responseMimeType: 'application/json',
      responseSchema: schema
    }
  });

  let lastError;

  for (const model of MODEL_CHAIN) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body,
        signal: AbortSignal.timeout(30000)
      });

      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) throw new Error(`Empty response from ${model}.`);
        return JSON.parse(text);
      }

      const errText = await res.text();
      lastError = new Error(`Gemini API ${res.status} (${model}): ${errText}`);

      if (!RETRYABLE_STATUS.has(res.status)) {
        throw lastError; // Do not retry 400/403 client errors
      }

      const delay = 2000 * 2 ** (attempt - 1);
      console.warn(`[AI] ${model} returned ${res.status} (attempt ${attempt}/3). Retrying in ${delay}ms...`);
      await sleep(delay);
    }

    console.warn(`[AI] ${model} unavailable after 3 attempts. Trying fallback model...`);
  }

  throw lastError;
}
