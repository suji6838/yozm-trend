const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = "gemini-3.6-flash";

// 일시적 실패(과부하 503, 분당 한도 429, 서버 오류, 네트워크/타임아웃, 빈 응답)는
// 잠깐 쉬었다가 다시 시도한다. 400(요청 오류)·403(키 문제)처럼 다시 해도 같은 결과인
// 오류는 바로 던진다.
const RETRY_DELAYS_MS = [5_000, 15_000];
const REQUEST_TIMEOUT_MS = 90_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

class GeminiError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callGeminiOnce(
  prompt: string,
  options?: { jsonSchema?: object },
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          ...(options?.jsonSchema
            ? {
                generationConfig: {
                  responseMimeType: "application/json",
                  responseSchema: options.jsonSchema,
                },
              }
            : {}),
        }),
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GeminiError(`Gemini request failed: ${message}`, true);
  }

  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    throw new GeminiError(
      `Gemini API error: ${res.status} ${body}`,
      RETRYABLE_STATUS.has(res.status),
    );
  }

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };

  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new GeminiError("Gemini API returned empty response", true);
  return text.trim();
}

export async function generateWithGemini(
  prompt: string,
  options?: { jsonSchema?: object },
): Promise<string> {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not set");
  }

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await callGeminiOnce(prompt, options);
    } catch (error) {
      const retryable = error instanceof GeminiError && error.retryable;
      if (!retryable || attempt >= RETRY_DELAYS_MS.length) throw error;
      console.warn(
        `Gemini attempt ${attempt + 1} failed, retrying:`,
        (error as Error).message,
      );
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
}
