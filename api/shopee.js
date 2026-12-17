function toNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  const n = Number(String(val).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function pick(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '') {
      return String(obj[k]).trim();
    }
  }
  return '';
}

function normalizeShopeeRow(row, index) {
  const title = pick(row, ['title', 'item_name', 'product_name', 'name', 'product_title']);
  const description = pick(row, ['description', 'item_description', 'product_description', 'desc']).slice(0, 260);
  const price = toNumber(pick(row, ['sale_price', 'price', 'discount_price', 'min_price', 'final_price']));
  const originalPrice = toNumber(pick(row, ['original_price', 'price_before_discount', 'list_price', 'market_price', 'price']));
  const rawDiscount = toNumber(pick(row, ['discount', 'discount_rate', 'item_discount']));
  const discount =
    originalPrice > price && originalPrice > 0
      ? Math.round(((originalPrice - price) / originalPrice) * 100)
      : rawDiscount > 0 && rawDiscount <= 100
        ? Math.round(rawDiscount)
        : 0;

  return {
    id: pick(row, ['itemid', 'item_id', 'product_id', 'id']) || `shp-${index}`,
    platform: 'shopee',
    title,
    description,
    price,
    originalPrice: originalPrice >= price ? originalPrice : price,
    discount,
    image: pick(row, ['image_link', 'image_url', 'image', 'img_url', 'product_image', 'cover_image']),
    url: pick(row, ['product_link', 'affiliate_link', 'offer_link', 'link', 'url', 'tracking_link']),
    shopName: pick(row, ['shop_name', 'store_name', 'merchant_name']) || 'Shopee',
    rating: toNumber(pick(row, ['item_rating', 'rating', 'shop_rating', 'score'])),
    reviewCount: toNumber(pick(row, ['review_count', 'rating_count', 'cmt_count', 'reviews'])),
    sold: toNumber(pick(row, ['sales', 'historical_sold', 'sold', 'monthly_sales'])),
    category: pick(row, ['global_category1', 'category', 'category_name', 'product_type']) || 'ทั่วไป'
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'public, s-maxage=21600, stale-while-revalidate=86400');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const customUrl = req.query.url ? String(req.query.url).trim() : '';
  const feedUrl = customUrl || process.env.SHOPEE_DATAFEED_URL || '';

  if (!feedUrl || !/^https?:\/\//i.test(feedUrl)) {
    return res.status(200).json({
      ok: false,
      platform: 'shopee',
      products: [],
      message: 'ยังไม่ได้ตั้งค่า SHOPEE_DATAFEED_URL บน Vercel'
    });
  }

  const q = String(req.query.q || '').trim().toLowerCase();
  const limit = Math.min(120, Math.max(1, parseInt(String(req.query.limit || '60'), 10) || 60));
  const offset = Math.max(0, parseInt(String(req.query.offset || '0'), 10) || 0);
  const maxBytes = 12 * 1024 * 1024;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    const response = await fetch(feedUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; QualityPick/2.0)',
        Accept: 'text/csv,text/plain,*/*'
      }
    });
    clearTimeout(timer);

    if (!response.ok) {
      return res.status(200).json({
        ok: false,
        platform: 'shopee',
        products: [],
        hasMore: false,
        message: response.status === 429
          ? 'Shopee จำกัดการดึงชั่วคราว (HTTP 429) — รอสักพักแล้วระบบจะแคชให้อัตโนมัติ 6 ชม.'
          : `ดึงฟีด Shopee ไม่สำเร็จ (HTTP ${response.status})`
      });
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    let text = '';
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        text += decoder.decode(value, { stream: true });
        if (received >= maxBytes) {
          await reader.cancel();
          break;
        }
      }
      text += decoder.decode();
    } else {
      text = (await response.text()).slice(0, maxBytes);
    }

    const trimmed = text.trim();
    if (contentType.includes('text/html') || /^<!doctype html|^<html/i.test(trimmed)) {
      return res.status(200).json({
        ok: false,
        platform: 'shopee',
        products: [],
        hasMore: false,
        message: 'ลิงก์ Shopee ติดหน้าล็อกอิน'
      });
    }

    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) {
      return res.status(200).json({ ok: false, platform: 'shopee', products: [], hasMore: false, message: 'ไม่พบแถวข้อมูลสินค้า' });
    }

    const headers = parseCsvLine(lines[0]).map((h) =>
      h.replace(/^\uFEFF/, '').toLowerCase().replace(/\s+/g, '_').trim()
    );

    const matched = [];
    const need = offset + limit + 1;
    for (let i = 1; i < lines.length; i++) {
      const values = parseCsvLine(lines[i]);
      if (values.length < 2) continue;
      const row = {};
      for (let j = 0; j < headers.length; j++) row[headers[j]] = values[j] ?? '';
      const item = normalizeShopeeRow(row, i);
      if (!item.title || item.price <= 0 || !item.url) continue;
      if (q) {
        const haystack = `${item.title} ${item.description} ${item.category} ${item.shopName}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      matched.push(item);
      if (matched.length >= need) break;
    }

    const products = matched.slice(offset, offset + limit);
    const hasMore = matched.length > offset + limit;

    return res.status(200).json({
      ok: true,
      platform: 'shopee',
      offset,
      limit,
      count: products.length,
      hasMore,
      products
    });
  } catch (error) {
    return res.status(200).json({
      ok: false,
      platform: 'shopee',
      products: [],
      hasMore: false,
      message: error.name === 'AbortError' ? 'ลิงก์ Shopee ใช้เวลาโหลดนานเกินกำหนด' : error.message
    });
  }
}
