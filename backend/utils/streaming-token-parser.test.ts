import { extractTokensFromStream } from '../utils/streaming-token-parser';

describe('Streaming Token Parser', () => {
  describe('extractTokensFromStream', () => {
    it('should extract tokens from a complete SSE stream with usage object', () => {
      const chunks = [
        Buffer.from('data: {"id":"chat-123","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}],"usage":null}\n\n'),
        Buffer.from('data: {"id":"chat-123","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}],"usage":null}\n\n'),
        Buffer.from('data: {"id":"chat-123","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":25,"total_tokens":35}}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(10);
      expect(result?.completionTokens).toBe(25);
      expect(result?.totalTokens).toBe(35);
      expect(result?.found).toBe(true);
    });

    it('should extract tokens from minimal SSE stream', () => {
      const chunks = [
        Buffer.from('data: {"usage":{"prompt_tokens":50,"completion_tokens":150,"total_tokens":200}}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(50);
      expect(result?.completionTokens).toBe(150);
      expect(result?.totalTokens).toBe(200);
    });

    it('should handle tokens split across multiple chunks', () => {
      const chunks = [
        Buffer.from('data: {"usage":{"prompt_tokens":'),
        Buffer.from('100,'),
        Buffer.from('"completion_tokens":200,'),
        Buffer.from('"total_tokens":300}}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(100);
      expect(result?.completionTokens).toBe(200);
      expect(result?.totalTokens).toBe(300);
    });

    it('should handle tokens with whitespace and formatting', () => {
      const chunks = [
        Buffer.from('data: {"usage":{\n'),
        Buffer.from('  "prompt_tokens": 100,\n'),
        Buffer.from('  "completion_tokens": 200,\n'),
        Buffer.from('  "total_tokens": 300\n'),
        Buffer.from('}}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(100);
      expect(result?.completionTokens).toBe(200);
      expect(result?.totalTokens).toBe(300);
    });

    it('should return null when no usage object is present', () => {
      const chunks = [
        Buffer.from('data: {"id":"chat-123","choices":[{"delta":{"content":"Hello"}}]}\n\n'),
        Buffer.from('data: {"id":"chat-123","choices":[{"delta":{"content":" world"}}]}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).toBeNull();
    });

    it('should extract tokens even if only one chunk contains usage', () => {
      const chunks = [
        Buffer.from('data: {"id":"chat-123","choices":[{"delta":{"content":"Hello"}}]}\n\n'),
        Buffer.from('data: {"usage":{"prompt_tokens":42,"completion_tokens":58,"total_tokens":100}}\n\n'),
        Buffer.from('data: [DONE]\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(42);
      expect(result?.completionTokens).toBe(58);
      expect(result?.totalTokens).toBe(100);
    });

    it('should handle multiple usage objects (should return first found)', () => {
      const chunks = [
        Buffer.from('data: {"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n'),
        Buffer.from('data: {"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30}}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(1);
      expect(result?.completionTokens).toBe(1);
      expect(result?.totalTokens).toBe(2);
    });

    it('should handle empty chunks', () => {
      const chunks = [
        Buffer.from(''),
        Buffer.from('data: {"usage":'),
        Buffer.from(''),
        Buffer.from('{"prompt_tokens":5,"completion_tokens":10,"total_tokens":15}}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(5);
      expect(result?.completionTokens).toBe(10);
      expect(result?.totalTokens).toBe(15);
    });

    it('should handle large token numbers', () => {
      const chunks = [
        Buffer.from('data: {"usage":{"prompt_tokens":999999,"completion_tokens":888888,"total_tokens":1888887}}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(999999);
      expect(result?.completionTokens).toBe(888888);
      expect(result?.totalTokens).toBe(1888887);
    });

    it('should handle tokens as 0', () => {
      const chunks = [
        Buffer.from('data: {"usage":{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(0);
      expect(result?.completionTokens).toBe(0);
      expect(result?.totalTokens).toBe(0);
    });

    it('should extract tokens from SSE usage field format (llama.cpp)', () => {
      const chunks = [
        Buffer.from('data: {"id":"chat-123","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n'),
        Buffer.from('data: {"id":"chat-123","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n'),
        Buffer.from('data: [DONE]\n\n'),
        Buffer.from('usage: {"prompt_tokens":10,"completion_tokens":25,"total_tokens":35}\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(10);
      expect(result?.completionTokens).toBe(25);
      expect(result?.totalTokens).toBe(35);
    });

    it('should extract flex-cli server timings and prefix_cached_tokens from usage', () => {
      const chunks = [
        Buffer.from(
          'data: {"id":"chatcmpl-29","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":62723,"prefix_cached_tokens":60052,"completion_tokens":30,"total_tokens":62753,"prefill_tok_per_sec":1115.8,"decode_tok_per_sec":114.8,"mtp_drafts":25,"mtp_accepts":25,"mtp_acceptance_rate":1.0}}\n\n',
        ),
        Buffer.from('data: [DONE]\n\n'),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(62723);
      expect(result?.completionTokens).toBe(30);
      expect(result?.totalTokens).toBe(62753);
      expect(result?.cacheReadInputTokens).toBe(60052);
      expect(result?.serverTimings?.decodeTps).toBe(114.8);
      expect(result?.serverTimings?.prefillTps).toBe(1115.8);
    });

    it('should extract llama.cpp timings object from SSE chunk', () => {
      const chunks = [
        Buffer.from(
          'data: {"id":"chat-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":45,"total_tokens":165},"timings":{"prompt_n":120,"prompt_ms":240.5,"prompt_per_second":498.96,"predicted_n":45,"predicted_ms":900.2,"predicted_per_second":49.99,"cache_n":64}}\n\n',
        ),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(120);
      expect(result?.completionTokens).toBe(45);
      expect(result?.cacheReadInputTokens).toBe(64);
      expect(result?.serverTimings?.prefillDurationMs).toBe(240.5);
      expect(result?.serverTimings?.decodeDurationMs).toBe(900.2);
      expect(result?.serverTimings?.decodeTps).toBe(49.99);
      expect(result?.serverTimings?.prefillTps).toBe(498.96);
    });

    it('should handle nested prompt_tokens_details in OpenAI/vLLM usage objects', () => {
      const chunks = [
        Buffer.from(
          'data: {"id":"chat-1","choices":[],"usage":{"prompt_tokens":500,"completion_tokens":40,"total_tokens":540,"prompt_tokens_details":{"cached_tokens":320},"completion_tokens_details":{"reasoning_tokens":15}}}\n\n',
        ),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(500);
      expect(result?.completionTokens).toBe(40);
      expect(result?.totalTokens).toBe(540);
      expect(result?.cacheReadInputTokens).toBe(320);
    });

    it('should extract usage and timings from non-streaming JSON responses', () => {
      const chunks = [
        Buffer.from(
          JSON.stringify({
            id: 'chatcmpl-nonstream',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
            usage: {
              prompt_tokens: 80,
              completion_tokens: 20,
              total_tokens: 100,
              decode_tok_per_sec: 95.5,
              prefill_tok_per_sec: 800.0,
            },
          }),
        ),
      ];

      const result = extractTokensFromStream(chunks);

      expect(result).not.toBeNull();
      expect(result?.promptTokens).toBe(80);
      expect(result?.completionTokens).toBe(20);
      expect(result?.totalTokens).toBe(100);
      expect(result?.serverTimings?.decodeTps).toBe(95.5);
      expect(result?.serverTimings?.prefillTps).toBe(800.0);
    });
  });
});
