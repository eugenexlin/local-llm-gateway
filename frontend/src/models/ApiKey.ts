export interface ApiKey {
  id: string;
  name: string;
  key_prefix?: string | null;
  description: string | null;
  api_key: string | null;
  created_at: string;
  user_id: string | null;
  is_active: number;
  revoked_at: string | null;
  last_used_at?: string | null;
  has_metrics: boolean;
}
