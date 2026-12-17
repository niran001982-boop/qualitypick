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

function toNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  const n = Number(String(val).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function normalizeLazadaItem(item, index) {
  const price = toNumber(
    item.discountPrice ??
      item.salePrice ??
      item.price ??
      item.minPrice ??
      0
  );
  const originalPrice = toNumber(
    item.originalPrice ??
      item.listPrice ??
      item.marketPrice ??
      price
  );
  const discount =
    originalPrice > price && originalPrice > 0
      ? Math.round(((originalPrice - price) / originalPrice) * 100)
      : toNumber(item.discount ?? 0);

  const productId = item.productId ?? item.itemId ?? item.skuId ?? '';
  const title = String(item.productName ?? item.title ?? item.name ?? '').trim();
  const rawUrl = String(
    item.promotionLink ??
      item.affiliateLink ??
      item.productUrl ??
      item.url ??
      ''
  ).trim();
  const fallbackUrl = productId
    ? `https://www.lazada.co.th/products/-i${encodeURIComponent(String(productId))}.html`
    : `https://www.lazada.co.th/catalog/?q=${encodeURIComponent(title.slice(0, 60))}`;

  return {
    id: String(productId || `lzd-${index}`),
    platform: 'lazada',
    title,
    price,
    originalPrice: originalPrice >= price ? originalPrice : price,
    discount,
    image: String(
      item.pictures?.[0] ??
        item.imageUrl ??
        item.image ??
        item.picture ??
        ''
    ).trim(),
    url: rawUrl || fallbackUrl,
    shopName: String(item.sellerName ?? item.brandName ?? 'Lazada').trim(),
    rating: toNumber(item.rating ?? item.score ?? 0),
    sold: toNumber(item.sales7d ?? item.sales ?? item.sold ?? item.volume ?? 0),
    outOfStock: Boolean(item.outOfStock),
    commissionRate: toNumber(item.totalCommissionRate ?? item.cpsCommissionRate ?? 0),
    category: String(item.categoryName ?? item.brandName ?? 'สินค้า Lazada').trim()
  };
}

function extractItems(payload) {
  if (!payload) return [];
  const data = payload.result?.data ?? payload.data ?? payload;
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.list)) return data.list;
  if (Array.isArray(data?.products)) return data.products;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.feedList)) return data.feedList;
  return [];
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const appKey = process.env.LAZADA_APP_KEY;
  const appSecret = process.env.LAZADA_APP_SECRET;
  const userToken = process.env.LAZADA_USER_TOKEN;

  if (!appKey || !appSecret || !userToken) {
    return res.status(200).json({
      ok: false,
      platform: 'lazada',
      products: [],
      message: 'ยังไม่ได้ตั้งค่า LAZADA_APP_KEY, LAZADA_APP_SECRET หรือ LAZADA_USER_TOKEN บน Vercel'
    });
  }

  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '100'), 10) || 100));
  const q = String(req.query.q || '').trim().toLowerCase();
  const apiPath = String(req.query.path || '/marketing/product/feed');

  const params = {
    app_key: appKey,
    timestamp: Date.now().toString(),
    sign_method: 'sha256',
    userToken,
    offerType: String(req.query.offerType || '1'),
    page: String(page),
    limit: String(limit)
  };

  if (req.query.offerId) params.offerId = String(req.query.offerId);
  if (req.query.categoryL1) params.categoryL1 = String(req.query.categoryL1);
  if (req.query.mmCampaignId) params.mmCampaignId = String(req.query.mmCampaignId);

  params.sign = generateSign(apiPath, params, appSecret);
  const url = `https://api.lazada.co.th/rest${apiPath}?${new URLSearchParams(params).toString()}`;

  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' }
    });
    const raw = await response.json();

    if (raw.code && String(raw.code) !== '0') {
      return res.status(200).json({
        ok: false,
        platform: 'lazada',
        code: raw.code,
        products: [],
        message: raw.message || 'Lazada API ส่งรหัสข้อผิดพลาดกลับมา'
      });
    }

    let products = extractItems(raw)
      .map(normalizeLazadaItem)
      .filter(
        (p) =>
          p.title &&
          !p.outOfStock &&
          p.price > 0 &&
          p.price < 500000 &&
          !/บริการหลังการขาย|after hours service|claim,\s*replace/i.test(p.title)
      )
      .sort((a, b) => (b.sold || 0) - (a.sold || 0) || (b.commissionRate || 0) - (a.commissionRate || 0));

    if (q) {
      products = products.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.shopName.toLowerCase().includes(q)
      );
    }

    return res.status(200).json({
      ok: true,
      platform: 'lazada',
      count: products.length,
      page,
      limit,
      products
    });
  } catch (error) {
    return res.status(200).json({
      ok: false,
      platform: 'lazada',
      products: [],
      message: error.message || 'เชื่อมต่อ Lazada API ไม่สำเร็จ'
    });
  }
}
