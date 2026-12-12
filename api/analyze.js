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
      description: "Short label like 'Luma Page', 'Devfolio', or 'Not listed'."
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
    enrichment_note: { type: "string" },
    tldr: { type: "string" },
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
      items: { type: "string" }
    },
    prep_guide: {
      type: "object",
      properties: {
        strategy_summary: { type: "string" },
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

async function fetchPageSnapshot(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      }
    });

    if (!response.ok) return { ok: false, text: "" };

    const html = await response.text();

    const jsonLdBlocks = [];
    const ldRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let match;
    while ((match = ldRegex.exec(html)) !== null) {
      jsonLdBlocks.push(match[1].trim());
    }

    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const metaDescMatch = html.match(
      /<meta[^>]+(?:name=["']description["']|property=["']og:description["'])[^>]+content=["']([^"']+)["']/i
    );

    const visibleText = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 10000);

    const summary = [
      titleMatch ? `PAGE TITLE: ${titleMatch[1].trim()}` : "",
      metaDescMatch ? `META DESCRIPTION: ${metaDescMatch[1].trim()}` : "",
      jsonLdBlocks.length ? `STRUCTURED JSON-LD:\n${jsonLdBlocks.join("\n").slice(0, 6000)}` : "",
      visibleText ? `PAGE TEXT:\n${visibleText}` : ""
    ]
      .filter(Boolean)
      .join("\n\n");

    return { ok: true, text: summary };
  } catch {
    return { ok: false, text: "" };
  } finally {
    clearTimeout(timeout);
  }
}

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
                url: annotation.url,
                origin: "google_search"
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

  const ai = new GoogleGenAI({});

  try {
    // 1. Fetch pasted page directly (captures Luma/Devfolio/Unstop HTML + JSON-LD)
    const pageSnapshot = await fetchPageSnapshot(normalizedUrl);

    // 2. Step 1: Smart Event Enrichment using Google Search tool
    const researchPrompt = `You are EventLens, a strict, fact-verified student event intelligence researcher.

SUBMITTED EVENT URL: ${normalizedUrl}

${
  pageSnapshot.ok && pageSnapshot.text
    ? `EXTRACTED CONTENT FROM THE PASTED LINK:\n${pageSnapshot.text}`
    : `Note: Direct HTML fetch could not read the page body. Use Google Search to look up "${normalizedUrl}" and official event details.`
}

Execute this exact 4-step workflow:
1. EXTRACT ANCHOR IDENTITY from the pasted link content: exact event name, organizer, venue/city, date, and timings.
2. AUDIT MISSING DETAILS: Check if eligibility, team size, registration deadline, registration fee, theme/tracks, prizes, judging criteria, or registration link are missing or TBA on the pasted page.
3. SMART WEB ENRICHMENT: If any details are missing, use Google Search with the event name + organizer + venue/year to locate official sources (official event site, Devfolio, Unstop, Devpost, MLH, organizer announcements).
   - ANTI-COLLISION RULE: Only merge external details if the source matches at least 2 of 3 anchors (same event name/edition, same date window, same organizer or venue/city). Discard older years or events in other cities.
   - HONESTY RULE: If a detail is not confirmed on the pasted link or a verified matching web source, state "Not specified". NEVER guess or invent fees, prizes, or rules.
4. PRODUCE A DETAILED RESEARCH DOSSIER listing every verified field and explicitly marking whether each fact came from [PASTED LINK] or [WEB SOURCE: <exact URL>]. Also identify the event category (Tech Hackathon, Management / Case Fest, Competitive Coding / CTF, or Workshop / Conference) and tailored preparation topics/tools.`;

    const researchInteraction = await ai.interactions.create({
      model: MODEL_NAME,
      input: researchPrompt,
      tools: [{ type: "google_search" }]
    });

    const researchNotes = researchInteraction.output_text || "";
    const webCitations = extractCitations(researchInteraction);

    const sourceMap = new Map();
    sourceMap.set(normalizedUrl, {
      title: "Pasted Event Link",
      url: normalizedUrl,
      origin: "pasted_link"
    });

    for (const cite of webCitations) {
      if (!sourceMap.has(cite.url)) {
        sourceMap.set(cite.url, cite);
      }
    }

    const verifiedSources = Array.from(sourceMap.values());

    // 3. Step 2: Format verified research notes into strict JSON schema
    const formatPrompt = `Convert the verified event research below into the required JSON schema.

PASTED URL: ${normalizedUrl}

VERIFIED WEB SOURCES FOUND:
${JSON.stringify(verifiedSources, null, 2)}

RESEARCH NOTES:
${researchNotes}

Strict mapping rules:
- For any detail found on the pasted page: source_type = "from_pasted_link", source_url = "${normalizedUrl}".
- For any detail enriched from an external web source: source_type = "from_the_web", source_url = the matching verified URL from VERIFIED WEB SOURCES FOUND (or exact URL cited in research notes).
- For any detail not confirmed: value = "Not specified", source_type = "not_found", source_label = "Not publicly listed", source_url = "".
- Set enrichment_status to:
  * "enriched_from_web" if at least one missing field was filled from verified web sources,
  * "complete_on_page" if the pasted page already had all major details,
  * "partial_only" if key details remain missing after searching.
- Tailor prep_guide specifically to event_category:
  * Tech Hackathon -> APIs, frameworks/stacks matched to tracks, rapid MVP deployment, demo & pitch prep.
  * Management / Case Fest -> Case frameworks (SWOT, 3Cs, GTM), market sizing (TAM/SAM/SOM), financial logic, deck storytelling.
  * Competitive Coding / CTF -> Core algorithms/categories, toolchain setup, time management.
  * Workshop / Conference -> Prerequisite concepts, laptop/tool setup, questions to ask.
- Provide exactly 4 useful student quick_questions tailored to this event.`;

    const structuredInteraction = await ai.interactions.create({
      model: MODEL_NAME,
      input: formatPrompt,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: eventDossierSchema
      }
    });

    const dossier = JSON.parse(structuredInteraction.output_text);

    return res.status(200).json({
      submitted_url: normalizedUrl,
      analyzed_at: new Date().toISOString(),
      dossier,
      verified_sources: verifiedSources
    });
  } catch (err) {
    console.error("Analyze API Error:", err);
    return res.status(500).json({
      error: "Failed to analyze the event link.",
      details: err.message || String(err)
    });
  }
}