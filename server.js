const path = require('path');
const { createStreamFlixApp } = require('./lib/streamflix-app');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = __dirname;
const app = createStreamFlixApp({ staticDir: path.join(ROOT_DIR) });

app.listen(PORT, HOST, () => {
  console.log(`StreamFlix server running on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});
