import { GoogleGenAI } from "@google/genai";

const MODEL_NAME = process.env.GEMINI_MODEL || "gemini-4-hydrogen";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: "Missing GEMINI_API_KEY in server environment." });
  }

  const { question, eventDossier, submittedUrl, history = [] } = req.body || {};

  if (!question || !eventDossier) {
    return res.status(400).json({ error: "Missing question or event dossier context." });
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

  const systemInstruction = `You are EventLens Q&A, a factual assistant answering student questions about ONE specific event.

VERIFIED EVENT DOSSIER (Original URL: ${submittedUrl}):
${JSON.stringify(eventDossier, null, 2)}

Rules:
- Answer concisely and directly in plain language.
- Base your answer primarily on the Verified Event Dossier above.
- If the student asks about a specific detail not present in the dossier, use Google Search to check official sources for "${eventDossier.event_name}" by "${eventDossier.organizer}".
- If the detail is genuinely not listed anywhere officially, say clearly: "This isn't confirmed on the official event page or web sources—check directly with the organizer." Never guess.
- When referencing a rule or detail, briefly mention whether it came from the pasted link or an official web source.`;

  const contents = [
    ...history.slice(-8).map((msg) => ({
      role: msg.role === "user" ? "user" : "model",
      parts: [{ text: msg.text }]
    })),
    { role: "user", parts: [{ text: question }] }
  ];

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents,
      config: {
        systemInstruction,
        tools: [{ googleSearch: {} }],
        temperature: 0.2
      }
    });

    const groundingChunks =
      response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources = groundingChunks
      .filter((c) => c.web?.uri)
      .map((c) => ({ title: c.web.title || c.web.uri, url: c.web.uri }));

    return res.status(200).json({
      answer: response.text || "I could not generate an answer for that question.",
      sources
    });
  } catch (err) {
    console.error("Chat API Error:", err);
    return res.status(500).json({
      error: "Failed to answer question.",
      details: err.message
    });
  }
}