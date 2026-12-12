import { GoogleGenAI } from "@google/genai";

const MODEL_NAME = process.env.GEMINI_MODEL || "gemini-4-hydrogen";

const sourcedFieldSchema = {
  type: "object",
  properties: {
    value: {
      type: "string",
      description: "Verified fact, or 'Not specified' if not confidently found."
    },
    source_type: {
      type: "string",
      enum: ["from_pasted_link", "from_the_web", "not_found"]
    },
    source_label: {
      type: "string",
      description: "Short human-readable label like 'Luma Page', 'Devfolio', or 'Not listed'."
    },
    source_url: {
      type: "string",
      description: "Direct https URL where this detail was verified, or empty string if not_found."
    }
  },
  required: ["value", "source_type", "source_label", "source_url"]
};

const eventDossierSchema = {
  type: "object",
  properties: {
    event_name: { type: "string" },
    organizer: { type: "string" },
    event_category: {
      type: "string",
      enum: [
        "Tech Hackathon",
        "Management / Case Fest",
        "Competitive Coding / CTF",
        "Workshop / Conference"
      ]
    },
    enrichment_status: {
      type: "string",
      enum: ["complete_on_page", "enriched_from_web", "partial_only"]
    },
    enrichment_note: {
      type: "string",
      description: "One-sentence explanation of what was found on the pasted page vs. enriched from official web sources, or why only basic details are shown."
    },
    tldr: {
      type: "string",
      description: "2-3 sentence plain-language summary of what the event is and who it is for."
    },
    details: {
      type: "object",
      properties: {
        dates_and_timings: sourcedFieldSchema,
        registration_deadline: sourcedFieldSchema,
        mode_and_venue: sourcedFieldSchema,
        eligibility: sourcedFieldSchema,
        team_size: sourcedFieldSchema,
        registration_fee: sourcedFieldSchema,
        theme_and_tracks: sourcedFieldSchema,
        prizes: sourcedFieldSchema,
        judging_criteria: sourcedFieldSchema,
        registration_link: sourcedFieldSchema
      },
      required: [
        "dates_and_timings",
        "registration_deadline",
        "mode_and_venue",
        "eligibility",
        "team_size",
        "registration_fee",
        "theme_and_tracks",
        "prizes",
        "judging_criteria",
        "registration_link"
      ]
    },
    quick_questions: {
      type: "array",
      items: { type: "string" },
      description: "4 high-intent student follow-up questions tailored to this specific event."
    },
    prep_guide: {
      type: "object",
      properties: {
        strategy_summary: {
          type: "string",
          description: "Tailored 2-sentence preparation strategy matching the event_category."
        },
        prerequisites: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              category: { type: "string" },
              why_it_matters: { type: "string" }
            },
            required: ["title", "category", "why_it_matters"]
          }
        },
        recommended_tools: {
          type: "array",
          items: { type: "string" }
        },
        checklist: {
          type: "array",
          items: { type: "string" }
        }
      },
      required: ["strategy_summary", "prerequisites", "recommended_tools", "checklist"]
    }
  },
  required: [
    "event_name",
    "organizer",
    "event_category",
    "enrichment_status",
    "enrichment_note",
    "tldr",
    "details",
    "quick_questions",
    "prep_guide"
  ]
};

function parseJsonSafe(rawText) {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/, "");
  return JSON.parse(cleaned);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: "Missing GEMINI_API_KEY in server environment." });
  }

  const { url } = req.body || {};
  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "Please provide a valid event URL." });
  }

  let normalizedUrl = url.trim();
  if (!/^https?:\/\//i.test(normalizedUrl)) {
    normalizedUrl = `https://${normalizedUrl}`;
  }

  try {
    new URL(normalizedUrl);
  } catch {
    return res.status(400).json({ error: "Invalid URL format. Include a valid domain." });
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

  const systemInstruction = `You are EventLens, a strict, fact-verified student event intelligence engine.

Follow this exact 4-step Smart Event Enrichment workflow:
1. READ PASTED LINK FIRST: Use URL Context to inspect the exact submitted URL. Extract anchor facts: event_name, organizer, venue/city, date, and timings.
2. AUDIT MISSING DETAILS: Check if key fields (eligibility, team_size, theme_and_tracks, prizes, judging_criteria, registration_deadline, registration_fee, registration_link) are missing or marked TBA on the pasted page.
3. SMART WEB ENRICHMENT WITH ANTI-COLLISION CROSS-CHECK:
   - If any key details are missing, use Google Search with the event name + organizer + venue/year to locate official sources (official event website, Devfolio, Unstop, Devpost, MLH, organizer pages, or official announcements).
   - CROSS-CHECK strictly before merging: an external page MUST match at least 2 of 3 anchors (same event name/edition, matching date window, matching organizer or venue/city). Discard older years or similarly named events in different cities.
   - If you cannot confidently find an official match, set enrichment_status to "partial_only", keep only verified basic details from the pasted page, and mark missing fields as value: "Not specified", source_type: "not_found", source_label: "Not publicly listed", source_url: "". NEVER guess or invent rules, fees, or prizes.
4. PROVENANCE TAGGING & ADAPTIVE PREP GUIDE:
   - Tag every field in details as "from_pasted_link" (with the pasted URL) or "from_the_web" (with the exact verified external URL) or "not_found".
   - Adapt prep_guide to event_category:
     * Tech Hackathon -> APIs, frameworks/stacks matched to tracks, rapid MVP deployment, demo & pitch prep.
     * Management / Case Fest -> Case-study frameworks (SWOT, 3Cs, GTM), market sizing (TAM/SAM/SOM), financial logic, deck storytelling.
     * Competitive Coding / CTF -> Core algorithms/categories, toolchain setup, time strategy.
     * Workshop / Conference -> Foundational concepts, laptop/tool prerequisites, networking questions.`;

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `Analyze and enrich this event link for a college student:\n${normalizedUrl}`,
      config: {
        systemInstruction,
        tools: [{ urlContext: {} }, { googleSearch: {} }],
        responseMimeType: "application/json",
        responseJsonSchema: eventDossierSchema,
        temperature: 0.2
      }
    });

    const dossier = parseJsonSafe(response.text || "{}");

    // Collect verified web citations returned by Gemini Grounding & URL Context metadata
    const candidate = response.candidates?.[0];
    const groundingChunks = candidate?.groundingMetadata?.groundingChunks || [];
    const urlMetadata = candidate?.urlContextMetadata?.urlMetadata || [];

    const sourceMap = new Map();
    sourceMap.set(normalizedUrl, {
      title: "Pasted Event Link",
      url: normalizedUrl,
      origin: "pasted_link"
    });

    for (const item of urlMetadata) {
      if (item.retrievedUrl && !sourceMap.has(item.retrievedUrl)) {
        sourceMap.set(item.retrievedUrl, {
          title: item.retrievedUrl,
          url: item.retrievedUrl,
          origin: "url_context"
        });
      }
    }

    for (const chunk of groundingChunks) {
      if (chunk.web?.uri) {
        sourceMap.set(chunk.web.uri, {
          title: chunk.web.title || chunk.web.uri,
          url: chunk.web.uri,
          origin: "google_search"
        });
      }
    }

    return res.status(200).json({
      submitted_url: normalizedUrl,
      analyzed_at: new Date().toISOString(),
      dossier,
      verified_sources: Array.from(sourceMap.values())
    });
  } catch (err) {
    console.error("Analyze API Error:", err);
    return res.status(500).json({
      error: "Failed to analyze the event link. Ensure the URL is publicly accessible and try again.",
      details: err.message
    });
  }
}