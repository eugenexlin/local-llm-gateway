import * as crypto from 'crypto';

function hashKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

function generateApiKey(): string {
  return `lf_${crypto.randomBytes(32).toString('base64')}`;
}

function extractKeyPrefix(rawKey: string, visibleChars = 4): string {
  const delimiterMatch = rawKey.slice(0, 8).match(/[_-]/);
  if (delimiterMatch && delimiterMatch.index !== undefined) {
    return rawKey.slice(0, delimiterMatch.index + 1 + visibleChars);
  }
  return rawKey.slice(0, visibleChars);
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export { hashKey, generateApiKey, extractKeyPrefix, hashToken };
export const hashApiKey = hashToken;
