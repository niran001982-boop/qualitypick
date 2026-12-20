import crypto from 'crypto';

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

function generateLazadaSign(apiPath, params, appSecret) {
  const sortedKeys = Object.keys(params).sort();
  let signString = apiPath;
  for (const key of sortedKeys) signString += key + params[key];
  return crypto.createHmac('sha256', appSecret).update(signString, 'utf8').digest('hex').toUpperCase();
}

async function fetchShopeeRows(feedUrl, maxRows = 1500, maxBytes = 15 * 1024 * 1024) {
  if (!feedUrl) return { rows: [], note: 'SHOPEE_DATAFEED_URL not set' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(feedUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; QualityPickSync/3.0)', Accept: 'text/csv,text/plain,*/*' }
    });
    clearTimeout(timer);
    if (!res.ok) return { rows: [], note: `HTTP ${res.status}` };

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    let text = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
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
      text = (await res.text()).slice(0, maxBytes);
    }

    const trimmed = text.trim();
    if (ct.includes('text/html') || /^<!doctype html|^<html/i.test(trimmed)) {
      return { rows: [], note: 'Shopee URL returned HTML/login page' };
    }

    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return { rows: [], note: 'Empty CSV' };

    const headers = parseCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').toLowerCase().replace(/\s+/g, '_').trim());
    const rows = [];
    const seen = new Set();

    for (let i = 1; i < lines.length; i++) {
      const vals = parseCsvLine(lines[i]);
      if (vals.length < 2) continue;
      const r = {};
      for (let j = 0; j < headers.length; j++) r[headers[j]] = vals[j] ?? '';

      const id = pick(r, ['itemid', 'item_id', 'product_id', 'id']) || `shp-${i}`;
      const title = pick(r, ['title', 'item_name', 'product_name', 'name', 'product_title']);
      const price = toNumber(pick(r, ['sale_price', 'price', 'discount_price', 'min_price', 'final_price']));
      const originalPrice = toNumber(pick(r, ['original_price', 'price_before_discount', 'list_price', 'market_price', 'price']));
      const url = pick(r, ['product_link', 'affiliate_link', 'offer_link', 'link', 'url', 'tracking_link']);
      if (!title || price <= 0 || !url || seen.has(id)) continue;
      seen.add(id);

      const rawDisc = toNumber(pick(r, ['discount', 'discount_rate', 'item_discount']));
      const discount =
        originalPrice > price && originalPrice > 0
          ? Math.round(((originalPrice - price) / originalPrice) * 100)
          : rawDisc > 0 && rawDisc <= 100
            ? Math.round(rawDisc)
            : 0;

      rows.push({
        id: String(id),
        platform: 'shopee',
        title: title.slice(0, 300),
        description: pick(r, ['description', 'item_description', 'product_description', 'desc']).slice(0, 300),
        price,
        original_price: originalPrice >= price ? originalPrice : price,
        discount,
        image: pick(r, ['image_link', 'image_url', 'image', 'img_url', 'product_image', 'cover_image']),
        url,
        shop_name: pick(r, ['shop_name', 'store_name', 'merchant_name']) || 'Shopee',
        rating: Math.min(5, toNumber(pick(r, ['item_rating', 'rating', 'shop_rating', 'score']))),
        sold: Math.max(0, Math.round(toNumber(pick(r, ['sales', 'historical_sold', 'sold', 'monthly_sales'])))),
        category: pick(r, ['global_category1', 'category', 'category_name', 'product_type']) || 'ทั่วไป',
        updated_at: new Date().toISOString()
      });

      if (rows.length >= maxRows) break;
    }

    return { rows, note: 'ok' };
  } catch (err) {
    clearTimeout(timer);
    return { rows: [], note: err.message };
  }
}

async function fetchLazadaRows(appKey, appSecret, userToken, maxPages = 5) {
  if (!appKey || !appSecret || !userToken) return { rows: [], note: 'Lazada env vars not set' };
  const apiPath = '/marketing/product/feed';
  const rows = [];
  const seen = new Set();

  for (let page = 1; page <= maxPages; page++) {
    const params = {
      app_key: appKey,
      timestamp: Date.now().toString(),
      sign_method: 'sha256',
      userToken,
      offerType: '1',
      page: String(page),
      limit: '100'
    };
    params.sign = generateLazadaSign(apiPath, params, appSecret);

    try {
      const res = await fetch(`https://api.lazada.co.th/rest${apiPath}?${new URLSearchParams(params).toString()}`, {
        headers: { Accept: 'application/json' }
      });
      const raw = await res.json();
      if (raw.code && String(raw.code) !== '0') break;
      const data = raw.result?.data ?? raw.data ?? raw;
      const items = Array.isArray(data) ? data : (data?.list ?? data?.products ?? data?.items ?? data?.feedList ?? []);
      if (!items.length) break;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const productId = item.productId ?? item.itemId ?? item.skuId ?? '';
        const id = String(productId || `lzd-${page}-${i}`);
        const title = String(item.productName ?? item.title ?? item.name ?? '').trim();
        const price = toNumber(item.discountPrice ?? item.salePrice ?? item.price ?? item.minPrice ?? 0);
        const orig = toNumber(item.originalPrice ?? item.listPrice ?? item.marketPrice ?? price);
        if (!title || price <= 0 || price > 500000 || seen.has(id)) continue;
        if (item.outOfStock) continue;
        if (/บริการหลังการขาย|after hours service|claim,\s*replace/i.test(title)) continue;
        seen.add(id);

        const rawUrl = String(item.promotionLink ?? item.affiliateLink ?? item.productUrl ?? item.url ?? '').trim();
        const url = rawUrl || (productId
          ? `https://www.lazada.co.th/products/-i${encodeURIComponent(String(productId))}.html`
          : `https://www.lazada.co.th/catalog/?q=${encodeURIComponent(title.slice(0, 60))}`);

        rows.push({
          id,
          platform: 'lazada',
          title: title.slice(0, 300),
          description: String(item.description ?? item.brandName ?? '').trim().slice(0, 300),
          price,
          original_price: orig >= price ? orig : price,
          discount: orig > price && orig > 0 ? Math.round(((orig - price) / orig) * 100) : Math.round(toNumber(item.discount ?? 0)),
          image: String(item.pictures?.[0] ?? item.imageUrl ?? item.image ?? item.picture ?? '').trim(),
          url,
          shop_name: String(item.sellerName ?? item.brandName ?? 'Lazada').trim(),
          rating: Math.min(5, toNumber(item.rating ?? item.score ?? 0)),
          sold: Math.max(0, Math.round(toNumber(item.sales7d ?? item.sales ?? item.sold ?? item.volume ?? 0))),
          category: String(item.categoryName ?? item.brandName ?? 'สินค้า Lazada').trim(),
          updated_at: new Date().toISOString()
        });
      }
    } catch {
      break;
    }
  }

  return { rows, note: 'ok' };
}

async function upsertSupabase(supabaseUrl, serviceKey, rows) {
  const cleanKey = String(serviceKey || '').trim();
  const authHeaders = cleanKey.startsWith('sb_')
    ? { apikey: cleanKey }
    : { apikey: cleanKey, Authorization: `Bearer ${cleanKey}` };

  let saved = 0;
  const chunkSize = 200;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const res = await fetch(`${supabaseUrl}/rest/v1/products?on_conflict=platform,id`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify(chunk)
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Supabase upsert failed (${res.status}): ${errText}`);
    }
    saved += chunk.length;
  }
  return saved;
}

export default async function handler(req, res) {
  const started = Date.now();
  const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseUrl || !serviceKey) {
    return res.status(200).json({
      ok: false,
      message: 'ยังไม่ได้ตั้งค่า SUPABASE_URL หรือ SUPABASE_SERVICE_ROLE_KEY บน Vercel'
    });
  }

  const only = String(req.query.only || '').toLowerCase();
  const notes = {};
  let shopeeRows = [];
  let lazadaRows = [];

  try {
    if (only !== 'lazada') {
      const shp = await fetchShopeeRows(process.env.SHOPEE_DATAFEED_URL || '', 1500);
      shopeeRows = shp.rows;
      notes.shopee = shp.note;
    }
    if (only !== 'shopee') {
      const lzd = await fetchLazadaRows(
        process.env.LAZADA_APP_KEY,
        process.env.LAZADA_APP_SECRET,
        process.env.LAZADA_USER_TOKEN,
        5
      );
      lazadaRows = lzd.rows;
      notes.lazada = lzd.note;
    }

    const allRows = [...shopeeRows, ...lazadaRows];
    const saved = allRows.length ? await upsertSupabase(supabaseUrl, serviceKey, allRows) : 0;

    return res.status(200).json({
      ok: true,
      shopeeSynced: shopeeRows.length,
      lazadaSynced: lazadaRows.length,
      totalSaved: saved,
      notes,
      durationMs: Date.now() - started
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      message: error.message,
      notes,
      durationMs: Date.now() - started
    });
  }
}
