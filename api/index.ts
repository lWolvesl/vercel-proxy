import { VercelRequest, VercelResponse } from '@vercel/node';
import { createProxyMiddleware, responseInterceptor } from 'http-proxy-middleware';

// ... 保持 config 和前面的逻辑不变

const proxy = createProxyMiddleware({
  target,
  changeOrigin: true,
  followRedirects: false,
  cookieDomainRewrite: req.headers.host || '',
  selfHandleResponse: true, // 关键：开启手动处理响应，responseInterceptor 才能生效

  on: {
    proxyReq: (proxyReq) => {
      proxyReq.removeHeader('x-forwarded-for');
      proxyReq.removeHeader('x-real-ip');
    },

    proxyRes: responseInterceptor(async (responseBuffer, proxyRes, req, res) => {
      const proxyHost = req.headers.host;
      const targetUrl = new URL(target);

      // 1. 依然保留 Location 头改写（处理 301/302）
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

      // 2. 移除限制跳转或加载的安全头
      res.removeHeader('content-security-policy');
      res.removeHeader('x-frame-options');

      // 3. 只对文本类资源（HTML/CSS/JS）做域名替换，图片/视频等二进制文件直接原样返回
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

      // 将网页源码里的 https://目标域名、http://目标域名、//目标域名 全部替换成你的代理域名
      const escapedTargetHost = targetUrl.host.replace(/\./g, '\\.');
      const hostRegex = new RegExp(`(https?:)?//${escapedTargetHost}`, 'gi');
      body = body.replace(hostRegex, `https://${proxyHost}`);

      return body;
    }),
  },
});
