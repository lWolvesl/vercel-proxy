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
  const parsed = parseTarget(req);

  if (!parsed) {
    return res.status(400).send(
      '用法: /proxy/目标域名/路径  例如: /proxy/example.com/'
    );
  }

  const { targetOrigin, targetHost, targetPath } = parsed;

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,PATCH,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || '*');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    return res.status(204).end();
  }

  const proxy = createProxyMiddleware({
    target: targetOrigin,
    changeOrigin: true,
    secure: true,
    followRedirects: false,
    cookieDomainRewrite: req.headers.host || '',
    selfHandleResponse: true,
    proxyTimeout: 9000,
    timeout: 9000,

    // 去掉 /proxy/目标域名 前缀，只把真实路径发给目标站
    pathRewrite: () => targetPath,

    on: {
      proxyReq: (proxyReq) => {
        proxyReq.removeHeader('x-forwarded-for');
        proxyReq.removeHeader('x-real-ip');
      },

      proxyRes: responseInterceptor(async (responseBuffer, proxyRes, req, res) => {
        const proxyHost = req.headers.host;

        // 1. 改写 301/302 重定向，强制留在 /proxy/目标域名 下
        const location = proxyRes.headers['location'];
        if (location && proxyHost) {
          try {
            const locUrl = new URL(location, targetOrigin);
            const prefix = locUrl.protocol === 'http:' ? 'httpproxy' : 'proxy';
            const newLocation = `https://${proxyHost}/${prefix}/${locUrl.host}${locUrl.pathname}${locUrl.search}${locUrl.hash}`;
            res.setHeader('location', newLocation);
          } catch {}
        }

        res.removeHeader('content-security-policy');
        res.removeHeader('x-frame-options');

        // 2. 只改写文本类资源（HTML/CSS/JS）里的链接
        const contentType = proxyRes.headers['content-type'] || '';
        const isText =
          contentType.includes('text/html') ||
          contentType.includes('text/css') ||
          contentType.includes('javascript');

        if (!isText || !proxyHost) {
          return responseBuffer;
        }

        let body = responseBuffer.toString('utf8');
        const escapedTargetHost = targetHost.replace(/\./g, '\\.');

        // 替换绝对链接: https://目标域名/xxx -> https://代理域名/proxy/目标域名/xxx
        const absRegex = new RegExp(`(https?:)?//${escapedTargetHost}`, 'gi');
        body = body.replace(absRegex, `https://${proxyHost}/proxy/${targetHost}`);

        // 替换 HTML 里的根相对路径: href="/xxx" -> href="/proxy/目标域名/xxx"
        if (contentType.includes('text/html')) {
          body = body.replace(
            /(href|src|action)=["']\/(?!\/|proxy\/|httpproxy\/)/gi,
            `$1="/proxy/${targetHost}/`
          );
        }

        return body;
      }),

      error: (err, _req, res) => {
        const serverRes = res as ServerResponse;
        if (!serverRes.headersSent) {
          serverRes.writeHead(502, { 'Content-Type': 'application/json' });
          serverRes.end(JSON.stringify({ error: 'Bad Gateway', message: err.message }));
        }
      },
    },
  });

  return new Promise<void>((resolve, reject) => {
    proxy(req as IncomingMessage, res as ServerResponse, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function parseTarget(req: VercelRequest): {
  targetOrigin: string;
  targetHost: string;
  targetPath: string;
} | null {
  const url = req.url || '/';

  // 1. 直接匹配 /proxy/目标域名/路径 或 /httpproxy/目标域名/路径
  const match = url.match(/^\/(proxy|httpproxy)\/([^/?#]+)(.*)$/);
  if (match) {
    const protocol = match[1] === 'httpproxy' ? 'http:' : 'https:';
    const targetHost = match[2];
    const targetPath = match[3] || '/';
    return {
      targetOrigin: `${protocol}//${targetHost}`,
      targetHost,
      targetPath,
    };
  }

  // 2. 兜底：如果网页里发出的相对路径请求丢了 /proxy/ 前缀，从 Referer 里捞出当前正在逛的目标站
  const referer = req.headers.referer;
  if (referer) {
    const refMatch = referer.match(/\/(proxy|httpproxy)\/([^/?#]+)/);
    if (refMatch) {
      const protocol = refMatch[1] === 'httpproxy' ? 'http:' : 'https:';
      const targetHost = refMatch[2];
      return {
        targetOrigin: `${protocol}//${targetHost}`,
        targetHost,
        targetPath: url,
      };
    }
  }

  return null;
}
