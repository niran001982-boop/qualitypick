export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const targetUrl = req.query.url;
  const mode = req.query.mode || "feed";
  if (!targetUrl) {
    return res.status(400).json({ error: "Missing url parameter" });
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (err) {
    return res.status(400).json({ error: "Invalid URL" });
  }

  if (mode === "meta") {
    return handleMetaRequest(parsed, targetUrl, res);
  }

  const allowedHosts = [
    "ads.alibaba.com",
    "affiliate.shopee.co.th",
    "open.lazada.com",
    "docs.google.com"
  ];

  if (!allowedHosts.includes(parsed.hostname)) {
    return res.status(403).json({ error: "Host not allowed: " + parsed.hostname });
  }

  try {
    const upstream = await fetch(targetUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": "QualityPick-FeedProxy/1.0"
      }
    });

    if (!upstream.ok) {
      return res.status(upstream.status).json({ error: "Upstream error " + upstream.status });
    }

    const finalHost = new URL(upstream.url || targetUrl).hostname.toLowerCase();
    if (!allowedHosts.includes(finalHost)) {
      return res.status(403).json({ error: "Redirect host not allowed: " + finalHost });
    }

    const contentType = upstream.headers.get("content-type") || "text/csv; charset=utf-8";
    const buffer = Buffer.from(await upstream.arrayBuffer());

    res.setHeader("Content-Type", contentType);
    return res.status(200).send(buffer);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

function extractTitleFromSlug(urlStr) {
  try {
    const u = new URL(urlStr);
    const parts = u.pathname.split("/").filter(Boolean);
    for (const seg of parts) {
      if (seg === "dp" || seg === "gp" || seg === "product" || seg === "products" || seg === "item") continue;
      if (/^B0[A-Z0-9]{8}$/i.test(seg) || /^\d+(\.html)?$/.test(seg)) continue;
      const cleaned = decodeURIComponent(seg)
        .replace(/\.html?$/i, "")
        .replace(/-i\.\d+\.\d+$/i, "")
        .replace(/[-_]+/g, " ")
        .trim();
      if (cleaned.length >= 6 && /[a-zA-Z\u0E00-\u0E7F]/.test(cleaned)) {
        return cleaned.slice(0, 120);
      }
    }
  } catch (e) {}
  return "";
}

function detectPlatformFromHost(hostname) {
  const h = (hostname || "").toLowerCase();
  if (h.includes("amazon") || h.includes("amzn.to")) return "amazon";
  if (h.includes("shopee")) return "shopee";
  if (h.includes("lazada")) return "lazada";
  if (h.includes("alibaba")) return "alibaba";
  return "";
}

async function handleMetaRequest(parsed, targetUrl, res) {
  const allowedMetaSuffixes = [
    "amazon.com",
    "amazon.co.uk",
    "amazon.co.jp",
    "amzn.to",
    "shopee.co.th",
    "s.shopee.co.th",
    "lazada.co.th",
    "s.lazada.co.th",
    "alibaba.com"
  ];

  const host = parsed.hostname.toLowerCase();
  const isAllowed = allowedMetaSuffixes.some(
    (s) => host === s || host.endsWith("." + s)
  );
  if (!isAllowed) {
    return res.status(403).json({ error: "Meta host not allowed: " + host });
  }

  let finalUrl = targetUrl;
  let title = "";
  let price = 0;
  let blocked = false;

  try {
    const upstream = await fetch(targetUrl, {
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "th-TH,th;q=0.9,en-US;q=0.8,en;q=0.7"
      }
    });
    finalUrl = upstream.url || targetUrl;
    const finalHost = new URL(finalUrl).hostname.toLowerCase();
    const finalAllowed = allowedMetaSuffixes.some(
      (suffix) => finalHost === suffix || finalHost.endsWith("." + suffix)
    );
    if (!finalAllowed) {
      blocked = true;
      return res.status(403).json({
        finalUrl,
        platform: detectPlatformFromHost(finalHost),
        title: "",
        slugTitle: extractTitleFromSlug(finalUrl),
        price: 0,
        blocked: true,
        error: "Redirect host not allowed: " + finalHost
      });
    }
    const html = await upstream.text();

    const ogTitle =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    const docTitle = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const rawTitle = (ogTitle && ogTitle[1]) || (docTitle && docTitle[1]) || "";

    const cleanedTitle = rawTitle
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();

    if (
      !upstream.ok ||
      /robot check|captcha|access denied|sorry! something went wrong/i.test(cleanedTitle) ||
      /^amazon\.com$/i.test(cleanedTitle)
    ) {
      blocked = true;
    } else if (cleanedTitle) {
      title = cleanedTitle.slice(0, 140);
    }

    const priceMatch =
      html.match(/property=["'](?:og:price:amount|product:price:amount)["'][^>]+content=["']([\d.,]+)["']/i) ||
      html.match(/"price"\s*:\s*"?([\d.,]+)"?/i);
    if (priceMatch && priceMatch[1]) {
      const p = parseFloat(priceMatch[1].replace(/,/g, ""));
      if (!isNaN(p) && p > 0) price = p;
    }
  } catch (err) {
    blocked = true;
  }

  const slugTitle = extractTitleFromSlug(finalUrl) || extractTitleFromSlug(targetUrl);
  if (!title && slugTitle) {
    title = slugTitle;
  }

  let finalHost = host;
  try {
    finalHost = new URL(finalUrl).hostname.toLowerCase();
  } catch (e) {}

  return res.status(200).json({
    finalUrl,
    platform: detectPlatformFromHost(finalHost),
    title,
    slugTitle,
    price,
    blocked
  });
}