import { GoogleGenAI } from "@google/genai";

const MODEL_NAME = process.env.GEMINI_MODEL || "gemini-4-hydrogen";

async function tavilySearch(query, maxResults = 3) {
  if (!process.env.TAVILY_API_KEY || !query.trim()) return [];
  try {
    const res = await fetch("[https://api.tavily.com/search](https://api.tavily.com/search)", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.TAVILY_API_KEY}`
      },
      body: JSON.stringify({
        query: query.slice(0, 380),
        search_depth: "basic",
        max_results: maxResults
      })
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.results || [])
      .filter((r) => r.url)
      .map((r) => ({
        title: r.title || r.url,
        url: r.url,
        content: (r.content || "").slice(0, 900)
      }));
  } catch {
    return [];
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: "Missing GEMINI_API_KEY in Vercel Environment Variables." });
  }

  const { question, eventDossier, submittedUrl, previousInteractionId } = req.body || {};

  if (!question || !eventDossier) {
    return res.status(400).json({ error: "Missing question or event dossier context." });
  }

  const ai = new GoogleGenAI({});

  try {
    // Live web lookup scoped to this specific event (uses free Tavily tier, no Gemini billing needed)
    const searchQuery = `"${eventDossier.event_name || ""}" ${eventDossier.organizer || ""} ${question}`.trim();
    const webSnippets = await tavilySearch(searchQuery, 3);

    const webContextBlock = webSnippets.length
      ? `\n\nOPTIONAL WEB SEARCH SNIPPETS (use ONLY if they clearly belong to this exact event and edition):\n${JSON.stringify(webSnippets, null, 2)}`
      : "";

    let interaction;

    if (previousInteractionId) {
      interaction = await ai.interactions.create({
        model: MODEL_NAME,
        input: `STUDENT FOLLOW-UP QUESTION: ${question}${webContextBlock}`,
        previous_interaction_id: previousInteractionId
      });
    } else {
      const firstTurnInput = `You are EventLens Q&A, a factual assistant answering student questions about ONE specific event.

VERIFIED EVENT DOSSIER (Original URL: ${submittedUrl}):
${JSON.stringify(eventDossier, null, 2)}${webContextBlock}

Rules:
- Answer concisely and directly in plain language.
- Rely primarily on the Verified Event Dossier above. Only use web snippets if they clearly match this exact event, organizer, and year.
- If the detail is genuinely not listed anywhere officially, say clearly: "This isn't confirmed on the official event page or web sources—check directly with the organizer." Never guess.
- Briefly note whether the answer came from the pasted link or an official web source.

STUDENT QUESTION: ${question}`;

      interaction = await ai.interactions.create({
        model: MODEL_NAME,
        input: firstTurnInput
      });
    }

    const sources = webSnippets.map((s) => ({ title: s.title, url: s.url }));

    return res.status(200).json({
      answer: interaction.output_text || "I could not generate an answer for that question.",
      sources,
      interaction_id: interaction.id
    });
  } catch (err) {
    console.error("Chat API Error:", err);
    return res.status(500).json({
      error: "Failed to answer question.",
      details: err.message || String(err)
    });
  }
}