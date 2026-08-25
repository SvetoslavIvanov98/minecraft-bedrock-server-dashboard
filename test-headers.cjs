const express = require('express');
const app = express();
app.use((req, res, next) => { console.log('Headers:', req.headers); next(); });
app.use(express.static('.'));
const server = app.listen(3001, () => {
  fetch('http://localhost:3001/package.json', {headers: {'If-None-Match': 'W/"123"'}}).then(r2 => {
    server.close();
  });
});
