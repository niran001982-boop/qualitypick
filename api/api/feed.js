export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const targetUrl = req.query.url ? String(req.query.url) : '';
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return res.status(400).json({ error: 'กรุณาระบุพารามิเตอร์ url ที่ถูกต้อง' });
  }

  try {
    const response = await fetch(targetUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; QualityPickBot/1.0)'
      }
    });

    if (!response.ok) {
      return res.status(response.status).json({
        error: `ดึงข้อมูลไม่สำเร็จ (HTTP ${response.status})`
      });
    }

    const contentType = response.headers.get('content-type') || 'text/plain; charset=utf-8';
    const text = await response.text();
    res.setHeader('Content-Type', contentType);
    return res.status(200).send(text);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
