import {
  WebResearchError,
  type WebPage,
  type WebResearchConfig,
  type WebUrlPolicy,
} from "../../types/webResearch";
import { isSupportedContentType } from "./extract";
import { assertWebUrlAllowed, parseWebUrl } from "./security";

const MAX_REDIRECTS = 5;

export const WEB_FETCH_HEADERS: Record<string, string> = {
  "User-Agent": "local-llm-gateway-web/1.0",
  Accept: "text/markdown, text/html, text/plain, application/json",
};

/** Run an async operation with both a timeout and an optional caller signal. */
export async function withTimeout<T>(
  timeoutMs: number,
  signal: AbortSignal | undefined,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener("abort", abortFromCaller, { once: true });

  let rejectTimeout!: (error: WebResearchError) => void;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    rejectTimeout = reject;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    rejectTimeout(
      new WebResearchError(
        504,
        "timeout",
        `Upstream web request exceeded ${timeoutMs}ms.`,
      ),
    );
  }, timeoutMs);

  try {
    return await Promise.race([operation(controller.signal), timeoutPromise]);
  } catch (error) {
    if (timedOut) {
      throw new WebResearchError(
        504,
        "timeout",
        `Upstream web request exceeded ${timeoutMs}ms.`,
      );
    }
    if (signal?.aborted) throw signal.reason ?? error;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

export async function cancelResponse(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The response may already be disturbed or closed.
  }
}

/** Read at most maxBytes, aborting as soon as the upstream exceeds the cap. */
export async function readBoundedBody(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelResponse(response);
    throw new WebResearchError(
      502,
      "upstream_error",
      `Upstream response exceeds the ${maxBytes}-byte limit.`,
    );
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) {
      throw new WebResearchError(
        502,
        "upstream_error",
        `Upstream response exceeds the ${maxBytes}-byte limit.`,
      );
    }
    return Buffer.from(text);
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw new WebResearchError(
          502,
          "upstream_error",
          `Upstream response exceeds the ${maxBytes}-byte limit.`,
        );
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function upstreamError(message: string): WebResearchError {
  return new WebResearchError(502, "upstream_error", message);
}

/**
 * Fetch a page with manual redirect handling and a fresh DNS/IP check on every
 * hop. No client headers are forwarded upstream.
 */
export async function fetchWebPage(
  rawUrl: string,
  config: WebResearchConfig,
  signal?: AbortSignal,
): Promise<WebPage> {
  const originalUrl = parseWebUrl(rawUrl);
  const policy: WebUrlPolicy = {
    allowDomains: config.allowDomains,
    denyDomains: config.denyDomains,
  };
  let currentUrl = originalUrl;

  for (let redirectCount = 0; ; redirectCount += 1) {
    await assertWebUrlAllowed(currentUrl, policy);
    let response: Response;
    try {
      response = await fetch(currentUrl, {
        method: "GET",
        headers: WEB_FETCH_HEADERS,
        redirect: "manual",
        signal,
      });
    } catch (error) {
      if (error instanceof WebResearchError) throw error;
      throw upstreamError(
        error instanceof Error ? error.message : "Web fetch failed.",
      );
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await cancelResponse(response);
      if (!location) throw upstreamError("Upstream redirect has no location.");
      if (redirectCount >= MAX_REDIRECTS) {
        throw upstreamError("Upstream exceeded the redirect limit.");
      }
      try {
        currentUrl = parseWebUrl(new URL(location, currentUrl).toString());
      } catch (error) {
        if (error instanceof WebResearchError) throw error;
        throw upstreamError("Upstream returned an invalid redirect URL.");
      }
      continue;
    }

    if (!response.ok) {
      const status = response.status;
      await cancelResponse(response);
      throw upstreamError(`Upstream returned HTTP ${status}.`);
    }

    const contentType = (
      response.headers.get("content-type") || "text/plain"
    )
      .split(";", 1)[0]
      .trim()
      .toLowerCase();
    if (!isSupportedContentType(contentType)) {
      await cancelResponse(response);
      throw new WebResearchError(
        415,
        "unsupported_content_type",
        `Content type ${contentType || "unknown"} is not supported.`,
      );
    }

    const body = await readBoundedBody(response, config.fetchMaxBytes);
    return {
      url: originalUrl.toString(),
      finalUrl: currentUrl.toString(),
      status: response.status,
      contentType,
      body,
    };
  }
}
