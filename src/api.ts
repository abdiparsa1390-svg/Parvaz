export type ModelInfo = {
  id: string;
  score: number;
  tier: string;
  caps: string[];
  chat: boolean;
  recommended: boolean;
  free: boolean;
};

export type Cooldown = {
  providerId: string;
  model: string;
  until: number;
  remainingMs?: number;
  type: string;
  label: string;
  status: number | null;
  count: number;
};

export type ProviderView = {
  id: string;
  name: string;
  fa: string;
  category: 'free' | 'paid';
  iranian: boolean;
  baseUrl: string;
  defaultBaseUrl: string;
  altBaseUrls: string[];
  keyUrl: string;
  docsUrl: string;
  limits: string;
  api: string;
  noKey: boolean;
  freeOnlyModels: boolean;
  recommended: string | null;
  recommendReason: string;
  sttModels: string[];
  configured: boolean;
  hasKey: boolean;
  keyMasked: string;
  needsAccountId: boolean;
  hasAccountId: boolean;
  accountIdMasked: string;
  models: ModelInfo[];
  modelCount: number;
  chatModelCount: number;
  modelsLive: boolean;
  fetchedAt: number | null;
  health: { ok: boolean; error: string | null; at: number } | null;
  cooldowns: Cooldown[];
};

export type RouterState = {
  cooldowns: Cooldown[];
  orderMode?: 'auto' | 'manual';
  order?: string[];
  modelWaitSec?: number;
  candidateCount?: number;
  topCandidates?: {
    providerId: string;
    provider: string;
    model: string;
    score: number;
    free: boolean;
    manual?: boolean;
  }[];
};

export function saveModelWait(sec: number) {
  return jsonFetch<{ ok: boolean; modelWaitSec: number }>('/api/settings/model-wait', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sec }),
  });
}

export function saveModelOrder(body: { mode?: 'auto' | 'manual'; order?: string[] }) {
  return jsonFetch<{ ok: boolean; orderMode: 'auto' | 'manual'; order: string[] }>('/api/model-order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export type Status = {
  configuredProviders: number;
  totalProviders: number;
  chatCandidates: number;
  cooldowns: Cooldown[];
};

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json();
  if (!res.ok && !data?.ok) {
    throw new Error(data?.error || `خطای سرور (${res.status})`);
  }
  return data as T;
}

export function getProviders() {
  return jsonFetch<{ providers: ProviderView[]; state: RouterState }>('/api/providers');
}

export function getRouterState() {
  return jsonFetch<RouterState>('/api/router/state');
}

export function getStatus() {
  return jsonFetch<Status>('/api/status');
}

export function saveProviderKey(
  id: string,
  body: { key?: string; baseUrl?: string; accountId?: string }
) {
  return jsonFetch<{ ok: boolean; provider: ProviderView }>(
    `/api/providers/${id}/key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
}

export function deleteProviderKey(id: string) {
  return jsonFetch<{ ok: boolean; provider: ProviderView }>(`/api/providers/${id}/key`, {
    method: 'DELETE',
  });
}

export function testProvider(id: string, body: { key?: string; baseUrl?: string; accountId?: string }) {
  return jsonFetch<{ ok: boolean; error?: string; provider: ProviderView }>(
    `/api/providers/${id}/test`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
}
