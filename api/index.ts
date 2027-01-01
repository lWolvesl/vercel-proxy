import { VercelRequest, VercelResponse } from '@vercel/node';
import { createProxyMiddleware, responseInterceptor } from 'http-proxy-middleware';
import type { IncomingMessage, ServerResponse } from 'http';

export const config = {
  api: {
    bodyParser: false,
    externalResolver: true,
  },
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const target = determineTarget(req);

  if (!target) {
    return res.status(400).json({ error: 'Invalid target host' });
  }

  // 处理 CORS 预检请求
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,PATCH,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || '*');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    return res.status(204).end();
  }

  const proxy = createProxyMiddleware({
    target,
    changeOrigin: true,
    secure: true,
    followRedirects: false,
    cookieDomainRewrite: req.headers.host || '',
    selfHandleResponse: true,
    proxyTimeout: 9000,
    timeout: 9000,

    pathRewrite: (path) => {
      const host = req.headers.host || '';
      return path.replace(new RegExp(`^/${host}`), '');
    },

    on: {
      proxyReq: (proxyReq) => {
        proxyReq.removeHeader('x-forwarded-for');
        proxyReq.removeHeader('x-real-ip');
      },

      proxyRes: responseInterceptor(async (responseBuffer, proxyRes, req, res) => {
        const proxyHost = req.headers.host;
        const targetUrl = new URL(target);

        // 1. 改写 301/302 的 Location 头，让浏览器地址栏跟着变且不跳出代理
        const location = proxyRes.headers['location'];
        if (location && proxyHost) {
          try {
            const locUrl = new URL(location, target);
            if (locUrl.host === targetUrl.host) {
              locUrl.host = proxyHost;
              locUrl.protocol = 'https:';
              res.setHeader('location', locUrl.toString());
            }
          } catch {}
        }

        // 2. 移除限制跳转或嵌套的安全头
        res.removeHeader('content-security-policy');
        res.removeHeader('x-frame-options');

        // 3. 仅对文本类资源替换源码中的原站域名
        const contentType = proxyRes.headers['content-type'] || '';
        const isText =
          contentType.includes('text/html') ||
          contentType.includes('text/css') ||
          contentType.includes('javascript') ||
          contentType.includes('application/json');

        if (!isText || !proxyHost) {
          return responseBuffer;
        }

        let body = responseBuffer.toString('utf8');
        const escapedTargetHost = targetUrl.host.replace(/\./g, '\\.');
        const hostRegex = new RegExp(`(https?:)?//${escapedTargetHost}`, 'gi');
        body = body.replace(hostRegex, `https://${proxyHost}`);

        return body;
      }),

      error: (err, _req, res) => {
        const serverRes = res as ServerResponse;
        if (!serverRes.headersSent) {
          serverRes.writeHead(502, { 'Content-Type': 'application/json' });
          serverRes.end(
            JSON.stringify({
              error: 'Bad Gateway',
              message: err.message,
            })
          );
        }
      },
    },
  });

  return new Promise<void>((resolve, reject) => {
    proxy(req as IncomingMessage, res as ServerResponse, (err) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

function determineTarget(req: VercelRequest): string | null {
  const host = req.headers.host;
  if (!host) return null;

  // 换成你绑定在 Vercel 上的根域名（不要带 https://）
  const BASE_DOMAIN = 'p.wolves.top';

  if (host.endsWith(`.${BASE_DOMAIN}`)) {
    // 提取子域名部分，例如：github-com.yourdomain.com -> github-com
    const sub = host.slice(0, -(BASE_DOMAIN.length + 1));

    // 将连字符还原成点（如果目标站本身带连字符，可以用双连字符 -- 区分，这里先按最通用的单连字符处理）
    // 访问 github-com.yourdomain.com -> https://github.com
    // 访问 api-github-com.yourdomain.com -> https://api.github.com
    const targetHost = sub.replace(/-/g, '.');
    if (targetHost) {
      return `https://${targetHost}`;
    }
  }

  // 直接访问根域名时的默认目标
  return 'https://github.com';
}
