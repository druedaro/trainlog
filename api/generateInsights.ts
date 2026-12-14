import type { VercelRequest, VercelResponse } from '@vercel/node';
import Groq from 'groq-sdk';
import { z } from 'zod';
import { authenticateRequest } from './_lib/auth.js';
import {
  formatUserProfileContext,
  generateInsightsBodySchema,
  sanitizeEntryForPrompt,
} from './_lib/schemas.js';

const GROQ_API_KEY = process.env.GROQ_API_KEY;

const insightsSchema = z.object({
  summary: z.string(),
  highlights: z.array(z.string()),
});

const SYSTEM_PROMPT = `You are an elite analytical sports coach for Trainlog, a personal training reflection journal.

Your task is to analyze the user's journal entries from the last 7 days and provide a highly personalized, insightful "Weekly Synthesis".
You must connect the dots between their sessions. Notice correlations (e.g. "Every time you sleep poorly, your motivation drops", or "You've been incredibly consistent with Zone 2 training, which is improving your recovery").

Rules:
1. 'summary': Write a 2-3 paragraph synthesis connecting their week. Write directly to the user (e.g., "This week you..."). Be encouraging but analytical. USE MARKDOWN. You MUST ALWAYS use headings (##) to separate different topics/paragraphs, and you MUST ALWAYS use bold formatting (**bold**) to highlight key terms. You MUST separate paragraphs using double line breaks (\\n\\n). Do NOT output a single wall of text; explain the patterns.
2. 'highlights': Provide 3 concise bullet-point takeaways (e.g., "Great consistency with 4 strength sessions", "Watch out for rising fatigue levels", "Knee discomfort correlates with high volume days").
3. Language: You MUST write ALL generated content (summary, highlights) strictly in Spanish.
4. Tone: Coaching, empathetic, objective.
5. Do NOT diagnose injuries or prescribe treatments.

Respond ONLY with a valid raw JSON object matching this exact structure:
{
  "summary": "string",
  "highlights": ["string", "string", "string"]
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

  const parsedBody = generateInsightsBodySchema.safeParse(request.body);
  if (!parsedBody.success) {
    return response.status(400).json({ error: 'At least one valid entry is required.' });
  }

  const { entries, userProfile } = parsedBody.data;
  const userContext = formatUserProfileContext(userProfile, { includeAddressInstruction: true });
  const dynamicSystemPrompt = SYSTEM_PROMPT + userContext;

  try {
    const groq = new Groq({ apiKey: GROQ_API_KEY });
    const payload = JSON.stringify({ entries: entries.map(sanitizeEntryForPrompt) }, null, 2);

    
    
    const chatCompletion = await groq.chat.completions.create({
      messages: [
        { role: 'system', content: dynamicSystemPrompt },
        { role: 'user', content: payload },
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

    const validated = insightsSchema.safeParse(parsed);
    if (!validated.success) {
      return response.status(502).json({ error: 'The generated content did not meet validation standards.' });
    }

    return response.status(200).json({
      synthesis: validated.data,
      updatedAt: Date.now(),
    });
  } catch (error) {
    return response.status(500).json({ error: 'Insights generation failed.' });
  }
}
