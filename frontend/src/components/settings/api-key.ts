import { apiFetch } from "@/lib/api";

/** What the API says about the saved Claude key. The key itself never comes back. */
export type ApiKeyStatus = {
  provider: string;
  saved: boolean;
  last_four: string | null;
  /** ISO 8601 time of the last save, or null with no key. */
  updated_at: string | null;
};

const PATH = "/me/api-keys/anthropic";

export const apiKeyQueryKey = ["api-key", "anthropic"] as const;

export const NO_KEY: ApiKeyStatus = {
  provider: "anthropic",
  saved: false,
  last_four: null,
  updated_at: null,
};

export function getApiKeyStatus(signal?: AbortSignal): Promise<ApiKeyStatus> {
  return apiFetch<ApiKeyStatus>(PATH, { signal });
}

/** Claude checks the key before it's saved, which can take a few seconds. */
export function saveApiKey(apiKey: string): Promise<ApiKeyStatus> {
  return apiFetch<ApiKeyStatus>(PATH, { method: "PUT", json: { api_key: apiKey } });
}

export function deleteApiKey(): Promise<void> {
  return apiFetch<void>(PATH, { method: "DELETE" });
}
