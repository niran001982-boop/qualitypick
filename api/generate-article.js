// api/generate-article.js
// Generates 1 structured Thai product summary article per run via Gemini API
// and stores it permanently in Supabase (public.product_articles).

function getSupabaseHeaders(key, extra = {}) {
  const cleanKey = (key || '').trim();
  const headers = {
    apikey: cleanKey,
    'Content-Type': 'application/json',
    ...extra,
  };
  // Opaque sb_publishable_ / sb_secret_ keys must NOT be sent as Bearer tokens
  if (!cleanKey.startsWith('sb_')) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }
  return headers;
}

function stripHtml(text) {
  return String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseJsonSafe(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : null;
}

export default async function handler(req, res) {
  const startedAt = Date.now();

  try {
    // Optional protection if you later set CRON_SECRET in Vercel
    if (process.env.CRON_SECRET) {
      const authHeader = req.headers.authorization || '';
      const isCron = authHeader === `Bearer ${process.env.CRON_SECRET}`;
      const isManualKey = req.query?.key === process.env.CRON_SECRET;
      if (!isCron && !isManualKey) {
        return res.status(401).json({ ok: false, error: 'Unauthorized' });
      }
    }

    const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    const model = (process.env.GEMINI_MODEL || 'gemini-3.6-flash').trim();

    if (!supabaseUrl || !serviceKey) {
      return res.status(500).json({
        ok: false,
        error: 'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in Vercel env',
      });
    }
    if (!geminiKey) {
      return res.status(500).json({
        ok: false,
        error: 'Missing GEMINI_API_KEY in Vercel env',
      });
    }

    const sbHeaders = getSupabaseHeaders(serviceKey);

    // 1. Load existing article keys so we don't duplicate
    const existingRows =
      (await fetchJson(
        `${supabaseUrl}/rest/v1/product_articles?select=product_platform,product_id&limit=1000`,
        { headers: sbHeaders }
      )) || [];

    const existingSet = new Set(
      existingRows.map((row) => `${row.product_platform}:${row.product_id}`)
    );

    // 2. Build query for candidate products from public.products
    const queryParts = [
      'select=id,platform,title,description,price,original_price,discount,image,url,shop_name,rating,sold,category',
      'order=sold.desc.nullslast,rating.desc.nullslast,updated_at.desc',
      'limit=100',
    ];

    const platformFilter = (req.query?.platform || '').toString().trim().toLowerCase();
    if (platformFilter === 'lazada' || platformFilter === 'shopee') {
      queryParts.push(`platform=eq.${encodeURIComponent(platformFilter)}`);
    }

    const idFilter = (req.query?.id || '').toString().trim();
    if (idFilter) {
      queryParts.push(`id=eq.${encodeURIComponent(idFilter)}`);
    }

    const candidates =
      (await fetchJson(`${supabaseUrl}/rest/v1/products?${queryParts.join('&')}`, {
        headers: sbHeaders,
      })) || [];

    if (!candidates.length) {
      return res.status(200).json({
        ok: true,
        generated: false,
        reason: 'No products found in public.products',
        durationMs: Date.now() - startedAt,
      });
    }

    // Pick 1 product that does not have an article yet
    // (If ?id=... is explicitly passed, allow regenerating that exact item)
    const target = idFilter
      ? candidates[0]
      : candidates.find(
          (p) =>
            p.title &&
            Number(p.price) > 0 &&
            !existingSet.has(`${p.platform}:${p.id}`)
        );

    if (!target) {
      return res.status(200).json({
        ok: true,
        generated: false,
        reason: 'All fetched candidate products already have articles',
        existingCount: existingSet.size,
        durationMs: Date.now() - startedAt,
      });
    }

    // 3. Prepare clean factual prompt for Gemini API
    const isSupplement = /วิตามิน|อาหารเสริม|vitamin|supplement|อย\.|แคปซูล|ซอฟต์เจล/i.test(
      `${target.category || ''} ${target.title || ''} ${target.description || ''}`
    );

    const productContext = {
      platform: target.platform,
      title: stripHtml(target.title),
      description: stripHtml(target.description).slice(0, 1200),
      price_thb: target.price,
      original_price_thb: target.original_price,
      discount_percent: target.discount,
      shop_name: target.shop_name || '',
      rating: target.rating,
      sold: target.sold,
      category: target.category || 'สินค้าทั่วไป',
    };

    const prompt = `คุณเป็นบรรณาธิการสรุปข้อมูลสินค้าภาษาไทยสำหรับเว็บไซต์ QualityPick
จงเขียนบทความสรุปสินค้าแบบกระชับ อ่านง่าย สไตล์หน้าสรุปสเปกสินค้า โดยอ้างอิงเฉพาะข้อมูลด้านล่างเท่านั้น ห้ามแต่งสเปกเพิ่มเอง ห้ามอ้างว่าเคยแกะกล่องหรือทดลองใช้งานจริง และห้ามคัดลอกรีวิวจากบุคคลอื่น

ข้อมูลสินค้า:
${JSON.stringify(productContext, null, 2)}

ข้อกำหนดผลลัพธ์:
- ตอบเป็น JSON object เท่านั้น ตามโครงสร้างนี้เป๊ะๆ:
{
  "headline": "พาดหัวภาษาไทยกระชับ น่าอ่าน ไม่เกิน 90 ตัวอักษร",
  "summary": "ย่อหน้าสรุปจุดน่าสนใจ ราคา ความคุ้มค่าเบื้องต้น 2-3 ประโยคภาษาไทยที่เป็นธรรมชาติ",
  "score": 8.2,
  "highlights": ["จุดเด่นสั้นๆ 1", "จุดเด่นสั้นๆ 2", "จุดเด่นสั้นๆ 3"],
  "pros": ["ข้อดีจากข้อมูลสินค้า 1", "ข้อดีจากข้อมูลสินค้า 2"],
  "cons": ["ข้อควรพิจารณา/สิ่งที่ควรเช็กก่อนซื้อ 1", "ข้อควรพิจารณา 2"],
  "best_for": "สรุป 1 ประโยคว่าเหมาะกับใคร",
  "disclaimer": "${
    isSupplement
      ? 'บทความนี้สรุปจากข้อมูลรายการสินค้าเบื้องต้นเท่านั้น ผลิตภัณฑ์เสริมอาหารไม่ใช่ยา ไม่มีผลในการป้องกันหรือรักษาโรค ควรตรวจสอบเลข อย. และปรึกษาแพทย์หรือเภสัชกรหากมีโรคประจำตัว'
      : 'บทความนี้สรุปจากข้อมูลรายการสินค้าและราคาที่ดึงจากแพลตฟอร์มจำหน่ายเบื้องต้นเท่านั้น โปรดตรวจสอบสเปก ประกัน และราคาล่าสุดจากหน้าร้านก่อนสั่งซื้อ'
  }"
}
- score ให้เป็นตัวเลขระหว่าง 6.5 ถึง 9.5 ตามความคุ้มค่าเบื้องต้นจากข้อมูลที่มี`;

    const geminiEndpoint =
      '[https://generativelanguage.googleapis.com/v1beta/models/](https://generativelanguage.googleapis.com/v1beta/models/)' +
      encodeURIComponent(model) +
      ':generateContent';

    const geminiRes = await fetchJson(geminiEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': geminiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
          responseMimeType: 'application/json',
        },
      }),
    });

    const rawText =
      geminiRes?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || '')
        .join('') || '';

    if (!rawText) {
      throw new Error('Gemini API returned empty content');
    }

    const article = parseJsonSafe(rawText);

    const scoreNum = Number(article.score);
    const safeScore = Number.isFinite(scoreNum)
      ? Math.min(10, Math.max(1, Number(scoreNum.toFixed(1))))
      : 8.0;

    const row = {
      product_platform: target.platform,
      product_id: String(target.id),
      product_title: stripHtml(target.title),
      product_price: target.price ?? null,
      product_image: target.image ?? null,
      product_url: target.url ?? null,
      category: target.category ?? null,
      headline: String(article.headline || stripHtml(target.title)).slice(0, 180),
      summary: String(article.summary || ''),
      score: safeScore,
      highlights: Array.isArray(article.highlights) ? article.highlights.slice(0, 5) : [],
      pros: Array.isArray(article.pros) ? article.pros.slice(0, 4) : [],
      cons: Array.isArray(article.cons) ? article.cons.slice(0, 4) : [],
      best_for: String(article.best_for || ''),
      disclaimer: String(
        article.disclaimer ||
          'บทความนี้สรุปจากข้อมูลรายการสินค้าเบื้องต้นเท่านั้น โปรดตรวจสอบรายละเอียดล่าสุดจากหน้าร้านก่อนสั่งซื้อ'
      ),
      model_used: model,
      updated_at: new Date().toISOString(),
    };

    // 4. Upsert into public.product_articles
    const saved = await fetchJson(
      `${supabaseUrl}/rest/v1/product_articles?on_conflict=product_platform,product_id`,
      {
        method: 'POST',
        headers: getSupabaseHeaders(serviceKey, {
          Prefer: 'resolution=merge-duplicates,return=representation',
        }),
        body: JSON.stringify([row]),
      }
    );

    return res.status(200).json({
      ok: true,
      generated: true,
      model,
      totalArticlesBefore: existingSet.size,
      article: Array.isArray(saved) ? saved[0] : row,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || String(err),
      durationMs: Date.now() - startedAt,
    });
  }
}
