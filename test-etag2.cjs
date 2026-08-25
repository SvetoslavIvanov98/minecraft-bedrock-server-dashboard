const express = require('express');
const app = express();
app.use((req, res, next) => { console.log('INM:', req.headers['if-none-match']); next(); });
app.use(express.static('.'));
const server = app.listen(3001, () => {
  fetch('http://localhost:3001/package.json').then(r => {
    const etag = r.headers.get('ETag');
    console.log('ETag:', etag);
    return fetch('http://localhost:3001/package.json', {headers: {'If-None-Match': etag}}).then(r2 => {
      console.log('Status:', r2.status);
      server.close();
    });
  });
});
