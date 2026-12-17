import crypto from 'crypto';

function generateSign(apiPath, params, appSecret) {
  const sortedKeys = Object.keys(params).sort();
  let signString = apiPath;
  for (const key of sortedKeys) {
    signString += key + params[key];
  }
  return crypto
    .createHmac('sha256', appSecret)
    .update(signString, 'utf8')
    .digest('hex')
    .toUpperCase();
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const appKey = process.env.LAZADA_APP_KEY;
  const appSecret = process.env.LAZADA_APP_SECRET;
  const userToken = process.env.LAZADA_USER_TOKEN;

  if (!appKey || !appSecret || !userToken) {
    return res.status(500).json({
      error: 'ยังไม่ได้ตั้งค่า LAZADA_APP_KEY, LAZADA_APP_SECRET หรือ LAZADA_USER_TOKEN ใน Vercel Environment Variables'
    });
  }

  const apiPath = req.query.path ? String(req.query.path) : '/marketing/product/feed';
  const params = {
    app_key: appKey,
    timestamp: Date.now().toString(),
    sign_method: 'sha256',
    userToken
  };

  for (const [key, value] of Object.entries(req.query)) {
    if (key !== 'path' && value !== undefined) {
      params[key] = String(value);
    }
  }

  params.sign = generateSign(apiPath, params, appSecret);

  const queryString = new URLSearchParams(params).toString();
  const url = `https://api.lazada.co.th/rest${apiPath}?${queryString}`;

  try {
    const response = await fetch(url);
    const data = await response.json();
    return res.status(response.ok ? 200 : response.status).json(data);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
