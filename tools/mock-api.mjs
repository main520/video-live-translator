/**
 * tools/mock-api.mjs
 * ---------------------------------------------------------------------------
 * 本地测试用的「假」语音识别 + 假翻译服务。
 *
 * 它不解析音频，只按顺序返回几句固定文本；用来验证扩展的完整链路：
 *   tabCapture -> offscreen -> WAV -> ASR -> LLM -> 字幕层
 *
 * 启动：
 *   node tools/mock-api.mjs
 *
 * 然后在插件设置里填：
 *   ASR: http://127.0.0.1:8787/v1/audio/transcriptions  model: mock-whisper
 *   LLM: http://127.0.0.1:8787/v1/chat/completions       model: mock-translator
 *   API Key 随便可填 mock
 *
 * 这个文件不会打包进扩展，只用于开发学习。
 * ---------------------------------------------------------------------------
 */

import http from 'node:http';

const PORT = Number(process.env.PORT || 8787);
const HOST = '127.0.0.1';

const TRANSCRIPTS = [
  'Hello everyone, and welcome back to the channel.',
  'Today we are testing real-time subtitles in the browser.',
  'This audio is sent to a speech recognition service.',
  'Then a large language model translates the text.',
  'The subtitles appear directly on top of the video.',
  'You can change the target language and the font size.',
  'Thank you for watching, and enjoy the demo.'
];

const TRANSLATIONS = {
  'Hello everyone, and welcome back to the channel.':
    '大家好，欢迎回到本频道。',
  'Today we are testing real-time subtitles in the browser.':
    '今天我们在浏览器里测试实时字幕。',
  'This audio is sent to a speech recognition service.':
    '这段音频会被发送到语音识别服务。',
  'Then a large language model translates the text.':
    '然后由大语言模型翻译这些文字。',
  'The subtitles appear directly on top of the video.':
    '字幕会直接显示在视频画面上。',
  'You can change the target language and the font size.':
    '你可以更改目标语言和字幕字号。',
  'Thank you for watching, and enjoy the demo.':
    '感谢观看，祝你使用愉快。'
};

let transcriptIndex = 0;

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    json(res, 200, { ok: true, service: 'mock-video-translator' });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/audio/transcriptions') {
    // 读掉请求体，避免连接被挂住。真实的 ASR 服务会在这里解析 WAV。
    readBody(req, 30 * 1024 * 1024)
      .then((body) => {
        const text = TRANSCRIPTS[transcriptIndex % TRANSCRIPTS.length];
        transcriptIndex += 1;
        const info = wavInfo(body);
        console.log(
          `[mock-asr] ${(body.length / 1024).toFixed(1)} KB` +
            (info
              ? ` · ${info.sampleRate}Hz · ${info.duration.toFixed(2)}s`
              : ' · (WAV header not found)') +
            ` -> ${text}`
        );
        json(res, 200, { text });
      })
      .catch((error) => json(res, 400, { error: { message: error.message } }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    readBody(req, 2 * 1024 * 1024)
      .then((body) => {
        let payload = {};
        try {
          payload = JSON.parse(body.toString('utf8'));
        } catch {
          // ignore
        }
        const messages = Array.isArray(payload.messages) ? payload.messages : [];
        const user = [...messages].reverse().find((m) => m.role === 'user');
        const system = [...messages].reverse().find((m) => m.role === 'system');
        const source = String(user?.content || '').trim();
        const target = /翻译成：(.+?)。/.exec(String(system?.content || ''))?.[1];
        if (target) console.log(`[mock-llm] target=${target}`);
        const translated =
          TRANSLATIONS[source] || (source ? `【模拟译文】${source}` : '');
        console.log(`[mock-llm] ${source} -> ${translated}`);
        json(res, 200, {
          id: `mock-${Date.now()}`,
          object: 'chat.completion',
          model: payload.model || 'mock-translator',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: translated },
              finish_reason: 'stop'
            }
          ],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
        });
      })
      .catch((error) => json(res, 400, { error: { message: error.message } }));
    return;
  }

  json(res, 404, { error: { message: 'Not found' } });
});

server.listen(PORT, HOST, () => {
  console.log(`Mock API listening on http://${HOST}:${PORT}`);
  console.log('ASR : http://127.0.0.1:8787/v1/audio/transcriptions');
  console.log('LLM : http://127.0.0.1:8787/v1/chat/completions');
});

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function wavInfo(body) {
  const riff = body.indexOf(Buffer.from('RIFF'));
  if (riff < 0 || body.length < riff + 44) return null;
  const sampleRate = body.readUInt32LE(riff + 24);
  const channels = body.readUInt16LE(riff + 22);
  const bits = body.readUInt16LE(riff + 34);
  const dataIndex = body.indexOf(Buffer.from('data'), riff + 36);
  if (dataIndex < 0 || dataIndex + 8 > body.length) return null;
  const dataSize = body.readUInt32LE(dataIndex + 4);
  const bytesPerFrame = (bits / 8) * channels;
  return {
    sampleRate,
    channels,
    bits,
    dataSize,
    duration: dataSize / (sampleRate * bytesPerFrame)
  };
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}
