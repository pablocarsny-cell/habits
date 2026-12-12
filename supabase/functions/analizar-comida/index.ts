// Supabase Edge Function: analiza una foto de comida con Claude (visión).
// La API key de Anthropic vive SOLO aquí, como secreto ANTHROPIC_API_KEY. Nunca en la app.
//
// Dos pasos, sin estado:
//   { paso: "preguntas", imagen, comida, nota }                         -> { es_comida, descripcion, preguntas[] }
//   { paso: "estimar",   imagen, comida, nota, descripcion, preguntas, respuestas } -> { descripcion, calorias{min,max}, ... }
// Supabase verifica el JWT del usuario antes de llegar aquí (Verify JWT activado).

import Anthropic from "npm:@anthropic-ai/sdk@1.19.0";

const client = new Anthropic(); // lee ANTHROPIC_API_KEY
// Para más precisión (y más costo), puedes cambiarlo a "claude-opus-5-5".
const MODEL = "claude-sonnet-5-5";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SYSTEM = `Eres un nutricionista que ayuda a un hombre de 26 años (86 kg, 169 cm) a llevar un registro visual de lo que come.
Responde siempre en español, breve y directo.
Estimas por foto, así que nunca des cifras exactas: da rangos honestos. Las fotos suelen esconder aceite, mantequilla, salsas y aderezos, así que las grasas tienden a subestimarse; tenlo en cuenta al fijar el máximo del rango.
No juzgues ni des sermones sobre lo que come.`;

const range = {
  type: "object",
  properties: { min: { type: "number" }, max: { type: "number" } },
  required: ["min", "max"],
  additionalProperties: false,
};

const QUESTIONS_SCHEMA = {
  type: "object",
  properties: {
    es_comida: { type: "boolean" },
    descripcion: { type: "string" },
    preguntas: { type: "array", items: { type: "string" } },
  },
  required: ["es_comida", "descripcion", "preguntas"],
  additionalProperties: false,
};

const ESTIMATE_SCHEMA = {
  type: "object",
  properties: {
    descripcion: { type: "string" },
    calorias: range,
    proteina_g: range,
    carbohidratos_g: range,
    grasa_g: range,
    confianza: { type: "string", enum: ["baja", "media", "alta"] },
    notas: { type: "string" },
  },
  required: ["descripcion", "calorias", "proteina_g", "carbohidratos_g", "grasa_g", "confianza", "notas"],
  additionalProperties: false,
};

type Body = {
  paso: "preguntas" | "estimar";
  imagen?: string; // JPEG en base64, sin prefijo data: (opcional si hay texto)
  texto?: string;  // descripción escrita de la comida (cuando no hay foto)
  comida?: string;
  nota?: string;
  descripcion?: string;
  preguntas?: string[];
  respuestas?: string[];
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

async function ask(body: Body, instructions: string, schema: Record<string, unknown>, effort: "low" | "medium") {
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort, format: { type: "json_schema", schema } },
    system: SYSTEM,
    messages: [{
      role: "user",
      content: body.imagen
        ? [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: body.imagen } },
          { type: "text", text: instructions },
        ]
        : [{ type: "text", text: instructions }],
    }],
  });
  if (response.stop_reason === "refusal") throw new Error("El modelo no pudo analizar esta foto.");
  const text = response.content.find((b) => b.type === "text");
  if (!text || text.type !== "text") throw new Error("Respuesta vacía del modelo.");
  return JSON.parse(text.text);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  try {
    const body = (await req.json()) as Body;
    if (!body.imagen && !body.texto) return json({ error: "Falta la foto o la descripción" }, 400);
    if (body.imagen && body.imagen.length > 4_000_000) return json({ error: "Imagen demasiado grande" }, 400);
    const fuente = body.imagen
      ? "Analiza la foto adjunta."
      : `No hay foto: el usuario describió por escrito lo que comió: "${(body.texto || "").slice(0, 2000)}".`;
    const ctx = `${fuente}\nComida del día: ${body.comida || "sin indicar"}.${body.nota ? ` Nota del usuario: "${body.nota}".` : ""}`;

    if (body.paso === "preguntas") {
      const out = await ask(body, `${ctx}
1. Indica si la foto o descripción es de comida o bebida (es_comida).
2. Describe en 1-2 frases lo que ves, con porciones aproximadas.
3. Haz entre 1 y 3 preguntas cortas cuyas respuestas cambiarían más la estimación (por ejemplo cómo se cocinó, cuánto aceite, tamaño de la porción, si se lo comió todo). Si no es comida, deja preguntas vacío.`, QUESTIONS_SCHEMA, "low");
      out.preguntas = (out.preguntas || []).slice(0, 3);
      return json(out);
    }

    if (body.paso === "estimar") {
      const qa = (body.preguntas || []).map((q, i) => `- ${q}\n  Respuesta: ${(body.respuestas || [])[i] || "(sin respuesta)"}`).join("\n");
      const out = await ask(body, `${ctx}
Descripción previa: ${body.descripcion || "(ninguna)"}
Preguntas y respuestas del usuario:
${qa || "(sin preguntas)"}

Estima calorías y macros de TODO lo que comió (lo que aparece en la foto o en su descripción) como rangos (min y max), con un nivel de confianza.
En notas (1-2 frases) di qué supuestos tomaste y qué podría estar subestimado, sobre todo grasas.`, ESTIMATE_SCHEMA, "medium");
      return json(out);
    }

    return json({ error: "paso inválido" }, 400);
  } catch (e) {
    console.error(e);
    const msg = e instanceof Anthropic.APIError ? `Error de la API (${e.status})` : (e as Error).message;
    return json({ error: msg }, 500);
  }
});
