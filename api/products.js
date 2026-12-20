const SYNONYMS = {
  'โทรศัพท์': ['โทรศัพท์', 'มือถือ', 'สมาร์ทโฟน', 'smartphone', 'iphone', 'samsung', 'oppo', 'vivo', 'xiaomi', 'redmi', 'realme', 'infinix'],
  'มือถือ': ['มือถือ', 'โทรศัพท์', 'สมาร์ทโฟน', 'smartphone', 'iphone', 'samsung', 'oppo', 'vivo', 'xiaomi', 'redmi', 'realme'],
  'หูฟัง': ['หูฟัง', 'earbuds', 'headphone', 'airpods', 'tws', 'bluetooth', 'บลูทูธ'],
  'โน้ตบุ๊ก': ['โน้ตบุ๊ก', 'โน๊ตบุ๊ค', 'laptop', 'notebook', 'macbook'],
  'ทีวี': ['ทีวี', 'tv', 'โทรทัศน์', 'smart tv', 'google tv'],
  'รองเท้า': ['รองเท้า', 'sneaker', 'shoe', 'sandal', 'ผ้าใบ', 'แตะ'],
  'กระเป๋า': ['กระเป๋า', 'bag', 'backpack', 'เป้', 'สะพาย'],
  'พัดลม': ['พัดลม', 'fan', 'พัดลมพกพา'],
  'ครีม': ['ครีม', 'serum', 'เซรั่ม', 'โลชั่น', 'กันแดด', 'sunscreen']
};

function expandQueryTerms(raw) {
  const q = String(raw || '').trim().toLowerCase();
  if (!q) return [];
  const terms = new Set([q]);
  for (const [key, list] of Object.entries(SYNONYMS)) {
    if (q.includes(key)) {
      list.forEach((w) => terms.add(w));
    }
  }
  return [...terms].slice(0, 12);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=900');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!supabaseUrl || !anonKey) {
    return res.status(200).json({
      ok: false,
      total: 0,
      products: [],
      message: 'ยังไม่ได้ตั้งค่า SUPABASE_URL และ SUPABASE_ANON_KEY บน Vercel'
    });
  }

  const q = String(req.query.q || '').trim();
  const platform = String(req.query.platform || 'all').toLowerCase();
  const sort = String(req.query.sort || 'featured').toLowerCase();
  const limit = Math.min(120, Math.max(1, parseInt(String(req.query.limit || '40'), 10) || 40));
  const offset = Math.max(0, parseInt(String(req.query.offset || '0'), 10) || 0);

  const params = new URLSearchParams();
  params.set('select', 'id,platform,title,description,price,original_price,discount,image,url,shop_name,rating,sold,category,updated_at');
  params.set('limit', String(limit));
  params.set('offset', String(offset));

  if (platform === 'shopee' || platform === 'lazada') {
    params.set('platform', `eq.${platform}`);
  }

  if (q) {
    const safeTerms = expandQueryTerms(q).map((t) => t.replace(/[(),.*]/g, ' ').trim()).filter(Boolean);
    if (safeTerms.length > 0) {
      const orClauses = safeTerms.map((t) => `title.ilike.*${t}*`).join(',');
      params.set('or', `(${orClauses})`);
    }
  }

  if (sort === 'price_asc') params.set('order', 'price.asc,sold.desc');
  else if (sort === 'price_desc') params.set('order', 'price.desc');
  else if (sort === 'discount_desc') params.set('order', 'discount.desc,sold.desc');
  else if (sort === 'sold_desc') params.set('order', 'sold.desc,rating.desc');
  else params.set('order', 'sold.desc,discount.desc,updated_at.desc');

  try {
    const response = await fetch(`${supabaseUrl}/rest/v1/products?${params.toString()}`, {
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        Prefer: 'count=exact'
      }
    });

    if (!response.ok) {
      const errText = await response.text();
      return res.status(200).json({ ok: false, total: 0, products: [], message: `Supabase error (${response.status}): ${errText}` });
    }

    const contentRange = response.headers.get('content-range') || '';
    const totalMatch = contentRange.match(/\/(\d+)$/);
    const total = totalMatch ? parseInt(totalMatch[1], 10) : 0;

    const rawRows = await response.json();
    const products = (Array.isArray(rawRows) ? rawRows : []).map((r) => ({
      id: r.id,
      platform: r.platform,
      title: r.title,
      description: r.description || '',
      price: Number(r.price) || 0,
      originalPrice: Number(r.original_price) || Number(r.price) || 0,
      discount: Number(r.discount) || 0,
      image: r.image || '',
      url: r.url,
      shopName: r.shop_name || (r.platform === 'shopee' ? 'Shopee' : 'Lazada'),
      rating: Number(r.rating) || 0,
      sold: Number(r.sold) || 0,
      category: r.category || 'ทั่วไป'
    }));

    return res.status(200).json({
      ok: true,
      total: total || products.length,
      offset,
      limit,
      count: products.length,
      hasMore: offset + products.length < (total || 0),
      products
    });
  } catch (error) {
    return res.status(200).json({ ok: false, total: 0, products: [], message: error.message });
  }
}
