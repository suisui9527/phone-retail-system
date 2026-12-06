import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'fs';
import path from 'path';
import routes from './routes';

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use(cookieParser());
app.use('/api', routes);

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// 生产环境托管 client/dist 静态文件
if (process.env.NODE_ENV === 'production') {
  const clientDist = path.join(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }
}

const PORT = Number(process.env.PORT || 3001);
app.listen(PORT, () => console.log(`Server listening on ${PORT}`));
export default app;
