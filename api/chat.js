import { GoogleGenAI } from "@google/genai";

const MODEL_NAME = process.env.GEMINI_MODEL || "gemini-4-hydrogen";

function extractCitations(interaction) {
  const citations = [];
  for (const step of interaction.steps || []) {
    if (step.type === "model_output") {
      for (const contentBlock of step.content || []) {
        if (contentBlock.type === "text" && contentBlock.annotations) {
          for (const annotation of contentBlock.annotations) {
            if (annotation.type === "url_citation" && annotation.url) {
              citations.push({
                title: annotation.title || annotation.url,
                url: annotation.url
              });
            }
          }
        }
      }
    }
  }
  return citations;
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
    let interaction;

    if (previousInteractionId) {
      interaction = await ai.interactions.create({
        model: MODEL_NAME,
        input: question,
        previous_interaction_id: previousInteractionId,
        tools: [{ type: "google_search" }]
      });
    } else {
      const firstTurnInput = `You are EventLens Q&A, a factual assistant answering student questions about ONE specific event.

VERIFIED EVENT DOSSIER (Original URL: ${submittedUrl}):
${JSON.stringify(eventDossier, null, 2)}

Rules:
- Answer concisely and directly in plain language.
- Base your answer primarily on the Verified Event Dossier above.
- If the student asks about a specific detail not present in the dossier, use Google Search to check official sources for "${eventDossier.event_name}" by "${eventDossier.organizer}".
- If the detail is genuinely not listed anywhere officially, say clearly: "This isn't confirmed on the official event page or web sources—check directly with the organizer." Never guess.
- Briefly note whether the answer came from the pasted link or an official web source.

STUDENT QUESTION: ${question}`;

      interaction = await ai.interactions.create({
        model: MODEL_NAME,
        input: firstTurnInput,
        tools: [{ type: "google_search" }]
      });
    }

    return res.status(200).json({
      answer: interaction.output_text || "I could not generate an answer for that question.",
      sources: extractCitations(interaction),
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