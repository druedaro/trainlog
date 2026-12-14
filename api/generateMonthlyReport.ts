import { VercelRequest, VercelResponse } from '@vercel/node';
import Groq from 'groq-sdk';
import { authenticateRequest } from './_lib/auth.js';
import { generateMonthlyReportBodySchema, stripPromptControlChars } from './_lib/schemas.js';
import { sanitizePII } from './_lib/sanitize.js';

const GROQ_API_KEY = process.env.GROQ_API_KEY;

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const decodedToken = await authenticateRequest(req, res);
  if (!decodedToken) return;

  if (!GROQ_API_KEY) {
    return res.status(500).json({ error: 'Server configuration error' });
  }

  const parsedBody = generateMonthlyReportBodySchema.safeParse(req.body);
  if (!parsedBody.success) {
    return res.status(400).json({ error: 'Invalid monthly report parameters.' });
  }

  const { month, entriesCount, maxStreak, topActivity, gender, age } = parsedBody.data;
  const safeTopActivity = stripPromptControlChars(sanitizePII(topActivity));
  const safeGender = stripPromptControlChars(gender);

  const groq = new Groq({ apiKey: GROQ_API_KEY });

  try {
    const systemPrompt = `Eres el entrenador personal IA de Trainlog (te llamas Anna).
Tu objetivo es generar un párrafo breve y muy motivador resumiendo el mes de entrenamiento del usuario.
Habla directamente al usuario de tú. Tono: energético, empático, directo.

Datos del mes (${month}):
- Entrenamientos completados: ${entriesCount}
- Actividad favorita: ${safeTopActivity}
- Mejor racha de días seguidos: ${maxStreak}
- Perfil del usuario: ${safeGender}, ${age} años.

Escribe UN SOLO PÁRRAFO de máximo 40-50 palabras felicitándole, destacando sus logros de este mes, y animándole a superarse el próximo mes. Usa emojis. No incluyas saludos genéricos como "Hola", ve directo al grano. Adapta el lenguaje a su género (${safeGender}).`;

    const response = await groq.chat.completions.create({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: 'Genera el párrafo motivacional.' },
      ],
      temperature: 0.7,
      max_tokens: 200,
    });

    const summary = response.choices[0]?.message?.content?.trim() || '¡Qué gran mes! Sigue así.';

    return res.status(200).json({ summary });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
