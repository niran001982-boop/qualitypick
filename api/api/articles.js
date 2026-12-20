// api/articles.js
// Returns saved Thai product summary articles from Supabase (public.product_articles).

function getSupabaseHeaders(key) {
  const cleanKey = (key || '').trim();
  const headers = { apikey: cleanKey };
  if (!cleanKey.startsWith('sb_')) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }
  return headers;
}

export default async function handler(req, res) {
  try {
    const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const readKey = (
      process.env.SUPABASE_ANON_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      ''
    ).trim();

    if (!supabaseUrl || !readKey) {
      return res.status(500).json({
        ok: false,
        error: 'Missing SUPABASE_URL or SUPABASE_ANON_KEY in Vercel env',
      });
    }

    const limitNum = Math.min(60, Math.max(1, Number(req.query?.limit) || 30));
    const maxPrice = Math.max(1000, Number(req.query?.maxPrice || process.env.ARTICLE_MAX_PRICE) || 50000);

    const queryParts = [
      'select=id,product_platform,product_id,product_title,product_price,product_image,product_url,category,headline,summary,score,highlights,pros,cons,best_for,disclaimer,created_at',
      'order=created_at.desc',
      `limit=${limitNum}`,
    ];

    if (req.query?.all !== '1') {
      queryParts.push(`product_price=lte.${maxPrice}`);
    }

    const url = `${supabaseUrl}/rest/v1/product_articles?${queryParts.join('&')}`;
    const response = await fetch(url, { headers: getSupabaseHeaders(readKey) });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
    }

    const articles = text ? JSON.parse(text) : [];
    return res.status(200).json({
      ok: true,
      maxPrice,
      total: articles.length,
      articles,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || String(err),
    });
  }
}
