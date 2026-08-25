const express = require('express');
const app = express();
app.use(express.static('.'));
const server = app.listen(3001, () => {
  const { execSync } = require('child_process');
  const headers = execSync('curl -s -I http://localhost:3001/package.json').toString();
  const etag = headers.split('\n').find(l => l.toLowerCase().startsWith('etag:')).split(':')[1].trim();
  console.log('ETag:', etag);
  const res = execSync(`curl -s -I -H "If-None-Match: ${etag}" http://localhost:3001/package.json`).toString();
  console.log('Response:\n', res);
  server.close();
});
