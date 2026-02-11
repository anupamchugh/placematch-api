// Vercel serverless function — parses a Google Maps shared list URL
// Same logic as gmaps-list Python CLI, ported to JS

const API_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const url = req.query.url;
  if (!url) {
    return res.status(400).json({ error: "Missing ?url= parameter" });
  }

  // Basic validation — only allow Google Maps URLs
  if (
    !url.includes("maps.app.goo.gl") &&
    !url.includes("google.com/maps") &&
    !url.includes("goo.gl/maps")
  ) {
    return res.status(400).json({ error: "URL must be a Google Maps link" });
  }

  try {
    // Step 1: Follow short-link redirects (no browser UA — gets proper 302s)
    const pageResp = await fetch(url, { redirect: "follow" });
    if (!pageResp.ok) {
      return res
        .status(502)
        .json({ error: `Google returned ${pageResp.status}` });
    }
    const pageHtml = await pageResp.text();

    // Step 2: Extract entitylist/getlist preload URL
    const match = pageHtml.match(/href="([^"]*entitylist\/getlist[^"]*)"/);
    if (!match) {
      return res.status(422).json({
        error:
          "Could not find place list data. The link may be private, invalid, or not a shared list.",
      });
    }

    let apiUrl = decodeHTMLEntities(match[1]);
    if (apiUrl.startsWith("/")) {
      apiUrl = "https://www.google.com" + apiUrl;
    }

    // Step 3: Fetch the API endpoint (needs browser UA)
    const apiResp = await fetch(apiUrl, {
      headers: { "User-Agent": API_UA },
    });
    if (!apiResp.ok) {
      return res
        .status(502)
        .json({ error: `Google API returned ${apiResp.status}` });
    }
    const raw = await apiResp.text();

    // Step 4: Strip XSSI prefix and parse
    const stripped = stripXSSI(raw);
    const data = JSON.parse(stripped);

    if (!Array.isArray(data) || data.length === 0 || !Array.isArray(data[0])) {
      return res.status(422).json({ error: "Unexpected response structure" });
    }

    const root = data[0];

    const listName =
      root.length > 4 && typeof root[4] === "string" ? root[4] : "Imported";

    let owner = null;
    if (
      root.length > 3 &&
      Array.isArray(root[3]) &&
      root[3].length > 0 &&
      typeof root[3][0] === "string"
    ) {
      owner = root[3][0];
    }

    const items = root.length > 8 && Array.isArray(root[8]) ? root[8] : [];

    const places = [];
    for (const item of items) {
      if (!Array.isArray(item) || item.length <= 2) continue;
      const name = typeof item[2] === "string" ? item[2] : null;
      if (!name) continue;

      const info =
        item.length > 1 && Array.isArray(item[1]) ? item[1] : null;

      let address = null;
      let latitude = null;
      let longitude = null;
      let google_place_id = null;
      let google_maps_url = null;

      if (info) {
        // Address
        if (info.length > 2 && typeof info[2] === "string" && info[2]) {
          address = info[2];
        } else if (
          info.length > 4 &&
          typeof info[4] === "string" &&
          info[4]
        ) {
          address = info[4];
        }

        // Coordinates
        if (info.length > 5 && Array.isArray(info[5]) && info[5].length > 3) {
          if (typeof info[5][2] === "number") latitude = info[5][2];
          if (typeof info[5][3] === "number") longitude = info[5][3];
        }

        // Place ID
        if (info.length > 7 && typeof info[7] === "string") {
          google_place_id = info[7];
          google_maps_url = `https://www.google.com/maps/place/?q=place_id:${google_place_id}`;
        }
      }

      places.push({
        name,
        address,
        latitude,
        longitude,
        google_place_id,
        google_maps_url,
      });
    }

    return res.status(200).json({ list_name: listName, owner, places });
  } catch (err) {
    return res
      .status(500)
      .json({ error: "Failed to fetch list: " + err.message });
  }
}

function stripXSSI(raw) {
  let i = 0;
  while (i < raw.length && ")]}'\n\\".includes(raw[i])) {
    i++;
  }
  return raw.substring(i);
}

function decodeHTMLEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
