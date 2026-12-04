import { createApp } from './app.js';
import { llmInfo } from './llm.js';

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || (production ? '0.0.0.0' : '127.0.0.1');
const exposed = production || !['127.0.0.1', 'localhost', '::1'].includes(host);

if (exposed && (process.env.PB_AUTH_PROVIDER || 'local') === 'local') {
  const weak = ['ADMIN_CODE', 'ACCESS_CODE'].filter((k) => (process.env[k] || '').length < 8);
  if (weak.length) {
    console.error(`외부에 공개하려면 ${weak.join(', ')}를 8자 이상으로 설정해야 합니다.`);
    process.exit(1);
  }
}

const { server, db, paths } = createApp();
server.listen(port, host, () => {
  const ai = llmInfo();
  console.log(`PB 메이커 v3: http://${host}:${port}  (AI: ${ai.label}${ai.model ? ` / ${ai.model}` : ''}, 데이터: ${paths.dbFile})`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
