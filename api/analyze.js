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

function cleanTitle(raw = "") {
  return raw
    .replace(/\s*[·|\-–—]\s*(Luma|Lu\.ma|Devfolio|Unstop|Devpost|Eventbrite|Meetup).*\$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function findEventInJsonLd(node) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findEventInJsonLd(item);
      if (found) return found;
    }
    return null;
  }
  const typeVal = Array.isArray(node["@type"]) ? node["@type"].join(" ") : String(node["@type"] || "");
  if (/Event/i.test(typeVal)) return node;
  if (node["@graph"]) return findEventInJsonLd(node["@graph"]);
  return null;
}

async function fetchPageSnapshot(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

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

    if (!response.ok) return { ok: false, text: "", anchors: {} };

    const html = await response.text();

    const jsonLdBlocks = [];
    const anchors = { name: "", organizer: "", location: "" };
    const ldRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let match;
    while ((match = ldRegex.exec(html)) !== null) {
      const rawJson = match[1].trim();
      jsonLdBlocks.push(rawJson);
      try {
        const parsed = JSON.parse(rawJson);
        const ev = findEventInJsonLd(parsed);
        if (ev) {
          if (ev.name && !anchors.name) anchors.name = String(ev.name).trim();
          if (ev.organizer && !anchors.organizer) {
            const org = Array.isArray(ev.organizer) ? ev.organizer[0] : ev.organizer;
            anchors.organizer = typeof org === "string" ? org : String(org?.name || "").trim();
          }
          if (ev.location && !anchors.location) {
            const loc = Array.isArray(ev.location) ? ev.location[0] : ev.location;
            anchors.location =
              typeof loc === "string"
                ? loc
                : String(loc?.name || loc?.address?.addressLocality || "").trim();
          }
        }
      } catch {
        // Ignore malformed JSON-LD blocks
      }
    }

    const ogTitleMatch = html.match(
      /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
    );
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const metaDescMatch = html.match(
      /<meta[^>]+(?:name=["']description["']|property=["']og:description["'])[^>]+content=["']([^"']+)["']/i
    );

    if (!anchors.name) {
      anchors.name = cleanTitle(ogTitleMatch?.[1] || titleMatch?.[1] || "");
    }

    const visibleText = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 9000);

    const summary = [
      titleMatch ? `PAGE TITLE: ${titleMatch[1].trim()}` : "",
      metaDescMatch ? `META DESCRIPTION: ${metaDescMatch[1].trim()}` : "",
      jsonLdBlocks.length ? `STRUCTURED JSON-LD:\n${jsonLdBlocks.join("\n").slice(0, 5000)}` : "",
      visibleText ? `PAGE TEXT:\n${visibleText}` : ""
    ]
      .filter(Boolean)
      .join("\n\n");

    return { ok: summary.length > 80, text: summary, anchors };
  } catch {
    return { ok: false, text: "", anchors: {} };
  } finally {
    clearTimeout(timeout);
  }
}

async function tavilyExtract(url) {
  if (!process.env.TAVILY_API_KEY) return "";
  try {
    const res = await fetch("https://api.tavily.com/extract", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.TAVILY_API_KEY}`
      },
      body: JSON.stringify({ urls: [url] })
    });
    if (!res.ok) return "";
    const data = await res.json();
    return (data.results?.[0]?.raw_content || "").slice(0, 9000);
  } catch {
    return "";
  }
}

async function tavilySearch(query, maxResults = 5) {
  if (!process.env.TAVILY_API_KEY || !query.trim()) return [];
  try {
    const res = await fetch("https://api.tavily.com/search", {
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
        content: (r.content || "").slice(0, 1500)
      }));
  } catch {
    return [];
  }
}

function parseJsonSafe(rawText = "") {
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
    // 1. Read the pasted event page (direct fetch + Tavily extract fallback for JS-heavy pages)
    let pageSnapshot = await fetchPageSnapshot(normalizedUrl);
    if (!pageSnapshot.ok && process.env.TAVILY_API_KEY) {
      const extracted = await tavilyExtract(normalizedUrl);
      if (extracted) {
        pageSnapshot = { ok: true, text: `EXTRACTED PAGE CONTENT:\n${extracted}`, anchors: pageSnapshot.anchors };
      }
    }

    // 2. Smart Web Enrichment via Tavily Search (Free Tier, no Gemini Search Grounding billing needed)
    const { name, organizer, location } = pageSnapshot.anchors || {};
    const searchQuery = name
      ? `"${name}" ${organizer} ${location} rules tracks prizes eligibility registration`.replace(/\s+/g, " ").trim()
      : `${normalizedUrl} event rules tracks prizes eligibility`;

    const webResults = await tavilySearch(searchQuery, 5);

    const sourceMap = new Map();
    sourceMap.set(normalizedUrl, {
      title: name || "Pasted Event Link",
      url: normalizedUrl,
      origin: "pasted_link"
    });

    for (const r of webResults) {
      if (!sourceMap.has(r.url)) {
        sourceMap.set(r.url, {
          title: r.title,
          url: r.url,
          origin: "web_search"
        });
      }
    }

    const verifiedSources = Array.from(sourceMap.values());

    // 3. Single Gemini call: cross-check anchors, merge verified facts, build adaptive prep guide -> strict JSON
    const prompt = `You are EventLens, a strict, fact-verified student event intelligence engine.

SUBMITTED EVENT URL: ${normalizedUrl}

--- CONTENT FROM PASTED LINK ---
${pageSnapshot.ok ? pageSnapshot.text : "Could not directly read the pasted URL body."}

--- EXTERNAL WEB SEARCH RESULTS (FOR SMART ENRICHMENT) ---
${
  webResults.length
    ? JSON.stringify(webResults, null, 2)
    : process.env.TAVILY_API_KEY
      ? "No matching external web results found."
      : "External web search is not configured (TAVILY_API_KEY missing)."
}

Follow these strict rules to produce the JSON dossier:
1. EXTRACT ANCHOR IDENTITY from the pasted link content first: event name, organizer, venue/city, date, and timings.
2. ANTI-COLLISION CROSS-CHECK before using ANY external web result:
   - Only merge facts from an external search result if it matches at least 2 of 3 anchors from the pasted link (same event name/edition, same date window, same organizer or venue/city).
   - Discard results from previous years or similarly named events in different cities.
3. PROVENANCE TAGGING (CRITICAL):
   - If a detail came from the pasted link: source_type = "from_pasted_link", source_url = "${normalizedUrl}", source_label = short platform name (e.g., "Luma Page", "Event Page").
   - If a missing detail was filled from a verified external web result: source_type = "from_the_web", source_url = that exact result's "url", source_label = short domain/site label (e.g., "Devfolio", "Unstop", "Official Site").
   - If a detail is NOT confirmed in either source: value = "Not specified", source_type = "not_found", source_label = "Not publicly listed", source_url = "". NEVER guess fees, prizes, team sizes, or deadlines.
4. ENRICHMENT STATUS:
   - "enriched_from_web": at least one field was filled from verified external web results.
   - "complete_on_page": all key details were already on the pasted link.
   - "partial_only": key details remain missing after checking both sources (explain honestly in enrichment_note).
5. ADAPTIVE PREP GUIDE:
   - Classify event_category accurately and tailor prep_guide:
     * Tech Hackathon -> APIs, frameworks/stacks matched to tracks, rapid MVP deployment, demo & pitch prep.
     * Management / Case Fest -> Case frameworks (SWOT, 3Cs, GTM), market sizing (TAM/SAM/SOM), financial logic, deck storytelling.
     * Competitive Coding / CTF -> Core algorithms/categories, environment setup, time strategy.
     * Workshop / Conference -> Foundational concepts, laptop/tool setup, questions to ask.
   - Include exactly 4 practical student quick_questions tailored to this event.`;

    const interaction = await ai.interactions.create({
      model: MODEL_NAME,
      input: prompt,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: eventDossierSchema
      }
    });

    const dossier = parseJsonSafe(interaction.output_text || "{}");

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