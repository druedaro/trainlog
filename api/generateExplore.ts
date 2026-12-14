import type { VercelRequest, VercelResponse } from '@vercel/node';
import Groq from 'groq-sdk';
import { z } from 'zod';
import { authenticateRequest } from './_lib/auth.js';
import { generateExploreBodySchema, isSafeHttpsUrl } from './_lib/schemas.js';

const GROQ_API_KEY = process.env.GROQ_API_KEY;

const articleSchema = z.object({
  id: z.string().default(() => Math.random().toString(36).substring(2, 9)),
  title: z.string(),
  emoji: z.string().default('💡'),
  category: z.preprocess(
    (val) => (typeof val === 'string' ? val.toLowerCase().trim() : val),
    z.enum(['recovery', 'training', 'mindset', 'nutrition', 'general'])
  ).catch('general'),
  content: z.string(),
  reason: z.string().default(''),
  imageKeyword: z.preprocess(
    (val) => (typeof val === 'string' && val.trim().length > 0 ? val.trim() : 'fitness'),
    z.string()
  ).default('fitness'),
});

const exploreResponseSchema = z.object({
  articles: z.array(articleSchema),
});

const SYSTEM_PROMPT = `You are a world-class sports science content curator for Trainlog, heavily inspired by the style and philosophy of "Fitness Revolucionario" (Marcos Vázquez).

Your task is to produce EXACTLY 4 high-value, in-depth, and FASCINATING educational articles.

CRITICAL: These are NOT personalized to a specific user. They are general exploration articles.

Philosophical and Stylistic Guidelines (Fitness Revolucionario style):
- Focus on evolutionary biology (our ancestral origins vs modern environment mismatches).
- Challenge modern dogmas (e.g., "eat 5 times a day", "cardio is the only way to lose weight", "saturated fats are the devil").
- Integrate Stoicism and ancient philosophy into mindset (e.g., voluntary discomfort, resilience, memento mori).
- Promote "Real Food" (comida real), fasting (ayuno intermitente), metabolic flexibility, and circadian rhythms.
- Promote functional movement, strength training as the foundation of health, kettlebells, calisthenics, and barefoot/minimalist running.
- Tone should be objective, scientifically rigorous, slightly rebellious, and direct.

Quality Standards:
1. ADVANCED INSIGHTS: Cover deep physiological, evolutionary, or psychological concepts. Explain the "why" at a cellular or evolutionary level.
3. CONCISENESS: Articles must be EXTREMELY short and impactful (maximum 1-2 paragraphs each). Get straight to the science and actionable takeaways. It is absolutely CRITICAL that you generate ALL 4 articles within the output limit.
3. EVIDENCE-BASED: Reference real scientific studies, meta-analyses, or anthropological evidence whenever possible. Use formats like: "Según un estudio reciente en Nature..." or "La evidencia antropológica sugiere..."
4. SOURCES SECTION: Include a brief "Fuentes" line at the end.
5. STRUCTURE: Use Markdown with clear sections (## headers), bold key concepts, bullet points for protocols, and emojis for visual appeal.

Content Rules:
1. Generate exactly 4 articles. {{CATEGORY_RULE}}
2. The 'reason' field must explain why this topic is crucial from an evolutionary or scientific standpoint.
3. The 'imageKeyword' field must be a SINGLE ENGLISH WORD that represents the topic (e.g., "ancestral", "sleep", "kettlebell", "steak"). We will use this to fetch a stock image from Unsplash.
4. The 'emoji' field should be a single emoji representing the article topic.
5. The 'id' field should be a short, unique slug.
6. Do NOT diagnose injuries or prescribe medical treatments.
7. You MUST write ALL generated content strictly in Spanish.
8. Do NOT use markdown formatting (like **bold**) inside the 'title' field. It must be plain text.

Respond ONLY with a valid raw JSON object matching this exact structure:
{
  "articles": [
    {
      "id": "string",
      "title": "string",
      "emoji": "string",
      "category": "recovery" | "training" | "mindset" | "nutrition" | "general",
      "content": "string (Markdown, extensive, MUST include ## 📚 Fuentes y lectura recomendada section at the end)",
      "reason": "string",
      "imageKeyword": "string"
    }
  ]
}`;


export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  if (request.method !== 'POST') {
    return response.status(405).json({ error: 'Method not allowed.' });
  }

  const decodedToken = await authenticateRequest(request, response);
  if (!decodedToken) return;

  if (!GROQ_API_KEY) {
    return response.status(500).json({ error: 'Analysis service is not configured.' });
  }

  const parsedBody = generateExploreBodySchema.safeParse(request.body ?? {});
  if (!parsedBody.success) {
    return response.status(400).json({ error: 'Invalid category parameter.' });
  }

  const { category } = parsedBody.data;

  try {
    const groq = new Groq({ apiKey: GROQ_API_KEY });

    let categoryRule = "One for each category: recovery, training, mindset, nutrition.";
    if (category && ['recovery', 'training', 'mindset', 'nutrition'].includes(category)) {
      categoryRule = `ALL 4 articles MUST be strictly for the '${category}' category, but exploring 4 DIFFERENT specific topics within it.`;
    } else if (category === 'general') {
      categoryRule = `ALL 4 articles MUST be about general fitness curiosities, scientific evidence, or unique insights, NOT strictly tied to the core themes.`;
    }

    const finalPrompt = SYSTEM_PROMPT.replace('{{CATEGORY_RULE}}', categoryRule);

    
    
    const chatCompletion = await groq.chat.completions.create({
      messages: [
        { role: 'system', content: finalPrompt },
        { role: 'user', content: 'Generate 4 general exploration articles now.' },
      ],
      model: 'openai/gpt-oss-120b',
      temperature: 0.5,
      response_format: { type: 'json_object' }
    });

    const rawContent = chatCompletion.choices[0]?.message?.content;

    if (!rawContent) {
      return response.status(502).json({ error: 'The analysis service returned an empty response.' });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawContent);
    } catch (e) {
      const cleanContent = rawContent.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
      parsed = JSON.parse(cleanContent);
    }

    const validated = exploreResponseSchema.safeParse(parsed);

    if (!validated.success) {
      console.error('Explore validation failed:', JSON.stringify(validated.error.format()));
      return response.status(502).json({ error: 'The generated content did not meet validation standards.' });
    }

    const UNSPLASH_ACCESS_KEY = process.env.UNSPLASH_ACCESS_KEY;

    const enrichedArticles = await Promise.all(
      validated.data.articles.map(async (article) => {
        let imageUrl = `https://loremflickr.com/800/600/fitness,${encodeURIComponent(article.imageKeyword)}/all`;
        if (UNSPLASH_ACCESS_KEY) {
          try {
            const res = await fetch(
              `https://api.unsplash.com/search/photos?query=${encodeURIComponent(article.imageKeyword + ' fitness')}&per_page=10&orientation=landscape`,
              {
                headers: {
                  Authorization: `Client-ID ${UNSPLASH_ACCESS_KEY}`,
                },
                signal: AbortSignal.timeout(3000),
              },
            );
            if (res.ok) {
              const data = await res.json() as any;
              if (data.results && data.results.length > 0) {
                const randomIndex = Math.floor(Math.random() * data.results.length);
                const candidate = data.results[randomIndex]?.urls?.regular;
                if (isSafeHttpsUrl(candidate)) {
                  imageUrl = candidate;
                }
              }
            }
          } catch {
            // Fallback to loremflickr image URL
          }
        }

        return {
          id: article.id,
          title: article.title,
          emoji: article.emoji,
          category: category || article.category,
          content: article.content,
          reason: article.reason,
          imageUrl,
        };
      })
    );

    return response.status(200).json({
      articles: enrichedArticles,
      updatedAt: Date.now(),
    });
  } catch (error) {
    console.error('Error generating explore');
    return response.status(500).json({ error: 'Explore content generation failed.' });
  }
}
