export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const targetUrl = req.query.url;
  if (!targetUrl) {
    return res.status(400).json({ error: "Missing url parameter" });
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (err) {
    return res.status(400).json({ error: "Invalid URL" });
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
      headers: {
        "User-Agent": "QualityPick-FeedProxy/1.0"
      }
    });

    if (!upstream.ok) {
      return res.status(upstream.status).json({ error: "Upstream error " + upstream.status });
    }

    const contentType = upstream.headers.get("content-type") || "text/csv; charset=utf-8";
    const buffer = Buffer.from(await upstream.arrayBuffer());

    res.setHeader("Content-Type", contentType);
    return res.status(200).send(buffer);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}