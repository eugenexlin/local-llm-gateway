const LOGIN_PATH = "/login";
const API_PATH = "/api";

let installed = false;
let redirectPending = false;

function getRequestUrl(input: RequestInfo | URL): URL {
  if (typeof input === "string") {
    return new URL(input, window.location.href);
  }
  if (input instanceof URL) {
    return input;
  }
  return new URL(input.url);
}

function isSessionApiRequest(input: RequestInfo | URL): boolean {
  try {
    const url = getRequestUrl(input);
    return (
      url.origin === window.location.origin &&
      (url.pathname === API_PATH || url.pathname.startsWith(`${API_PATH}/`))
    );
  } catch {
    return false;
  }
}

function redirectToLogin(): void {
  if (redirectPending) return;
  redirectPending = true;
  window.location.replace(LOGIN_PATH);
}

/**
 * Redirect to login when a same-origin UI API request reports an expired
 * session. Auth and LLM proxy requests are intentionally left alone because
 * their 401 responses can represent login or API-key failures instead.
 */
export function installSessionExpiryHandler(): void {
  if (installed) return;
  installed = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await originalFetch(input, init);

    if (response.status === 401 && isSessionApiRequest(input)) {
      redirectToLogin();
    }

    return response;
  };
}
